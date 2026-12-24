"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Minus, Plus, Sparkles, X } from "lucide-react";
import type { Scholar, ScholarEdge } from "@/shared";
import { hasMissingScholarLinks, normalizeOpenAlexId } from "./scholar-context";
import {
  computeFocusedScholarGraphLayout,
  truncateScholarLabel,
  zoomAroundAnchor,
  type Point,
} from "./scholar-graph-layout";
import styles from "./scholar-graph.module.css";

function getMonogram(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

export type NodeLabelObstacle = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  cx: number;
  cy: number;
  radius: number;
};

export function quadraticBezierPoint(
  p1: Point,
  control: Point,
  p2: Point,
  t: number,
): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * p1.x + 2 * mt * t * control.x + t * t * p2.x,
    y: mt * mt * p1.y + 2 * mt * t * control.y + t * t * p2.y,
  };
}

function quadraticBezierTangent(
  p1: Point,
  control: Point,
  p2: Point,
  t: number,
): Point {
  const mt = 1 - t;
  return {
    x: 2 * mt * (control.x - p1.x) + 2 * t * (p2.x - control.x),
    y: 2 * mt * (control.y - p1.y) + 2 * t * (p2.y - control.y),
  };
}

function pointToRectDistance(p: Point, box: NodeLabelObstacle): number {
  const dx = Math.max(box.left - p.x, 0, p.x - box.right);
  const dy = Math.max(box.top - p.y, 0, p.y - box.bottom);
  return Math.hypot(dx, dy);
}

const EDGE_BADGE_HALF_W = 12;
const EDGE_BADGE_HALF_H = 10;

function badgeToLabelBoxGap(p: Point, box: NodeLabelObstacle): number {
  const dx = Math.max(
    box.left - (p.x + EDGE_BADGE_HALF_W),
    0,
    p.x - EDGE_BADGE_HALF_W - box.right,
  );
  const dy = Math.max(
    box.top - (p.y + EDGE_BADGE_HALF_H),
    0,
    p.y - EDGE_BADGE_HALF_H - box.bottom,
  );
  return Math.hypot(dx, dy);
}

const EDGE_BADGE_CANDIDATE_T = [0.5, 0.38, 0.62, 0.32, 0.68, 0.26, 0.74] as const;
const EDGE_BADGE_NORMAL_OFFSETS = [0, 14, -14, 22, -22, 30, -30] as const;
const EDGE_BADGE_MIN_LABEL_CLEARANCE = 26;
const EDGE_BADGE_LABEL_INTRUSION_DIST = 14;

export function computeEdgeBadgePosition(
  p1: Point,
  control: Point,
  p2: Point,
  obstacles: NodeLabelObstacle[],
  placedBadges: Point[] = [],
): { point: Point; t: number } {
  let bestPoint = quadraticBezierPoint(p1, control, p2, 0.5);
  let bestT = 0.5;
  let bestScore = -Infinity;

  const chordDx = p2.x - p1.x;
  const chordDy = p2.y - p1.y;
  const chordLen = Math.hypot(chordDx, chordDy);

  for (const offset of EDGE_BADGE_NORMAL_OFFSETS) {
    for (const t of EDGE_BADGE_CANDIDATE_T) {
      const base = quadraticBezierPoint(p1, control, p2, t);
      let candidate = base;
      if (offset !== 0) {
        const tangent = quadraticBezierTangent(p1, control, p2, t);
        const tangentLen = Math.hypot(tangent.x, tangent.y);
        let nx: number;
        let ny: number;
        if (tangentLen > 1e-4) {
          nx = -tangent.y / tangentLen;
          ny = tangent.x / tangentLen;
        } else if (chordLen > 1e-4) {
          nx = -chordDy / chordLen;
          ny = chordDx / chordLen;
        } else {
          nx = 0;
          ny = -1;
        }
        candidate = {
          x: base.x + nx * offset,
          y: base.y + ny * offset,
        };
      }

      let minLabelDist = Infinity;
      let minBoxGap = Infinity;
      let minCircleClearance = Infinity;
      for (const obs of obstacles) {
        const labelDist = pointToRectDistance(candidate, obs);
        if (labelDist < minLabelDist) minLabelDist = labelDist;
        const boxGap = badgeToLabelBoxGap(candidate, obs);
        if (boxGap < minBoxGap) minBoxGap = boxGap;
        const circleClearance =
          Math.hypot(candidate.x - obs.cx, candidate.y - obs.cy) - obs.radius;
        if (circleClearance < minCircleClearance) {
          minCircleClearance = circleClearance;
        }
      }
      let minBadgeDist = Infinity;
      for (const prev of placedBadges) {
        const d = Math.hypot(candidate.x - prev.x, candidate.y - prev.y);
        if (d < minBadgeDist) minBadgeDist = d;
      }

      const clear =
        minLabelDist >= EDGE_BADGE_MIN_LABEL_CLEARANCE &&
        minBoxGap >= 4 &&
        minCircleClearance >= 14 &&
        minBadgeDist >= 22;
      if (clear) {
        return { point: candidate, t };
      }

      const labelPenalty =
        (minBoxGap <= 0 ? -800 : 0) +
        (minLabelDist < EDGE_BADGE_LABEL_INTRUSION_DIST
          ? -400 - (EDGE_BADGE_LABEL_INTRUSION_DIST - minLabelDist) * 35
          : 0);
      const circlePenalty =
        minCircleClearance < 12 ? -250 - (12 - minCircleClearance) * 20 : 0;
      const badgePenalty =
        minBadgeDist < 22 ? -140 - (22 - minBadgeDist) * 10 : 0;

      const score =
        labelPenalty +
        circlePenalty +
        badgePenalty +
        Math.min(minLabelDist, 40) * 2 +
        Math.min(minBoxGap, 24) * 1.5 +
        Math.min(minCircleClearance, 24) +
        Math.min(minBadgeDist, 26) * 0.5 -
        Math.abs(offset) * 0.35 -
        Math.abs(t - 0.5) * 6;
      if (score > bestScore) {
        bestScore = score;
        bestPoint = candidate;
        bestT = t;
      }
    }
  }

  return { point: bestPoint, t: bestT };
}

function estimateLabelWidth(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 255 ? 12.5 : 7.1;
  }
  return Math.max(54, Math.ceil(units + 16));
}

function resolveScholarKey(
  rawId: string,
  byId: Map<string, Scholar>,
  byOpenAlex: Map<string, Scholar>,
): string | null {
  const direct = byId.get(rawId);
  if (direct) return direct.id;
  const norm = normalizeOpenAlexId(rawId);
  const byOa = byOpenAlex.get(norm);
  if (byOa) return byOa.id;
  return null;
}

export function ScholarGraph({
  nodes,
  edges,
  onSelectNode,
  onEnrichAll,
  enrichingAll,
}: {
  nodes: Scholar[];
  edges: ScholarEdge[];
  onSelectNode: (scholar: Scholar) => void;
  onEnrichAll: () => void;
  enrichingAll: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);

  const [viewport, setViewport] = useState<{ zoom: number; pan: Point }>({
    zoom: 1,
    pan: { x: 0, y: 0 },
  });
  const [dragOverrides, setDragOverrides] = useState<Record<string, Point>>({});
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  const dragStateRef = useRef<
    | {
        kind: "node";
        nodeId: string;
        startClient: Point;
        originNode: Point;
        moved: boolean;
      }
    | {
        kind: "pan";
        startClient: Point;
        originPan: Point;
      }
    | null
  >(null);
  const handledPointerSelectRef = useRef<string | null>(null);
  const lastDragMovedRef = useRef(false);

  const { byId, resolvedEdges, degreeMap, neighborMap } = useMemo(() => {
    const idMap = new Map<string, Scholar>();
    const oaMap = new Map<string, Scholar>();
    for (const n of nodes) {
      idMap.set(n.id, n);
      oaMap.set(normalizeOpenAlexId(n.openAlexId), n);
    }

    const mappedEdges: Array<{
      edge: ScholarEdge;
      source: string;
      target: string;
    }> = [];
    const deg = new Map<string, number>();
    const neigh = new Map<string, Set<string>>();

    for (const edge of edges) {
      const s = resolveScholarKey(edge.sourceScholarId, idMap, oaMap);
      const t = resolveScholarKey(edge.targetScholarId, idMap, oaMap);
      if (!s || !t || s === t) continue;
      mappedEdges.push({ edge, source: s, target: t });
      deg.set(s, (deg.get(s) ?? 0) + 1);
      deg.set(t, (deg.get(t) ?? 0) + 1);
      if (!neigh.has(s)) neigh.set(s, new Set());
      if (!neigh.has(t)) neigh.set(t, new Set());
      neigh.get(s)!.add(t);
      neigh.get(t)!.add(s);
    }

    return {
      byId: idMap,
      resolvedEdges: mappedEdges,
      degreeMap: deg,
      neighborMap: neigh,
    };
  }, [edges, nodes]);

  const layout = useMemo(
    () =>
      computeFocusedScholarGraphLayout(
        nodes,
        resolvedEdges.map((r) => ({
          source: r.source,
          target: r.target,
          weight: r.edge.weight,
        })),
      ),
    [nodes, resolvedEdges],
  );

  const canvasNodes = useMemo(() => {
    if (!layout.hasConnectedSubgraph) return nodes;
    const connectedSet = new Set(layout.connectedIds);
    return nodes.filter((n) => connectedSet.has(n.id));
  }, [layout.connectedIds, layout.hasConnectedSubgraph, nodes]);

  const isolatedScholars = useMemo(() => {
    if (!layout.hasConnectedSubgraph || layout.isolatedIds.length === 0) {
      return [];
    }
    return layout.isolatedIds
      .map((id) => byId.get(id))
      .filter((s): s is Scholar => Boolean(s));
  }, [byId, layout.hasConnectedSubgraph, layout.isolatedIds]);

  const canvasW = layout.width;
  const canvasH = layout.height;

  const clientToSvgPoint = useCallback(
    (clientX: number, clientY: number): Point => {
      const svg = svgRef.current;
      if (!svg) return layout.focalCenter;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return layout.focalCenter;
      const scale = Math.min(rect.width / canvasW, rect.height / canvasH);
      const renderedW = canvasW * scale;
      const renderedH = canvasH * scale;
      const offsetX = (rect.width - renderedW) / 2;
      const offsetY = (rect.height - renderedH) / 2;
      return {
        x: (clientX - rect.left - offsetX) / scale,
        y: (clientY - rect.top - offsetY) / scale,
      };
    },
    [canvasH, canvasW, layout.focalCenter],
  );

  // Smooth mouse-wheel zoom anchored directly at cursor position
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      const anchor = clientToSvgPoint(event.clientX, event.clientY);
      const step = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setViewport((prev) =>
        zoomAroundAnchor({
          zoom: prev.zoom,
          pan: prev.pan,
          nextZoom: prev.zoom * step,
          anchor,
        }),
      );
    }
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [clientToSvgPoint]);

  function zoomByStep(delta: number) {
    setViewport((prev) => {
      const screenAnchor: Point = {
        x: layout.focalCenter.x * prev.zoom + prev.pan.x,
        y: layout.focalCenter.y * prev.zoom + prev.pan.y,
      };
      // Keep zoom anchor comfortably within the visible SVG frame so nodes never clip out
      const clampedAnchor: Point = {
        x: Math.max(canvasW * 0.2, Math.min(canvasW * 0.8, screenAnchor.x)),
        y: Math.max(canvasH * 0.22, Math.min(canvasH * 0.78, screenAnchor.y)),
      };
      return zoomAroundAnchor({
        zoom: prev.zoom,
        pan: prev.pan,
        nextZoom: prev.zoom + delta,
        anchor: clampedAnchor,
      });
    });
  }

  function getNodePos(nodeId: string): Point {
    return (
      dragOverrides[nodeId] ??
      layout.positions[nodeId] ?? { x: canvasW / 2, y: canvasH / 2 }
    );
  }

  function svgDelta(dxPx: number, dyPx: number): Point {
    const svg = svgRef.current;
    if (!svg) return { x: dxPx / viewport.zoom, y: dyPx / viewport.zoom };
    const rect = svg.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvasW / rect.width : 1;
    const scaleY = rect.height > 0 ? canvasH / rect.height : 1;
    const uniformScale = Math.max(scaleX, scaleY);
    return {
      x: (dxPx * uniformScale) / viewport.zoom,
      y: (dyPx * uniformScale) / viewport.zoom,
    };
  }

  function handleCanvasPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    if (
      (e.target as Element).closest("[data-graph-node],[data-graph-edge]")
    ) {
      return;
    }
    setSelectedEdgeId(null);
    dragStateRef.current = {
      kind: "pan",
      startClient: { x: e.clientX, y: e.clientY },
      originPan: { ...viewport.pan },
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without an active pointerId
    }
  }

  function handleNodePointerDown(
    e: React.PointerEvent<SVGGElement>,
    node: Scholar,
  ) {
    e.stopPropagation();
    handledPointerSelectRef.current = null;
    lastDragMovedRef.current = false;
    const current = getNodePos(node.id);
    dragStateRef.current = {
      kind: "node",
      nodeId: node.id,
      startClient: { x: e.clientX, y: e.clientY },
      originNode: { ...current },
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without an active pointerId
    }
  }

  function handlePointerMove(e: React.PointerEvent) {
    const state = dragStateRef.current;
    if (!state) return;
    const dxPx = e.clientX - state.startClient.x;
    const dyPx = e.clientY - state.startClient.y;

    if (state.kind === "node") {
      if (Math.hypot(dxPx, dyPx) > 4) {
        state.moved = true;
      }
      const delta = svgDelta(dxPx, dyPx);
      setDragOverrides((prev) => ({
        ...prev,
        [state.nodeId]: {
          x: Math.max(48, Math.min(canvasW - 48, state.originNode.x + delta.x)),
          y: Math.max(48, Math.min(canvasH - 48, state.originNode.y + delta.y)),
        },
      }));
    } else {
      const svg = svgRef.current;
      const rect = svg?.getBoundingClientRect();
      const scaleX = rect && rect.width > 0 ? canvasW / rect.width : 1;
      const scaleY = rect && rect.height > 0 ? canvasH / rect.height : 1;
      const uniformScale = Math.max(scaleX, scaleY);
      setViewport((prev) => ({
        ...prev,
        pan: {
          x: state.originPan.x + dxPx * uniformScale,
          y: state.originPan.y + dyPx * uniformScale,
        },
      }));
    }
  }

  function handlePointerUp(
    e?: React.PointerEvent,
    node?: Scholar,
  ) {
    if (node) e?.stopPropagation();
    const state = dragStateRef.current;
    dragStateRef.current = null;
    if (state?.kind === "node") {
      lastDragMovedRef.current = state.moved;
      if (!state.moved && node && state.nodeId === node.id) {
        handledPointerSelectRef.current = node.id;
        setSelectedEdgeId(null);
        onSelectNode(node);
      }
    }
  }

  function handlePointerCancel() {
    dragStateRef.current = null;
  }

  function handleNodeClick(
    e: React.MouseEvent<SVGGElement>,
    node: Scholar,
  ) {
    e.stopPropagation();
    if (handledPointerSelectRef.current === node.id) {
      handledPointerSelectRef.current = null;
      return;
    }
    if (lastDragMovedRef.current) {
      lastDragMovedRef.current = false;
      return;
    }
    setSelectedEdgeId(null);
    onSelectNode(node);
  }

  function resetView() {
    setViewport({ zoom: 1, pan: { x: 0, y: 0 } });
    setDragOverrides({});
    setSelectedEdgeId(null);
  }

  const selectedEdgeEntry = useMemo(
    () => resolvedEdges.find((r) => r.edge.id === selectedEdgeId) ?? null,
    [resolvedEdges, selectedEdgeId],
  );

  const egoNeighbors = hoveredId
    ? (neighborMap.get(hoveredId) ?? new Set<string>())
    : null;

  const nodeObstacles: NodeLabelObstacle[] = canvasNodes.map((node) => {
    const p = getNodePos(node.id);
    const degree = degreeMap.get(node.id) ?? 0;
    const radius = 24 + Math.min(6, degree * 1.8);
    const displayLabel = truncateScholarLabel(node.displayName, 22);
    const pillW = estimateLabelWidth(displayLabel);
    const pillY = radius + 8;
    return {
      left: p.x - pillW / 2,
      right: p.x + pillW / 2,
      top: p.y + pillY,
      bottom: p.y + pillY + 21,
      cx: p.x,
      cy: p.y,
      radius,
    };
  });

  const renderedEdges = (() => {
    const placedBadges: Point[] = [];
    return resolvedEdges.map(({ edge, source, target }) => {
      const p1 = getNodePos(source);
      const p2 = getNodePos(target);
      const mx = (p1.x + p2.x) / 2;
      const my = (p1.y + p2.y) / 2;
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const norm = Math.hypot(dx, dy) || 1;
      const curveOffset = Math.min(20, norm * 0.08);
      const control = {
        x: mx - (dy / norm) * curveOffset,
        y: my + (dx / norm) * curveOffset,
      };
      const d = `M ${p1.x} ${p1.y} Q ${control.x} ${control.y} ${p2.x} ${p2.y}`;
      const badgePos = computeEdgeBadgePosition(
        p1,
        control,
        p2,
        nodeObstacles,
        placedBadges,
      );
      placedBadges.push(badgePos.point);
      return { edge, source, target, d, badgePos };
    });
  })();

  return (
    <div className={styles.stage} data-scholar-graph="true">
      {/* Floating Zoom Controls */}
      <div className={styles.zoomControls} role="group" aria-label="图谱缩放控制">
        <button
          type="button"
          className={styles.zoomBtn}
          aria-label="缩小图谱"
          onClick={() => zoomByStep(-0.22)}
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          className={styles.zoomReset}
          onClick={resetView}
        >
          重置
        </button>
        <button
          type="button"
          className={styles.zoomBtn}
          aria-label="放大图谱"
          onClick={() => zoomByStep(0.22)}
        >
          <Plus size={14} />
        </button>
      </div>

      {/* Main Interactive SVG Canvas (Focused Connected Subgraph) */}
      <svg
        ref={svgRef}
        className={styles.svg}
        viewBox={`0 0 ${canvasW} ${canvasH}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="学者合著关系图谱"
        data-scholar-graph-svg="true"
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => handlePointerUp(e)}
        onPointerCancel={handlePointerCancel}
      >
        <g
          transform={`translate(${viewport.pan.x}, ${viewport.pan.y}) scale(${viewport.zoom})`}
        >
          {/* Co-Authorship Edges (rendered strictly below the nodes layer) */}
          <g data-graph-edges-layer="true">
            {renderedEdges.map(({ edge, source, target, d, badgePos }) => {
              const isSelected = selectedEdgeId === edge.id;
              const isEdgeHovered = hoveredEdgeId === edge.id;
              const isHighlighted =
                isSelected ||
                isEdgeHovered ||
                (hoveredId !== null &&
                  (source === hoveredId || target === hoveredId));
              const isDimmed =
                (hoveredId !== null || hoveredEdgeId !== null) && !isHighlighted;
              const strokeW = Math.min(
                4.8,
                1.8 + Math.max(1, edge.weight) * 0.65,
              );

              return (
                <g
                  key={edge.id}
                  data-graph-edge={edge.id}
                  data-edge-highlighted={isHighlighted ? "true" : "false"}
                  className={styles.edgeGroup}
                  style={{ opacity: isDimmed ? 0.14 : 1 }}
                  onPointerEnter={() => setHoveredEdgeId(edge.id)}
                  onPointerLeave={() =>
                    setHoveredEdgeId((curr) => (curr === edge.id ? null : curr))
                  }
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedEdgeId(edge.id);
                  }}
                >
                  <path
                    d={d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={14}
                    className={styles.edgeHitPath}
                  />
                  <path
                    d={d}
                    fill="none"
                    className={
                      isSelected
                        ? `${styles.edgePath} ${styles.edgePathActive}`
                        : isHighlighted
                          ? `${styles.edgePath} ${styles.edgePathHover}`
                          : styles.edgePath
                    }
                    strokeWidth={strokeW}
                    strokeLinecap="round"
                  />
                  <g
                    transform={`translate(${badgePos.point.x}, ${badgePos.point.y})`}
                    data-graph-edge-badge={edge.id}
                    data-badge-t={String(badgePos.t)}
                    className={
                      isHighlighted
                        ? `${styles.edgeBadge} ${styles.edgeBadgeActive}`
                        : styles.edgeBadge
                    }
                  >
                    <g className={styles.edgeBadgeScale}>
                      <rect
                        x={-11}
                        y={-9}
                        width={22}
                        height={18}
                        rx={9}
                        className={styles.edgeWeightBg}
                      />
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        className={styles.edgeWeightText}
                      >
                        {edge.weight}
                      </text>
                    </g>
                  </g>
                </g>
              );
            })}
          </g>

          {/* Scholar Nodes (rendered strictly above edges so avatar + label capsule always capture clicks) */}
          <g data-graph-nodes-layer="true">
            {canvasNodes.map((node) => {
              const p = getNodePos(node.id);
              const degree = degreeMap.get(node.id) ?? 0;
              const radius = 24 + Math.min(6, degree * 1.8);
              const isFollowed = Boolean(node.followedAt);
              const missingLinks = hasMissingScholarLinks(node);
              const isHovered = hoveredId === node.id;
              const isNeighbor = egoNeighbors?.has(node.id) ?? false;
              const isDimmed = hoveredId !== null && !isHovered && !isNeighbor;
              const displayLabel = truncateScholarLabel(node.displayName, 22);
              const pillW = estimateLabelWidth(displayLabel);
              const pillY = radius + 8;
              const cleanNodeId = normalizeOpenAlexId(node.openAlexId);
              const bridgeHalfW = Math.max(16, Math.min(radius, pillW / 2) * 0.72);

              return (
                <g
                  key={node.id}
                  data-graph-node={cleanNodeId}
                  data-connected-node="true"
                  transform={`translate(${p.x}, ${p.y})`}
                  className={styles.nodeGroup}
                  style={{ opacity: isDimmed ? 0.2 : 1 }}
                  onPointerEnter={() => setHoveredId(node.id)}
                  onPointerLeave={() =>
                    setHoveredId((curr) => (curr === node.id ? null : curr))
                  }
                  onPointerDown={(e) => handleNodePointerDown(e, node)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={(e) => handlePointerUp(e, node)}
                  onPointerCancel={handlePointerCancel}
                  onClick={(e) => handleNodeClick(e, node)}
                >
                  <title>
                    {node.displayName}
                    {node.affiliation ? ` · ${node.affiliation}` : ""}
                    {missingLinks ? "（待补充外链）" : ""}
                  </title>
                  {isFollowed && (
                    <circle
                      r={radius + 4}
                      className={styles.followedHalo}
                    />
                  )}
                  <circle
                    r={radius}
                    className={
                      isFollowed
                        ? `${styles.nodeCircle} ${styles.nodeCircleFollowed}`
                        : styles.nodeCircle
                    }
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    className={
                      isFollowed
                        ? `${styles.nodeMonogram} ${styles.nodeMonogramFollowed}`
                        : styles.nodeMonogram
                    }
                  >
                    {getMonogram(node.displayName)}
                  </text>
                  {missingLinks && (
                    <circle
                      cx={radius * 0.72}
                      cy={-radius * 0.72}
                      r={5.5}
                      className={styles.missingDot}
                      data-missing-link-dot="true"
                    />
                  )}
                  {/* Transparent bridge keeps circle-to-pill gap inside the node hit area */}
                  <rect
                    x={-bridgeHalfW}
                    y={radius - 2}
                    width={bridgeHalfW * 2}
                    height={pillY - radius + 4}
                    fill="transparent"
                    className={styles.nodeHitBridge}
                  />
                  {/* Soft translucent label backdrop prevents co-authorship lines from obscuring text */}
                  <g
                    transform={`translate(0, ${pillY})`}
                    data-graph-node-label={cleanNodeId}
                  >
                    <rect
                      x={-pillW / 2}
                      y={0}
                      width={pillW}
                      height={21}
                      rx={10.5}
                      className={styles.nodeLabelPill}
                    />
                    <text
                      x={0}
                      y={10.5}
                      textAnchor="middle"
                      dominantBaseline="central"
                      className={styles.nodeLabel}
                      data-graph-node-label-text={cleanNodeId}
                    >
                      {displayLabel}
                    </text>
                  </g>
                </g>
              );
            })}
          </g>
        </g>
      </svg>

      {/* Compact Clickable Tray for Isolated Scholars (No Co-Authorship Edges Yet) */}
      {isolatedScholars.length > 0 && (
        <section
          className={styles.isolatedTray}
          aria-label="暂无合著连线的学者"
          data-isolated-scholars-tray="true"
        >
          <div className={styles.isolatedTrayHeader}>
            <span className={styles.isolatedTrayTitle}>
              暂无合著连线的学者（{isolatedScholars.length}）
            </span>
            <span className={styles.isolatedTrayHint}>
              点击查看档案与近期代表作
            </span>
          </div>
          <div className={styles.isolatedTrayList}>
            {isolatedScholars.map((scholar) => {
              const cleanId = normalizeOpenAlexId(scholar.openAlexId);
              const missingLinks = hasMissingScholarLinks(scholar);
              const isFollowed = Boolean(scholar.followedAt);
              return (
                <button
                  key={scholar.id}
                  type="button"
                  className={styles.isolatedChip}
                  data-graph-node={cleanId}
                  data-isolated-scholar="true"
                  data-followed={isFollowed ? "true" : "false"}
                  title={
                    scholar.affiliation
                      ? `${scholar.displayName} · ${scholar.affiliation}`
                      : scholar.displayName
                  }
                  onClick={() => onSelectNode(scholar)}
                >
                  <span
                    className={
                      isFollowed
                        ? `${styles.isolatedAvatar} ${styles.isolatedAvatarFollowed}`
                        : styles.isolatedAvatar
                    }
                    aria-hidden="true"
                  >
                    {getMonogram(scholar.displayName)}
                  </span>
                  <span className={styles.isolatedName}>
                    {scholar.displayName}
                  </span>
                  {missingLinks && (
                    <span
                      className={styles.isolatedMissingDot}
                      title="待补充外链"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Selected Co-Authorship Edge Shared Works Popover Card */}
      {selectedEdgeEntry && (
        <div
          className={styles.edgeCard}
          role="region"
          aria-label="共同发表论文列表"
          data-edge-card="true"
        >
          <div className={styles.edgeCardHeader}>
            <div>
              <strong className={styles.edgeCardTitle}>
                {byId.get(selectedEdgeEntry.source)?.displayName} ↔{" "}
                {byId.get(selectedEdgeEntry.target)?.displayName}
              </strong>
              <span className={styles.edgeCardMeta}>
                共同发表 {selectedEdgeEntry.edge.weight} 篇论文
              </span>
            </div>
            <button
              type="button"
              className="icon"
              aria-label="关闭合著详情"
              onClick={() => setSelectedEdgeId(null)}
            >
              <X size={15} />
            </button>
          </div>

          {selectedEdgeEntry.edge.sharedWorks.length > 0 ? (
            <ul className={styles.sharedList}>
              {selectedEdgeEntry.edge.sharedWorks.map((w, idx) => (
                <li key={`${w.title}-${idx}`} className={styles.sharedItem}>
                  <span className={styles.sharedTitle}>{w.title}</span>
                  <div className={styles.sharedMeta}>
                    {w.venue && <span>{w.venue}</span>}
                    {w.year && <span>{w.year}</span>}
                    {w.doi && (
                      <a
                        href={`https://doi.org/${w.doi}`}
                        target="_blank"
                        rel="noreferrer"
                        className={styles.sharedLink}
                      >
                        DOI
                        <ArrowUpRight size={11} />
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">暂未记录具体共同论文标题。</p>
          )}
        </div>
      )}

      {/* Bottom Legend + Empty Edges Hint */}
      <div className={styles.footerBar}>
        <div className={styles.legend}>
          <span className={styles.legendItem}>
            <span className={styles.legendRing} />
            已关注学者
          </span>
          <span className={styles.legendItem}>
            <span className={styles.legendAmber} />
            待补充外链
          </span>
          {resolvedEdges.length > 0 && (
            <span className={styles.legendItem}>
              滚轮缩放 · 点击连线看合著 · 拖拽节点调整位置
            </span>
          )}
        </div>

        {resolvedEdges.length === 0 && (
          <div className={styles.emptyEdgesHint}>
            <span>
              点击「自动补全外链与关系」或收藏更多合著论文后，将自动连线学者合作关系
            </span>
            <button
              type="button"
              className={styles.hintBtn}
              disabled={enrichingAll}
              onClick={onEnrichAll}
            >
              <Sparkles size={12} />
              立即补全
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
