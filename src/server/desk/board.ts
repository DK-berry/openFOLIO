import type { OutputContext } from "@/i18n/core/locale";
import { createHash } from "node:crypto";
import { z } from "zod";
import { id } from "@/shared/domain";
import type {
  DeskBoardStateV1 as Board, SaveDeskBoardRequestV1,
  DeskBoardOrganizeRequestV1 as OrganizeRequest,
  DeskBoardOrganizeResponseV1 as OrganizeResponse,
} from "@/shared/desk-board-v1";
import type { Repository } from "../db";
import { deskMaterials } from "../db/desk";
import { limit, presentation, reconcile } from "./layout";
import { materials, organize } from "./organize";

const clamp = (min: number, max: number) =>
  z.number().transform((value) => Math.min(max, Math.max(min, value)));
const position = clamp(-limit, limit);
const label = (length: number) => z.string().trim().transform((s) =>
  Array.from(s.replace(/\s+/g, " ")).slice(0, length).join(""));
const expectedRevision = z.int().nonnegative();
const card = {
  x: position, y: position, width: clamp(220, 460).default(280), groupId: id.nullish(),
  updatedAt: z.iso.datetime({ offset: true }).optional(),
};
const node = z.discriminatedUnion("kind", [
  z.object({ ...card, kind: z.literal("desk_item"), id, deskItemId: id }),
  z.object({
    ...card, kind: z.literal("synthesis_card"),
    id: id.refine((value) => value.startsWith("syn_") && z.uuid().safeParse(value.slice(4)).success),
    title: label(120).optional(), markdown: z.string().max(64_000).optional(),
    citations: z.array(z.object({
      paperId: id, paperTitle: z.string().max(4096), page: z.int().min(1).max(100000).optional(),
    })).max(160).optional(),
  }),
]).refine((n) => n.kind !== "desk_item" || n.deskItemId === n.id);
const unique = (rows: { id: string }[]) => new Set(rows.map((r) => r.id)).size === rows.length;
const layout = z.object({
  mode: z.enum(["list", "board"]),
  viewport: z.object({ panX: position, panY: position, zoom: clamp(0.4, 1.8) }),
  nodes: z.array(node).max(160).refine(unique)
    .refine((nodes) => nodes.filter((n) => n.kind === "synthesis_card").length <= 80),
  groups: z.array(z.object({
    id, title: label(80), x: position, y: position, width: clamp(220, 80_000),
    height: clamp(120, 80_000), tone: z.enum(["neutral", "blue", "amber", "emerald", "violet"]),
    order: z.int(),
  })).max(160).refine(unique),
  edges: z.array(z.object({
    id, fromNodeId: id, toNodeId: id, label: label(24).optional(),
  })).max(640).refine(unique),
});
export const saveRequest = layout.extend({ expectedRevision });
export const organizeRequest = z.strictObject({
  requestId: id, expectedRevision, action: z.enum(["auto_cluster", "draft_outline"]),
  selectedNodeIds: z.array(id).max(160).optional(), focusPrompt: z.string().trim().max(120).optional(),
});

type Settings = Pick<Board, "mode" | "viewport" | "nodes" | "groups" | "edges">;
function persist(repo: Repository, settings: Settings, revision: number): Board {
  const updatedAt = new Date().toISOString();
  const { mode, viewport, nodes, groups, edges } = layout.parse(settings);
  repo.client.prepare(`
    INSERT INTO desk_board_state(id,revision,mode,viewport_json,nodes_json,groups_json,edges_json,updated_at)
    VALUES(1,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      revision=excluded.revision, mode=excluded.mode, viewport_json=excluded.viewport_json,
      nodes_json=excluded.nodes_json, groups_json=excluded.groups_json, edges_json=excluded.edges_json,
      updated_at=excluded.updated_at
  `).run(revision, mode, JSON.stringify(viewport), JSON.stringify(nodes),
    JSON.stringify(groups), JSON.stringify(edges), updatedAt);
  return { revision, mode, viewport, nodes, groups, edges, updatedAt, presentationOrder: presentation({ nodes, groups, edges }) };
}

function inspectBoard(repo: Repository, desk = deskMaterials(repo)) {
  const { items } = desk;
  const row = repo.client.prepare("SELECT * FROM desk_board_state WHERE id=1").get() as {
    revision: number; mode: string; viewport_json: string; nodes_json: string;
    groups_json: string; edges_json: string; updated_at: string;
  } | undefined;
  const saved: Settings = row ? layout.parse({
    mode: row.mode, viewport: JSON.parse(row.viewport_json), nodes: JSON.parse(row.nodes_json),
    groups: JSON.parse(row.groups_json), edges: JSON.parse(row.edges_json),
  }) : { mode: "list", viewport: { panX: 0, panY: 0, zoom: 1 }, nodes: [], groups: [], edges: [] };
  const next = reconcile(saved, items.map((e) => e.id));
  const changed = saved.nodes.length !== next.nodes.length || saved.edges.length !== next.edges.length ||
    saved.nodes.some((n, i) => n !== next.nodes[i]);
  if (!row || changed) {
    return {
      pending: { settings: { ...saved, ...next }, desk: desk.revision, board: row?.revision },
      items,
    };
  }
  return {
    board: { ...saved, revision: row.revision, updatedAt: row.updated_at, presentationOrder: presentation(saved) },
    items,
  };
}

// A writer can change either revision between the two transactions. Re-read
// slide sources as well, since captions and anchors can change independently.
function current(repo: Repository, prepared?: ReturnType<typeof inspectBoard>["pending"]) {
  const desk = deskMaterials(repo);
  const same = prepared && prepared.desk === desk.revision && prepared.board ===
    repo.client.prepare("SELECT revision FROM desk_board_state WHERE id=1").pluck().get();
  const state = same ? { pending: prepared, items: desk.items } : inspectBoard(repo, desk);
  if (!state.pending) return state;
  const { settings, board } = state.pending;
  return { board: persist(repo, settings, board === undefined ? 0 : board + 1), items: state.items };
}

function readCurrent(repo: Repository) {
  const state = repo.client.transaction(() => inspectBoard(repo)).deferred();
  if (!state.pending) return state;
  // Never upgrade a WAL snapshot to a writer (SQLITE_BUSY_SNAPSHOT).
  return repo.client.transaction(() => current(repo, state.pending)).immediate();
}

function conflict(board: Board) {
  return Response.json({
    error: { code: "CONFLICT", message: "桌面或材料已变更，请核对后重试" },
    currentRevision: board.revision, board,
  }, { status: 409, headers: { "Cache-Control": "no-store" } });
}

export function readBoard(repo: Repository) {
  return { board: readCurrent(repo).board };
}

// The audience document is allowed to receive the requested slide and its
// section title only. Revalidate both on every audience heartbeat.
export function boardSlide(repo: Repository, id: string) {
  const { board, items } = readCurrent(repo);
  const node = board.nodes.find((n) => n.id === id);
  if (!node) return;
  const groupTitle = board.groups.find((g) => g.id === node.groupId)?.title;
  if (node.kind === "synthesis_card") {
    const { kind, title, markdown, citations } = node;
    return { id, kind, title, markdown, citations, groupTitle };
  }
  const item = items.find((entry) => entry.id === id && !entry.changed);
  if (item) return { ...item, groupTitle };
}

export function saveBoard(repo: Repository, input: SaveDeskBoardRequestV1) {
  return repo.client.transaction(() => {
    const { board, items } = current(repo);
    if (board.revision !== input.expectedRevision) return conflict(board);
    const next = reconcile(input, items.map((e) => e.id));
    // Text and position are editable, references come from verified material.
    const sources = new Map(board.nodes.map((n) => [n.id, n.citations]));
    for (const node of next.nodes) {
      if (node.kind === "synthesis_card") node.citations = sources.get(node.id);
    }
    return { board: persist(repo, { ...input, ...next }, board.revision + 1) };
  }).immediate();
}

type Receipt = Omit<OrganizeResponse, "board" | "createdSynthesisNode"> & {
  digest: string; nodeId?: string;
};
type Result = OrganizeResponse | Response;
type Active = { digest: string; result: Promise<Result> };
const pending = new WeakMap<Repository, Map<string, Active>>();

async function apply(repo: Repository, input: OrganizeRequest, digest: string, signal: AbortSignal, output?: OutputContext): Promise<Result> {
  function inspect() {
    const { board, items } = current(repo);
    const json = repo.client.prepare("SELECT result_json FROM desk_board_ops WHERE request_id=?")
      .pluck().get(input.requestId) as string | undefined;
    if (json) {
      const { digest: previous, nodeId, ...receipt } = JSON.parse(json) as Receipt;
      const result = previous === digest
        ? { ...receipt, board, createdSynthesisNode: board.nodes.find((n) => n.id === nodeId) }
        : conflict(board);
      return { result };
    }
    if (board.revision !== input.expectedRevision) return { result: conflict(board) };
    return { board, cards: materials(repo, board, items, input, output) };
  }
  const start = repo.client.transaction(inspect).immediate();
  if (start.result) return start.result;
  // Model calls never hold SQLite locks. A concurrent clip edit or source
  // replacement can invalidate evidence even if membership has not changed.
  const plan = await organize(start.board, start.cards, input, signal, output);
  return repo.client.transaction(() => {
    const latest = inspect();
    if (latest.result) return latest.result;
    if (JSON.stringify(latest.cards) !== JSON.stringify(start.cards)) return conflict(latest.board);
    const { board: arranged, createdSynthesisNode, ...details } = plan;
    const board = persist(repo, arranged, latest.board.revision + 1);
    // Store only a receipt. Replays return the live board, never an entire
    // obsolete copy of all cards (including possibly deleted excerpts).
    const receipt: Receipt = { ...details, digest, nodeId: createdSynthesisNode?.id };
    repo.client.prepare("INSERT INTO desk_board_ops(request_id,action,result_json,created_at) VALUES(?,?,?,?)")
      .run(input.requestId, input.action, JSON.stringify(receipt), board.updatedAt);
    return { ...details, board, createdSynthesisNode };
  }).immediate();
}

export function organizeBoard(repo: Repository, input: OrganizeRequest, signal: AbortSignal, output?: OutputContext) {
  const digest = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const requests = pending.get(repo) ?? new Map<string, Active>();
  const active = requests.get(input.requestId);
  if (active) {
    if (active.digest !== digest) return conflict(readBoard(repo).board);
    return active.result.then((result) => result instanceof Response ? result.clone() : result);
  }
  pending.set(repo, requests);
  const result = apply(repo, input, digest, signal, output).finally(() => requests.delete(input.requestId));
  requests.set(input.requestId, { digest, result });
  return result;
}
