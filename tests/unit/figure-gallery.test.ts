import Database from "better-sqlite3";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import * as ai from "@/server/ai/provider";
import * as outbound from "@/server/outbound";
import { highlights, papers } from "@/server/db/schema";
import { prepareClip, storeClip } from "@/server/clips/storage";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { annotationToken } from "@/shared/pdf-access";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { gallery } from "@/server/gallery";
import { librarySession } from "@/server/library-session";
import { GET } from "@/app/api/gallery/clips/route";
import { PATCH } from "@/app/api/gallery/clips/[id]/route";
import { POST as caption } from "@/app/api/gallery/clips/[id]/caption/route";
import { POST as batch } from "@/app/api/gallery/clips/caption-batch/route";
import { GET as getImage } from "@/app/api/papers/[id]/highlights/[highlightId]/image/route";
import { POST as createArea } from "@/app/api/papers/[id]/highlights/area/route";
import type { FigureGalleryResponseV1 } from "@/shared/figure-gallery-v1";

const origin = "http://127.0.0.1:13210";
const headers = { "X-Library-Session": librarySession, "Content-Type": "application/json" };
const png = readFileSync("extensions/folio-connector/icons/folio-32.png");
let repo: db.Repository, root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "gallery-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("offline"); }));
  repo = db.openRepository(join(root, "app.db"), { bare: true });
  vi.spyOn(db, "repository").mockReturnValue(repo);
  repo.db.insert(papers).values(["one", "two"].map((id) => ({
    id, uniqueKey: "title:" + id, externalUrl: "https://example.org/" + id,
    title: id === "one" ? "Seasonal cycles" : "Marine sediments",
    publishedAt: "2025-01-10", metadata: { venueAbbr: "Studies" },
  }))).run();
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

function add(id: string, annotation = "季节分布曲线", paperId = "one") {
  repo.db.insert(highlights).values({
    id, paperId, annotation, page: 3, rects: [], text: "", kind: "area",
    color: "blue", imagePath: storeClip(paperId, png),
  }).run();
}
const list = async (query = ""): Promise<FigureGalleryResponseV1> => {
  const response = await GET(new Request(origin + "/api/gallery/clips?" + query, { headers }));
  expect(response.status).toBe(200);
  return response.json();
};

it("finds legacy crops by partial Chinese annotation, title, venue and year with no library writes or network", async () => {
  add("first");
  add("second", "盐度分组表", "two");
  repo.db.insert(highlights).values({
    paperId: "one", page: 3, rects: [], text: "分布", color: "blue",
  }).run();
  const revision = () => repo.client.prepare("SELECT total_changes()").pluck().get();
  const before = revision();
  const all = await list("limit=1");
  expect(all.items).toHaveLength(1);
  expect(all.counts).toEqual({
    all: 2, other: 2, uncaptioned: 2, chart: 0, table: 0, formula: 0, architecture: 0,
  });
  const result = await list("q=分布+Seaso+Studies+2025");
  expect(result).toMatchObject({
    query: "分布 Seaso Studies 2025", total: 1, clipType: "all", elapsedMs: expect.any(Number),
    items: [{ id: "first", paperId: "one", paperTitle: "Seasonal cycles", page: 3,
      mimeType: "image/png", captionZh: "", clipType: "other", tags: [], year: 2025,
      venue: "Studies", noteExcerpt: "季节分布曲线", captionStatus: "pending" }],
  });
  expect(JSON.stringify(result)).not.toContain("clips/one");
  expect(JSON.stringify(result)).not.toContain(librarySession);
  expect((await list("q=分布&paperId=two")).items).toEqual([]);
  expect((await list("q=%22%2A%3A%28")).total).toBe(0);
  expect(revision()).toBe(before);
  expect(fetch).not.toHaveBeenCalled();
  repo.db.update(highlights).set({ annotation: "风力对比" }).where(eq(highlights.id, "first")).run();
  expect((await list("q=分布")).total).toBe(0);
  expect((await list("q=风力")).total).toBe(1);
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const write = (data?: unknown, method = "POST") => new Request(origin + "/api/gallery/clips", {
  method, headers, body: JSON.stringify(data),
});
async function json(response: Promise<Response>, status = 200) {
  const value = await response;
  expect(value.status).toBe(status);
  return value.json();
}

it("reuses postings and pre-limit counts across unrelated local and external writes", () => {
  add("a");
  add("b");
  const search = (type: "all" | "other", limit: number) =>
    gallery(repo, { q: "分布", type, limit });
  const first = search("all", 1);
  expect(first.total).toBe(2);
  first.counts.all = 42;
  const writer = new Database(join(root, "app.db"));
  try {
    const prepare = vi.spyOn(repo.client, "prepare");
    repo.client.exec("UPDATE desk_state SET revision=revision+1");
    writer.exec("UPDATE desk_state SET revision=revision+1; UPDATE papers SET title='unrelated' WHERE id='two'");
    expect(search("other", 2)).toMatchObject({ total: 2, counts: { all: 2 } });
    const queries = prepare.mock.calls.map(([query]) => query);
    const scans = queries.filter((query) => /FROM highlights/i.test(query) && !/json_each/i.test(query));
    expect(scans).toHaveLength(0);
    repo.client.exec("BEGIN; DELETE FROM highlights WHERE id='b'");
    expect(search("all", 2).total).toBe(1);
    repo.client.exec("ROLLBACK");
    writer.exec("UPDATE highlights SET annotation='unrelated' WHERE id='a'");
    expect(search("all", 2).items.map((item) => item.id)).toEqual(["b"]);
  } finally {
    writer.close();
  }
});

it("locks edits, refreshes the index, keeps category counts before filtering and deletes metadata with either owner", async () => {
  add("a");
  add("b");
  expect((await list("q=地层")).total).toBe(0);
  const edit = { captionZh: "地层沉积剖面", tags: ["地质", "采样"], clipType: "chart" };
  expect(await json(PATCH(write(edit, "PATCH"), ctx("a"))))
    .toMatchObject({ clip: { ...edit, captionStatus: "manual" } });
  expect((await list("q=地层+采样")).items).toMatchObject([{ id: "a" }]);
  expect(await list("type=chart")).toMatchObject({
    items: [{ id: "a" }], counts: { all: 2, chart: 1, other: 1, uncaptioned: 1 }, total: 1,
  });
  expect(await json(caption(write(), ctx("a")))).toMatchObject({
    skippedManual: true, clip: { ...edit, captionStatus: "manual" },
  });
  expect(await json(batch(write()))).toMatchObject({
    processed: 1, updated: 1, skippedManual: 1, offlineFallback: true,
  });
  expect((await list("q=地层")).items[0]).toMatchObject(edit);
  const count = () => repo.client.prepare("SELECT count(*) FROM figure_clip_meta").pluck().get();
  expect(count()).toBe(2);
  repo.db.delete(highlights).where(eq(highlights.id, "a")).run();
  expect(count()).toBe(1);
  expect((await list("q=地层")).total).toBe(0);
  repo.db.delete(papers).where(eq(papers.id, "one")).run();
  expect(count()).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
});

it("uses a readable offline caption, batches eight by default and caps generation at twelve", async () => {
  add("formula", "守恒方程与参数");
  expect(await json(caption(write(), ctx("formula")))).toMatchObject({
    offlineFallback: true, clip: {
      clipType: "formula", captionStatus: "ready", captionZh: expect.stringContaining("守恒方程"),
    },
  });
  for (let i = 0; i < 21; i++) add("image-" + i);
  expect(await json(batch(write()))).toEqual({
    processed: 8, updated: 8, skippedManual: 0, offlineFallback: true,
  });
  expect(await json(batch(write({ limit: 12 })))).toMatchObject({ processed: 12, updated: 12 });
  expect((await list()).counts).toMatchObject({ uncaptioned: 1, all: 22, chart: 20, formula: 1 });
  expect(fetch).not.toHaveBeenCalled();
});

it("requires a same-origin current library for every operation before decoding its input", async () => {
  for (const invalid of [
    {}, { "X-Library-Session": "stale" }, { ...headers, origin: "https://example.org" },
    { ...headers, "sec-fetch-site": "cross-site" }, { ...headers, host: "example.org" },
  ]) {
    const request = new Request(origin + "/api/gallery/clips", { headers: invalid as HeadersInit });
    await json(GET(request), 403);
    await json(PATCH(request, ctx("a")), 403);
    await json(caption(request, ctx("a")), 403);
    await json(batch(request), 403);
  }
  expect(db.repository).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects invalid filters, excessive or empty edits, unsupported bodies, and out-of-budget batches", async () => {
  add("one");
  for (const query of ["type=invalid", "q=" + "x".repeat(257), "paperId=../", "limit=0", "limit=1.5"])
    await json(GET(new Request(origin + "/api/gallery/clips?" + query, { headers })), 400);
  for (const data of [
    {}, { captionStatus: "ready" }, { captionZh: "x".repeat(513) }, { clipType: "line" },
    { tags: ["a", "b", "c", "d", "e", "f"] }, { tags: [" "] },
  ]) await json(PATCH(write(data, "PATCH"), ctx("one")), 400);
  await json(caption(write({ force: "yes" }), ctx("one")), 400);
  await json(PATCH(write({ captionZh: "a" }, "PATCH"), ctx("missing")), 404);
  await json(caption(write(), ctx("missing")), 404);
  for (const limit of [13, 0, 1.1]) await json(batch(write({ limit })), 400);
  expect((await list()).items[0].captionStatus).toBe("pending");
  expect(fetch).not.toHaveBeenCalled();
});

async function upload(status = 201, session: string | null = librarySession) {
  const { paper } = await storeAndParsePaperPdf(repo, "one", buildFixturePdf(["A", "B", "C"]));
  const data = new FormData();
  data.set("attachment", annotationToken(paper)!);
  data.set("image", new Blob([new Uint8Array(png)]), "clip.png");
  data.set("page", "3");
  data.set("rects", JSON.stringify([{ x: 0.1, y: 0.2, width: 0.4, height: 0.3 }]));
  const response = await createArea(new Request(origin + "/api/papers/one/highlights/area", {
    method: "POST", headers: session ? { "X-Library-Session": session } : {}, body: data,
  }), ctx("one"));
  expect(response.status).toBe(status);
  return response.json();
}

const image = (url: string, id: string, headers?: HeadersInit) => getImage(
  new Request(origin + url, { headers }),
  { params: Promise.resolve({ id: "one", highlightId: id }) },
);

it("compresses valid PNGs when smaller and binds image URLs to both the clip and the session", async () => {
  const { id, imagePath } = await upload();
  const [clip] = (await list()).items;
  const bytes = readFileSync(join(root, imagePath));
  expect(clip).toMatchObject({
    id, width: 32, height: 32, byteSize: bytes.length, captionStatus: "pending",
  });
  if (await import("@napi-rs/canvas").catch(() => undefined)) {
    expect(clip.mimeType).toBe("image/webp");
    expect(bytes.length).toBeLessThan(png.length);
    expect(bytes.toString("latin1", 8, 12)).toBe("WEBP");
  } else {
    expect(clip.mimeType).toBe("image/png");
    expect(bytes).toEqual(png);
  }
  const signed = await image(clip.imageUrl, id);
  expect(signed.status).toBe(200);
  expect(signed.headers.get("content-type")).toBe(clip.mimeType);
  expect(Buffer.from(await signed.arrayBuffer())).toEqual(bytes);
  expect((await image(clip.imageUrl, id, { origin: "https://example.org" })).status).toBe(403);
  expect((await image(clip.imageUrl, id, { "X-Library-Session": "other" })).status).toBe(403);
  expect((await image(clip.imageUrl + "x", id)).status).toBe(403);
  expect((await image(clip.imageUrl, "another")).status).toBe(403);
  const bare = clip.imageUrl.split("?")[0];
  expect((await image(bare, id)).status).toBe(403);
  const embedded = await image(bare, id, { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" });
  expect(embedded.status).toBe(200);
  await embedded.arrayBuffer();
  const oversized = Buffer.from(png);
  oversized.writeUInt32BE(500_000, 16);
  expect((await prepareClip(oversized)).bytes).toEqual(oversized);
  const incomplete = png.subarray(0, 12);
  expect((await prepareClip(incomplete)).bytes).toEqual(incomplete);
  expect(fetch).not.toHaveBeenCalled();
});

function vision() {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.spyOn(ai, "resolveAiConfig").mockReturnValue({
    provider: "openai", providerLabel: "Local", model: "fast", modelLabel: "Fast",
    apiKey: "test-credential", baseUrl: "https://example.org",
  });
  return vi.spyOn(outbound, "outboundFetch").mockRejectedValue(Error(root));
}
const generated = { captionZh: "不同季节的潮差变化。", clipType: "chart", tags: ["潮差"] };
const completion = (data: unknown) => Response.json({
  choices: [{ message: { content: JSON.stringify(data) }, finish_reason: "stop" }],
});

it("keeps pre-session native uploads local until a bound client requests a caption", async () => {
  const post = vision();
  const { id } = await upload(201, null);
  await new Promise<void>((done) => setImmediate(done));
  expect((await list()).items[0]).toMatchObject({ id, captionStatus: "pending" });
  expect(ai.resolveAiConfig).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it("returns from reader save before vision sends a bounded image, then indexes the asynchronous caption", async () => {
  const post = vision();
  const response = Promise.withResolvers<Response>();
  post.mockReturnValueOnce(response.promise);
  await upload();
  expect((await list("q=潮差")).items).toHaveLength(0);
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  const body = String(post.mock.calls[0][1]?.body);
  expect(body).not.toContain(root);
  expect(body).not.toContain(librarySession);
  expect(body).not.toContain("clips/one/");
  const payload = JSON.parse(body);
  expect(payload).toMatchObject({ model: "fast", max_tokens: 384 });
  expect(payload.messages[1].content[1].image_url.url).toMatch(/^data:image\/(webp|png);base64,/);
  response.resolve(completion(generated));
  await vi.waitFor(async () => {
    expect((await list("q=潮差")).items[0]).toMatchObject({ ...generated, captionStatus: "ready" });
  });
});

it("allows explicit regeneration, protects manual edits made while the model is running and preserves good data on failure", async () => {
  add("chart");
  const post = vision();
  const pending = Promise.withResolvers<Response>();
  post.mockReturnValueOnce(pending.promise);
  const request = caption(write(), ctx("chart"));
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  const manual = { captionZh: "待核对的图注" };
  await json(PATCH(write(manual, "PATCH"), ctx("chart")));
  pending.resolve(completion(generated));
  expect(await json(request)).toMatchObject({
    skippedManual: true, clip: { ...manual, captionStatus: "manual" },
  });
  expect(await json(caption(write({ force: true }), ctx("chart"))))
    .toMatchObject({ offlineFallback: true, clip: { ...manual, captionStatus: "manual" } });
  post.mockResolvedValueOnce(completion(generated));
  expect(await json(caption(write({ force: true }), ctx("chart"))))
    .toMatchObject({ offlineFallback: false, clip: { ...generated, captionStatus: "ready" } });
  post.mockResolvedValueOnce(completion({ captionZh: "invalid" }));
  expect(await json(caption(write(), ctx("chart"))))
    .toMatchObject({ offlineFallback: true, clip: { ...generated, captionStatus: "ready" } });
});

it("does not recreate a removed clip when a model reply arrives late", async () => {
  add("late");
  const post = vision();
  const pending = Promise.withResolvers<Response>();
  post.mockReturnValueOnce(pending.promise);
  const request = caption(write(), ctx("late"));
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  repo.db.delete(highlights).where(eq(highlights.id, "late")).run();
  pending.resolve(completion(generated));
  await json(request, 404);
  expect((await list()).total).toBe(0);
});

it("keeps all matching counts before type and limit, including large libraries and changes from another connection", async () => {
  const imagePath = storeClip("one", png);
  const insert = repo.client.prepare(`
    INSERT INTO highlights(id,paper_id,page,rects_json,text,color,kind,image_path,created_at,updated_at)
    VALUES(?, 'one', 1, '[]', '勘测', 'blue', 'area', ?, '2025-01-10', '2025-01-10')`);
  repo.client.transaction(() => {
    for (let i = 0; i < 260; i++) insert.run("crop-" + i, imagePath);
  })();
  add("another", "勘测", "two");
  for (const id of ["crop-1", "crop-2"]) {
    await json(PATCH(write({ clipType: "table", captionZh: "高程清单" }, "PATCH"), ctx(id)));
  }
  expect((await list()).items).toHaveLength(261);
  const group = await list("q=勘测&paperId=one&type=table&limit=1");
  expect(group).toMatchObject({
    total: 2, counts: { all: 260, table: 2, other: 258, uncaptioned: 258 }, clipType: "table",
  });
  expect(group.items).toHaveLength(1);
  expect((await list("q=勘测&limit=15000")).items).toHaveLength(261);
  const writer = new Database(join(root, "app.db"));
  try {
    writer.prepare("UPDATE papers SET title=? WHERE id='one'").run("Bathymetric records");
  } finally {
    writer.close();
  }
  expect((await list("q=Bathymetric&limit=1")).total).toBe(260);
  expect((await list("q=Seasonal")).total).toBe(0);
});

it("leaves no file, highlight or caption job behind when the metadata insert fails", async () => {
  const post = vision();
  repo.client.exec(`
    CREATE TRIGGER reject_metadata BEFORE INSERT ON figure_clip_meta BEGIN
      SELECT RAISE(ABORT, 'rejected');
    END`);
  await upload(409);
  expect(readdirSync(join(root, "clips/one"))).toEqual([]);
  expect((await list()).total).toBe(0);
  expect(post).not.toHaveBeenCalled();
});

it("rejects a stale model answer on annotation changes and redacts local paths", async () => {
  add("edited");
  const post = vision();
  const pending = Promise.withResolvers<Response>();
  post.mockReturnValueOnce(pending.promise);
  const request = caption(write(), ctx("edited"));
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  repo.db.update(highlights).set({ annotation: "修改后的批注 " + root })
    .where(eq(highlights.id, "edited")).run();
  pending.resolve(completion(generated));
  const result = await json(request);
  expect(result.clip).toMatchObject({ captionStatus: "pending", captionZh: "" });
  expect(result.clip.noteExcerpt).toContain("修改后的批注");
  expect(JSON.stringify(result)).not.toContain(root);
  expect(JSON.stringify(await list())).not.toContain(root);
});
