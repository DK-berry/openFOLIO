import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { outputContext } from "@/i18n/server/request";
import { GET as brief } from "@/app/api/papers/[id]/brief/route";
import { GET as download } from "@/app/api/papers/[id]/export/route";
import { POST as quickExplain } from "@/app/api/reader/quick-explain/route";
import { POST as outline } from "@/app/api/desk/board/organize/route";
import * as ai from "@/server/ai/provider";
import { getOrGeneratePaperBrief } from "@/server/ai/paper-brief";
import { answerPaperQuestion, generatePaperBrief } from "@/server/ai/reader";
import { storeClip } from "@/server/clips/storage";
import * as db from "@/server/db";
import { deletePaper } from "@/server/db/delete-paper";
import { editDesk, snapshot } from "@/server/db/desk";
import { highlights, papers, pulseItems } from "@/server/db/schema";
import { listDeadlines } from "@/server/deadlines";
import { calendar } from "@/server/deadlines/ics";
import { readBoard } from "@/server/desk/board";
import { gallery, generatedCaption, generatedEnglishCaption, updateClip } from "@/server/gallery";
import { captionBatch, generateCaption } from "@/server/gallery/captions";
import { librarySession } from "@/server/library-session";
import { getPulse, readPulse, refreshPulse } from "@/server/pulse";
import { buildBrief, rankItems } from "@/server/pulse/briefing";
import { compare } from "@/server/reader-companion/compare";
import { glance } from "@/server/reader-companion/glance";
import { exportArtifact } from "@/server/research/work/artifacts";
import { extract } from "@/server/research/work/evidence";
import { createRequest } from "@/server/research/work/store";
import { exportMatrix, synthesize } from "@/server/synthesis";

const en = Object.freeze({ locale: "en-US", promptVersion: 1 } as const);
const zh = Object.freeze({ locale: "zh-CN", promptVersion: 1 } as const);
const context = { params: Promise.resolve({ id: "a" }) };
const signal = new AbortController().signal;
let repo: db.Repository;
let root: string;
function request(body?: unknown, query = "") {
  return new Request("http://127.0.0.1/api/" + query, {
    method: body ? "POST" : "GET", body: JSON.stringify(body),
    headers: { "content-type": "application/json", "X-Library-Session": librarySession,
      "accept-language": "zh-CN", cookie: "of_locale=en-US" },
  });
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "folio-output-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("unexpected network request"); }));
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
  repo.db.insert(papers).values(["a", "b"].map((id) => ({
    id, title: "Field notes " + id, uniqueKey: "title:" + id, authors: ["Lee"],
    externalUrl: "https://example.org/" + id, abstract: "Observed tides vary with the seasons.",
  }))).run();
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("freezes the language before async work and scopes comparison caches to language", async () => {
  const r = request({ paperId: "a", mode: "formula", selectedText: "x = y" });
  const output = outputContext(r);
  expect(Object.isFrozen(output)).toBe(true);
  expect(output).toEqual(en);
  const pending = quickExplain(r);
  r.headers.set("cookie", "of_locale=zh-CN");
  expect(outputContext(r)).toEqual(zh);
  expect((await (await pending).json()).explanation).toContain("are equal");
  const pair = { leftPaperId: "a", rightPaperId: "b" };
  expect((await compare(repo, pair, signal, zh))?.rows[0].label).toBe("核心问题");
  expect(await compare(repo, pair, signal, en)).toMatchObject({ cached: false });
  expect((await compare(repo, pair, signal, en))?.rows[0].label).toBe("Research question");
  expect(await compare(repo, pair, signal, zh)).toMatchObject({ cached: true });
  expect(glance(repo, { sourcePaperId: "b", targetPaperId: "a" }, en)?.paper?.tldrEn)
    .toBe("Observed tides vary with the seasons.");
  expect(fetch).not.toHaveBeenCalled();
});

it.each([zh, en])("keeps the original $locale paper brief and retrieves explicit alternate generations", async (first) => {
  const paper = repo.getPaper("a")!;
  const second = first.locale === "zh-CN" ? en : zh;
  const canonical = await getOrGeneratePaperBrief(repo, paper, { output: first });
  const before = repo.getPaper("a");
  const read = await brief(request(), context);
  expect((await read.json()).briefMd).toBe(canonical!.briefMd);
  expect(repo.getPaper("a")).toEqual(before);
  const alternate = await getOrGeneratePaperBrief(repo, paper, { output: second });
  expect(alternate?.cached).toBe(false);
  expect(repo.getPaper("a")!.briefMd).toBe(canonical!.briefMd);
  expect(alternate!.briefMd).not.toEqual(canonical!.briefMd);
  for (const output of [en, zh]) {
    const existing = await getOrGeneratePaperBrief(repo, paper, { output });
    expect(existing?.cached).toBe(true);
    expect(existing?.briefMd).toContain(output === en ? "Reading guide" : "精读建议");
  }
  expect((await (await brief(request(), context)).json()).briefMd).toContain("Reading guide");
  expect((await answerPaperQuestion({ paper, parsed: null, question: "How?", output: en })).answer)
    .toContain("Bibliographic details");
  expect(fetch).not.toHaveBeenCalled();
});

it("stores English figure projections separately, refreshes search and protects manual captions", async () => {
  repo.db.insert(highlights).values({
    id: "clip", paperId: "a", page: 3, rects: [], text: "Figure 1", kind: "area",
    color: "gold", imagePath: storeClip("a", Buffer.from("89504e470d0a1a0a", "hex")),
  }).run();
  const original = await generateCaption(repo, "clip", signal, {}, zh);
  const query = { q: "page", type: "all" } as const;
  expect(gallery(repo, query, en).items).toHaveLength(0);
  expect((await captionBatch(repo, 8, signal, en)).updated).toBe(1);
  const projected = gallery(repo, query, en);
  expect(projected.counts.uncaptioned).toBe(0);
  expect(projected.items[0]).toMatchObject({ captionZh: original!.clip.captionZh, captionEn: "Page 3 · Figure 1" });
  expect(gallery(repo, query, zh).items).toHaveLength(0);
  expect(gallery(repo, { ...query, q: "" }, zh).items[0]).toEqual(original!.clip);
  expect((await captionBatch(repo, 8, signal, en)).processed).toBe(0);
  await editDesk(repo, snapshot(repo).revision, { action: "add", source: { paperId: "a", clipId: "clip" } });
  expect(snapshot(repo).items[0].captionEn).toBe("Page 3 · Figure 1");
  updateClip(repo, "clip", { captionZh: "作者手写图注" });
  expect((await generateCaption(repo, "clip", signal, { force: true }, en))?.skippedManual).toBe(true);
  expect(snapshot(repo).items[0].captionEn).toBeUndefined();
  updateClip(repo, "clip", { captionEn: "Manually edited annotation" });
  expect(snapshot(repo).items[0]).toMatchObject({
    captionEn: "Manually edited annotation", captionZh: "作者手写图注",
  });
  expect((await captionBatch(repo, 8, signal, en)).skippedManual).toBe(1);
  expect((await generateCaption(repo, "clip", signal, {}, en))?.skippedManual).toBe(true);
  expect(gallery(repo, query, en).items).toHaveLength(0);
  const cached = () => repo.client.prepare("SELECT count(*) FROM v3_cache WHERE key LIKE 'figure:%'").pluck().get();
  expect(cached()).toBe(1);
  deletePaper(repo, "a");
  expect(cached()).toBe(0);
});

it("keeps original citations in English Desk outlines, synthesis, Markdown and Obsidian", async () => {
  await editDesk(repo, snapshot(repo).revision, { action: "add", source: { paperId: "a" } });
  const input = { expectedRevision: readBoard(repo).board.revision, action: "draft_outline", requestId: "draft" };
  const result = await (await outline(request(input))).json();
  expect(result.createdSynthesisNode.title).toBe("Presentation outline");
  expect(result.createdSynthesisNode.citations[0].paperId).toBe("a");
  const replay = request(input);
  replay.headers.set("cookie", "of_locale=zh-CN");
  expect((await (await outline(replay)).json()).createdSynthesisNode).toEqual(result.createdSynthesisNode);
  const review = await synthesize(repo, { question: "Which findings apply?", paperIds: ["a"] }, en);
  expect(review.answerMd).toContain("Evidence review");
  expect(review.citations[0].paperId).toBe("a");
  repo.db.insert(highlights).values({
    id: "snippet", paperId: "a", page: 3, rects: [], text: "保留原始引文", color: "#FDE047",
  }).run();
  for (const format of ["md", "obsidian"]) {
    const response = await download(request(undefined, "?format=" + format), context);
    expect(response.headers.get("Content-Language")).toBe("en-US");
    const text = await response.text();
    expect(text).toContain(format === "md" ? "PDF highlights and annotations" : "Key findings");
    expect(text).toContain("保留原始引文");
  }
});

it("uses typed default-column identity and keeps custom labels in CSV", async () => {
  const options = { requestId: "job", title: "Tides", intent: "Compare", template: "evidence_table", paperIds: ["a"] };
  const base = createRequest.parse(options);
  const custom = createRequest.parse({ ...options, columns: [{ id: "evidence", label: "原文证据" }] });
  const extracted = await extract(repo, { ...base, columns: [{ id: "evidence", label: "Source evidence" }], output: en }, 0);
  expect(extracted.output.row.cells.evidence.status).toBe("verified");
  expect((await extract(repo, custom, 0)).output.row.cells.evidence.status).toBe("needs_review");
  const table = {
    artifactId: "t", seriesId: "s", edition: 1, title: "Report", createdAt: new Date().toISOString(),
    columns: base.columns, rows: [extracted.output.row], sources: extracted.output.sources, gapCount: 0,
    defaultEvidenceColumn: true,
  };
  expect(exportArtifact(table, "csv", en)).toContain('"Paper","Source evidence"');
  expect(exportArtifact({ ...table, defaultEvidenceColumn: false }, "csv", en)).toContain('"Paper","原文证据"');
  expect(exportArtifact(table, "markdown", zh)).toContain("| 文献 | 原文证据 |");
  expect(exportMatrix(repo, "markdown", undefined, en)).toContain("| Paper | Research question |");
  expect(exportMatrix(repo, "latex", undefined, en)).toContain("Paper & Research question");
});

it("preserves ICS identifiers, dates and UTF-8 line folding across languages", () => {
  const now = Date.parse("2026-08-01");
  const { items } = listDeadlines(repo, { id: "iclr-2027" }, now);
  const agenda = items.map((item) => ({ ...item, title: "会,议;".repeat(20), domainCore: true }));
  const original = calendar(agenda, now, zh);
  const english = calendar(agenda, now, en);
  expect(english.replaceAll("\r\n ", "")).toContain("Decision notification");
  expect(english).toContain("Core conference");
  expect(english.match(/^(?:DTSTART|UID).+$/gm)).toEqual(original.match(/^(?:DTSTART|UID).+$/gm));
  for (const line of english.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
});

it.each([zh, en])("sends $locale model instructions and preserves source evidence on provider failure", async (output) => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "test");
  vi.spyOn(ai, "resolveAiConfig").mockReturnValue({
    provider: "openai", providerLabel: "Local", model: "fast", modelLabel: "Fast",
    apiKey: "test", baseUrl: "https://example.org",
  });
  const chat = vi.spyOn(ai, "chatJson").mockRejectedValue(new Error("offline"));
  const sha256 = "e".repeat(64);
  const paper = { ...repo.getPaper("a")!, pdfStatus: "ready" as const, metadata: { pdfSha256: sha256 } };
  const parsed = {
    paperId: paper.id, pages: [{ page: 1, text: "The tide was measured in summer." }], pageCount: 1,
    parser: "builtin" as const, sha256, extractedAt: new Date().toISOString(),
  };
  const generated = await generatePaperBrief({ paper, parsed, output });
  expect(generated.briefMd).toContain("[p.1]");
  expect(generated.briefMd).toContain(output === en ? "Key takeaway" : "一句话结论");
  const answer = await answerPaperQuestion({ paper, parsed, question: "When?", output });
  expect(answer.citations[0]).toMatchObject({ page: 1, quote: parsed.pages[0].text });
  await compare(repo, { leftPaperId: "a", rightPaperId: "b" }, signal, output);
  const explain = request({ paperId: "a", mode: "formula", selectedText: "x=y" });
  explain.headers.set("cookie", "of_locale=" + output.locale);
  await quickExplain(explain);
  await editDesk(repo, snapshot(repo).revision, { action: "add", source: { paperId: "a" } });
  const task = request({ expectedRevision: readBoard(repo).board.revision, action: "draft_outline", requestId: "slides" });
  task.headers.set("cookie", "of_locale=" + output.locale);
  await outline(task);
  repo.db.insert(highlights).values({
    id: "figure", paperId: "a", page: 1, rects: [], text: "Chart", kind: "area",
    color: "gold", imagePath: storeClip("a", Buffer.from("89504e470d0a1a0a", "hex")),
  }).run();
  await generateCaption(repo, "figure", signal, {}, output);
  expect(chat).toHaveBeenCalledTimes(6);
  for (const [call] of chat.mock.calls) {
    if (output === en) {
      expect(call.system).toContain("English");
      expect(call.system).not.toMatch(/\p{Script=Han}/u);
    } else {
      expect(call.system).toMatch(/\p{Script=Han}/u);
    }
  }
  const meta = { clipType: "chart", tags: [] };
  expect(generatedCaption.safeParse({ ...meta, captionZh: "English-only output." }).success).toBe(false);
  expect(generatedEnglishCaption.safeParse({ ...meta, captionEn: "中文图注" }).success).toBe(false);
});

it("coalesces feed reads without triggering or suppressing explicit Pulse generation in either language", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "test");
  const day = db.shanghaiDay();
  const feed = vi.fn(async (url: string) => {
    if (!url.includes("huggingface.co")) throw Error("offline");
    return Response.json([{ paper: { id: "2612.12345", title: "Tides", summary: "A tidal study",
      authors: [{ name: "Yu" }], upvotes: 2, publishedAt: new Date().toISOString() } }]);
  });
  vi.stubGlobal("fetch", feed);
  const chat = vi.spyOn(ai, "chatJson").mockRejectedValue(new Error("offline"));
  await getPulse(repo, day, false, en);
  expect(chat).not.toHaveBeenCalled();
  expect(readPulse(repo, day, en).items).toHaveLength(1);
  feed.mockClear();
  await Promise.all([
    refreshPulse(repo, { day, useLlm: false }, zh),
    refreshPulse(repo, { day }, en),
    refreshPulse(repo, { day }, zh),
    refreshPulse(repo, { day }, en),
  ]);
  expect(feed.mock.calls.filter(([url]) => url.includes("huggingface.co"))).toHaveLength(1);
  expect(chat).toHaveBeenCalledTimes(2);
  expect(chat.mock.calls.map(([opts]) => opts.system.includes("in English")).sort()).toEqual([false, true]);
});

it("keeps verified English Pulse summaries separate from summaryZh and never regenerates on reads", async () => {
  const day = db.shanghaiDay();
  repo.db.insert(pulseItems).values({
    id: "p", day, externalId: "p", canonicalKey: "p", title: "Tides", source: "hf",
    observedAt: new Date().toISOString(), url: "https://example.org/p", summaryZh: "历史摘要。",
    evidence: { factSnippets: [{ id: "f", text: "A study of tidal patterns." }] },
  }).run();
  const ranked = rankItems(repo, repo.db.select().from(pulseItems).all());
  const fallback = readPulse(repo, day, zh).brief!;
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "test");
  const chat = vi.spyOn(ai, "chatJson").mockResolvedValue({
    tokens: 42, data: { ...fallback, summaries: { p: "A study of tidal patterns." } },
  });
  await buildBrief(repo, day, ranked, true, en);
  expect(chat.mock.calls[0][0].system).toContain("in English");
  const english = await getPulse(repo, day, true, en);
  expect(english.items[0].evidence.summaryEn).toBe("A study of tidal patterns.");
  const chinese = await getPulse(repo, day, true, zh);
  expect(chinese.items[0].evidence.summaryEn).toBeUndefined();
  expect(chinese.items[0].summaryZh).toBe("历史摘要。");
  expect(chat).toHaveBeenCalledTimes(1);
});
