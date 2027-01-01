import type { DeskEntry } from "@/shared/desk";
import type {
  DeskBoardEdgeV1,
  DeskBoardGroupToneV1,
  DeskBoardGroupV1,
  DeskBoardNodeV1,
  DeskBoardOrganizeRequestV1,
  DeskBoardOrganizeResponseV1,
  DeskBoardStateV1,
  DeskBoardViewportV1,
  DeskViewModeV1,
  SaveDeskBoardRequestV1,
} from "@/shared/desk-board-v1";
import type { Translator } from "@/i18n/core/types";
import type { Spec } from "@/i18n/messages/desk/spec";
import { formatHttpErrorMessage, libraryFetch, errors } from "../api";
import { resolveDeskClipAttachment } from "./desk-clip-meta";

export const MIN_BOARD_ZOOM = 0.4;
export const MAX_BOARD_ZOOM = 1.8;
export const BOARD_CARD_HEIGHT = 320;
export const COMPACT_CARD_MIN_HEIGHT = 120;
export const COMPACT_CARD_MAX_HEIGHT = 210;
export const DEFAULT_CARD_WIDTH = 280;
export const MIN_CARD_WIDTH = 220;
export const MAX_CARD_WIDTH = 460;

export function isCompactDeskCard(
  node: Pick<DeskBoardNodeV1, "kind">,
  entry?: DeskEntry,
): boolean {
  if (node.kind !== "desk_item" || !entry) return false;
  if (entry.changed) return true;
  if (resolveDeskClipAttachment(entry)) return false;
  return !entry.anchor?.selection?.text?.trim();
}

export function estimateBoardCardHeight(
  node: Pick<DeskBoardNodeV1, "kind" | "width">,
  entry?: DeskEntry,
): number {
  if (!isCompactDeskCard(node, entry)) return BOARD_CARD_HEIGHT;
  const title = entry?.title?.trim() ?? "";
  const usableWidth = Math.max(140, (node.width || DEFAULT_CARD_WIDTH) - 24);
  const cjkChars = (title.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;
  const otherChars = Math.max(0, title.length - cjkChars);
  const estimatedUnits = cjkChars * 13.5 + otherChars * 7.6;
  const lines = Math.max(1, Math.min(4, Math.ceil(estimatedUnits / usableWidth)));
  // header (~34) + body vertical padding (20) + title lines (lines * 19.5) + gap (10) + footer (~22)
  const raw = Math.round(34 + 20 + lines * 19.5 + 10 + 22);
  return Math.min(
    COMPACT_CARD_MAX_HEIGHT,
    Math.max(COMPACT_CARD_MIN_HEIGHT, raw),
  );
}

export const BOARD_GROUP_TONES: ReadonlyArray<{
  value: DeskBoardGroupToneV1;
  label: DeskBoardGroupToneV1;
}> = [
  { value: "neutral", label: "neutral" },
  { value: "blue", label: "blue" },
  { value: "amber", label: "amber" },
  { value: "emerald", label: "emerald" },
  { value: "violet", label: "violet" },
];

export class BoardConflictError extends Error {
  readonly status = 409;
  readonly currentRevision: number;
  readonly board: DeskBoardStateV1;

  constructor(
    board: DeskBoardStateV1,
    currentRevision: number,
    message?: string,
  ) {
    super(message || errors()("desk_boardConflict"));
    this.name = "BoardConflictError";
    this.board = board;
    this.currentRevision = currentRevision;
  }
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(
    MAX_BOARD_ZOOM,
    Math.max(MIN_BOARD_ZOOM, Number(zoom.toFixed(3))),
  );
}

export function clampCardWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_CARD_WIDTH;
  return Math.min(MAX_CARD_WIDTH, Math.max(MIN_CARD_WIDTH, Math.round(width)));
}

export function createClientId(prefix: string): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function computePresentationOrder(
  board: Pick<DeskBoardStateV1, "nodes" | "groups" | "presentationOrder">,
  availableDeskItemIds?: Set<string>,
): string[] {
  const validNodeIds = new Set<string>();
  for (const node of board.nodes) {
    if (node.kind === "synthesis_card") {
      validNodeIds.add(node.id);
    } else if (node.kind === "desk_item") {
      const targetId = node.deskItemId ?? node.id;
      if (!availableDeskItemIds || availableDeskItemIds.has(targetId)) {
        validNodeIds.add(targetId);
      }
    }
  }

  const ordered: string[] = [];
  const seen = new Set<string>();

  if (
    Array.isArray(board.presentationOrder) &&
    board.presentationOrder.length > 0
  ) {
    for (const id of board.presentationOrder) {
      if (validNodeIds.has(id) && !seen.has(id)) {
        ordered.push(id);
        seen.add(id);
      }
    }
  }

  // Append any remaining nodes deterministically by group order -> y -> x
  const groupRank = new Map<string, number>();
  [...board.groups]
    .sort((a, b) => a.order - b.order || a.y - b.y || a.x - b.x)
    .forEach((group, idx) => groupRank.set(group.id, idx));

  const remaining = [...board.nodes]
    .filter((node) => {
      const key =
        node.kind === "desk_item" ? (node.deskItemId ?? node.id) : node.id;
      return validNodeIds.has(key) && !seen.has(key);
    })
    .sort((a, b) => {
      const ga =
        a.groupId && groupRank.has(a.groupId)
          ? groupRank.get(a.groupId)!
          : Number.MAX_SAFE_INTEGER;
      const gb =
        b.groupId && groupRank.has(b.groupId)
          ? groupRank.get(b.groupId)!
          : Number.MAX_SAFE_INTEGER;
      if (ga !== gb) return ga - gb;
      return a.y - b.y || a.x - b.x || a.id.localeCompare(b.id, "en");
    });

  for (const node of remaining) {
    const key =
      node.kind === "desk_item" ? (node.deskItemId ?? node.id) : node.id;
    if (!seen.has(key)) {
      ordered.push(key);
      seen.add(key);
    }
  }

  return ordered;
}

export interface NodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BezierEdgeGeometry {
  path: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  midX: number;
  midY: number;
}

export function computeBezierEdgeGeometry(
  from: NodeBox,
  to: NodeBox,
): BezierEdgeGeometry {
  const fromCenterX = from.x + from.width / 2;
  const fromCenterY = from.y + from.height / 2;
  const toCenterX = to.x + to.width / 2;
  const toCenterY = to.y + to.height / 2;

  const dx = toCenterX - fromCenterX;
  const dy = toCenterY - fromCenterY;

  let startX: number;
  let startY: number;
  let endX: number;
  let endY: number;
  let c1x: number;
  let c1y: number;
  let c2x: number;
  let c2y: number;

  if (Math.abs(dx) >= Math.abs(dy) * 0.65) {
    const goingRight = dx >= 0;
    startX = goingRight ? from.x + from.width : from.x;
    startY = fromCenterY;
    endX = goingRight ? to.x : to.x + to.width;
    endY = toCenterY;
    const curve = Math.max(48, Math.min(180, Math.abs(endX - startX) * 0.45));
    c1x = goingRight ? startX + curve : startX - curve;
    c1y = startY;
    c2x = goingRight ? endX - curve : endX + curve;
    c2y = endY;
  } else {
    const goingDown = dy >= 0;
    startX = fromCenterX;
    startY = goingDown ? from.y + from.height : from.y;
    endX = toCenterX;
    endY = goingDown ? to.y : to.y + to.height;
    const curve = Math.max(44, Math.min(160, Math.abs(endY - startY) * 0.45));
    c1x = startX;
    c1y = goingDown ? startY + curve : startY - curve;
    c2x = endX;
    c2y = goingDown ? endY - curve : endY + curve;
  }

  // Exact cubic Bezier midpoint at t = 0.5
  const midX = 0.125 * startX + 0.375 * c1x + 0.375 * c2x + 0.125 * endX;
  const midY = 0.125 * startY + 0.375 * c1y + 0.375 * c2y + 0.125 * endY;

  const path = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
  return { path, startX, startY, endX, endY, midX, midY };
}

export function computeFitViewport(
  nodes: DeskBoardNodeV1[],
  groups: DeskBoardGroupV1[],
  canvasWidth: number,
  canvasHeight: number,
  heightForNode?: (node: DeskBoardNodeV1) => number,
): DeskBoardViewportV1 {
  if (nodes.length === 0 && groups.length === 0) {
    return { panX: 0, panY: 0, zoom: 1 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const group of groups) {
    minX = Math.min(minX, group.x);
    minY = Math.min(minY, group.y);
    maxX = Math.max(maxX, group.x + group.width);
    maxY = Math.max(maxY, group.y + group.height);
  }
  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(
      maxY,
      node.y + (heightForNode ? heightForNode(node) : BOARD_CARD_HEIGHT),
    );
  }

  const padding = 72;
  const contentWidth = Math.max(260, maxX - minX);
  const contentHeight = Math.max(180, maxY - minY);
  const availW = Math.max(320, canvasWidth - padding * 2);
  const availH = Math.max(240, canvasHeight - padding * 2 - 64);
  const zoom = clampZoom(
    Math.min(1.05, availW / contentWidth, availH / contentHeight),
  );
  const panX = Math.round(
    (canvasWidth - contentWidth * zoom) / 2 - minX * zoom,
  );
  const panY = Math.round(
    (canvasHeight - 48 - contentHeight * zoom) / 2 - minY * zoom,
  );

  return { panX, panY, zoom };
}

export function formatSynthesisCardMarkdown(
  node: DeskBoardNodeV1,
  boardText: Translator<Spec>,
): string {
  const lines: string[] = [];
  if (node.title?.trim()) {
    lines.push(`## ${node.title.trim()}`);
    lines.push("");
  }
  if (node.markdown?.trim()) {
    lines.push(node.markdown.trim());
  }
  if (node.citations?.length) {
    lines.push("");
    lines.push(boardText("sources"));
    for (const cite of node.citations) {
      const pageSuffix = cite.page
        ? " " + boardText("pageSuffix", { page: cite.page })
        : "";
      lines.push(`- ${cite.paperTitle}${pageSuffix}`);
    }
  }
  return lines.join("\n").trim();
}

function isBoard(value: unknown): value is DeskBoardStateV1 {
  const board = value as Partial<DeskBoardStateV1> | null;
  return Boolean(
    board &&
    Number.isSafeInteger(board.revision) &&
    Number.isFinite(board.viewport?.panX) &&
    Number.isFinite(board.viewport?.panY) &&
    Number.isFinite(board.viewport?.zoom) &&
    Array.isArray(board.nodes) &&
    Array.isArray(board.groups) &&
    Array.isArray(board.edges) &&
    Array.isArray(board.presentationOrder),
  );
}

// The engine owns both the model and its offline fallback. An unreachable
// library has no authoritative revision, so no edit can be acknowledged.
async function boardRequest(
  method: "GET" | "PUT" | "POST",
  session?: string,
  payload?: SaveDeskBoardRequestV1 | DeskBoardOrganizeRequestV1,
  signal?: AbortSignal,
) {
  const path =
    method === "POST" ? "/api/desk/board/organize" : "/api/desk/board";
  const response = await libraryFetch(path, {
    method,
    signal,
    cache: "no-store",
    headers: {
      ...(session && { "X-Library-Session": session }),
      ...(payload && { "Content-Type": "application/json" }),
    },
    body: payload && JSON.stringify(payload),
  });
  const json = await response.json().catch(() => null);
  if (response.status === 409 && isBoard(json?.board)) {
    throw new BoardConflictError(json.board, json.board.revision);
  }
  if (!response.ok)
    throw new Error(
      formatHttpErrorMessage(response.status, json, response.headers),
    );
  if (!isBoard(json?.board)) throw new Error(errors()("desk_invalid"));
  return { ...json, board: json.board } as {
    board: DeskBoardStateV1;
  } & Partial<DeskBoardOrganizeResponseV1>;
}

export function fetchDeskBoard(signal?: AbortSignal, session?: string) {
  return boardRequest("GET", session, undefined, signal);
}

export async function saveDeskBoard(
  payload: SaveDeskBoardRequestV1,
  session?: string,
) {
  const result = await boardRequest("PUT", session, payload);
  if (result.board.revision <= payload.expectedRevision)
    throw new Error(errors()("desk_notSaved"));
  return result;
}

export async function saveDeskBoardMode(
  mode: DeskViewModeV1,
  session?: string,
  knownBoard?: DeskBoardStateV1 | null,
): Promise<DeskBoardStateV1> {
  let current = knownBoard ?? (await fetchDeskBoard(undefined, session)).board;
  if (current.mode === mode) return current;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const saved = await saveDeskBoard(
        {
          expectedRevision: current.revision,
          mode,
          viewport: current.viewport,
          nodes: current.nodes,
          groups: current.groups,
          edges: current.edges,
        },
        session,
      );
      return saved.board;
    } catch (error) {
      if (error instanceof BoardConflictError) {
        current = error.board;
        if (current.mode === mode) return current;
        continue;
      }
      throw error;
    }
  }
  return current;
}

export async function organizeDeskBoard(
  request: DeskBoardOrganizeRequestV1,
  session?: string,
): Promise<DeskBoardOrganizeResponseV1> {
  const result = await boardRequest("POST", session, request);
  if (
    result.action !== request.action ||
    typeof result.offlineFallback !== "boolean" ||
    typeof result.summary !== "string" ||
    result.board.revision <= request.expectedRevision
  ) {
    throw new Error(errors()("desk_arrangeFailed"));
  }
  return result as DeskBoardOrganizeResponseV1;
}

export function sanitizeEdgeLabel(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, 24);
}

export function createEdgeBetween(
  existing: DeskBoardEdgeV1[],
  fromNodeId: string,
  toNodeId: string,
): DeskBoardEdgeV1[] {
  if (fromNodeId === toNodeId) return existing;
  const duplicate = existing.some(
    (e) =>
      (e.fromNodeId === fromNodeId && e.toNodeId === toNodeId) ||
      (e.fromNodeId === toNodeId && e.toNodeId === fromNodeId),
  );
  if (duplicate) return existing;
  return [
    ...existing,
    {
      id: createClientId("edge"),
      fromNodeId,
      toNodeId,
    },
  ];
}
