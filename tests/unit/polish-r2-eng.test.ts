import { replacementToken } from "@/shared/pdf-access";
import { performance } from "node:perf_hooks";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { paperInput, radarInput } from "@/shared";
import * as db from "@/server/db";
import {
  deletedScholars,
  revisionedNotes as notes,
  radarItems,
  scholarEdges,
  scholars,
} from "@/server/db/schema";
import {
  GET as readNotes,
  PUT as writeNotes,
  PATCH as patchNotes,
} from "@/app/api/papers/[id]/notes/route";
import { POST as replacePaperPdf } from "@/app/api/papers/[id]/download/route";
import { POST as importPaper } from "@/app/api/papers/import/route";
import { GET as readPdf } from "@/app/api/papers/[id]/pdf/route";
import { GET as readGraph } from "@/app/api/scholars/graph/route";
import { POST as triage } from "@/app/api/radar/[id]/triage/route";
import {
  downloadAndParsePaperPdf,
  getPdfsDir,
  getParsedDir,
  MAX_PDF_BYTES,
  readParsedDocument,
} from "@/server/pipeline/pdf";
import {
  getScholarGraphSnapshot,
  rebuildScholarEdges,
} from "@/server/social/graph";
import { fixturePdf } from "../fixtures/polish-r2-pdf";

let dir: string;
let repo: db.Repository;
let other: db.Repository;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "folio-r2-"));
  vi.stubEnv("FOLIO_DATA_DIR", dir);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  const path = join(dir, "test.sqlite");
  repo = db.openRepository(path);
  other = db.openRepository(path);
  vi.spyOn(db, "repository").mockReturnValue(repo);
});

afterEach(async () => {
  repo.close();
  other.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

function context(id: string) {
  return { params: Promise.resolve({ id }) };
}

function jsonRequest(method: string, data: unknown) {
  return new Request("http://localhost/api", {
    method,
    body: JSON.stringify(data),
    headers: { "Content-Type": "application/json" },
  });
}

function paper(title = "Revision fixture") {
  return repo.addPaper(
    paperInput.parse({
      title,
      uniqueKey: `title:${title.replaceAll(" ", "-")}`,
      externalUrl: "https://example.test/",
      authors: [],
      oaPdfUrl: "https://example.test/paper.pdf",
    }),
  );
}

function upload(title: string, bytes: Buffer) {
  const body = new FormData();
  body.set("title", title);
  body.set("file", new File([new Uint8Array(bytes)], "paper.pdf"));
  return importPaper(
    new Request("http://localhost/api/papers/import", { method: "POST", body }),
  );
}

// Replacements are explicit per-paper operations. Import no longer uses the
// title of an unrelated file as permission to delete the existing one.
function replaceAttachment(id: string, bytes: Buffer) {
  const body = new FormData();
  const token = replacementToken(repo.getPaper(id)!);
  if (token) body.set("replacePdf", token);
  body.set("file", new File([new Uint8Array(bytes)], "paper.pdf"));
  return replacePaperPdf(
    new Request("http://localhost/api/papers/" + id + "/download", { method: "POST", body }),
    context(id),
  );
}

function oversizedStream(prefix?: Uint8Array) {
  const chunk = new Uint8Array(1024 * 1024);
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index > 53) controller.close();
      else controller.enqueue(index++ === 0 && prefix ? prefix : chunk);
    },
  });
}

it("fences two SQLite connections, preserves historical rows, and limits raw request bytes", async () => {
  const { id } = paper();
  for (const [noteId, markdown] of [
    ["older-a", "history"],
    ["older-b", "base"],
  ]) {
    repo.db
      .insert(notes)
      .values({
        id: noteId,
        paperId: id,
        title: "Notes",
        markdown,
        updatedAt: "2020-01-01T00:00:00.000Z",
        createdAt: "2020-01-01T00:00:00.000Z",
      })
      .run();
  }
  const initial = await readNotes(new Request("http://localhost"), context(id));
  const libraryScope = initial.headers.get("X-Note-Library");
  expect(await initial.json()).toMatchObject({
    note: { id: "older-b", revision: 1 },
  });
  vi.mocked(db.repository).mockReturnValueOnce(repo).mockReturnValueOnce(other);
  const responses = await Promise.all([
    writeNotes(
      jsonRequest("PUT", { libraryScope, markdown: "Tab A", expectedRevision: 1 }),
      context(id),
    ),
    patchNotes(
      jsonRequest("PATCH", { libraryScope, markdown: "Tab B", expectedRevision: 1 }),
      context(id),
    ),
  ]);
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
  const written = await responses.find(({ ok }) => ok)!.json();
  expect(written.revision).toBe(2);
  expect(
    await responses.find(({ status }) => status === 409)!.json(),
  ).toMatchObject({
    note: written,
    error: { code: "CONFLICT" },
  });
  expect(
    repo.db.select().from(notes).where(eq(notes.id, "older-a")).get()?.markdown,
  ).toBe("history");
  const huge = await writeNotes(
    jsonRequest("PUT", { markdown: "ok", title: " ".repeat(1_260_000) }),
    context(id),
  );
  expect(huge.status).toBe(413);
  const legacy = await writeNotes(
    jsonRequest("PUT", { markdown: "legacy client" }),
    context(id),
  );
  expect(legacy.status).toBe(428);
  other.db
    .update(notes)
    .set({ markdown: "legacy direct writer" })
    .where(eq(notes.id, "older-b"))
    .run();
  const afterLegacy = await readNotes(
    new Request("http://localhost"),
    context(id),
  );
  expect(await afterLegacy.json()).toMatchObject({
    note: { revision: 3, markdown: "legacy direct writer" },
  });
});

it("reopens a legacy database and assigns revision one to existing notes in place", async () => {
  const { id } = paper();
  repo.db
    .insert(notes)
    .values({
      id: "pre-migration",
      paperId: id,
      title: "Existing note",
      markdown: "Historical Markdown",
    })
    .run();
  repo.db.$client.exec(`
    DROP TRIGGER notes_legacy_revision;
    ALTER TABLE notes DROP COLUMN revision;
  `);
  repo.close();
  repo = db.openRepository(join(dir, "test.sqlite"));
  vi.mocked(db.repository).mockReturnValue(repo);
  const response = await readNotes(
    new Request("http://localhost"),
    context(id),
  );
  expect(await response.json()).toMatchObject({
    note: { id: "pre-migration", markdown: "Historical Markdown", revision: 1 },
  });
});

it("serializes first-note creation for revision zero across connections", async () => {
  const { id } = paper();
  const initial = await readNotes(new Request("http://localhost"), context(id));
  const libraryScope = initial.headers.get("X-Note-Library");
  vi.mocked(db.repository).mockReturnValueOnce(other);
  const request = () =>
    jsonRequest("PUT", { libraryScope, markdown: "first", expectedRevision: 0 });
  const [a, b] = await Promise.all([
    writeNotes(request(), context(id)),
    writeNotes(request(), context(id)),
  ]);
  expect([a.status, b.status].sort()).toEqual([200, 409]);
  expect(
    repo.db.select().from(notes).where(eq(notes.paperId, id)).all(),
  ).toHaveLength(1);
});

it("rejects oversized multipart and OA streams without trusting the declared length", async () => {
  const boundary = "test-boundary";
  const prefix = new TextEncoder().encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="huge.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\n`,
  );
  const request = new Request("http://localhost/api/papers/import", {
    method: "POST",
    body: oversizedStream(prefix),
    headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
    duplex: "half",
  } as RequestInit);
  expect((await importPaper(request)).status).toBe(413);
  const target = paper();
  const fetchImpl = vi.fn(
    async () =>
      new Response(oversizedStream(), {
        headers: { "Content-Length": String(MAX_PDF_BYTES - 5) },
      }),
  );
  await expect(
    downloadAndParsePaperPdf(repo, target.id, { fetchImpl }),
  ).rejects.toThrow("50 MiB");
  expect(repo.getPaper(target.id)?.pdfPath).toBeNull();
  expect(await readdir(getPdfsDir())).toEqual([]);
});

it("atomically replaces an attachment with an image-only scan and serves descriptor-backed ranges", async () => {
  const pdf = fixturePdf("Original attachment");
  const first = await upload("Stable attachment", pdf);
  expect(first.status).toBe(201);
  const { paper: original } = await first.json();
  expect(original.metadata).toMatchObject({
    pdfVersion: 1,
    pdfTextStatus: "extracted",
  });
  const path = `http://localhost/api/papers/${original.id}/pdf`;
  const request = (range?: string) =>
    readPdf(
      new Request(path, {
        headers: range ? { Range: range } : undefined,
      }),
      context(original.id),
    );

  const bytes = await request("bytes=2-11");
  expect(bytes.status).toBe(206);
  expect(bytes.headers.get("accept-ranges")).toBe("bytes");
  expect(bytes.headers.get("content-range")).toBe(`bytes 2-11/${pdf.length}`);
  expect(Buffer.from(await bytes.arrayBuffer())).toEqual(pdf.subarray(2, 12));
  const suffix = await request("bytes=-5");
  expect(Buffer.from(await suffix.arrayBuffer())).toEqual(pdf.subarray(-5));
  for (const invalid of [
    `bytes=${pdf.length}-`,
    "bytes=3-1",
    "bytes=0-1,4-5",
  ]) {
    const result = await request(invalid);
    expect(result.status).toBe(416);
    expect(result.headers.get("content-range")).toBe(`bytes */${pdf.length}`);
  }

  const broken = Buffer.from("%PDF-1.4\nBroken xref and no page tree");
  expect((await upload("Stable attachment", broken)).status).toBe(400);
  expect((await upload("No orphan paper", broken)).status).toBe(400);
  expect(repo.listPapers()).toHaveLength(1);
  expect(repo.getPaper(original.id)?.pdfPath).toBe(original.pdfPath);
  expect(await readdir(getPdfsDir())).toHaveLength(1);

  const oldOpen = await request();
  const slab = fixturePdf();
  const replacement = await replaceAttachment(original.id, slab);
  expect(replacement.status).toBe(200);
  const { paper: scan } = await replacement.json();
  expect(scan.id).toBe(original.id);
  expect(scan.pdfPath).not.toBe(original.pdfPath);
  expect(scan.metadata).toMatchObject({
    pdfVersion: 2,
    pdfTextStatus: "no_text",
  });
  expect(readParsedDocument(scan)?.pages).toEqual([{ page: 1, text: "" }]);
  expect(Buffer.from(await oldOpen.arrayBuffer())).toEqual(pdf);
  expect(Buffer.from(await (await request()).arrayBuffer())).toEqual(slab);
  await vi.waitFor(async () =>
    expect(await readdir(getPdfsDir())).toHaveLength(1),
  );
  const stale = await readPdf(
    new Request(`${path}?v=${original.metadata.pdfSha256}`, {
      headers: { Range: "bytes=20-" },
    }),
    context(original.id),
  );
  expect(stale.status).toBe(404);
  await rm(scan.pdfPath);
  const missing = await request();
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
});

it("does not publish or leak the losing file during concurrent PDF replacements", async () => {
  const original = await upload("Concurrent PDF", fixturePdf("Base"));
  const { paper: saved } = await original.json();
  const results = await Promise.all([
    replaceAttachment(saved.id, fixturePdf("Replacement A")),
    replaceAttachment(saved.id, fixturePdf("Replacement B")),
  ]);
  expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
  const updated = repo.getPaper(saved.id)!;
  expect(updated.metadata.pdfVersion).toBe(2);
  expect(readParsedDocument(updated)?.pages[0]?.text).toMatch(
    /Replacement [AB]/,
  );
  await vi.waitFor(async () =>
    expect(await readdir(getPdfsDir())).toHaveLength(1),
  );
});

it("defers the full Radar scan until after bookmark and shares one cold graph snapshot", async () => {
  const author = {
    name: "Newly Bookmarked Author",
    openAlexId: "A990101",
    position: "first" as const,
  };
  const removed = {
    name: "Removed Author",
    openAlexId: "A990102",
    isCorresponding: true,
  };
  const existing = {
    name: "Remote Name",
    openAlexId: "A990103",
    isCorresponding: true,
  };
  repo.db
    .insert(deletedScholars)
    .values({ openAlexId: removed.openAlexId })
    .run();
  repo.db
    .insert(scholars)
    .values({
      openAlexId: existing.openAlexId,
      displayName: "Preserved Manual Name",
      group: "other",
      source: "manual",
    })
    .run();
  const item = repo.addRadar(
    radarInput.parse({
      title: "Bookmark fixture",
      uniqueKey: "title:bookmark-fixture",
      externalUrl: "https://example.test/bookmark",
      authors: [author.name, removed.name, existing.name],
      authorProfiles: [author, removed, existing],
    }),
  );
  repo.db.run(`WITH RECURSIVE ids(n) AS (
    VALUES(1) UNION ALL SELECT n + 1 FROM ids WHERE n < 12918
  ) INSERT INTO radar_items (id, title, unique_key, external_url, fetched_at)
    SELECT 'scale-' || n, 'Other Radar item ' || n, 'scale-' || n,
      'https://example.test/', '2026-01-01' FROM ids`);
  const select = vi.spyOn(repo.db, "select");
  const scanCount = () =>
    select.mock.calls.filter(
      ([fields]) => fields?.authorProfiles === radarItems.authorProfiles,
    ).length;

  const saved = await triage(
    jsonRequest("POST", { action: "save" }),
    context(item.id),
  );
  expect(saved.status).toBe(200);
  expect(scanCount()).toBe(0);
  expect((await saved.json()).addedScholars).toMatchObject([
    { openAlexId: author.openAlexId },
  ]);
  const a = getScholarGraphSnapshot(repo);
  const b = getScholarGraphSnapshot(repo);
  expect(a).toBe(b);
  const initial = await a;
  expect(scanCount()).toBe(1);
  expect(initial.graph.nodes).toContainEqual(
    expect.objectContaining({
      openAlexId: existing.openAlexId,
      displayName: "Preserved Manual Name",
    }),
  );
  expect(
    initial.graph.nodes.some((node) => node.openAlexId === removed.openAlexId),
  ).toBe(false);
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    const response = await readGraph();
    expect(await response.text()).toBe(initial.json);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  expect(times[10]).toBeLessThan(15);
  expect(scanCount()).toBe(1);

  other.db
    .update(scholars)
    .set({ displayName: "Updated on another connection" })
    .where(eq(scholars.openAlexId, author.openAlexId))
    .run();
  const next = await getScholarGraphSnapshot(repo);
  expect(next.version).toBeGreaterThan(initial.version);
  expect(next.json).toContain("Updated on another connection");
  expect(scanCount()).toBe(2);
});

it("discards a remote rebuild from an older graph generation after a concurrent deletion", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const left = repo.db
    .insert(scholars)
    .values({
      openAlexId: "A4101",
      displayName: "Left Coauthor",
      group: "other",
    })
    .returning()
    .get();
  const right = repo.db
    .insert(scholars)
    .values({
      openAlexId: "A4102",
      displayName: "Right Coauthor",
      group: "other",
    })
    .returning()
    .get();
  repo.addRadar(
    radarInput.parse({
      title: "Old edge",
      authors: [left.displayName, right.displayName],
      uniqueKey: "title:old-edge",
      externalUrl: "https://example.test/",
    }),
  );
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      started.resolve();
      await release.promise;
      return Response.json({ results: [], message: { items: [] } });
    }),
  );
  const old = rebuildScholarEdges(repo, { includeRemote: true });
  expect(rebuildScholarEdges(repo, { includeRemote: true })).toBe(old);
  await started.promise;
  other.db.delete(scholars).where(eq(scholars.id, right.id)).run();
  const next = await getScholarGraphSnapshot(repo);
  expect(next.graph.edges).toEqual([]);
  release.resolve();
  expect(await old).toBe(0);
  expect(await getScholarGraphSnapshot(repo)).toBe(next);
  expect(repo.db.select().from(scholarEdges).all()).toEqual([]);
});

it("rejects unconfirmed or stale writes even after identical bytes return, and keeps the winner across restart", async () => {
  const { id } = paper();
  const a = fixturePdf("First version");
  const b = fixturePdf("Second version");
  const write = (bytes: Buffer, token?: string, source?: string) => {
    const body = new FormData();
    body.set("file", new File([new Uint8Array(bytes)], "local.pdf"));
    if (token) body.set("replacePdf", token);
    if (source) body.set("source", source);
    return replacePaperPdf(new Request("http://localhost/download", { method: "POST", body }), context(id));
  };
  const initial = await Promise.all([write(a), write(a)]);
  expect(initial.map((response) => response.status)).toEqual([200, 200]);
  const first = repo.getPaper(id)!;
  expect(first.metadata.pdfVersion).toBe(1);
  const token = replacementToken;
  expect((await write(b)).status).toBe(409);
  expect((await write(b, token(first), "triage")).status).toBe(409);
  expect((await write(b, "true")).status).toBe(409);
  expect((await write(b, token(first))).status).toBe(200);
  expect((await write(a, token(repo.getPaper(id)!))).status).toBe(200);
  expect((await write(b, token(first))).status).toBe(409);
  const last = repo.getPaper(id)!;
  expect(last.metadata.pdfVersion).toBe(3);
  expect(last.metadata.pdfSha256).toBe(first.metadata.pdfSha256);
  await vi.waitFor(async () => expect(await readdir(getPdfsDir())).toHaveLength(1));
  expect(await readdir(getParsedDir())).toHaveLength(1);
  other.close();
  repo.close();
  repo = db.openRepository(join(dir, "test.sqlite"));
  other = db.openRepository(join(dir, "test.sqlite"));
  vi.mocked(db.repository).mockReturnValue(repo);
  expect((await write(b)).status).toBe(409);
  expect(repo.getPaper(id)).toEqual(last);
  expect(readParsedDocument(last)?.pages[0]?.text).toContain("First version");
  expect(Buffer.from(await (await readPdf(new Request("http://localhost/pdf"), context(id))).arrayBuffer())).toEqual(a);
});

it("a delayed download cannot overwrite a concurrent upload or its subsequent replacement", async () => {
  const { id } = paper();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const late = downloadAndParsePaperPdf(other, id, {
    fetchImpl: async () => { started.resolve(); return response.promise; },
  });
  await started.promise;
  const first = await replaceAttachment(id, fixturePdf("First version"));
  expect(first.status).toBe(200);
  const second = await replaceAttachment(id, fixturePdf("Latest version"));
  expect(second.status).toBe(200);
  const latest = repo.getPaper(id)!;
  response.resolve(new Response(new Uint8Array(fixturePdf("Late download"))));
  await expect(late).rejects.toThrow();
  expect(other.getPaper(id)).toEqual(latest);
  expect(readParsedDocument(latest)?.pages[0]?.text).toContain("Latest version");
  await vi.waitFor(async () => expect(await readdir(getPdfsDir())).toHaveLength(1));
});
