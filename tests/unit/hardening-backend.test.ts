import { getInsights, insightsQuery } from "@/server/analytics/insights";
import { planSlices } from "@/server/pipeline/backfill";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { GET as timeline } from "@/app/api/backfill/timeline/route";
import { POST as connectorImport } from "@/app/api/connector/import/route";
import { GET as listJobs } from "@/app/api/jobs/route";
import { GET as listPapers } from "@/app/api/papers/route";
import { DELETE as deletePaper } from "@/app/api/papers/[id]/route";
import { GET as getNote, PUT as putNote } from "@/app/api/papers/[id]/notes/route";
import {
  DELETE as deleteImport,
  POST as importPaper,
} from "@/app/api/papers/import/route";
import { POST as triage } from "@/app/api/radar/[id]/triage/route";
import {
  getModelsPayload,
  resolveModelRuntime,
  updateModelsConfig,
} from "@/server/ai/models";
import { chatText } from "@/server/ai/provider";
import Database from "better-sqlite3";
import { editDesk, snapshot } from "@/server/db/desk";
import { runBackup, updateBackupSettings } from "@/server/backup";
import { storeClip } from "@/server/clips/storage";
import arxivConnector from "@/server/connectors/arxiv";
import { customUrlConnector } from "@/server/connectors/custom-url";
import { openRepository, type Repository } from "@/server/db";
import {
  dailySerendipity,
  directions,
  highlights,
  jobs,
  paperCollectionItems,
  paperCollections,
  papers,
  radarEntries,
  radarItems,
} from "@/server/db/schema";
import { body, respond } from "@/server/http";
import { createFolioTools } from "@/server/mcp/tools";
import {
  getDailySerendipity,
  refreshDailySerendipity,
  saveSerendipityPaper,
} from "@/server/news/serendipity";
import { outboundFetch, readBounded, resolveOutbound } from "@/server/outbound";
import {
  cleanupPdfStaging,
  downloadAndParsePaperPdf,
  recoverPdfDownloads,
  storeAndParsePaperPdf,
} from "@/server/pipeline/pdf";
import {
  resetDownloadsBridgeForTests,
  scanAndImportDownloadedPdfs,
} from "@/server/publishers/downloads-bridge";
import {
  pruneExpiredCache,
  readCache,
  writeCache,
} from "@/server/social/cache";
import { getScholarGraphSnapshot } from "@/server/social/graph";
import {
  extractMatrix,
  listMatrix,
  updateMatrixRow,
} from "@/server/synthesis/matrix";
import { fixturePdf } from "../fixtures/polish-r2-pdf";
import { buildFixturePdf } from "../fixtures/reader-pdf";

let root: string;
let repo: Repository;
const origin = "http://folio.test";
const title = "Evidence for robust adaptive system design";
const pdf = buildFixturePdf([title, "Research methods and evaluation"]);

vi.mock("@/server/db", async (original) => ({
  ...(await original<typeof import("@/server/db")>()),
  repository: () => repo,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "folio-h2-regression-"));
  vi.stubEnv("FOLIO_DB_PATH", join(root, "test.sqlite"));
  vi.stubEnv("FOLIO_DATA_DIR", join(root, "data"));
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = openRepository(process.env.FOLIO_DB_PATH!);
});

afterEach(() => {
  resetDownloadsBridgeForTests();
  if (repo.isOpen()) repo.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { force: true, recursive: true });
});

function json(input: unknown, method = "POST") {
  return new Request(origin, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const paper = (suffix = "fixture") =>
  repo.db
    .insert(papers)
    .values({
      uniqueKey: "title:" + suffix,
      title,
      authors: ["Example Author"],
      externalUrl: "https://example.org/paper",
    })
    .returning()
    .get();

it("validates all DNS answers and cancels redirects before requesting another destination", async () => {
  const resolve = vi.fn().mockResolvedValue([
    { address: "8.8.8.8", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ]);
  await expect(
    resolveOutbound(new URL("https://example.org"), {}, resolve),
  ).rejects.toThrow("未获授权");
  await expect(
    resolveOutbound(new URL("http://127.0.0.1:11900"), { localModel: true }),
  ).resolves.toMatchObject({ address: "127.0.0.1" });
  const transport = vi.fn<typeof fetch>();
  for (const url of [
    "https://127.0.0.1",
    "https://[::1]",
    "https://169.254.169.254",
    "http://example.org",
  ]) {
    await expect(outboundFetch(url, {}, {}, transport)).rejects.toThrow(
      "未获授权",
    );
  }
  expect(transport).not.toHaveBeenCalled();
  const cancel = vi.fn();
  transport.mockResolvedValue(
    new Response(new ReadableStream({ cancel }), {
      status: 307,
      headers: { location: "https://example.net" },
    }),
  );
  await expect(
    outboundFetch("https://example.org", {}, {}, transport),
  ).rejects.toThrow("重定向");
  expect(transport).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
});

it("cancels and unlocks bounded streams on overflow and abort", async () => {
  const cancel = vi.fn().mockRejectedValue(new Error("closed"));
  const bytes = new TextEncoder().encode("中文");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
    },
    cancel,
  });
  const request = new Request(origin, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    duplex: "half",
  } as RequestInit);
  await expect(body(request, z.unknown(), 5)).rejects.toMatchObject({
    status: 413,
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(stream.locked).toBe(false);
  const abort = new AbortController();
  const stalled = new ReadableStream<Uint8Array>({ cancel });
  const pending = readBounded(stalled, 100, abort.signal);
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(stalled.locked).toBe(false);
});

it("keeps custom URL cancellation live after headers and rejects truncated Atom", async () => {
  const abort = new AbortController();
  const cancel = vi.fn();
  const gotHeaders = Promise.withResolvers<void>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      gotHeaders.resolve();
      return new Response(new ReadableStream({ cancel }));
    }),
  );
  const pending = customUrlConnector.fetchCandidates({
    config: { url: "https://example.org", timeoutMs: 1000 },
    signal: abort.signal,
  });
  await gotHeaders.promise;
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(cancel).toHaveBeenCalled();
  const atom = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("<feed><entry></entry>"))
    .mockResolvedValueOnce(
      new Response('<feed xmlns="http://www.w3.org/2005/Atom"></feed>'),
    );
  vi.stubGlobal("fetch", atom);
  const input = { config: { categories: ["cs.AI"] } };
  await expect(arxivConnector.fetchCandidates(input)).rejects.toThrow(
    "文档不完整",
  );
  await expect(arxivConnector.fetchCandidates(input)).resolves.toEqual([]);
});

it("binds saved and environment keys to the endpoint and rejects chat redirects", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("DEEPSEEK_API_KEY", "fixture-original-env-key");
  vi.stubEnv("AI_BASE_URL", "https://original.example/v1");
  updateModelsConfig({
    activeChatProvider: "deepseek",
    allowPlaintextDev: true,
    providerUpdate: { id: "deepseek", apiKey: "fixture-saved" },
  });
  expect(resolveModelRuntime().apiKey).toBe("fixture-saved");
  expect(() =>
    updateModelsConfig({
      allowPlaintextDev: true,
      providerUpdate: {
        id: "deepseek",
        baseUrl: "https://other.example/v1",
        apiKey: "fixture-saved",
      },
    }),
  ).toThrow("绑定");
  updateModelsConfig({
    providerUpdate: { id: "deepseek", baseUrl: "https://other.example/v1" },
  });
  expect(
    getModelsPayload().providers.find(({ id }) => id === "deepseek")?.hasKey,
  ).toBe(false);
  expect(resolveModelRuntime().apiKey).toBeUndefined();
  updateModelsConfig({
    allowPlaintextDev: true,
    providerUpdate: { id: "deepseek", apiKey: "fixture-new-endpoint" },
  });
  const upstream = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(null, {
      status: 307,
      headers: { location: "https://different.example" },
    }),
  );
  vi.stubGlobal("fetch", upstream);
  await expect(
    chatText({
      prompt: "private draft",
      provider: "deepseek",
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("重定向");
  expect(upstream).toHaveBeenCalledOnce();
  expect(upstream).toHaveBeenCalledWith(
    "https://other.example/v1/chat/completions",
    expect.objectContaining({
      headers: expect.objectContaining({
        authorization: "Bearer fixture-new-endpoint",
      }),
    }),
  );
});

it("rejects malformed and oversize identifiers before library writes", async () => {
  for (const input of [
    { doi: "10.1000/space inside" },
    { doi: "10.1000/" + "x".repeat(501) },
    { identifier: "https://doi.org/10.1000/" + "x".repeat(501) },
    { arxivId: "2401.12345 invalid" },
    { arxivId: "2401.12345?invalid" },
    { identifier: "https://arxiv.org/abs/not-an-arxiv-id" },
  ]) {
    expect(
      (await importPaper(json({ ...input, lookupRemote: false }))).status,
    ).toBe(400);
  }
  expect(repo.db.select().from(papers).all()).toEqual([]);
  expect(
    (
      await importPaper(
        json({ doi: "10.1000/" + "x".repeat(500), lookupRemote: false }),
      )
    ).status,
  ).toBe(201);
  expect(
    (
      await importPaper(
        json({ arxivId: "arXiv:hep-th/9901001v2", lookupRemote: false }),
      )
    ).status,
  ).toBe(201);
  expect((await listPapers(new Request(origin))).status).toBe(200);
});

it("keeps deletion routes consistent and protects same-timestamp collection membership", async () => {
  const radar = (suffix: string) =>
    repo.db
      .insert(radarItems)
      .values({
        uniqueKey: "title:" + suffix,
        title,
        externalUrl: "https://example.org/paper",
      })
      .returning()
      .get();
  const first = radar("first");
  const saved = await (
    await triage(json({ action: "save" }), context(first.id))
  ).json();
  const collection = repo.db
    .insert(paperCollections)
    .values({ name: "Reading group" })
    .returning()
    .get();
  repo.db
    .insert(paperCollectionItems)
    .values({ paperId: saved.paper.id, collectionId: collection.id })
    .run();
  expect(
    (
      await triage(
        json({ action: "restore", undoPaperId: saved.paper.id }),
        context(first.id),
      )
    ).status,
  ).toBe(404);
  expect(repo.getPaper(saved.paper.id)).toBeDefined();
  expect(repo.db.select().from(paperCollectionItems).all()).toHaveLength(1);
  expect(
    (await deleteImport(new Request(origin + "/?id=" + saved.paper.id))).status,
  ).toBe(200);
  expect(repo.getRadar(first.id)?.triageStatus).toBe("new");
  const second = radar("second");
  const another = await (
    await triage(json({ action: "save" }), context(second.id))
  ).json();
  expect(
    (await deletePaper(new Request(origin), context(another.paper.id))).status,
  ).toBe(200);
  expect(repo.getRadar(second.id)?.triageStatus).toBe("new");
});

it("prevents HTTP and MCP note writers from silently overwriting newer revisions", async () => {
  const { id } = paper();
  const initialRead = await getNote(new Request("http://localhost"), context(id));
  const libraryScope = initialRead.headers.get("X-Note-Library");
  const initial = await (
    await putNote(
      json({ libraryScope, markdown: "first", expectedRevision: 0 }, "PUT"),
      context(id),
    )
  ).json();
  const tool = createFolioTools(repo).find(
    ({ name }) => name === "folio_save_note",
  )!;
  const input = {
    paperId: id,
    noteId: initial.id,
    title: "MCP note",
    markdown: "second",
    expectedRevision: 1,
  };
  expect(await tool.execute(input)).toMatchObject({
    note: { revision: 2, markdown: "second" },
  });
  const stale = await putNote(
    json({ libraryScope, markdown: "stale", expectedRevision: 1 }, "PUT"),
    context(id),
  );
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    note: { markdown: "second", revision: 2 },
  });
  expect(
    (
      await putNote(
        json({ libraryScope, markdown: "third", expectedRevision: 2 }, "PUT"),
        context(id),
      )
    ).status,
  ).toBe(200);
  expect(() => tool.execute({ ...input, expectedRevision: 2 })).toThrow(
    "已更新",
  );
});

it("releases an abandoned PDF after a restart during its lease, without a second restart", () => {
  vi.useFakeTimers();
  try {
    const { id } = paper();
    repo.db.update(papers).set({ pdfStatus: "downloading" }).where(eq(papers.id, id)).run();
    repo.db.insert(jobs).values({
      kind: "download",
      status: "running",
      payload: { paperId: id, leaseUntil: Date.now() + 30_000 },
    }).run();
    repo.close();
    repo = openRepository(process.env.FOLIO_DB_PATH!);
    recoverPdfDownloads(repo);
    vi.advanceTimersByTime(29_999);
    expect(repo.getPaper(id)?.pdfStatus).toBe("downloading");
    vi.advanceTimersByTime(1);
    expect(repo.getPaper(id)?.pdfStatus).toBe("failed");
    expect(repo.db.select().from(jobs).get()?.status).toBe("failed");
  } finally {
    vi.useRealTimers();
  }
});

it("claims downloads across connections, redacts persisted output and recovers interrupted jobs", async () => {
  const saved = paper();
  const peer = openRepository(process.env.FOLIO_DB_PATH!);
  const gate = Promise.withResolvers<Response>();
  const fetchImpl = vi.fn<typeof fetch>().mockReturnValue(gate.promise);
  const url = "https://example.org/paper.pdf?signature=temporary-fixture";
  try {
    const active = downloadAndParsePaperPdf(repo, saved.id, {
      fetchImpl,
      overrideUrl: url,
    });
    recoverPdfDownloads(peer);
    await expect(
      downloadAndParsePaperPdf(peer, saved.id, { fetchImpl, overrideUrl: url }),
    ).rejects.toThrow("正在下载");
    expect(fetchImpl).toHaveBeenCalledOnce();
    gate.resolve(
      new Response(new Uint8Array(fixturePdf("Evidence for robust\nadaptive system design\nExample Author")), {
        headers: { "content-type": "application/pdf" },
      }),
    );
    await expect(active).resolves.toMatchObject({
      paper: { pdfStatus: "ready" },
    });
    expect(JSON.stringify(repo.db.select().from(jobs).all())).not.toContain(
      "temporary-fixture",
    );

    const abandoned = paper("abandoned");
    repo.db
      .update(papers)
      .set({ pdfStatus: "downloading" })
      .where(eq(papers.id, abandoned.id))
      .run();
    repo.db
      .insert(jobs)
      .values({
        kind: "download",
        status: "running",
        payload: { paperId: abandoned.id, url },
        lastError: "SELECT * FROM /private/fixture.sqlite",
      })
      .run();
    const response = await listJobs(new Request(origin));
    expect(await response.text()).not.toMatch(
      /temporary-fixture|fixture\.sqlite/,
    );
    recoverPdfDownloads(peer);
    expect(peer.getPaper(abandoned.id)?.pdfStatus).toBe("failed");
    expect(
      peer.db
        .select()
        .from(jobs)
        .all()
        .map((job) => job.status)
        .sort(),
    ).toEqual(["failed", "succeeded"]);
  } finally {
    peer.close();
  }
});

it("reaps only aged owned PDF staging files", async () => {
  const dir = join(process.env.FOLIO_DATA_DIR!, "pdfs");
  mkdirSync(dir, { recursive: true });
  const stale = join(dir, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.pdf.part");
  const current = join(dir, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.pdf.part");
  const unrelated = join(dir, "document.pdf");
  for (const file of [stale, current, unrelated]) writeFileSync(file, pdf);
  utimesSync(stale, 1, 1);
  utimesSync(unrelated, 1, 1);
  const leaseEnd = statSync(current).mtimeMs + 10 * 60_000;
  await cleanupPdfStaging(leaseEnd);
  expect(() => readFileSync(stale)).toThrow("ENOENT");
  expect(readFileSync(current)).toEqual(pdf);
  await cleanupPdfStaging(leaseEnd + 1);
  expect(() => readFileSync(current)).toThrow("ENOENT");
  expect(readFileSync(unrelated)).toEqual(pdf);
});

it("checks Connector identity on automated replacement and keeps same bytes idempotent", async () => {
  const saved = paper();
  const first = await storeAndParsePaperPdf(repo, saved.id, pdf);
  function connectorRequest(buffer: Buffer) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(buffer)]), "fixture.pdf");
    form.append("title", title);
    return new Request("http://127.0.0.1:3211", {
      method: "POST",
      body: form,
      headers: { origin: "chrome-extension://fixture" },
    });
  }
  expect((await connectorImport(connectorRequest(pdf))).status).toBe(200);
  const wrong = buildFixturePdf(["Other study on an unrelated intervention"]);
  expect((await connectorImport(connectorRequest(wrong))).status).toBe(400);
  expect(repo.getPaper(saved.id)?.pdfPath).toBe(first.paper.pdfPath);
  expect(repo.getPaper(saved.id)?.metadata.pdfVersion).toBe(1);
});

it("advances the Downloads scan past the 30 already inspected files", async () => {
  const saved = paper();
  const dir = join(root, "downloads");
  mkdirSync(dir);
  const stamp = Date.now() / 1000;
  for (let index = 0; index < 31; index++) {
    const filename = join(dir, index + ".pdf");
    writeFileSync(
      filename,
      index === 30 ? pdf : buildFixturePdf(["Unrelated study number " + index]),
    );
    utimesSync(filename, stamp - index, stamp - index);
  }
  const first = await scanAndImportDownloadedPdfs(repo, { dir });
  expect(first.scannedFiles).toBe(30);
  expect(first.imported).toEqual([]);
  const second = await scanAndImportDownloadedPdfs(repo, { dir });
  expect(second.imported).toMatchObject([{ paperId: saved.id }]);
}, 20_000);

it("verifies PDF and clips before updating the latest backup", async () => {
  const saved = paper();
  await storeAndParsePaperPdf(repo, saved.id, pdf);
  await editDesk(repo, snapshot(repo).revision, { action:"add",source:{paperId:saved.id} });
  const image = Buffer.from("89504e470d0a1a0a", "hex");
  const imagePath = storeClip(saved.id, image);
  repo.db
    .insert(highlights)
    .values({
      paperId: saved.id,
      page: 1,
      text: "Figure",
      kind: "area",
      rects: [],
      color: "#eeeeee",
      imagePath,
    })
    .run();
  const target = join(root, "Folio-Backups");
  await updateBackupSettings({ targetDir: target });
  await runBackup();
  expect(readFileSync(join(target, imagePath))).toEqual(image);
  expect(
    JSON.parse(readFileSync(join(target, "manifest.json"), "utf8")).attachments,
  ).toContainEqual(
    expect.objectContaining({ path: imagePath, bytes: image.length }),
  );
  const latest = join(target, "database", "app-latest.sqlite");
  const copy = new Database(latest, { readonly:true });
  try {
    expect(copy.prepare("SELECT count(*) FROM desk_entries").pluck().get()).toBe(0);
    expect(snapshot(repo).items).toHaveLength(1);
  } finally {
    copy.close();
  }
  const before = readFileSync(latest);
  rmSync(join(process.env.FOLIO_DATA_DIR!, imagePath));
  await expect(runBackup()).rejects.toThrow("完整性校验失败");
  expect(readFileSync(latest)).toEqual(before);
});

it("protects a saved daily pick from a refresh and merges concurrent generation", async () => {
  const picks = await Promise.all([
    getDailySerendipity(repo),
    getDailySerendipity(repo),
  ]);
  expect(picks[0]?.paper?.title).toBe(picks[1]?.paper?.title);
  const pending = refreshDailySerendipity(repo);
  const saved = saveSerendipityPaper(repo);
  expect(saved).toBeDefined();
  expect((await pending).paper).toMatchObject({ savedPaperId: saved?.paperId });
  expect(repo.db.select().from(dailySerendipity).all()).toHaveLength(1);
});

it("preserves Matrix manual edits written during extraction", async () => {
  const saved = paper();
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("DEEPSEEK_API_KEY", "fixture-matrix-key");
  const started = Promise.withResolvers<void>();
  const upstream = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      started.resolve();
      return upstream.promise;
    }),
  );
  const extraction = extractMatrix(repo, { paperIds: [saved.id] });
  await started.promise;
  updateMatrixRow(repo, saved.id, { methodZh: "人工录入的方法" });
  upstream.resolve(
    Response.json({ choices: [{ message: { content: "{}" } }] }),
  );
  await extraction;
  expect(listMatrix(repo).rows).toMatchObject([
    { paperId: saved.id, methodZh: "人工录入的方法" },
  ]);
});

it("advances the default Backfill and Insights year at Shanghai midnight", () => {
  const clock = vi.spyOn(Date, "now");
  const direction = repo.db
    .insert(directions)
    .values({
      name: "Adaptive learning",
      slug: "learning",
      color: "#446677",
      keywords: ["climate"],
      rubricPrompt: "Evaluate empirical evidence",
      weight: 1,
    })
    .returning()
    .get();
  const row = paper("new-year");
  repo.db
    .update(papers)
    .set({ publishedAt: "2027-01-01", directionIds: [direction.id] })
    .where(eq(papers.id, row.id))
    .run();
  clock.mockReturnValue(Date.parse("2026-12-31T15:59:59.999Z"));
  expect(insightsQuery.safeParse({ yearRange: "2027" }).success).toBe(false);
  getInsights(repo);
  clock.mockReturnValue(Date.parse("2026-12-31T16:00:00.000Z"));
  expect(insightsQuery.safeParse({ yearRange: "2027" }).success).toBe(true);
  expect(getInsights(repo, { yearRange: "2027" }).summary.paperCount).toBe(1);
  expect(
    planSlices(
      { mode: "direction_slices", yearFrom: 2026,yearTo:2027 },
      [direction],
      "2027-01-01",
    ),
  ).toEqual(
    expect.arrayContaining([expect.objectContaining({ yearTo: 2027 })]),
  );
});

it("cleans expired cache rows and caps graph rebuild attempts under ongoing writes", async () => {
  writeCache(repo, "expired", "discard", -100);
  writeCache(repo, "valid", "keep", 60_000);
  expect(pruneExpiredCache(repo)).toBe(1);
  expect(readCache(repo, "valid")).toBe("keep");
  let version = 0;
  const readVersion = vi
    .spyOn(repo, "graphVersion")
    .mockImplementation(() => ++version);
  await expect(getScholarGraphSnapshot(repo)).resolves.toMatchObject({
    graph: { nodes: [], edges: [] },
  });
  expect(readVersion).toHaveBeenCalledTimes(6);
});

it("uses a compact Backfill timeline projection and installs the four additive indexes", async () => {
  const item = repo.db
    .insert(radarItems)
    .values({
      uniqueKey: "title:archive",
      title,
      authors: ["First Author", "Second Author"],
      abstract: "Internal long content ".repeat(4000),
      aiTldr: "Not included",
      externalUrl: "https://example.org/article",
      publishedAt: "2023-08-01",
    })
    .returning()
    .get();
  repo.db
    .insert(radarEntries)
    .values({
      radarItemId: item.id,
      stream: "backfill",
      day: "2026-12-19",
      publicationDate: "2023-08-01",
      score: 83,
      directionIds: ["climate"],
      recommendReason: "Large note",
    })
    .run();
  const response = await timeline(
    new Request(origin + "/?yearFrom=2023&yearTo=2023&directionId=climate"),
  );
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.items).toMatchObject([
    {
      id: item.id,
      authors: ["First Author"],
      matchedDirectionIds: ["climate"],
      entryScore: 83,
    },
  ]);
  for (const key of ["abstract", "aiTldr", "authorProfiles", "metadata"])
    expect(result.items[0]).not.toHaveProperty(key);
  const indexes = repo.db
    .all<{ name: string }>(
      sql`select name from sqlite_master where type = 'index'`,
    )
    .map(({ name }) => name);
  expect(indexes).toEqual(
    expect.arrayContaining([
      "radar_entries_feed",
      "radar_entries_item",
      "radar_items_triage_feed",
      "radar_items_doi",
    ]),
  );
});

it("pages the timeline without losing tied entries or missing publication dates", async () => {
  const fixtures = ["2023-03-01", "2023-03-01", null];
  for (const [index, publicationDate] of fixtures.entries()) {
    const row = repo.db
      .insert(radarItems)
      .values({
        id: "radar-" + index,
        title,
        externalUrl: "https://example.org/article",
        uniqueKey: "title:cursor-" + index,
      })
      .returning()
      .get();
    repo.db
      .insert(radarEntries)
      .values({
        radarItemId: row.id,
        stream: "backfill",
        day: "2026-12-19",
        publicationDate,
        score: 83,
        recommendReason: "fixture",
      })
      .run();
  }
  let link: string | null = "/api/backfill/timeline?limit=1";
  const ids: string[] = [];
  for (let page = 0; link && page < 4; page++) {
    const result: Response = await timeline(new Request(origin + link));
    expect(result.status).toBe(200);
    const payload = await result.json();
    ids.push(...payload.items.map(({ id }: { id: string }) => id));
    link = result.headers.get("link")?.match(/<([^>]+)>/)?.[1] ?? null;
  }
  expect(ids).toEqual(["radar-0", "radar-1", "radar-2"]);
  expect(link).toBeNull();
});

it("does not expose SQL or paths when error handling reaches the repository boundary", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const response = await respond(z.unknown(), () => {
    throw new Error("SELECT * from /private/user/test.sqlite");
  });
  expect(response.status).toBe(500);
  expect(await response.text()).not.toMatch(/SELECT|\.sqlite/);
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/SELECT|\.sqlite/);
});
