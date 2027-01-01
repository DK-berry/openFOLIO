"use client";
import { useT } from "@/i18n/client/use-t";

import { LibraryClipImage } from "../clip-image";

import Link from "next/link";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Copy,
  FileText,
  FolderPlus,
  LoaderCircle,
  Maximize2,
  Minus,
  Play,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { DeskEntry } from "@/shared/desk";
import type {
  DeskBoardEdgeV1,
  DeskBoardGroupToneV1,
  DeskBoardGroupV1,
  DeskBoardNodeV1,
  DeskBoardStateV1,
  DeskBoardOrganizeRequestV1,
} from "@/shared/desk-board-v1";
import {
  BOARD_CARD_HEIGHT,
  BOARD_GROUP_TONES,
  BoardConflictError,
  clampZoom,
  computeBezierEdgeGeometry,
  computeFitViewport,
  computePresentationOrder,
  createClientId,
  createEdgeBetween,
  estimateBoardCardHeight,
  fetchDeskBoard,
  formatSynthesisCardMarkdown,
  isCompactDeskCard,
  organizeDeskBoard,
  sanitizeEdgeLabel,
  saveDeskBoard,
} from "./board-api";
import { useLocale } from "@/i18n/client/provider";
import { deskCaption, resolveDeskClipAttachment } from "./desk-clip-meta";
import styles from "./desk-board.module.css";

export interface DeskBoardCanvasProps {
  session: string;
  items: DeskEntry[];
  onStartPresentation: (orderedIds: string[]) => void;
  onCloseDesk: () => void;
  /** Optional initial board state (used for instant rendering & tests). */
  initialBoard?: DeskBoardStateV1;
  /** Awaits any in-flight list/board mode persistence before reading the board. */
  waitForModeSync?: () => Promise<DeskBoardStateV1 | null>;
  /** Notifies DeskSheet of the latest authoritative board snapshot. */
  onBoardSynced?: (board: DeskBoardStateV1) => void;
}

type DragInteraction =
  | {
      kind: "pan";
      startClientX: number;
      startClientY: number;
      originPanX: number;
      originPanY: number;
    }
  | {
      kind: "node";
      nodeId: string;
      startClientX: number;
      startClientY: number;
      originX: number;
      originY: number;
    }
  | {
      kind: "group";
      groupId: string;
      startClientX: number;
      startClientY: number;
      originX: number;
      originY: number;
      memberOrigins: Array<{ id: string; x: number; y: number }>;
    }
  | {
      kind: "resize-group";
      groupId: string;
      startClientX: number;
      startClientY: number;
      originW: number;
      originH: number;
    };

type EdgeGeometryItem = {
  edge: DeskBoardEdgeV1;
  geo: ReturnType<typeof computeBezierEdgeGeometry>;
};

const BoardEdgesLayer = memo(function BoardEdgesLayer({
  edgeGeometries,
  activeEdgeId,
  onSelectEdge,
}: {
  edgeGeometries: readonly EdgeGeometryItem[];
  activeEdgeId: string | null;
  onSelectEdge: (edge: DeskBoardEdgeV1) => void;
}) {
  return (
    <>
      <svg className={styles.edgesSvg} width="1" height="1" aria-hidden="true">
        <defs>
          <marker
            id="desk-board-arrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 1 2 L 8 5 L 1 8 z" fill="currentColor" />
          </marker>
        </defs>
        {edgeGeometries.map(({ edge, geo }) => (
          <g
            key={edge.id}
            className={styles.edgeGroup}
            data-board-edge={edge.id}
            data-active={activeEdgeId === edge.id}
            style={{
              color:
                activeEdgeId === edge.id ? "var(--accent)" : "var(--muted)",
            }}
          >
            <path
              d={geo.path}
              className={styles.edgeHitPath}
              onClick={(event) => {
                event.stopPropagation();
                onSelectEdge(edge);
              }}
            />
            <path
              d={geo.path}
              className={styles.edgePath}
              markerEnd="url(#desk-board-arrow)"
            />
          </g>
        ))}
      </svg>

      {edgeGeometries.map(({ edge, geo }) =>
        edge.label ? (
          <button
            key={`${edge.id}-label`}
            type="button"
            className={styles.edgeLabelPill}
            style={{ left: geo.midX, top: geo.midY }}
            onClick={(event) => {
              event.stopPropagation();
              onSelectEdge(edge);
            }}
          >
            {edge.label}
          </button>
        ) : null,
      )}
    </>
  );
});

export function DeskBoardCanvas(props: DeskBoardCanvasProps) {
  return <SessionBoard key={props.session} {...props} />;
}

function SessionBoard({
  session,
  items,
  onStartPresentation,
  onCloseDesk,
  initialBoard,
  waitForModeSync,
  onBoardSynced,
}: DeskBoardCanvasProps) {
  const t = useT("desk");
  const { locale } = useLocale();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [board, renderBoard] = useState<DeskBoardStateV1 | null>(
    initialBoard ?? null,
  );
  const [loading, setLoading] = useState(!initialBoard);
  const [reload, setReload] = useState(0);
  const [saveState, setSaveState] = useState<
    "idle" | "saving" | "saved" | "conflict" | "failed"
  >("idle");
  const [organizingAction, setOrganizingAction] = useState<
    "auto_cluster" | "draft_outline" | null
  >(null);
  const [launching, setLaunching] = useState(false);
  const [animatingLayout, setAnimatingLayout] = useState(false);
  const [notice, setNotice] = useState("");
  // Interactive UI states
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [connectingFromId, setConnectingFromId] = useState<string | null>(null);
  const [activeEdgeId, setActiveEdgeId] = useState<string | null>(null);
  const [edgeDraftLabel, setEdgeDraftLabel] = useState("");
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [groupTitleDraft, setGroupTitleDraft] = useState("");
  const [editingSynId, setEditingSynId] = useState<string | null>(null);
  const [synTitleDraft, setSynTitleDraft] = useState("");
  const [synMarkdownDraft, setSynMarkdownDraft] = useState("");
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);

  const dragRef = useRef<(DragInteraction & { pointerId: number }) | null>(
    null,
  );
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false);
  const boardRef = useRef<DeskBoardStateV1 | null>(board);

  const writing = useRef<Promise<boolean> | null>(null);
  const retry = useRef<DeskBoardOrganizeRequestV1 | null>(null);
  const organizing = useRef(false);
  const mounted = useRef(false);
  const animation = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moved = useRef(false);

  const replaceBoard = useCallback(
    (next: DeskBoardStateV1) => {
      boardRef.current = next;
      onBoardSynced?.(next);
      renderBoard(next);
    },
    [onBoardSynced],
  );

  const itemsById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );
  const itemsByIdRef = useRef(itemsById);
  useEffect(() => {
    itemsByIdRef.current = itemsById;
  }, [itemsById]);

  const cardHeightForNode = useCallback(
    (node: DeskBoardNodeV1) => {
      const entry =
        node.kind === "desk_item" && node.deskItemId
          ? itemsByIdRef.current.get(node.deskItemId)
          : undefined;
      return estimateBoardCardHeight(node, entry);
    },
    [],
  );
  const availableIds = useMemo(
    () => new Set(items.filter((i) => !i.changed).map((i) => i.id)),
    [items],
  );

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(""), 3200);
  }, []);

  const synchronize = useCallback(
    (latest: DeskBoardStateV1) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      retry.current = null;
      dragRef.current = null;
      dirtyRef.current = false;
      setSelectedIds(new Set());
      setConnectingFromId(null);
      setActiveEdgeId(null);
      setEditingGroupId(null);
      setEditingSynId(null);
      moved.current = false;
      setDraggingNodeId(null);
      setPanning(false);
      replaceBoard(latest);
      setSaveState("conflict");
      showNotice(t("changed"));
    },
    [replaceBoard, showNotice, t],
  );

  // One writer per canvas. Edits made during a PUT stay visible and are
  // submitted against the acknowledged revision, never the previous one.
  const flush = useCallback((): Promise<boolean> => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    if (writing.current) return writing.current;
    if (!dirtyRef.current) return Promise.resolve(true);
    async function drain() {
      if (mounted.current) setSaveState("saving");
      while (dirtyRef.current && boardRef.current) {
        const sent = boardRef.current;
        dirtyRef.current = false;
        try {
          const { board: saved } = await saveDeskBoard(
            {
              expectedRevision: sent.revision,
              mode: "board",
              viewport: sent.viewport,
              nodes: sent.nodes,
              groups: sent.groups,
              edges: sent.edges,
            },
            session,
          );
          const latest = boardRef.current;
          const nextBoard =
            sent === latest ? saved : { ...latest, revision: saved.revision };
          boardRef.current = nextBoard;
          onBoardSynced?.(saved);
          if (mounted.current) renderBoard(nextBoard);
        } catch (error) {
          if (error instanceof BoardConflictError) {
            if (mounted.current) synchronize(error.board);
          } else {
            dirtyRef.current = true;
            if (mounted.current) {
              setSaveState("failed");
              showNotice(t("unsaved"));
            }
          }
          return false;
        }
      }
      if (mounted.current) setSaveState("saved");
      return true;
    }
    writing.current = drain().finally(() => {
      writing.current = null;
    });
    return writing.current;
  }, [onBoardSynced, session, showNotice, synchronize, t]);

  const scheduleSave = useCallback(
    (delay = 0) => {
      retry.current = null;
      dirtyRef.current = true;
      setSaveState("saving");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      if (delay) saveTimerRef.current = setTimeout(() => void flush(), delay);
      else void flush();
    },
    [flush],
  );

  const mutateBoard = useCallback(
    (update: (prev: DeskBoardStateV1) => DeskBoardStateV1, delay = 0) => {
      const prev = boardRef.current;
      if (!prev || organizing.current) return;
      const next = update(prev);
      if (next === prev) return;
      replaceBoard(next);
      scheduleSave(delay);
    },
    [replaceBoard, scheduleSave],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (animation.current) clearTimeout(animation.current);
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        if (dirtyRef.current) void flush();
      }
    };
  }, [flush]);

  // The sheet polls for updated desk entries. A refreshed array of the same
  // identities must not replace a local drag, draft or in-flight mutation.
  const membership = JSON.stringify(items.map((item) => item.id));
  useEffect(() => {
    if (initialBoard) return;
    const controller = new AbortController();
    async function load() {
      const before = boardRef.current;
      if (
        dirtyRef.current ||
        writing.current ||
        organizing.current ||
        dragRef.current
      )
        return;
      try {
        if (waitForModeSync) {
          await waitForModeSync();
          if (controller.signal.aborted) return;
        }
        const { board: loaded } = await fetchDeskBoard(
          controller.signal,
          session,
        );
        if (
          controller.signal.aborted ||
          before !== boardRef.current ||
          dirtyRef.current ||
          organizing.current ||
          dragRef.current
        )
          return;
        if (before && loaded.revision <= before.revision) return;
        replaceBoard(loaded);
        const valid = new Set(loaded.nodes.map((node) => node.id));
        setSelectedIds(
          (old) => new Set([...old].filter((id) => valid.has(id))),
        );
        setConnectingFromId((old) => (old && valid.has(old) ? old : null));
        setSaveState("idle");
      } catch {
        if (!controller.signal.aborted) showNotice(t("loadFailed"));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    const refresh = () => {
      if (!(
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      ))
        void load();
    };
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [initialBoard, membership, reload, replaceBoard, session, showNotice, t, waitForModeSync]);

  // Pointer drag lifecycle (canvas pan / node drag / group move / group resize)
  // Batched through requestAnimationFrame to hold 60fps on 120Hz trackpads.
  useEffect(() => {
    let dragFrame = 0;
    let pendingPoint: {
      pointerId: number;
      clientX: number;
      clientY: number;
    } | null = null;

    function applyDragFrame() {
      dragFrame = 0;
      const point = pendingPoint;
      pendingPoint = null;
      const drag = dragRef.current;
      const current = boardRef.current;
      if (!point || !drag || !current || drag.pointerId !== point.pointerId)
        return;
      const zoom = current.viewport.zoom || 1;
      const dxScreen = point.clientX - drag.startClientX;
      const dyScreen = point.clientY - drag.startClientY;
      const dxWorld = dxScreen / zoom;
      const dyWorld = dyScreen / zoom;
      if (!moved.current && Math.abs(dxScreen) + Math.abs(dyScreen) < 3) return;
      moved.current = true;
      if (drag.kind === "pan") {
        replaceBoard({
          ...current,
          viewport: {
            ...current.viewport,
            panX: Math.round(drag.originPanX + dxScreen),
            panY: Math.round(drag.originPanY + dyScreen),
          },
        });
      } else if (drag.kind === "node") {
        const target = current.nodes.find((n) => n.id === drag.nodeId);
        if (!target) return;
        const x = Math.round(drag.originX + dxWorld);
        const y = Math.round(drag.originY + dyWorld);
        const centerX = x + target.width / 2;
        const centerY = y + cardHeightForNode(target) / 2;
        const group = current.groups.find(
          (g) =>
            centerX >= g.x &&
            centerX <= g.x + g.width &&
            centerY >= g.y &&
            centerY <= g.y + g.height,
        );
        replaceBoard({
          ...current,
          nodes: current.nodes.map((node) =>
            node.id === drag.nodeId
              ? { ...node, x, y, groupId: group?.id ?? null }
              : node,
          ),
        });
      } else if (drag.kind === "group") {
        const x = Math.round(drag.originX + dxWorld);
        const y = Math.round(drag.originY + dyWorld);
        const origins = new Map(drag.memberOrigins.map((m) => [m.id, m]));
        replaceBoard({
          ...current,
          groups: current.groups.map((g) =>
            g.id === drag.groupId ? { ...g, x, y } : g,
          ),
          nodes: current.nodes.map((n) => {
            const origin = origins.get(n.id);
            return origin
              ? {
                  ...n,
                  x: Math.round(origin.x + dxWorld),
                  y: Math.round(origin.y + dyWorld),
                }
              : n;
          }),
        });
      } else {
        const width = Math.max(260, Math.round(drag.originW + dxWorld));
        const height = Math.max(180, Math.round(drag.originH + dyWorld));
        replaceBoard({
          ...current,
          groups: current.groups.map((g) =>
            g.id === drag.groupId ? { ...g, width, height } : g,
          ),
        });
      }
    }

    function handlePointerMove(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      pendingPoint = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
      };
      if (!dragFrame) {
        dragFrame = requestAnimationFrame(applyDragFrame);
      }
    }

    function handlePointerUp(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (dragFrame) {
        cancelAnimationFrame(dragFrame);
        applyDragFrame();
      }
      dragRef.current = null;
      setDraggingNodeId(null);
      setPanning(false);
      if (moved.current && boardRef.current) {
        const current = boardRef.current;
        if (drag.kind === "group") {
          const groups = [...current.groups]
            .sort((a, b) => a.y - b.y || a.x - b.x)
            .map((g, order) => ({ ...g, order }));
          replaceBoard({ ...current, groups });
        }
        scheduleSave();
      }
      moved.current = false;
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      if (dragFrame) cancelAnimationFrame(dragFrame);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [cardHeightForNode, replaceBoard, scheduleSave]);

  useEffect(() => {
    const viewport = viewportRef.current;
    function handleCanvasWheel(event: WheelEvent) {
      if (organizing.current || dragRef.current) return;
      const scroll = (event.target as Element).closest(
        "textarea,[data-scroll-card]",
      );
      if (scroll && scroll.scrollHeight > scroll.clientHeight) return;
      event.preventDefault();
      const host = viewportRef.current;
      const current = boardRef.current;
      if (!host || !current) return;
      const rect = host.getBoundingClientRect();
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      const oldZoom = current.viewport.zoom;
      const factor = event.deltaY < 0 ? 1.09 : 0.92;
      const newZoom = clampZoom(oldZoom * factor);
      if (newZoom === oldZoom) return;
      const worldX = (pointerX - current.viewport.panX) / oldZoom;
      const worldY = (pointerY - current.viewport.panY) / oldZoom;
      const nextPanX = Math.round(pointerX - worldX * newZoom);
      const nextPanY = Math.round(pointerY - worldY * newZoom);
      mutateBoard(
        (prev) => ({
          ...prev,
          viewport: { panX: nextPanX, panY: nextPanY, zoom: newZoom },
        }),
        220,
      );
    }
    viewport?.addEventListener("wheel", handleCanvasWheel, { passive: false });
    return () => viewport?.removeEventListener("wheel", handleCanvasWheel);
  }, [mutateBoard]);

  function adjustZoom(delta: number) {
    const host = viewportRef.current;
    const current = boardRef.current;
    if (!current) return;
    const centerX = (host?.clientWidth ?? 960) / 2;
    const centerY = (host?.clientHeight ?? 620) / 2;
    const oldZoom = current.viewport.zoom;
    const newZoom = clampZoom(oldZoom + delta);
    const worldX = (centerX - current.viewport.panX) / oldZoom;
    const worldY = (centerY - current.viewport.panY) / oldZoom;
    mutateBoard((prev) => ({
      ...prev,
      viewport: {
        panX: Math.round(centerX - worldX * newZoom),
        panY: Math.round(centerY - worldY * newZoom),
        zoom: newZoom,
      },
    }));
  }

  function resetZoomTo100() {
    mutateBoard((prev) => ({
      ...prev,
      viewport: { ...prev.viewport, zoom: 1 },
    }));
  }

  function fitAllInView() {
    const current = boardRef.current;
    if (!current) return;
    const width = viewportRef.current?.clientWidth ?? 1080;
    const height = viewportRef.current?.clientHeight ?? 680;
    const fitted = computeFitViewport(
      current.nodes,
      current.groups,
      width,
      height,
      cardHeightForNode,
    );
    mutateBoard((prev) => ({ ...prev, viewport: fitted }));
  }

  function handleAddGroup() {
    const current = boardRef.current;
    if (!current || organizing.current) return;
    const selected = current.nodes.filter((n) => selectedIds.has(n.id));
    const { zoom, panX, panY } = current.viewport;
    const left = Math.round((40 - panX) / zoom);
    const top = Math.round((40 - panY) / zoom);
    const x = selected.length
      ? Math.min(...selected.map((n) => n.x)) - 40
      : left;
    let y = selected.length ? Math.min(...selected.map((n) => n.y)) - 72 : top;
    const width = selected.length
      ? Math.max(...selected.map((n) => n.x + n.width)) - x + 40
      : 360;
    const height = selected.length
      ? Math.max(...selected.map((n) => n.y + cardHeightForNode(n))) - y + 40
      : 432;
    // Keep the frame header reachable even when the first row is already full.
    if (!selected.length) {
      const obstacles = [
        ...current.nodes.map((n) => ({ ...n, height: cardHeightForNode(n) })),
        ...current.groups,
      ];
      for (const box of obstacles.sort((a, b) => a.y - b.y)) {
        if (
          x < box.x + box.width &&
          x + width > box.x &&
          y + height > box.y &&
          y < box.y + box.height
        )
          y = box.y + box.height + 40;
      }
    }
    const group: DeskBoardGroupV1 = {
      id: createClientId("grp"),
      title: t("topic", { number: current.groups.length + 1 }),
      x,
      y,
      width,
      height,
      tone: BOARD_GROUP_TONES[current.groups.length % BOARD_GROUP_TONES.length]
        .value,
      order: current.groups.length,
    };
    const groups = [...current.groups, group]
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map((g, order) => ({ ...g, order }));
    const nodes = current.nodes.map((n) =>
      selectedIds.has(n.id) ? { ...n, groupId: group.id } : n,
    );
    const viewport = computeFitViewport(
      nodes,
      groups,
      viewportRef.current?.clientWidth ?? 1080,
      viewportRef.current?.clientHeight ?? 680,
      cardHeightForNode,
    );
    if (
      y * viewport.zoom + viewport.panY >
      (viewportRef.current?.clientHeight ?? 680) - 140
    )
      viewport.panY = Math.round(48 - y * viewport.zoom);
    mutateBoard((prev) => ({ ...prev, groups, nodes, viewport }));
    setSelectedIds(new Set());
  }

  function handleChangeGroupTone(groupId: string, tone: DeskBoardGroupToneV1) {
    mutateBoard((prev) => ({
      ...prev,
      groups: prev.groups.map((g) => (g.id === groupId ? { ...g, tone } : g)),
    }));
  }

  function handleDeleteGroup(groupId: string) {
    // Deleting a group frame never deletes the cards inside it.
    mutateBoard((prev) => ({
      ...prev,
      groups: prev.groups.filter((g) => g.id !== groupId),
      nodes: prev.nodes.map((n) =>
        n.groupId === groupId ? { ...n, groupId: null } : n,
      ),
    }));
  }

  function commitGroupTitle(groupId: string) {
    const nextTitle = groupTitleDraft.trim() || t("untitled");
    setEditingGroupId(null);
    mutateBoard((prev) => ({
      ...prev,
      groups: prev.groups.map((g) =>
        g.id === groupId ? { ...g, title: nextTitle } : g,
      ),
    }));
  }

  function handleAnchorClick(nodeId: string) {
    if (!connectingFromId) {
      setConnectingFromId(nodeId);
      setActiveEdgeId(null);
      return;
    }
    if (connectingFromId === nodeId) {
      setConnectingFromId(null);
      return;
    }
    const fromId = connectingFromId;
    setConnectingFromId(null);
    const current = boardRef.current;
    if (!current) return;
    const edges = createEdgeBetween(current.edges, fromId, nodeId);
    if (edges === current.edges) return;
    mutateBoard((prev) => ({ ...prev, edges }));
    setActiveEdgeId(edges.at(-1)!.id);
    setEdgeDraftLabel("");
  }

  const handleSelectEdge = useCallback((edge: DeskBoardEdgeV1) => {
    setActiveEdgeId(edge.id);
    setEdgeDraftLabel(edge.label ?? "");
  }, []);

  function handleSaveEdgeLabel(edgeId: string) {
    const cleaned = sanitizeEdgeLabel(edgeDraftLabel);
    setActiveEdgeId(null);
    mutateBoard((prev) => ({
      ...prev,
      edges: prev.edges.map((e) =>
        e.id === edgeId ? { ...e, label: cleaned || undefined } : e,
      ),
    }));
  }

  function handleDeleteEdge(edgeId: string) {
    setActiveEdgeId(null);
    mutateBoard((prev) => ({
      ...prev,
      edges: prev.edges.filter((e) => e.id !== edgeId),
    }));
  }

  function toggleSelectNode(nodeId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }

  function commitSynthesisEdit(nodeId: string) {
    const nextTitle = synTitleDraft.trim() || t("outline");
    const nextMarkdown = synMarkdownDraft.trim();
    setEditingSynId(null);
    mutateBoard((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              title: nextTitle,
              markdown: nextMarkdown,
              updatedAt: new Date().toISOString(),
            }
          : n,
      ),
    }));
  }

  function deleteSynthesisNode(nodeId: string) {
    setSelectedIds((old) => new Set([...old].filter((id) => id !== nodeId)));
    setConnectingFromId(null);
    setEditingSynId(null);
    mutateBoard((prev) => ({
      ...prev,
      nodes: prev.nodes.filter((n) => n.id !== nodeId),
      edges: prev.edges.filter(
        (e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId,
      ),
    }));
  }

  async function copySynthesisMarkdown(node: DeskBoardNodeV1) {
    const md = formatSynthesisCardMarkdown(node, t);
    try {
      await navigator.clipboard.writeText(md);
      showNotice(t("copied"));
    } catch {
      showNotice(t("noClipboard"));
    }
  }

  async function handleOrganize(action: DeskBoardOrganizeRequestV1["action"]) {
    if (organizing.current || !boardRef.current?.nodes.length) return;
    organizing.current = true;
    setOrganizingAction(action);
    try {
      if (!(await flush()) || !mounted.current) return;
      const current = boardRef.current;
      const selectedNodeIds = selectedIds.size
        ? [...selectedIds].sort()
        : undefined;
      const last = retry.current;
      const request =
        last?.action === action &&
        JSON.stringify(last.selectedNodeIds) === JSON.stringify(selectedNodeIds)
          ? last
          : {
              action,
              selectedNodeIds,
              expectedRevision: current.revision,
              requestId: createClientId("org"),
            };
      retry.current = request;
      const res = await organizeDeskBoard(request, session);
      if (!mounted.current) return;
      retry.current = null;
      setActiveEdgeId(null);
      setConnectingFromId(null);
      setSelectedIds(new Set());
      if (action === "auto_cluster") {
        setAnimatingLayout(true);
        if (animation.current) clearTimeout(animation.current);
        animation.current = setTimeout(() => setAnimatingLayout(false), 420);
      }
      const next = res.board;
      const host = viewportRef.current;
      const viewport = host
        ? computeFitViewport(
            next.nodes,
            next.groups,
            host.clientWidth,
            host.clientHeight,
            cardHeightForNode,
          )
        : next.viewport;
      const draft = res.createdSynthesisNode;
      if (
        host &&
        draft &&
        ((draft.x + draft.width) * viewport.zoom + viewport.panX >
          host.clientWidth ||
          draft.y * viewport.zoom + viewport.panY < 0 ||
          (draft.y + BOARD_CARD_HEIGHT) * viewport.zoom + viewport.panY >
            host.clientHeight - 72)
      ) {
        viewport.panX = Math.round(
          host.clientWidth - (draft.x + draft.width) * viewport.zoom - 40,
        );
        viewport.panY = Math.round(40 - draft.y * viewport.zoom);
      }
      replaceBoard({ ...next, viewport });
      setSaveState("saved");
      showNotice(res.summary + (res.offlineFallback ? t("local") : ""));
      if (JSON.stringify(viewport) !== JSON.stringify(next.viewport))
        scheduleSave();
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof BoardConflictError) synchronize(error.board);
      else showNotice(t("arrangeFailed"));
    } finally {
      organizing.current = false;
      setOrganizingAction(null);
    }
  }

  async function handleLaunchPresentation() {
    if (organizing.current) return;
    organizing.current = true;
    setLaunching(true);
    try {
      if (!(await flush()) || !mounted.current) return;
      const { board: latest } = await fetchDeskBoard(undefined, session);
      if (!mounted.current) return;
      if (latest.revision !== boardRef.current?.revision)
        return synchronize(latest);
      const ordered = computePresentationOrder(latest, availableIds);
      if (!ordered.length) return showNotice(t("noSlides"));
      onStartPresentation(ordered);
    } catch {
      showNotice(t("orderFailed"));
    } finally {
      organizing.current = false;
      setLaunching(false);
    }
  }

  const nodeBoxes = useMemo(
    () =>
      new Map(
        board?.nodes.map((node) => {
          const entry =
            node.kind === "desk_item" && node.deskItemId
              ? itemsById.get(node.deskItemId)
              : undefined;
          return [
            node.id,
            {
              x: node.x,
              y: node.y,
              width: node.width,
              height: estimateBoardCardHeight(node, entry),
            },
          ];
        }),
      ),
    [board, itemsById],
  );

  const edgeGeometries = useMemo(() => {
    if (!board) return [];
    return board.edges
      .map((edge) => {
        const from = nodeBoxes.get(edge.fromNodeId);
        const to = nodeBoxes.get(edge.toNodeId);
        if (!from || !to) return null;
        return {
          edge,
          geo: computeBezierEdgeGeometry(from, to),
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
  }, [board, nodeBoxes]);

  const activeEdgeEntry = activeEdgeId
    ? (edgeGeometries.find((item) => item.edge.id === activeEdgeId) ?? null)
    : null;

  const zoomPercent = Math.round((board?.viewport.zoom ?? 1) * 100);
  const busy = Boolean(organizingAction) || launching;
  const canPresent =
    !busy &&
    !editingSynId &&
    board &&
    computePresentationOrder(board, availableIds).length > 0;

  return (
    <div
      className={styles.boardRoot}
      data-desk-board="true"
      aria-label={t("boardPanel")}
    >
      <div className={styles.boardTopBar}>
        <div className={styles.boardTopLeft}>
          <button
            type="button"
            className={styles.topActionBtn}
            data-board-add-group="true"
            disabled={!board || busy}
            onClick={handleAddGroup}
          >
            <FolderPlus size={14} aria-hidden="true" />
            <span>{t("group")}</span>
          </button>

          {selectedIds.size > 0 && (
            <div className={styles.selectionPill} data-board-selection="true">
              <span>{t("selected", { total: selectedIds.size })}</span>
              <button
                type="button"
                className={styles.selectionClearBtn}
                onClick={() => setSelectedIds(new Set())}
              >
                {t("cancel")}
              </button>
            </div>
          )}

          {connectingFromId && (
            <div className={styles.connectHint} role="status">
              <span>{t("connect")}</span>
              <button
                type="button"
                className={styles.selectionClearBtn}
                onClick={() => setConnectingFromId(null)}
              >
                {t("cancel")}
              </button>
            </div>
          )}
        </div>

        <div className={styles.boardTopRight}>
          <span
            className={styles.statusBadge}
            data-board-save-state={saveState}
          >
            {loading
              ? t("loading")
              : !board
                ? t("unavailable")
                : saveState === "saving"
                  ? t("saving")
                  : saveState === "failed"
                    ? t("dirty")
                    : saveState === "conflict"
                      ? t("synced")
                      : saveState === "saved"
                        ? t("autoSaved")
                        : t("loaded")}
          </span>
          {!loading && (!board || saveState === "failed") && (
            <button
              type="button"
              className={styles.topActionBtn}
              onClick={() => {
                if (board) void flush();
                else {
                  setLoading(true);
                  setReload((v) => v + 1);
                }
              }}
            >
              {t("retry")}
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className={styles.boardNotice} role="status">
          {notice}
        </div>
      )}

      <div
        ref={viewportRef}
        className={styles.canvasViewport}
        data-panning={panning}
        inert={busy}
        onPointerDown={(event) => {
          if (
            event.button !== 0 ||
            dragRef.current ||
            event.target !== event.currentTarget
          )
            return;
          setActiveEdgeId(null);
          setConnectingFromId(null);
          if (!board) return;
          setPanning(true);
          event.currentTarget.setPointerCapture(event.pointerId);
          dragRef.current = {
            pointerId: event.pointerId,
            kind: "pan",
            startClientX: event.clientX,
            startClientY: event.clientY,
            originPanX: board.viewport.panX,
            originPanY: board.viewport.panY,
          };
        }}
      >
        {loading && !board ? (
          <div className={styles.boardEmpty} role="status">
            <LoaderCircle size={22} className="animate-spin" />
            <span>{t("preparing")}</span>
          </div>
        ) : board && board.nodes.length === 0 && board.groups.length === 0 ? (
          <div className={styles.boardEmpty} data-board-empty="true">
            <h3>{t("ready")}</h3>
            <p>{t("intro")}</p>
          </div>
        ) : null}

        {board && (
          <div
            className={styles.worldLayer}
            data-animating={animatingLayout}
            style={{
              transform: `translate(${board.viewport.panX}px, ${board.viewport.panY}px) scale(${board.viewport.zoom})`,
            }}
          >
            {/* Primitive 2: Soft Group Frames */}
            {board.groups.map((group) => (
              <div
                key={group.id}
                className={styles.groupFrame}
                data-board-group={group.id}
                data-tone={group.tone}
                style={{
                  left: group.x,
                  top: group.y,
                  width: group.width,
                  height: group.height,
                }}
              >
                <div
                  className={styles.groupHeader}
                  onPointerDown={(event) => {
                    if (
                      event.button !== 0 ||
                      dragRef.current ||
                      (event.target as HTMLElement).closest("button,input")
                    ) {
                      return;
                    }
                    event.stopPropagation();
                    const members = board.nodes
                      .filter((n) => n.groupId === group.id)
                      .map((n) => ({ id: n.id, x: n.x, y: n.y }));
                    event.currentTarget.setPointerCapture(event.pointerId);
                    dragRef.current = {
                      pointerId: event.pointerId,
                      kind: "group",
                      groupId: group.id,
                      startClientX: event.clientX,
                      startClientY: event.clientY,
                      originX: group.x,
                      originY: group.y,
                      memberOrigins: members,
                    };
                  }}
                >
                  {editingGroupId === group.id ? (
                    <form
                      className={styles.groupTitleForm}
                      onSubmit={(e) => {
                        e.preventDefault();
                        e.currentTarget.querySelector("input")?.blur();
                      }}
                    >
                      <input
                        type="text"
                        maxLength={80}
                        className={styles.groupTitleInput}
                        aria-label={t("groupName")}
                        value={groupTitleDraft}
                        onChange={(e) => setGroupTitleDraft(e.target.value)}
                        onBlur={() => commitGroupTitle(group.id)}
                        autoFocus
                      />
                    </form>
                  ) : (
                    <button
                      type="button"
                      className={styles.groupTitleBtn}
                      title={t("rename")}
                      onClick={() => {
                        setEditingGroupId(group.id);
                        setGroupTitleDraft(group.title);
                      }}
                    >
                      {group.title}
                    </button>
                  )}

                  <div className={styles.groupControls}>
                    {BOARD_GROUP_TONES.map((tone) => (
                      <button
                        key={tone.value}
                        type="button"
                        className={styles.toneDot}
                        data-tone={tone.value}
                        aria-label={t("tone", { tone: t(tone.label) })}
                        title={t(tone.label)}
                        aria-pressed={group.tone === tone.value}
                        onClick={() =>
                          handleChangeGroupTone(group.id, tone.value)
                        }
                      />
                    ))}
                    <button
                      type="button"
                      className={styles.groupDeleteBtn}
                      aria-label={t("deleteGroup")}
                      title={t("keepCards")}
                      onClick={() => handleDeleteGroup(group.id)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>

                <div
                  className={styles.groupResizeHandle}
                  title={t("resize")}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || dragRef.current) return;
                    event.stopPropagation();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    dragRef.current = {
                      pointerId: event.pointerId,
                      kind: "resize-group",
                      groupId: group.id,
                      startClientX: event.clientX,
                      startClientY: event.clientY,
                      originW: group.width,
                      originH: group.height,
                    };
                  }}
                >
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    aria-hidden="true"
                  >
                    <path
                      d="M9 1L1 9M9 5L5 9"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                  </svg>
                </div>
              </div>
            ))}

            {/* Primitive 3: Smooth Bezier Edges (Memoized) */}
            <BoardEdgesLayer
              edgeGeometries={edgeGeometries}
              activeEdgeId={activeEdgeId}
              onSelectEdge={handleSelectEdge}
            />

            {/* Floating Edge Edit Micro-Popover */}
            {activeEdgeEntry && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  handleSaveEdgeLabel(activeEdgeEntry.edge.id);
                }}
                className={styles.edgePopover}
                data-edge-popover="true"
                style={{
                  left: activeEdgeEntry.geo.midX,
                  top: activeEdgeEntry.geo.midY,
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <input
                  type="text"
                  className={styles.edgePopoverInput}
                  aria-label={t("relation")}
                  placeholder={t("relationHint")}
                  maxLength={24}
                  value={edgeDraftLabel}
                  onChange={(e) => setEdgeDraftLabel(e.target.value)}
                />
                <button type="submit" className={styles.edgePopoverBtn}>
                  {t("ok")}
                </button>
                <button
                  type="button"
                  className={styles.edgePopoverDelete}
                  aria-label={t("deleteEdge")}
                  title={t("deleteEdge")}
                  onClick={() => handleDeleteEdge(activeEdgeEntry.edge.id)}
                >
                  <Trash2 size={13} />
                </button>
              </form>
            )}

            {/* Primitive 1: Draggable Cards */}
            {board.nodes.map((node) => {
              const isSynthesis = node.kind === "synthesis_card";
              const entry =
                !isSynthesis && node.deskItemId
                  ? itemsById.get(node.deskItemId)
                  : undefined;
              const clip =
                entry && !entry.changed
                  ? resolveDeskClipAttachment(entry)
                  : null;
              const isCompactCard = isCompactDeskCard(node, entry);
              const isSelected = selectedIds.has(node.id);
              const isConnectSource = connectingFromId === node.id;
              const isConnectTarget =
                Boolean(connectingFromId) && connectingFromId !== node.id;
              const readerHref = entry?.paperId
                ? `/reader/${encodeURIComponent(entry.paperId)}${
                    (clip?.page ?? entry.anchor?.page)
                      ? `?page=${clip?.page ?? entry.anchor?.page}`
                      : ""
                  }`
                : null;

              return (
                <article
                  key={node.id}
                  className={styles.nodeCard}
                  data-board-node={node.id}
                  data-kind={node.kind}
                  data-compact-card={isCompactCard ? "true" : undefined}
                  data-selected={isSelected}
                  data-dragging={draggingNodeId === node.id}
                  data-connect-target={isConnectTarget}
                  style={{
                    left: node.x,
                    top: node.y,
                    width: node.width,
                    ...(isCompactCard ? {} : { height: BOARD_CARD_HEIGHT }),
                  }}
                  onPointerDown={(event) => {
                    if (
                      event.button !== 0 ||
                      dragRef.current ||
                      (event.target as HTMLElement).closest(
                        "button,a,input,textarea",
                      )
                    ) {
                      return;
                    }
                    event.stopPropagation();
                    setActiveEdgeId(null);
                    setDraggingNodeId(node.id);
                    event.currentTarget.setPointerCapture(event.pointerId);
                    dragRef.current = {
                      pointerId: event.pointerId,
                      kind: "node",
                      nodeId: node.id,
                      startClientX: event.clientX,
                      startClientY: event.clientY,
                      originX: node.x,
                      originY: node.y,
                    };
                  }}
                >
                  {/* Quiet left/right connection anchor dots */}
                  <button
                    type="button"
                    className={`${styles.anchorDot} ${styles.anchorDotLeft}`}
                    data-anchor-node={node.id}
                    data-active={isConnectSource}
                    aria-label={t("leftAnchor")}
                    title={isConnectTarget ? t("finish") : t("begin")}
                    onClick={(event) => {
                      event.stopPropagation();
                      handleAnchorClick(node.id);
                    }}
                  />
                  <button
                    type="button"
                    className={`${styles.anchorDot} ${styles.anchorDotRight}`}
                    data-anchor-node={node.id}
                    data-active={isConnectSource}
                    aria-label={t("rightAnchor")}
                    title={isConnectTarget ? t("finish") : t("begin")}
                    onClick={(event) => {
                      event.stopPropagation();
                      handleAnchorClick(node.id);
                    }}
                  />

                  <div className={styles.cardHeader}>
                    <div className={styles.cardHeaderLeft}>
                      <button
                        type="button"
                        className={styles.cardSelectBtn}
                        aria-label={isSelected ? t("deselect") : t("select")}
                        aria-pressed={isSelected}
                        onClick={() => toggleSelectNode(node.id)}
                      >
                        <Check size={11} />
                      </button>
                      <span className={styles.cardKindBadge}>
                        {isSynthesis
                          ? t("outlineCard")
                          : clip
                            ? t("clip", { page: clip.page })
                            : entry?.anchor
                              ? t("excerpt", { page: entry.anchor.page })
                              : (locale === "en-US"
                                  ? (entry?.citationEn ?? entry?.citation)
                                  : entry?.citation) || t("paper")}
                      </span>
                    </div>

                    {isSynthesis && (
                      <div className={styles.cardHeaderActions}>
                        <button
                          type="button"
                          className={styles.cardMiniBtn}
                          aria-label={t("copy")}
                          title={t("copy")}
                          onClick={() => void copySynthesisMarkdown(node)}
                        >
                          <Copy size={13} />
                        </button>
                        <button
                          type="button"
                          className={styles.cardMiniBtn}
                          aria-label={t("deleteOutline")}
                          title={t("deleteOutline")}
                          onClick={() => deleteSynthesisNode(node.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Figure Clip Thumbnail */}
                  {!isSynthesis && clip && (
                    <div
                      className={styles.clipThumbWrap}
                      data-board-clip-card="true"
                    >
                      <LibraryClipImage
                        src={clip.imageUrl}
                        draggable={false}
                        loading="lazy"
                        alt={
                          deskCaption(clip, locale) ||
                          t("pageTitle", {
                            title: clip.paperShortTitle,
                            page: clip.page,
                          })
                        }
                        className={styles.clipThumbImg}
                      />
                      <span className={styles.clipPagePill}>
                        {t("page", { page: clip.page })}
                      </span>
                    </div>
                  )}

                  <div className={styles.cardBody} data-scroll-card>
                    {isSynthesis ? (
                      editingSynId === node.id ? (
                        <>
                          <input
                            type="text"
                            className={styles.synTitleInput}
                            aria-label={t("outlineTitle")}
                            maxLength={120}
                            value={synTitleDraft}
                            onChange={(e) => setSynTitleDraft(e.target.value)}
                          />
                          <textarea
                            className={styles.synTextarea}
                            aria-label={t("outlineText")}
                            maxLength={64000}
                            value={synMarkdownDraft}
                            onChange={(e) =>
                              setSynMarkdownDraft(e.target.value)
                            }
                          />
                          <div className={styles.synEditActions}>
                            <button
                              type="button"
                              className={styles.synCancelBtn}
                              onClick={() => setEditingSynId(null)}
                            >
                              {t("cancel")}
                            </button>
                            <button
                              type="button"
                              className={styles.synSaveBtn}
                              onClick={() => commitSynthesisEdit(node.id)}
                            >
                              {t("save")}
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className={styles.synEditTrigger}
                            data-scroll-card
                            title={t("edit")}
                            onClick={() => {
                              setEditingSynId(node.id);
                              setSynTitleDraft(node.title ?? t("outline"));
                              setSynMarkdownDraft(node.markdown ?? "");
                            }}
                          >
                            <h4 className={styles.cardTitle}>
                              {node.title || t("outline")}
                            </h4>
                            <p className={styles.synMarkdown}>
                              {node.markdown || t("editHint")}
                            </p>
                          </button>
                          {node.citations && node.citations.length > 0 && (
                            <div className={styles.citationList}>
                              {node.citations.map((cite, idx) => (
                                <Link
                                  key={`${cite.paperId}-${cite.page ?? idx}`}
                                  href={`/reader/${encodeURIComponent(cite.paperId)}${cite.page ? `?page=${cite.page}` : ""}`}
                                  prefetch={false}
                                  className={styles.citationChip}
                                  onClick={onCloseDesk}
                                >
                                  <span className={styles.citationChipText}>
                                    {cite.paperTitle}
                                  </span>
                                  {cite.page && <span>p.{cite.page}</span>}
                                </Link>
                              ))}
                            </div>
                          )}
                        </>
                      )
                    ) : (
                      <>
                        {deskCaption(clip, locale) && (
                          <p className={styles.cardCaption}>
                            {deskCaption(clip, locale)}
                          </p>
                        )}
                        <h4 className={styles.cardTitle}>
                          {entry?.title || t("material")}
                        </h4>
                        {entry?.anchor?.selection?.text && (
                          <blockquote className={styles.cardQuote}>
                            {entry.anchor.selection.text}
                          </blockquote>
                        )}
                        {readerHref && (
                          <div className={styles.cardFootRow}>
                            <Link
                              href={readerHref}
                              prefetch={false}
                              className={styles.cardJumpLink}
                              onClick={onCloseDesk}
                            >
                              <span>
                                {clip?.page || entry?.anchor?.page
                                  ? t("jump", {
                                      page:
                                        clip?.page ?? entry?.anchor?.page ?? "",
                                    })
                                  : t("open")}
                              </span>
                              <ArrowUpRight size={13} />
                            </Link>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom-center Quiet Frosted-Glass Organize Capsule */}
      <div
        className={styles.organizeCapsule}
        data-board-organize-capsule="true"
        role="toolbar"
        aria-label={t("arrange")}
      >
        <button
          type="button"
          className={styles.capsuleBtn}
          data-board-action="auto_cluster"
          disabled={!board?.nodes.length || busy || Boolean(editingSynId)}
          onClick={() => void handleOrganize("auto_cluster")}
        >
          {organizingAction === "auto_cluster" ? (
            <LoaderCircle size={14} className="animate-spin" />
          ) : (
            <Sparkles size={14} />
          )}
          <span>{t("groupByTopic")}</span>
        </button>

        <button
          type="button"
          className={styles.capsuleBtn}
          data-board-action="draft_outline"
          disabled={!board?.nodes.length || busy || Boolean(editingSynId)}
          onClick={() => void handleOrganize("draft_outline")}
        >
          {organizingAction === "draft_outline" ? (
            <LoaderCircle size={14} className="animate-spin" />
          ) : (
            <FileText size={14} />
          )}
          <span>{t("generate")}</span>
        </button>

        <span className={styles.capsuleDivider} aria-hidden="true" />

        <button
          type="button"
          className={styles.capsulePrimary}
          data-board-action="start_presentation"
          disabled={!canPresent}
          onClick={handleLaunchPresentation}
        >
          <Play size={14} />
          <span>{t("start")}</span>
        </button>
      </div>

      {/* Bottom-right Pure-Click Zoom & Reset Controls */}
      <div
        className={styles.zoomControls}
        data-board-zoom-controls="true"
        role="group"
        aria-label={t("zoom")}
      >
        <button
          type="button"
          className={styles.zoomBtn}
          aria-label={t("zoomOut")}
          title={t("out")}
          disabled={!board || busy}
          onClick={() => adjustZoom(-0.15)}
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          className={styles.zoomBtn}
          aria-label={t("reset")}
          title={t("resetZoom")}
          disabled={!board || busy}
          onClick={resetZoomTo100}
        >
          {zoomPercent}%
        </button>
        <button
          type="button"
          className={styles.zoomBtn}
          aria-label={t("zoomIn")}
          title={t("in")}
          disabled={!board || busy}
          onClick={() => adjustZoom(0.15)}
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          className={styles.zoomBtn}
          aria-label={t("fit")}
          title={t("fit")}
          disabled={!board || busy}
          onClick={fitAllInView}
        >
          <Maximize2 size={13} />
          <span>{t("fit")}</span>
        </button>
      </div>
    </div>
  );
}
