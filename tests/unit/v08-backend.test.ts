import { randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { papers, radarItems, radarEntries } from "@/server/db/schema";
import { venueInput } from "@/shared";
import { bootstrapWorkspace } from "@/server/seed/bootstrap";
import { GET as health } from "@/app/api/health/route";
import { GET as desktop } from "@/app/api/desktop/route";
import * as profile from "@/app/api/profile/route";
import { PUT as track } from "@/app/api/venues/route";
import { GET as counts } from "@/app/api/radar/counts/route";
import { GET as news } from "@/app/api/news/route";
import { candidates, recommend, sourceQueries } from "@/server/desktop/recommend";
import { NEWS_SOURCES, isExcludedNewsCandidate } from "@/server/news/sources";
import { isRelevantNews } from "@/server/news/quality";
import * as provider from "@/server/ai/provider";
import { getModelsPayload, saveModels } from "@/server/ai/models";
import { PUT as putModels } from "@/app/api/models/route";
import { GET as probe } from "@/app/api/models/ollama/tags/route";
import { PUT as route, saveLegacySelection, routing } from "@/server/ai/routing";
import { createSteward } from "@/server/ai/steward";
import { addMemory } from "@/server/ai/memory";
import { patchMemory } from "@/server/ai/memory-api";
import * as tasks from "@/server/research/tasks";
import * as rules from "@/server/research/automations";
import * as qa from "@/app/api/papers/[id]/qa/route";
import { GET as pdf } from "@/app/api/papers/[id]/pdf/route";
import { readParsedDocument, resolvePaperPdfPath } from "@/server/pipeline/pdf";

let root: string, repo: db.Repository;
const request = (value?: unknown, q = "", signal?: AbortSignal) =>
  new Request("http://localhost/test" + q, {
    method: value ? "POST" : "GET",
    body: JSON.stringify(value),
    signal,
    headers: { "Content-Type": "application/json" },
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const paper = (id = "example") =>
  repo.db
    .insert(papers)
    .values({
      id,
      title: "Materials",
      uniqueKey: "t:" + id,
      externalUrl: "https://example.org",
      abstract: "Materials under pressure",
    })
    .returning()
    .get();
const item = () =>
  repo.db
    .insert(radarItems)
    .values({
      title: "Sample",
      uniqueKey: randomUUID(),
      externalUrl: "https://example.org/1",
      triageStatus: "saved",
    })
    .returning()
    .get();
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "workspace-test-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  for (const name of [
    "DEEPSEEK_API_KEY",
    "AI_API_KEY",
    "OPENAI_API_KEY",
    "GOOGLE_API_KEY",
    "GEMINI_API_KEY",
  ])
    vi.stubEnv(name, "");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw Error("offline");
    }),
  );
  repo = db.openRepository(join(root, "app.db"));
  vi.spyOn(db, "repository").mockReturnValue(repo);
});
afterEach(() => {
  if (repo.isOpen()) repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("requires fresh explicit consent for each Web key write before any config changes", async () => {
  const path = join(root, "ai-models.json");
  const submit = (allowPlaintextDev?: unknown) =>
    putModels(request({
      activeChatProvider: "openai",
      providerUpdate: { id: "openai", apiKey: randomUUID() },
      allowPlaintextDev,
    }));

  for (const consent of [undefined, false, "true"]) {
    const denied = await submit(consent);
    expect(denied.status).toBe(400);
    const { error } = await denied.json();
    expect(error.code).toBe("INVALID_INPUT");
    if (typeof consent !== "string") expect(error.message).toContain("自托管 Web 模式");
    expect(existsSync(path)).toBe(false);
  }

  const accepted = await submit(true);
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toMatchObject({ plaintextDevWarning: true });
  const saved = readFileSync(path, "utf8");
  expect(saved).not.toContain("allowPlaintextDev");
  expect((await submit()).status).toBe(400);
  expect(readFileSync(path, "utf8")).toBe(saved);
  const cleared = await putModels(request({ providerUpdate: { id: "openai", clearKey: true } }));
  expect(cleared.status).toBe(200);
  expect(await cleared.json()).not.toHaveProperty("plaintextDevWarning");
});

it("rejects compact and formatted retired identifiers even in hidden build chunks", () => {
  const build = join(root, ".next");
  mkdirSync(build);
  const file = join(build, "chunk.js");
  const check = () =>
    spawnSync(process.execPath, ["scripts/check-neutral.mjs", "--dir", root]).status;
  for (const separator of ["", "-"]) {
    const value = [2666, "920X"].join(separator);
    writeFileSync(file, value);
    expect(check()).toBe(1);
    writeFileSync(file, Buffer.from(value, "utf16le"));
    expect(check()).toBe(1);
  }
  writeFileSync(file, "0003-486X");
  expect(check()).toBe(0);
});
it("selects relevant journals offline without economics and matches English words only", () => {
  const rows = candidates("单细胞转录组与肿瘤微环境", []);
  expect(rows.length).toBeGreaterThanOrEqual(15);
  expect(rows.length).toBeLessThanOrEqual(25);
  expect(rows.map((r) => r.title)).toEqual(
    expect.arrayContaining([
      "Bioinformatics",
      "Cell",
      "Nature Immunology",
      "The Lancet Oncology",
    ]),
  );
  expect(rows.some((r) => /economics|policy|intelligence/i.test(r.title))).toBe(false);
  expect(
    candidates("肿瘤信号通路与蛋白合成", []).some((r) =>
      /signal processing|organic chemistry/i.test(r.title),
    ),
  ).toBe(false);
  expect(
    candidates("brain genomics", []).some((r) => r.title === "Artificial Intelligence"),
  ).toBe(false);
  expect(sourceQueries("碳定价与能源转型")).toContain("energy policy");
  expect(sourceQueries("碳定价与能源转型")).not.toContain("energy");
  expect(sourceQueries("微纳米材料")).toContain("materials science");
  expect(sourceQueries("发展经济学")).toContain("economics");
  for (const topic of ["碳定价与能源转型", "发展经济学"]) {
    const suggestions = candidates(topic, []);
    expect(suggestions.length).toBeGreaterThanOrEqual(15);
    expect(suggestions.length).toBeLessThanOrEqual(25);
    expect(suggestions.some((r) => /high energy physics/i.test(r.title))).toBe(false);
  }
});
it("expands sparse Chinese topics using multiple English source queries in parallel", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (raw: string) => {
      const url = new URL(raw);
      if (!url.searchParams.has("sort")) throw Error("offline");
      const query = url.searchParams.get("search")!;
      requests.push(query);
      return Response.json({
        results: Array.from({ length: 9 }, (_, i) => ({
          type: "journal",
          display_name: "Journal of " + query + " " + i,
        })),
      });
    }),
  );
  const events: Array<{ rows?: unknown[] }> = [];
  await recommend("免疫", new AbortController().signal, (e) => events.push(e));
  expect(requests).toEqual(["immunology", "immunity"]);
  expect(events.at(-1)?.rows?.length).toBeGreaterThanOrEqual(15);
});
it("marks generic discovery explicitly even when verification succeeds locally", async () => {
  const events: object[] = [];
  await recommend("zzzzxqkv99123", new AbortController().signal, (e) => events.push(e));
  expect(events.at(-1)).toMatchObject({
    discovery: "general",
    rows: expect.arrayContaining([expect.objectContaining({ evidence: "catalog" })]),
  });
});

it("uses live source identities before falling back to the starter list", async () => {
  const name = "Synthetic Research Journal";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        results: [
          {
            display_name: name,
            type: "journal",
            id: "https://openalex.org/S4321",
            issn_l: "0003-486X",
            cited_by_count: 2000,
          },
          { display_name: "Inactive", type: "journal", cited_by_count: 0 },
        ],
      }),
    ),
  );
  const events: object[] = [];
  await recommend("unmatched", new AbortController().signal, (e) => events.push(e));
  expect(events.at(-1)).toMatchObject({
    total: 1,
    verified: 1,
    discovery: "topic",
    rows: [{ sourceId: "S4321", title: name, evidence: "OpenAlex" }],
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("rejects unrelated OpenAlex venue ids with a matching title but different ISSN", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        results: [
          {
            display_name: "The Lancet",
            id: "https://openalex.org/S1",
            issn_l: "0003-486X",
          },
        ],
      }),
    ),
  );
  const events: Array<{
    rows?: { title: string; issn?: string; sourceId?: string }[];
  }> = [];
  await recommend("临床医学", new AbortController().signal, (e) => events.push(e));
  const lancet = events.at(-1)?.rows?.find((r) => r.title === "The Lancet");
  expect(lancet?.issn).toBe("0140-6736");
  expect(lancet?.sourceId).toBeUndefined();
});
it("persists first launch completion and only replaces unselected starters", async () => {
  bootstrapWorkspace(repo);
  expect(await desktop().json()).toMatchObject({
    onboardingCompleted: false,
    totalPapersCount: 0,
  });
  const ids = repo
    .listVenues()
    .slice(0, 2)
    .map((v) => v.id);
  const custom = repo.addVenue(
    venueInput.parse({
      abbr: "OBS",
      fullName: "Observations",
      kind: "journal",
      connectorType: "openalex",
    }),
  );
  expect(
    (await track(request({ venueIds: ["bad"], replaceStarterVenues: true }))).status,
  ).toBe(400);
  expect((await track(request({ venueIds: ids }))).status).toBe(200);
  expect(repo.listVenues().filter((v) => v.enabled)).toHaveLength(13);
  expect(
    await (await track(request({ venueIds: ids, replaceStarterVenues: true }))).json(),
  ).toMatchObject({ disabled: 10 });
  expect(repo.getVenue(custom.id)?.enabled).toBe(true);
  paper();
  expect((await profile.PATCH(request({ onboardingCompleted: true }))).status).toBe(
    200,
  );
  repo.close();
  repo = db.openRepository(join(root, "app.db"));
  vi.mocked(db.repository).mockReturnValue(repo);
  expect(await (await profile.GET()).json()).toMatchObject({
    totalPapersCount: 1,
    onboardingCompleted: true,
  });
});
it("calibrates legacy ranks on reopen and leaves other ranking systems alone", () => {
  paper();
  bootstrapWorkspace(repo);
  expect(awaitStatus()).toBe(1);
  function awaitStatus() {
    return repo.client
      .prepare("SELECT onboarding_completed FROM workspace_state")
      .pluck()
      .get();
  }
  for (const abbr of ["IJCAI", "EMNLP", "COLT", "AAMAS", "ICML", "Custom"]) {
    repo.addVenue(
      venueInput.parse({
        abbr,
        fullName: abbr,
        kind: "conference",
        rankSystem: abbr === "Custom" ? "other" : "ccf",
        connectorType: "dblp",
      }),
    );
  }
  repo.client.exec("UPDATE venues SET rank_value='A'");
  for (let i = 0; i < 2; i++) {
    repo.close();
    repo = db.openRepository(join(root, "app.db"));
    for (const row of repo.listVenues())
      expect(row.rankValue).toBe(["ICML", "Custom"].includes(row.abbr) ? "A" : "B");
  }
});
it("distinguishes a cleared review queue from an empty archive", async () => {
  const read = async () =>
    (await counts(request(undefined, "?stream=backfill&status=new"))).json();
  expect(await read()).toMatchObject({ total: 0, totalAll: 0 });
  repo.db
    .insert(radarEntries)
    .values({
      stream: "backfill",
      day: db.shanghaiDay(),
      radarItemId: item().id,
      score: 95,
      recommendReason: "test",
    })
    .run();
  expect(await read()).toMatchObject({ total: 0, totalAll: 1 });
});
it("keeps cached news cold reads local and excludes changelogs and gossip", async () => {
  expect((await news(request(undefined, "?cachedOnly=1"))).status).toBe(200);
  expect(fetch).not.toHaveBeenCalled();
  expect(NEWS_SOURCES.map((s) => s.key)).toEqual(
    expect.arrayContaining(["nature", "carbon-brief", "science-news", "ecb-research"]),
  );
  expect(
    isRelevantNews("Carbon pricing and climate effects", "Regional emissions decline"),
  ).toBe(true);
  for (const title of ["AI patch notes", "模型八卦", "X v2.0.1 released"])
    expect(isExcludedNewsCandidate({ title, sourceUrl: "https://example.org" })).toBe(
      true,
    );
});
it("bounds writer contention, leaves health responsive and rejects stale revisions", async () => {
  const m = addMemory(repo, { source: "manual", category: "method", content: "old" })!;
  const update = () =>
    patchMemory(request({ content: "new", expectedRevision: m.revision }), ctx(m.id));
  const other = new Database(join(root, "app.db"));
  try {
    other.exec("BEGIN IMMEDIATE");
    const start = performance.now();
    const r = await update();
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("1");
    expect((await health()).status).toBe(200);
    expect(performance.now() - start).toBeLessThan(1000);
  } finally {
    other.close();
  }
  expect((await Promise.all([update(), update()])).map((r) => r.status).sort()).toEqual(
    [200, 409],
  );
});
it("retains safe source links and only clears completed tasks", async () => {
  const link = item();
  const a = tasks.createTask(repo, {
    kind: "reading",
    title: "review",
    radarItemId: link.id,
  })!;
  expect(a.sourceUrl).toBe(link.externalUrl);
  expect(
    (
      await tasks.add(
        request({ kind: "reading", title: "test", sourceUrl: "file:///example" }),
      )
    ).status,
  ).toBe(400);
  tasks.createTask(repo, { kind: "custom", title: "stay" });
  await tasks.update(request({ completed: true }), ctx(a.id));
  expect((await tasks.clearCompleted(request())).status).toBe(400);
  expect(
    await (await tasks.clearCompleted(request(undefined, "?completed=1"))).json(),
  ).toEqual({ deleted: 1 });
  expect((await (await tasks.list()).json()).tasks).toHaveLength(1);
});
it("only deletes custom observation rules", async () => {
  for (const id of ["patrol", "release_watch", "news_schedule", "weekly_digest"])
    expect((await rules.remove(request(), ctx(id))).status).toBe(400);
  const rule = await (
    await rules.create(request({ condition: { kind: "scholar_publication" } }))
  ).json();
  expect((await rules.remove(request(), ctx(rule.id))).status).toBe(200);
  expect((await rules.remove(request(), ctx(rule.id))).status).toBe(404);
});
it("synchronizes Deep API selections, signals plaintext saves and reports missing credentials", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const payload = {
    version: 2,
    fast: { channel: "deepseek_api", model: "deepseek-flash" },
    deep: { channel: "openai_api", model: "gpt-synthetic", effort: "high" },
  };
  expect(await (await route(request(payload))).json()).toMatchObject({
    ready: false,
    missingKeys: ["fast", "deep"],
    reason: expect.any(String),
  });
  const status = getModelsPayload();
  for (const endpoint of [status.activeChat, status.activeReader])
    expect(endpoint).toMatchObject({ provider: "openai", model: "gpt-synthetic" });
  const result = await saveModels({
    allowPlaintextDev: true,
    providerUpdate: { id: "openai", apiKey: randomUUID() },
  });
  expect(result).toMatchObject({ plaintextDevWarning: true });
  expect(await (await route(request(payload))).json()).toMatchObject({
    ready: false,
    missingKeys: ["fast"],
  });
  expect(provider.resolveAiConfig({ role: "chat" })).toMatchObject({
    provider: "openai",
    effort: "high",
  });
});
it.each(["openai_api", "ollama"])(
  "repairs an unavailable %s fast route when applying a legacy selection",
  async (channel) => {
    vi.stubGlobal("openfolio", { keys: {} });
    const config = {
      version: 2,
      unified: false,
      fast: { channel, model: "gpt-test" },
      deep: { channel: "codex", model: "x" },
    };
    writeFileSync(join(root, "desktop.json"), JSON.stringify(config));
    await saveLegacySelection({ mode: "claude", model: "foo", effort: "high" });
    expect(routing()).toMatchObject({
      fast: { channel: "claude" },
      deep: { channel: "claude" },
    });
  },
);
it("preserves a configured fast route when only the legacy deep selection changes", async () => {
  vi.stubGlobal("openfolio", { keys: {}, persist: vi.fn() });
  await saveModels({ providerUpdate: { id: "openai", apiKey: randomUUID() } });
  expect(
    (
      await route(
        request({
          version: 2,
          fast: { channel: "openai_api", model: "gpt-test" },
          deep: { channel: "codex", model: "x" },
        }),
      )
    ).status,
  ).toBe(200);
  await saveLegacySelection({ mode: "claude", model: "foo", effort: "high" });
  expect(routing()).toMatchObject({
    fast: { channel: "openai_api", model: "gpt-test" },
    deep: { channel: "claude" },
  });
});
it("reports actual local model availability with bounded, direct probe and correct label", async () => {
  expect(await (await probe(request())).json()).toEqual({
    reachable: false,
    models: [],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options: RequestInit) => {
      expect(options.signal).toBeInstanceOf(AbortSignal);
      return Response.json({
        models: [{ name: "abc" }, { model: "def" }, { name: "abc" }],
      });
    }),
  );
  expect(await (await probe(request())).json()).toEqual({
    reachable: true,
    models: ["abc", "def"],
  });
  expect(fetch).toHaveBeenCalledWith(
    "http://127.0.0.1:11434/api/tags",
    expect.objectContaining({ redirect: "error" }),
  );
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  expect(provider.resolveAiConfig({ role: "chat", channel: "ollama" })).toMatchObject({
    provider: "ollama",
    providerLabel: "本地 Ollama",
  });
});
it("passes effort to a compatible gateway and links to settings when offline", async () => {
  const fallback = await createSteward(repo, { model: null }).turn("你好");
  expect(fallback.viewLink?.path).toBe("/settings#models");
  expect(fallback.assistantMessage.content).toContain("尚未连接大模型");
  const gateway = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json({ choices: [{ message: { role: "assistant", content: "OK" } }] }),
    );
  await createSteward(repo, {
    request: gateway,
    model: {
      provider: "openai",
      apiKey: randomUUID(),
      baseUrl: "https://model.example/v1",
      model: "test-model",
      effort: "high",
    },
  }).turn("分析这个现象");
  expect(JSON.parse(String(gateway.mock.calls[0][1]?.body)).reasoning_effort).toBe(
    "high",
  );
});
it("stores completed QA per paper and clears only the requested history", async () => {
  for (const id of ["one", "two"]) {
    paper(id);
    const response = await qa.POST(
      request({ question: id, useLlm: false, selectedPage: 1 }),
      ctx(id),
    );
    expect(response.status).toBe(200);
    expect(await (await qa.GET(request(), ctx(id))).json()).toMatchObject({
      turns: [{ question: id, selectedPage: 1, result: await response.json() }],
    });
  }
  expect(await (await qa.DELETE(request(), ctx("one"))).json()).toEqual({ deleted: 1 });
  expect((await (await qa.GET(request(), ctx("two"))).json()).turns).toHaveLength(1);
});
it("cancels upstream calls and does not commit an offline answer after abort", async () => {
  const id = paper().id;
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.spyOn(provider, "resolveAiConfig").mockReturnValue({
    apiKey: randomUUID(),
    model: "b",
    provider: "openai",
    providerLabel: "test",
    modelLabel: "b",
    baseUrl: "https://model.example",
  });
  const controller = new AbortController();
  const upstream = vi.spyOn(provider, "chatJson").mockImplementation(async (input) => {
    controller.abort();
    input.signal?.throwIfAborted();
    throw Error("missing abort");
  });
  const r = await qa.POST(
    request({ question: "question" }, "", controller.signal),
    ctx(id),
  );
  expect(upstream.mock.calls[0][0].signal?.aborted).toBe(true);
  expect(r.status).toBe(499);
  expect((await (await qa.GET(request(), ctx(id))).json()).turns).toHaveLength(0);
});
it("refuses symlinks in the PDF and parsed-document paths including aliased parents", async () => {
  const doc = paper(),
    outside = join(root, "other");
  mkdirSync(outside);
  for (const dir of ["pdfs", "parsed"]) mkdirSync(join(root, dir));
  const path = join(root, "pdfs", "example.pdf"),
    parsed = join(root, "parsed", "parsed.json");
  writeFileSync(join(outside, "test.pdf"), "%PDF-1.7");
  writeFileSync(
    join(outside, "external"),
    JSON.stringify({
      paperId: doc.id,
      parser: "builtin",
      extractedAt: new Date().toISOString(),
      sha256: "a".repeat(64),
      pageCount: 1,
      pages: [{ page: 1, text: "text" }],
    }),
  );
  symlinkSync(join(outside, "test.pdf"), path);
  symlinkSync(join(outside, "external"), parsed);
  repo.db.update(papers).set({ pdfPath: path, parsedMdPath: parsed }).run();
  expect(resolvePaperPdfPath({ pdfPath: path })).toBeNull();
  expect(readParsedDocument({ parsedMdPath: parsed })).toBeNull();
  expect((await pdf(request(), ctx(doc.id))).status).toBe(404);
  symlinkSync(outside, join(root, "pdfs", "nested"), "dir");
  expect(
    resolvePaperPdfPath({ pdfPath: join(root, "pdfs", "nested", "test.pdf") }),
  ).toBeNull();
});
