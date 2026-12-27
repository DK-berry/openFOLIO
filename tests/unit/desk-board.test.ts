import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as db from "@/server/db";
import { editDesk, snapshot } from "@/server/db/desk";
import { boardSlide, readBoard } from "@/server/desk/board";
import { papers, directions, highlights } from "@/server/db/schema";
import { librarySession } from "@/server/library-session";
import * as ai from "@/server/ai/provider";
import * as outbound from "@/server/outbound";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { storeClip } from "@/server/clips/storage";
import { GET as desk, PATCH } from "@/app/api/desk/route";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { GET, PUT } from "@/app/api/desk/board/route";
import { POST } from "@/app/api/desk/board/organize/route";
import type { DeskBoardStateV1 } from "@/shared/desk-board-v1";

let repo: db.Repository, root: string;
function request(method: string, body?: unknown) {
  return new Request("http://localhost/api/desk/board", {
    method, body: JSON.stringify(body),
    headers: { "X-Library-Session": librarySession, "Content-Type": "application/json" },
  });
}
async function read(pending: Response | Promise<Response>, status = 200) {
  const response = await pending;
  expect(response.status).toBe(status);
  return response.json();
}
const get = async (): Promise<DeskBoardStateV1> => (await read(GET(request("GET")))).board;
const put = (board: DeskBoardStateV1, edits: object = {}, status = 200) =>
  read(PUT(request("PUT", { ...board, expectedRevision: board.revision, ...edits })), status);

async function add(id: string, extra: Partial<typeof papers.$inferInsert> = {}) {
  repo.db.insert(papers).values({
    id, title: id, uniqueKey: "title:" + id, externalUrl: "https://example.org/" + id, ...extra,
  }).run();
  const state = await editDesk(repo, snapshot(repo).revision, { action: "add", source: { paperId: id } });
  return state.items.at(-1)!.id;
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "board-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = db.openRepository(join(root, "test.sqlite"));
  vi.spyOn(db, "repository").mockReturnValue(repo);
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("reads the committed board and audience slide under another writer's reservation", async () => {
  const id = await add("stable");
  const first = readBoard(repo);
  const writer = new Database(join(root, "test.sqlite"));
  try {
    writer.exec("BEGIN IMMEDIATE; DELETE FROM desk_entries");
    for (let i = 0; i < 100; i++) {
      expect(readBoard(repo)).toEqual(first);
      expect(boardSlide(repo, id)).toMatchObject({ id, title: "stable" });
    }
    writer.exec("COMMIT");
    expect(boardSlide(repo, id)).toBeUndefined();
    expect(readBoard(repo).board).toMatchObject({ nodes: [], revision: first.board.revision + 1 });
  } finally {
    writer.close();
  }
});

it.each(["desk", "board"])("reconciles a racing %s commit without overwriting it", async (source) => {
  const first = readBoard(repo).board;
  const id = await add("new");
  const writer = new Database(join(root, "test.sqlite"));
  try {
    // Force a real second connection to commit after the reader has pinned
    // its WAL snapshot, without depending on thread scheduling.
    let committed = false;
    repo.client.function("interleave", (revision) => {
      if (!committed) {
        if (source === "desk") writer.exec("DELETE FROM desk_entries");
        else writer.exec("UPDATE desk_board_state SET revision=revision+1, mode='board'");
        committed = true;
      }
      return revision;
    });
    repo.client.exec("CREATE TEMP VIEW desk_state AS SELECT interleave(revision) revision,focus FROM main.desk_state");
    const result = readBoard(repo).board;
    expect(committed).toBe(true);
    if (source === "desk") expect(result).toEqual(first);
    else expect(result).toMatchObject({ revision: first.revision + 2, mode: "board", nodes: [{ id }] });
  } finally {
    writer.close();
  }
});

it("binds all reads and writes to the current local library before parsing the body", async () => {
  for (const action of [GET, PUT, POST]) {
    for (const [key, value] of [["X-Library-Session", "other"], ["Origin", "https://example.org"], ["Sec-Fetch-Site", "cross-site"]]) {
      const req = request("POST", {});
      req.headers.set(key, value);
      await read(action(req), 403);
      expect(req.bodyUsed).toBe(false);
    }
    await read(action(new Request("http://localhost/")), 403);
  }
  expect(db.repository).not.toHaveBeenCalled();
});

it("reconciles additions and removals once, preserving moved cards and pruning hanging links", async () => {
  const empty = await get();
  expect(empty).toMatchObject({ mode: "list", nodes: [], presentationOrder: [], viewport: { zoom: 1 } });
  const a = await add("a"), b = await add("b");
  const start = await get();
  expect(start.nodes.map((n) => n.deskItemId)).toEqual([a, b]);
  expect(start.nodes[1].x).toBeGreaterThan(start.nodes[0].x + 280);
  const { board } = await put(start, {
    mode: "board", nodes: [{ ...start.nodes[0], x: 950 }, start.nodes[1]],
    edges: [{ id: "link", fromNodeId: a, toNodeId: b }],
  });
  expect(board.edges).toHaveLength(1);
  await editDesk(repo, snapshot(repo).revision, { action: "remove", id: b });
  const c = await add("c");
  const conflict = await put(board, {}, 409);
  const next = await get();
  expect(conflict).toMatchObject({ currentRevision: board.revision + 1, board: next });
  expect(next.edges).toEqual([]);
  expect(next.nodes).toMatchObject([{ id: a, x: 950 }, { id: c }]);
  expect(await get()).toEqual(next);
  repo.client.exec("DELETE FROM papers");
  expect((await get()).nodes).toEqual([]);
});

const run = (expectedRevision: number, options: object = {}, status = 200) =>
  read(POST(request("POST", { action: "auto_cluster", expectedRevision, requestId: "first", ...options })), status);

it("cleans geometry, references and labels, then derives the presentation order from the layout", async () => {
  const a = await add("a"), b = await add("b"), c = await add("c"), d = await add("d");
  const start = await get();
  const [na, nb, nc, nd] = start.nodes;
  const group = { title: "分区", width: -4, height: 1e12, tone: "amber", y: 0, order: 0 };
  const { board } = await put(start, {
    viewport: { panX: 1e15, panY: 20, zoom: 9 },
    groups: [{ ...group, x: 720, id: "right" }, { ...group, id: "left", x: 0 }],
    nodes: [
      { ...na, groupId: "right", width: 470, y: -40 },
      { ...nb, groupId: "left", width: 1, y: 500 },
      { ...nc, groupId: "left", y: 100 },
      { ...nd, groupId: "unknown", y: -400, x: -1e20 },
      { ...na, id: "unknown", deskItemId: "unknown" },
    ],
    edges: [
      { id: "e", label: "图".repeat(50), fromNodeId: a, toNodeId: b },
      { id: "f", fromNodeId: c, toNodeId: c },
      { id: "g", fromNodeId: d, toNodeId: "unknown" },
    ],
    presentationOrder: [a, b, c, d],
  });
  expect(board.presentationOrder).toEqual([c, b, a, d]);
  expect(board.nodes).toMatchObject([{ width: 460 }, { width: 220 }, { id: c }, { groupId: null, x: -1000000 }]);
  expect(board.groups[0]).toMatchObject({ width: 220, height: 80000 });
  expect(board.edges).toEqual([{ id: "e", label: "图".repeat(24), fromNodeId: a, toNodeId: b }]);
  expect(board.viewport).toEqual({ panX: 1000000, panY: 20, zoom: 1.8 });
  expect(await get()).toEqual(board);
});

it("rejects malformed edits, stale operations and bogus selections without advancing the revision", async () => {
  await add("a");
  const start = await get(), n = start.nodes[0];
  for (const change of [
    { expectedRevision: -1 }, { expectedRevision: "0" }, { expectedRevision: undefined },
    { nodes: [n, n] }, { nodes: [{ ...n, x: null }] }, { nodes: [{ ...n, deskItemId: "other" }] },
    { nodes: [{ ...n, kind: "synthesis_card" }] }, { groups: "unknown" },
  ]) await put(start, change, 400);
  for (const invalid of [
    { selectedNodeIds: ["missing"] }, { action: "unknown" }, { focusPrompt: "题".repeat(121) }, { requestId: "" },
  ]) await run(start.revision, invalid, 400);
  expect(await run(start.revision + 1, {}, 409)).toMatchObject({ currentRevision: start.revision, board: start });
  expect(await get()).toEqual(start);
});

function verifyLayout(board: DeskBoardStateV1) {
  const { nodes, groups } = board;
  for (const [index, n] of nodes.entries()) {
    for (const other of nodes.slice(index + 1)) {
      expect(n.x + n.width <= other.x || other.x + other.width <= n.x ||
        Math.abs(n.y - other.y) >= 320).toBe(true);
    }
    if (!n.groupId) continue;
    const group = groups.find((g) => g.id === n.groupId)!;
    expect(n.x).toBeGreaterThan(group.x);
    expect(n.y).toBeGreaterThan(group.y);
    expect(n.x + n.width).toBeLessThan(group.x + group.width);
    expect(n.y + 320).toBeLessThan(group.y + group.height);
  }
}

it("clusters offline by research direction, venue and keywords, respecting a partial selection", async () => {
  repo.db.insert(directions).values({
    id: "d", name: "山地植被", slug: "mountain", color: "#123456", rubricPrompt: "", weight: 1,
  }).run();
  const outside = await add("untouched");
  const a = await add("a", { directionIds: ["d"] });
  const b = await add("b", { metadata: { venueAbbr: "Journal" } });
  const c = await add("c", { directionIds: ["d"] });
  const d = await add("d", { metadata: { venueAbbr: "Journal" } });
  const e = await add("e", { title: "Delta sediment" });
  const f = await add("f", { title: "Delta growth" });
  const start = await get();
  const task = { selectedNodeIds: [a, b, c, d, e, f] };
  const result = await run(start.revision, task);
  expect(result).toMatchObject({ offlineFallback: true, createdGroupCount: 3, board: { mode: "board" } });
  expect(result.board.groups).toMatchObject([
    { title: expect.stringContaining("山地植被") }, { title: expect.stringContaining("Journal") },
    { title: expect.stringContaining("delta") },
  ]);
  expect(result.board.presentationOrder).toEqual([a, c, b, d, e, f, outside]);
  expect(result.board.nodes[0]).toEqual(start.nodes[0]);
  verifyLayout(result.board);
  expect(await run(start.revision, task)).toEqual(result);
  const repeated = await run(result.board.revision, { ...task, requestId: "second" });
  expect(repeated.board.groups).toEqual(result.board.groups);
  expect(repeated.board.nodes).toEqual(result.board.nodes);
  await run(start.revision, { action: "draft_outline" }, 409);
});

it("projects only the requested slide, rechecking edits and removals on every audience read", async () => {
  const visible = await add("visible");
  await add("private");
  const clustered = await run((await get()).revision);
  const group = clustered.board.groups[0].title;
  const draft = await run(clustered.board.revision, {
    action: "draft_outline", selectedNodeIds: [visible], requestId: "draft",
  });
  const node = draft.createdSynthesisNode;
  function slide(id: string, status = 200) {
    const req = request("GET");
    req.headers.set("X-Folio-Board", "1");
    req.headers.set("X-Folio-Audience", id);
    return read(desk(req), status);
  }
  const item = await slide(visible);
  expect(item).toMatchObject({ id: visible, groupTitle: group });
  expect(item).not.toHaveProperty("items");
  expect(item).not.toHaveProperty("recent");
  expect(await slide(node.id)).toEqual({
    id: node.id, kind: "synthesis_card", title: node.title,
    markdown: node.markdown, citations: node.citations,
  });
  expect(node.markdown).not.toContain("private");
  const { board } = await put(draft.board, {
    nodes: [...clustered.board.nodes, { ...node, title: "修订提纲" }],
  });
  expect(await slide(node.id)).toMatchObject({ title: "修订提纲" });
  await put(board, { nodes: clustered.board.nodes });
  await slide(node.id, 404);
  await slide("syn_invalid", 400);
  await editDesk(repo, snapshot(repo).revision, { action: "remove", id: visible });
  await slide(visible, 404);
});

it("drafts only from selected excerpts and clips, preserving real page references on edit and replay", async () => {
  await add("paper", { title: "Seasonal cycles" });
  await add("private");
  const text = "Water levels decline";
  const { paper } = await storeAndParsePaperPdf(repo, "paper", buildFixturePdf(["A.", text + " in winter."]));
  const anchor = {
    page: 2, version: String(paper.metadata.pdfSha256),
    selection: { text, rects: [{ x: 0.21, y: 0.3, width: 0.5, height: 0.05 }] },
  };
  const excerpt = (await editDesk(repo, snapshot(repo).revision, {
    action: "add", source: { paperId: "paper", anchor },
  })).items.at(-1)!;
  const imagePath = storeClip("paper", Buffer.from("89504e470d0a1a0a", "hex"));
  repo.db.insert(highlights).values({
    id: "clip", paperId: "paper", page: 1, kind: "area", color: "gold", rects: [], text: "", imagePath,
  }).run();
  repo.client.prepare(`INSERT INTO figure_clip_meta(highlight_id,caption_zh,caption_status,updated_at)
    VALUES('clip','水位年变化','manual',?)`).run(new Date().toISOString());
  const { items } = await read(PATCH(request("PATCH", {
    revision: snapshot(repo).revision, change: { action: "add", source: { paperId: "paper", clipId: "clip" } },
  })));
  const clip = items.at(-1);
  const start = await get();
  const task = {
    action: "draft_outline", selectedNodeIds: [excerpt.id, clip.id], focusPrompt: "水位趋势",
  };
  const result = await run(start.revision, task);
  const node = result.createdSynthesisNode;
  expect(result.offlineFallback).toBe(true);
  expect(node).toMatchObject({
    id: expect.stringMatching(/^syn_/), title: "水位趋势", kind: "synthesis_card",
    citations: [
      { paperId: "paper", paperTitle: "Seasonal cycles", page: 2 },
      { paperId: "paper", paperTitle: "Seasonal cycles", page: 1 },
    ],
  });
  expect(node.markdown).toContain(text);
  expect(node.markdown).toContain("水位年变化");
  expect(node.markdown).toContain("第 2 页");
  expect(node.markdown).toContain("第 1 页");
  expect(node.markdown).not.toContain("private");
  expect(node.x).toBeGreaterThan(Math.max(...start.nodes.map((n) => n.x + n.width)));
  verifyLayout(result.board);
  expect(await run(start.revision, task)).toEqual(result);
  const { board } = await put(result.board, {
    nodes: [...start.nodes, { ...node, markdown: "手工修订", citations: [] }],
  });
  expect(board.nodes.at(-1)).toMatchObject({ markdown: "手工修订", citations: node.citations });
  expect((await run(start.revision, task)).board).toEqual(board);
});

function model() {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const resolve = vi.spyOn(ai, "resolveAiConfig").mockReturnValue({
    provider: "openai", modelLabel: "Fast", model: "fast", providerLabel: "Local",
    baseUrl: "https://example.org", apiKey: "test-credential",
  });
  const post = vi.spyOn(outbound, "outboundFetch").mockRejectedValue(Error(root));
  return { resolve, post };
}
const completion = (sections: unknown) => Response.json({
  choices: [{ message: { content: JSON.stringify({ sections }) }, finish_reason: "stop" }],
});

it("bounds the fast model context, deduplicates concurrent retries and falls back on invalid or unavailable output", async () => {
  const a = await add("a", { abstract: "HIDDEN_ABSTRACT", title: "Water in " + root });
  const b = await add("b"), c = await add("c");
  await add("HIDDEN_PAPER");
  const { resolve, post } = model();
  const task = { selectedNodeIds: [a, b, c] };
  const start = await get();
  post.mockResolvedValueOnce(completion([{ title: "观测", indexes: [2, 0] }, { title: "结论", indexes: [1] }]));
  const [first, second] = await Promise.all([run(start.revision, task), run(start.revision, task)]);
  expect(second).toEqual(first);
  expect(first.offlineFallback).toBe(false);
  expect(first.board.presentationOrder.slice(0, 3)).toEqual([c, a, b]);
  expect(post).toHaveBeenCalledTimes(1);
  expect(resolve).toHaveBeenCalledWith({ role: "translate" });
  const body = String(post.mock.calls[0][1]?.body);
  expect(body).not.toContain(root);
  expect(body).not.toContain("HIDDEN");
  expect(JSON.parse(body).max_tokens).toBeLessThanOrEqual(1200);
  post.mockResolvedValueOnce(completion([{ title: "重复", indexes: [0, 0] }, { title: "未知", indexes: [7] }]));
  const fallback = await run(first.board.revision, { requestId: "invalid" });
  expect(fallback.offlineFallback).toBe(true);
  verifyLayout(fallback.board);
  const failed = await run(fallback.board.revision, { requestId: "offline", action: "draft_outline" });
  expect(failed.offlineFallback).toBe(true);
  expect(JSON.stringify(failed)).not.toContain(root);
});

it("cannot overwrite edits made during model execution and leaves a failed request retryable", async () => {
  await add("a");
  const start = await get();
  const { post } = model();
  const answer = [{ title: "观察", summary: "记录变化。", indexes: [0] }];
  post.mockImplementationOnce(async () => {
    expect(repo.client.inTransaction).toBe(false);
    await put(start, { mode: "board" });
    return completion(answer);
  }).mockResolvedValueOnce(completion(answer));
  const task = { action: "draft_outline" };
  const conflict = await run(start.revision, task, 409);
  expect(conflict.board).toEqual(await get());
  expect(conflict.board.nodes).toHaveLength(1);
  const retry = await run(conflict.currentRevision, task);
  expect(retry.offlineFallback).toBe(false);
  expect(retry.createdSynthesisNode.markdown).toContain("记录变化。");
  expect(retry.createdSynthesisNode.citations).toEqual([{ paperId: "a", paperTitle: "a" }]);
  expect(post).toHaveBeenCalledTimes(2);
});

it("keeps generated positions and presentation weights readable after edits at the canvas bounds", async () => {
  await add("a");
  const b = await add("b"), c = await add("c");
  const start = await get();
  const edge = { id: "edge", title: "边界", x: 1e6, y: 1e6, width: 300, height: 450, tone: "neutral", order: Number.MAX_SAFE_INTEGER };
  const { board } = await put(start, {
    groups: [edge], nodes: [{ ...start.nodes[0], groupId: "edge", x: 1e6, y: 1e6 }, ...start.nodes.slice(1)],
  });
  const result = await run(board.revision, { selectedNodeIds: [b, c] });
  expect(result.board.groups[0]).toEqual(edge);
  expect(result.board.groups.every((g: { order: number }) => Number.isSafeInteger(g.order))).toBe(true);
  expect(await get()).toEqual(result.board);
  const draft = await run(result.board.revision, { requestId: "outline", action: "draft_outline" });
  expect(Math.abs(draft.createdSynthesisNode.x)).toBeLessThanOrEqual(1e6);
  expect(await get()).toEqual(draft.board);
});

it("includes the current board when a concurrent operation reuses a request ID with different arguments", async () => {
  await add("a");
  const start = await get();
  const { post } = model();
  post.mockImplementationOnce(async () => {
    const duplicate = await run(start.revision, { action: "draft_outline" }, 409);
    expect(duplicate).toMatchObject({ currentRevision: start.revision, board: start });
    return completion([{ title: "主题", indexes: [0] }]);
  });
  expect((await run(start.revision)).offlineFallback).toBe(false);
  expect(post).toHaveBeenCalledTimes(1);
});
