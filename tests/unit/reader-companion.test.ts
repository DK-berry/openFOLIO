import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import * as db from "@/server/db";
import { highlights, notes, paperMatrixRows, papers } from "@/server/db/schema";
import * as ai from "@/server/ai/provider";
import * as outbound from "@/server/outbound";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { scheduleReaderEcho } from "@/server/reader-companion/echo";
import * as views from "@/server/synthesis/source-view";
import { librarySession } from "@/server/library-session";
import { POST as glance } from "@/app/api/reader/glance/route";
import { GET as echo } from "@/app/api/reader/echo/route";
import { POST as explain } from "@/app/api/reader/quick-explain/route";
import { POST as compare } from "@/app/api/reader/compare-brief/route";
import type { ReaderEchoItemV1 } from "@/shared/reader-companion-v1";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { observedOptions } from "../fixtures/observed-pdf";

let repo: db.Repository, root: string;
const request = (body?: unknown, search = "", session: string = librarySession) =>
  new Request("http://127.0.0.1/api/reader" + search, {
    method: body === undefined ? "GET" : "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", "X-Library-Session": session },
  });
const read = async (pending: Promise<Response>, status = 200) => {
  const response = await pending;
  expect(response.status).toBe(status);
  return response.json();
};
function paper(id: string, extra: Partial<typeof papers.$inferInsert> = {}) {
  repo.db.insert(papers).values({
    id, title: id, uniqueKey: "title:" + id, externalUrl: "https://example.org/" + id,
    ...extra,
  }).run();
}
function attach(id: string, texts: string[]) {
  const pdfPath = join(root, "pdfs", id + ".pdf");
  const parsedMdPath = join(root, "parsed", id + ".json");
  const bytes = Buffer.from("%PDF-1.7\n");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(pdfPath, bytes);
  writeFileSync(parsedMdPath, JSON.stringify({
    paperId: id, sha256, pageCount: texts.length, parser: "builtin",
    extractedAt: new Date().toISOString(),
    pages: texts.map((text, index) => ({ page: index + 1, text })),
  }));
  repo.db.update(papers).set({
    pdfStatus: "ready", pdfPath, parsedMdPath,
    metadata: { pdfSha256: sha256, pageCount: texts.length, venueAbbr: "Annual Review" },
  }).where(eq(papers.id, id)).run();
  return pdfPath;
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "companion-")));
  for (const dir of ["pdfs", "parsed"]) mkdirSync(join(root, dir));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("offline"); }));
  repo = db.openRepository(join(root, "app.db"));
  vi.spyOn(db, "repository").mockReturnValue(repo);
  paper("source");
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("matches IDs, DOI links, title fragments and numbered references without revealing attachment paths", async () => {
  paper("target", {
    title: "Seasonal cycles in estuaries", doi: "10.1234/cycles",
    publishedAt: "2021-03-02", authors: ["Example Group"], readStatus: "reading",
    importance: 3, briefMd: "## 一句话结论\n潮汐周期随季节变化。\n\n## 方法与建模\n逐月取样。",
  });
  attach("source", ["See [7].", "References\n[7] Example Group. Seasonal cycles in estuaries. 2021.\n[8] Other work."]);
  const path = attach("target", ["Example"]);
  for (const input of [
    { targetPaperId: "target" }, { doi: "https://doi.org/10.1234/CYCLES" },
    { citationText: "seasonal cycles" }, { citationText: "[7]" },
  ]) {
    const result = await read(glance(request({ sourcePaperId: "source", ...input })));
    expect(result).toEqual({
      found: true, inLibrary: true,
      paper: {
        id: "target", title: "Seasonal cycles in estuaries", authors: ["Example Group"],
        year: 2021, venue: "Annual Review", tldrZh: "潮汐周期随季节变化。",
        starRating: 3, hasLocalPdf: true, readStatus: "reading",
      },
    });
  }
  rmSync(path);
  const changed = await read(glance(request({ sourcePaperId: "source", targetPaperId: "target" })));
  expect(changed.paper.hasLocalPdf).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it("returns a local hint for ambiguous or external citations and rejects invalid or stale requests", async () => {
  paper("a", { title: "Changes in water use" });
  paper("b", { title: "Changes in water use by region" });
  for (const citationText of ["water use", "10.5555/missing", "[1]"]) {
    const response = await read(glance(request({ sourcePaperId: "source", citationText })));
    expect(response).toEqual({
      found: false, inLibrary: false,
      externalHint: { citationText, searchQuery: citationText },
    });
  }
  await read(glance(request({ sourcePaperId: "source" })), 400);
  await read(glance(request({ sourcePaperId: "missing", targetPaperId: "a" })), 404);
  await read(glance(request({}, "", "stale")), 403);
  expect(fetch).not.toHaveBeenCalled();
});

it("resolves unambiguous author-year citations and indexes the library's saved one-liner", async () => {
  paper("a", { authors: ["Sample Group"], publishedAt: "2022-01-01", metadata: { aiTldr: "风化剖面呈层状。" } });
  const article = () => read(glance(request({ sourcePaperId: "source", citationText: "(Group et al., 2022)" })));
  expect((await article()).paper).toMatchObject({ id: "a", tldrZh: "风化剖面呈层状。" });
  expect(await echoes("风化剖面")).toHaveLength(1);
  paper("b", { authors: ["Sample Group"], publishedAt: "2022-02-02" });
  expect((await article()).found).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

// The 10 ms indexing slice may finish partway through even a small fixture.
// Only the warm-up test below intentionally inspects partial responses.
const echoes = (query = "", page = 1): Promise<ReaderEchoItemV1[]> => vi.waitUntil(async () => {
  const result = await read(echo(request(undefined,
    `?paperId=source&page=${page}&query=${encodeURIComponent(query)}`)));
  expect(result).toMatchObject({ paperId: "source", page, elapsedMs: expect.any(Number) });
  return result.warming ? false : result.items;
}, { timeout: 10_000 });

it("discards a page lookup racing a note edit and retries only on the same PDF revision", async () => {
  attach("source", ["Hydrozoan"]);
  paper("peer", { title: "Hydrozoan" });
  const lookup = () => echo(request(undefined, "?paperId=source&page=1"));
  const original = views.sourceView;
  const project = vi.spyOn(views, "sourceView");
  project.mockImplementationOnce(async (...args) => {
    const view = await original(...args);
    repo.db.insert(notes).values({ id: "edit", paperId: "source", title: "Note", markdown: "New memo" }).run();
    return view;
  });
  expect(await read(lookup())).toMatchObject({ items: [], warming: true });
  expect(await echoes()).toMatchObject([{ paperId: "peer" }]);
  project.mockImplementationOnce(async (...args) => {
    const view = await original(...args);
    repo.db.update(papers).set({ metadata: { pdfVersion: 2 } }).where(eq(papers.id, "source")).run();
    return view;
  });
  await read(lookup(), 409);
});

it("marks partial results until later batches have indexed the last paper", async () => {
  for (let i = 0; i < 50; i++) paper("filler-" + i);
  paper("last", { title: "Hydrozoan" });
  const search = () => read(echo(request(undefined, "?paperId=source&page=1&query=Hydrozoan")));
  expect(await search()).toMatchObject({ warming: true, items: [] });
  await vi.waitFor(async () => {
    const result = await search();
    expect(result.warming).not.toBe(true);
    expect(result.items).toMatchObject([{ paperId: "last" }]);
  });
});

it("retrieves local date-independent page matches from all four sources, excluding this paper", async () => {
  attach("source", ["Oxygen isotope ratios 与沉积物年代", "Carnelian tessera"]);
  paper("noted");
  paper("marked", { title: "Sediment stratigraphy" });
  await storeAndParsePaperPdf(
    repo,
    "marked",
    buildFixturePdf(["Sediment stratigraphy", "", "", "", "Core sample stratigraphy record."]),
    observedOptions(repo.getPaper("marked")!),
  );
  paper("brief", { briefMd: "冰川沉积物年代分布" });
  paper("pages");
  attach("pages", ["Other topic.", "Oxygen isotope ratios in seawater."]);
  repo.db.insert(notes).values([
    { id: "n", paperId: "noted", title: "Memo", markdown: "Isotope ratios" },
    { id: "self", paperId: "source", title: "Oxygen isotope ratios", markdown: "沉积物年代" },
  ]).run();
  repo.db.insert(highlights).values({
    id: "h",
    paperId: "marked",
    text: "Core sample stratigraphy record.",
    annotation: "沉积物年代",
    rects: [],
    page: 5,
    color: "gold",
  }).run();
  const revision = () => repo.client.prepare("SELECT total_changes()").pluck().get();
  const before = revision();
  const matches = await echoes();
  expect(matches).toHaveLength(4);
  expect(matches).toEqual(expect.arrayContaining([
    expect.objectContaining({ paperId: "noted", kind: "note" }),
    expect.objectContaining({ paperId: "marked", kind: "highlight", page: 5 }),
    expect.objectContaining({ paperId: "brief", kind: "paper_snippet" }),
    expect.objectContaining({ paperId: "pages", kind: "paper_snippet", page: 2, hasLocalPdf: true }),
  ]));
  expect(matches.every((item) => item.score > 0 && item.matchedTerms.length)).toBe(true);
  expect(matches.find((item) => item.paperId === "pages")).toMatchObject({
    source: { paperId: "pages", pdfSha256: repo.getPaper("pages")!.metadata.pdfSha256, pages: [2] },
    quote: "Oxygen isotope ratios in seawater.",
  });
  for (const item of matches.filter((item) => item.paperId !== "pages")) {
    expect(item).not.toHaveProperty("source");
    expect(item).not.toHaveProperty("quote");
  }
  expect(await echoes("", 2)).toEqual([]);
  expect(revision()).toBe(before);
  expect(repo.client.prepare("SELECT name FROM sqlite_schema WHERE name LIKE '%echo%'").all()).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps repeated or short layout hits readable without inventing a location", async () => {
  paper("pages");
  const sentence = "The isotope ratio was measured twice.";
  attach("pages", [sentence + "\n" + sentence, "# isotope    Unrelated column with a long description"]);
  const hits = await echoes("isotope");
  expect(hits).toHaveLength(2);
  for (const hit of hits) {
    expect(hit.excerpt).toContain("isotope");
    expect(hit).not.toHaveProperty("source");
    expect(hit).not.toHaveProperty("quote");
  }
});

it("updates the index after local edits, cross-connection changes and attachment replacement", async () => {
  paper("pages", { title: "Tessera design" });
  attach("pages", ["oldshard"]);
  expect(await echoes("oldshard")).toHaveLength(1);
  repo.db.update(papers).set({ metadata: { pdfSha256: "b".repeat(64) } }).where(eq(papers.id, "pages")).run();
  expect(await echoes("oldshard")).toEqual([]);
  repo.db.insert(notes).values({ id: "n", paperId: "pages", title: "Note", markdown: "calcareous" }).run();
  expect(await echoes("calcareous")).toHaveLength(1);
  repo.db.update(notes).set({ markdown: "granite" }).run();
  expect(await echoes("calcareous")).toEqual([]);
  expect(await echoes("granite")).toHaveLength(1);
  repo.db.delete(notes).run();
  expect(await echoes("granite")).toEqual([]);
  const other = db.openRepository(join(root, "app.db"));
  try {
    other.db.update(papers).set({ abstract: "obsidian" }).where(eq(papers.id, "pages")).run();
    expect(await echoes("obsidian")).toHaveLength(1);
  } finally { other.close(); }
  expect(fetch).not.toHaveBeenCalled();
});

it("limits echo to four hits and never interprets raw query syntax as MATCH operators", async () => {
  for (let i = 0; i < 9; i++) paper("p" + i, { title: "Irrigation " + i });
  expect(await echoes('irrigation" OR ( *')).toHaveLength(4);
  expect(await echoes('*** """ )')).toEqual([]);
  await read(echo(request(undefined, "?paperId=source&page=0")), 400);
  await read(echo(request(undefined, "?paperId=source&page=1", "stale")), 403);
  await read(echo(request(undefined, "?paperId=missing&page=1")), 404);
  expect(fetch).not.toHaveBeenCalled();
});

it("warms large documents over multiple turns without observing rolled-back library edits", async () => {
  paper("long");
  attach("long", [...Array.from({ length: 90 }, () => "Sample"), "deposition"]);
  scheduleReaderEcho(repo);
  for (let i = 0; i < 16; i++) await new Promise<void>((done) => setImmediate(done));
  expect(await echoes("deposition")).toMatchObject([{ paperId: "long", page: 91 }]);
  expect(() => repo.client.transaction(() => {
    repo.db.insert(notes).values({ id: "rolled", paperId: "long", title: "Note", markdown: "batik" }).run();
    throw Error("rollback");
  })()).toThrow("rollback");
  expect(await echoes("batik")).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

function fastModel() {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const resolve = vi.spyOn(ai, "resolveAiConfig").mockReturnValue({
    provider: "openai", providerLabel: "Local", model: "fast", modelLabel: "Fast",
    apiKey: "test-credential", baseUrl: "https://example.org",
  });
  const post = vi.spyOn(outbound, "outboundFetch").mockRejectedValue(Error(root));
  return { resolve, post };
}
const completion = (data: unknown) => Response.json({
  choices: [{ message: { content: JSON.stringify(data) }, finish_reason: "stop" }],
});
const selected = { paperId: "source", page: 1, selectedText: "A = B + C" };
const pair = { leftPaperId: "source", rightPaperId: "target" };

it("explains operations and preserves uncertainty when translation or context is unavailable", async () => {
  const formula = await read(explain(request(selected)));
  expect(formula).toMatchObject({
    mode: "formula", offlineFallback: true,
    formulaBreakdown: expect.arrayContaining([expect.objectContaining({ symbol: "=" })]),
  });
  expect(formula.headline.length).toBeLessThanOrEqual(40);
  expect(formula.explanation).toContain("A");
  const fraction = await read(explain(request({ ...selected, selectedText: "\\frac{m}{V}" })));
  expect(fraction.explanation).toContain("除以分母「V」");
  const term = await read(explain(request({
    ...selected, selectedText: "潮差", surroundingContext: "潮差是指相邻高潮与低潮的水位差。",
  })));
  expect(term.explanation).toContain("相邻高潮与低潮的水位差");
  for (const mode of ["term", "translate"]) {
    const reply = await read(explain(request({ ...selected, mode, selectedText: "sediment" })));
    expect(reply).toMatchObject({ mode, offlineFallback: true });
    expect(reply.explanation.match(/。/g)).toHaveLength(2);
  }
  await read(explain(request({ ...selected, selectedText: " " })), 400);
  await read(explain(request({ ...selected, page: -1 })), 400);
  await read(explain(request({ ...selected, paperId: "absent" })), 404);
  await read(explain(request(selected, "", "stale")), 403);
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects a cross-origin caller before resolving a model even when it has the session header", async () => {
  const { resolve, post } = fastModel();
  const crossSite = request(selected);
  crossSite.headers.set("origin", "https://example.org");
  await read(explain(crossSite), 403);
  expect(resolve).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it("uses only bounded selection context and the fast route, rejecting unusable or failed completions", async () => {
  const { resolve, post } = fastModel();
  attach("source", ["NEVER_SEND_OTHER_PAGES"]);
  post.mockResolvedValueOnce(completion({
    headline: "沉积物", explanation: "这是由流体搬运后堆积的颗粒。常见的有砂和泥。",
  }));
  const input = { ...selected, mode: "term", selectedText: "sediment", surroundingContext: "delta sediment" };
  const result = await read(explain(request(input)));
  expect(result).toMatchObject({ mode: "term", headline: "沉积物", modelUsed: "fast", offlineFallback: false });
  expect(resolve).toHaveBeenCalledWith({ role: "translate" });
  const body = String(post.mock.calls[0][1]?.body);
  expect(body).toContain("delta sediment");
  expect(body).not.toContain("NEVER_SEND_OTHER_PAGES");
  expect(body).not.toContain(root);
  expect(JSON.parse(body).max_tokens).toBeLessThanOrEqual(1200);
  post.mockResolvedValueOnce(completion({ headline: "无依据" }));
  expect((await read(explain(request(input)))).offlineFallback).toBe(true);
  const failed = await read(explain(request(input)));
  expect(failed.offlineFallback).toBe(true);
  expect(JSON.stringify(failed)).not.toContain(root);
  expect(post).toHaveBeenCalledTimes(3);
});

it("compares local briefs and matrix fields in fixed order, invalidating cached data on edits", async () => {
  const briefMd = "## 一句话结论\n潮汐周期变化。\n## 方法与建模\n逐月取样。";
  repo.db.update(papers).set({ briefMd }).run();
  repo.db.insert(paperMatrixRows).values({ id: "m", paperId: "source", problemZh: "潮汐如何变化", mode: "manual" }).run();
  paper("target", { briefMd: "## 研究问题\n河岸侵蚀\n## 方法与建模\n定点观察。\n## 一句话结论\n淤积增多。" });
  const result = await read(compare(request(pair)));
  expect(result).toMatchObject({ ...pair, cached: false, offlineFallback: true });
  expect(result.rows).toMatchObject([
    { dimension: "problem", label: "核心问题", leftSummary: "潮汐如何变化", rightSummary: "河岸侵蚀" },
    { dimension: "method", label: "核心方法", leftSummary: "逐月取样。", rightSummary: "定点观察。" },
    { dimension: "findings", label: "关键结论", leftSummary: "潮汐周期变化。", rightSummary: "淤积增多。" },
  ]);
  expect((await read(compare(request(pair)))).cached).toBe(true);
  repo.db.update(paperMatrixRows).set({ problemZh: "河口潮差" }).run();
  const changed = await read(compare(request(pair)));
  expect(changed.cached).toBe(false);
  expect(changed.rows[0].leftSummary).toBe("河口潮差");
  await read(compare(request({ ...pair, rightPaperId: "source" })), 400);
  await read(compare(request({ ...pair, rightPaperId: "absent" })), 404);
  await read(compare(request(pair, "", "stale")), 403);
  expect(fetch).not.toHaveBeenCalled();
});

it("uses a fast comparison once for gaps, caches it locally, and falls back on model failure", async () => {
  repo.db.update(papers).set({ abstract: "Patterns in seasonal sediment transport." }).run();
  paper("target", { abstract: "An overview of delta growth." });
  const { resolve, post } = fastModel();
  const rows = ["problem", "method", "findings"].map((dimension) => ({
    dimension, leftSummary: "输沙", rightSummary: "堆积", keyDelta: "关注的过程不同",
  }));
  post.mockResolvedValueOnce(completion({ rows }));
  expect(await read(compare(request(pair)))).toMatchObject({ rows, cached: false, offlineFallback: false });
  expect(resolve).toHaveBeenCalledWith({ role: "translate" });
  expect((await read(compare(request(pair)))).cached).toBe(true);
  expect(post).toHaveBeenCalledTimes(1);
  repo.db.update(papers).set({ abstract: "Another local abstract." }).where(eq(papers.id, "target")).run();
  const failed = await read(compare(request(pair)));
  expect(failed.rows).toHaveLength(3);
  expect(failed.offlineFallback).toBe(true);
  expect(JSON.stringify(failed)).not.toContain(root);
  expect(post).toHaveBeenCalledTimes(2);
});

it("uses unstructured local abstract evidence before any model call", async () => {
  repo.db.update(papers).set({ abstract: "We investigate water use. We used records. Results show a decline." }).run();
  paper("target", { abstract: "本文关注河口变化。采用定点记录。结果显示淤积增加。" });
  const { post } = fastModel();
  const { rows } = await read(compare(request(pair)));
  expect(rows[1]).toMatchObject({ leftSummary: "We used records.", rightSummary: "采用定点记录。" });
  expect(rows[2]).toMatchObject({ leftSummary: "Results show a decline.", rightSummary: "结果显示淤积增加。" });
  expect(post).not.toHaveBeenCalled();
});
