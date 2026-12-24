export type Point = { x: number; y: number };

export type GraphLayoutNode = {
  id: string;
  openAlexId: string;
  displayName: string;
  group: string;
  followedAt: string | null;
  citedByCount: number | null;
};

export type GraphLayoutEdge = {
  source: string;
  target: string;
  weight: number;
};

export type GraphLayoutResult = {
  positions: Record<string, Point>;
  width: number;
  height: number;
};

export const BASE_GRAPH_W = 960;
export const BASE_GRAPH_H = 540;
export const MIN_NODE_SPACING = 118;

const PAD_X = 96;
const PAD_Y_TOP = 72;
const PAD_Y_BOTTOM = 88;
const COMPONENT_NODE_ARC = 142;
const FOLLOWED_RING_ARC = 128;
const OUTER_RING_ARC = 126;
const RING_RADIAL_GAP = 132;
const MAX_RING_NODES = 20;

export function truncateScholarLabel(name: string, max = 16): string {
  const trimmed = name.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max).trimEnd()}…`;
}

function ellipsePerimeter(rx: number, ry: number): number {
  const sum = rx + ry;
  if (sum <= 0) return 0;
  const diff = rx - ry;
  const h = (diff * diff) / (sum * sum);
  return Math.PI * sum * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
}

function sampleEllipseEqualArc(
  count: number,
  rx: number,
  ry: number,
  startAngle: number,
): Point[] {
  if (count <= 0) return [];
  if (count === 1) {
    return [{ x: rx * Math.cos(startAngle), y: ry * Math.sin(startAngle) }];
  }

  const steps = 720;
  const angles = new Array<number>(steps + 1);
  const cum = new Array<number>(steps + 1);
  cum[0] = 0;
  angles[0] = startAngle;

  let prevX = rx * Math.cos(startAngle);
  let prevY = ry * Math.sin(startAngle);
  for (let s = 1; s <= steps; s++) {
    const theta = startAngle + (Math.PI * 2 * s) / steps;
    const x = rx * Math.cos(theta);
    const y = ry * Math.sin(theta);
    angles[s] = theta;
    cum[s] = cum[s - 1]! + Math.hypot(x - prevX, y - prevY);
    prevX = x;
    prevY = y;
  }

  const totalLen = cum[steps] || 1;
  const pts: Point[] = [];
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    const target = (totalLen * i) / count;
    while (cursor < steps - 1 && cum[cursor + 1]! < target) {
      cursor++;
    }
    const segStart = cum[cursor]!;
    const segEnd = cum[cursor + 1]!;
    const frac = segEnd > segStart ? (target - segStart) / (segEnd - segStart) : 0;
    const theta = angles[cursor]! + frac * (angles[cursor + 1]! - angles[cursor]!);
    pts.push({
      x: rx * Math.cos(theta),
      y: ry * Math.sin(theta),
    });
  }
  return pts;
}

function fitEllipseRadii(
  count: number,
  minArc: number,
  minRx: number,
  minRy: number,
  aspect: number,
  startAngle: number,
): { rx: number; ry: number; points: Point[] } {
  let rx = Math.max(minRx, minRy / aspect);
  let ry = Math.max(minRy, rx * aspect);

  if (count === 2) {
    rx = Math.max(rx, minArc * 0.65);
    ry = Math.max(ry, rx * aspect);
    return {
      rx,
      ry,
      points: sampleEllipseEqualArc(2, rx, ry, startAngle),
    };
  }

  if (count >= 3) {
    const neededPerimeter = count * minArc * 1.06;
    const currentPerimeter = ellipsePerimeter(rx, ry);
    if (currentPerimeter < neededPerimeter) {
      const scale = neededPerimeter / Math.max(1, currentPerimeter);
      rx *= scale;
      ry *= scale;
    }

    for (let guard = 0; guard < 8; guard++) {
      const pts = sampleEllipseEqualArc(count, rx, ry, startAngle);
      let minChord = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        minChord = Math.min(minChord, Math.hypot(a.x - b.x, a.y - b.y));
      }
      if (minChord >= minArc) {
        return { rx, ry, points: pts };
      }
      const boost = (minArc / Math.max(1, minChord)) * 1.02;
      rx *= boost;
      ry *= boost;
    }
  }

  return {
    rx,
    ry,
    points: sampleEllipseEqualArc(count, rx, ry, startAngle),
  };
}

function compareUnconnected(a: GraphLayoutNode, b: GraphLayoutNode): number {
  const groupOrder =
    (a.group === "primary" ? 0 : 1) - (b.group === "primary" ? 0 : 1);
  if (groupOrder !== 0) return groupOrder;
  const citeDiff = (b.citedByCount ?? -1) - (a.citedByCount ?? -1);
  if (citeDiff !== 0) return citeDiff;
  const nameDiff = a.displayName.localeCompare(b.displayName);
  if (nameDiff !== 0) return nameDiff;
  return a.openAlexId.localeCompare(b.openAlexId);
}

function layoutSingleComponent(
  members: GraphLayoutNode[],
  degree: Map<string, number>,
): { local: Map<string, Point>; hw: number; hh: number } {
  const local = new Map<string, Point>();
  const m = members.length;

  if (m === 1) {
    local.set(members[0]!.id, { x: 0, y: 0 });
    return { local, hw: 0, hh: 0 };
  }

  if (m === 2) {
    local.set(members[0]!.id, { x: -80, y: 0 });
    local.set(members[1]!.id, { x: 80, y: 0 });
    return { local, hw: 80, hh: 0 };
  }

  const topDeg = degree.get(members[0]!.id) ?? 0;
  const useHub = m >= 5 && topDeg >= Math.ceil((m - 1) * 0.65);

  if (useHub) {
    local.set(members[0]!.id, { x: 0, y: 0 });
    const rest = members.slice(1);
    const ring = fitEllipseRadii(
      rest.length,
      COMPONENT_NODE_ARC,
      138,
      118,
      0.82,
      -Math.PI / 2,
    );
    rest.forEach((node, idx) => {
      local.set(node.id, ring.points[idx]!);
    });
  } else {
    const ring = fitEllipseRadii(
      m,
      COMPONENT_NODE_ARC,
      86,
      74,
      0.84,
      -Math.PI / 2,
    );
    members.forEach((node, idx) => {
      local.set(node.id, ring.points[idx]!);
    });
  }

  let hw = 0;
  let hh = 0;
  for (const p of local.values()) {
    hw = Math.max(hw, Math.abs(p.x));
    hh = Math.max(hh, Math.abs(p.y));
  }
  return { local, hw, hh };
}

function chunkIntoRings<T>(items: T[], maxPerRing: number): T[][] {
  if (items.length <= maxPerRing) return [items];
  const ringCount = Math.ceil(items.length / maxPerRing);
  const rings: T[][] = [];
  let offset = 0;
  for (let r = 0; r < ringCount; r++) {
    const remaining = items.length - offset;
    const ringsLeft = ringCount - r;
    const take = Math.ceil(remaining / ringsLeft);
    rings.push(items.slice(offset, offset + take));
    offset += take;
  }
  return rings;
}

/**
 * Deterministic, collision-free concentric-cluster layout:
 *  1. Connected co-authorship components sit cleanly in the inner focal zone.
 *  2. Followed scholars without edges sit evenly around an inner spacious ring (>= 125px arc).
 *  3. Other curated/harvested scholars sit evenly around spacious outer ring(s) (>= 120px spacing).
 *  4. Unclamped pairwise collision-separation guarantees every node pair stays >= 118px apart.
 *  5. Dynamic viewBox expands smoothly to fit all nodes with comfortable label margins.
 */
export function computeScholarGraphLayout(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
): GraphLayoutResult {
  if (nodes.length === 0) {
    return { positions: {}, width: BASE_GRAPH_W, height: BASE_GRAPH_H };
  }

  if (nodes.length === 1) {
    return {
      positions: {
        [nodes[0]!.id]: { x: BASE_GRAPH_W / 2, y: BASE_GRAPH_H / 2 - 4 },
      },
      width: BASE_GRAPH_W,
      height: BASE_GRAPH_H,
    };
  }

  const nodeById = new Map<string, GraphLayoutNode>();
  for (const n of nodes) nodeById.set(n.id, n);

  const adj = new Map<string, Set<string>>();
  const degree = new Map<string, number>();
  const edgeWeightSum = new Map<string, number>();

  for (const e of edges) {
    if (!nodeById.has(e.source) || !nodeById.has(e.target) || e.source === e.target) {
      continue;
    }
    if (!adj.has(e.source)) adj.set(e.source, new Set());
    if (!adj.has(e.target)) adj.set(e.target, new Set());
    if (!adj.get(e.source)!.has(e.target)) {
      adj.get(e.source)!.add(e.target);
      adj.get(e.target)!.add(e.source);
      degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
      degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
    }
    edgeWeightSum.set(e.source, (edgeWeightSum.get(e.source) ?? 0) + e.weight);
    edgeWeightSum.set(e.target, (edgeWeightSum.get(e.target) ?? 0) + e.weight);
  }

  // 1. Extract connected components (nodes with degree >= 1)
  const visited = new Set<string>();
  const components: Array<{ members: GraphLayoutNode[]; totalWeight: number }> = [];

  for (const n of nodes) {
    if ((degree.get(n.id) ?? 0) === 0 || visited.has(n.id)) continue;
    const queue = [n.id];
    visited.add(n.id);
    const compNodes: GraphLayoutNode[] = [];
    let weightSum = 0;

    while (queue.length > 0) {
      const curr = queue.shift()!;
      const currNode = nodeById.get(curr)!;
      compNodes.push(currNode);
      weightSum += edgeWeightSum.get(curr) ?? 0;
      for (const next of adj.get(curr) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }

    compNodes.sort(
      (a, b) =>
        (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) ||
        Number(Boolean(b.followedAt)) - Number(Boolean(a.followedAt)) ||
        (b.citedByCount ?? -1) - (a.citedByCount ?? -1) ||
        a.displayName.localeCompare(b.displayName) ||
        a.openAlexId.localeCompare(b.openAlexId),
    );

    components.push({ members: compNodes, totalWeight: weightSum / 2 });
  }

  components.sort(
    (a, b) =>
      b.members.length - a.members.length ||
      b.totalWeight - a.totalWeight ||
      a.members[0]!.displayName.localeCompare(b.members[0]!.displayName),
  );

  const unconnectedFollowed = nodes
    .filter((n) => (degree.get(n.id) ?? 0) === 0 && Boolean(n.followedAt))
    .sort(compareUnconnected);

  const unconnectedOthers = nodes
    .filter((n) => (degree.get(n.id) ?? 0) === 0 && !n.followedAt)
    .sort(compareUnconnected);

  const pos = new Map<string, Point>();
  let innerRx = 0;
  let innerRy = 0;
  let hasPlacedInner = false;

  // Tier 1: Connected components in focal center
  if (components.length > 0) {
    hasPlacedInner = true;
    const laidOut = components.map((c) => layoutSingleComponent(c.members, degree));

    if (laidOut.length === 1) {
      for (const [id, p] of laidOut[0]!.local) {
        pos.set(id, { ...p });
      }
    } else if (laidOut.length === 2) {
      const gap = 148;
      const totalSpan = laidOut[0]!.hw + laidOut[1]!.hw + gap;
      const leftCenter = -totalSpan / 2 + laidOut[0]!.hw;
      const rightCenter = totalSpan / 2 - laidOut[1]!.hw;
      for (const [id, p] of laidOut[0]!.local) {
        pos.set(id, { x: p.x + leftCenter, y: p.y });
      }
      for (const [id, p] of laidOut[1]!.local) {
        pos.set(id, { x: p.x + rightCenter, y: p.y });
      }
    } else {
      const maxSpan = laidOut.reduce(
        (acc, c) => Math.max(acc, Math.hypot(c.hw, c.hh)),
        0,
      );
      const compSpacing = maxSpan * 2 + 148;
      const ring = fitEllipseRadii(
        laidOut.length,
        compSpacing,
        compSpacing * 0.55,
        compSpacing * 0.44,
        0.78,
        -Math.PI / 2,
      );
      laidOut.forEach((comp, idx) => {
        const center = ring.points[idx]!;
        for (const [id, p] of comp.local) {
          pos.set(id, { x: p.x + center.x, y: p.y + center.y });
        }
      });
    }

    for (const p of pos.values()) {
      innerRx = Math.max(innerRx, Math.abs(p.x));
      innerRy = Math.max(innerRy, Math.abs(p.y));
    }
  }

  // Tier 2: Unconnected followed scholars on inner spacious ring(s)
  if (unconnectedFollowed.length > 0) {
    if (!hasPlacedInner && unconnectedFollowed.length === 1) {
      pos.set(unconnectedFollowed[0]!.id, { x: 0, y: 0 });
      hasPlacedInner = true;
    } else if (!hasPlacedInner && unconnectedFollowed.length === 2) {
      pos.set(unconnectedFollowed[0]!.id, { x: -88, y: 0 });
      pos.set(unconnectedFollowed[1]!.id, { x: 88, y: 0 });
      innerRx = 88;
      innerRy = 0;
      hasPlacedInner = true;
    } else {
      const rings = chunkIntoRings(unconnectedFollowed, MAX_RING_NODES);
      for (let r = 0; r < rings.length; r++) {
        const slice = rings[r]!;
        const minRx = hasPlacedInner ? innerRx + RING_RADIAL_GAP : 146;
        const minRy = hasPlacedInner ? innerRy + RING_RADIAL_GAP * 0.92 : 100;
        const startAngle = -Math.PI / 2 + (r % 2 === 1 ? Math.PI / Math.max(slice.length, 3) : 0);
        const fitted = fitEllipseRadii(
          slice.length,
          FOLLOWED_RING_ARC,
          minRx,
          minRy,
          0.66,
          startAngle,
        );
        slice.forEach((node, idx) => {
          pos.set(node.id, fitted.points[idx]!);
        });
        innerRx = Math.max(innerRx, fitted.rx);
        innerRy = Math.max(innerRy, fitted.ry);
        hasPlacedInner = true;
      }
    }
  }

  // Tier 3: Other curated / harvested scholars on outer spacious ring(s)
  if (unconnectedOthers.length > 0) {
    if (!hasPlacedInner && unconnectedOthers.length === 1) {
      pos.set(unconnectedOthers[0]!.id, { x: 0, y: 0 });
    } else if (!hasPlacedInner && unconnectedOthers.length === 2) {
      pos.set(unconnectedOthers[0]!.id, { x: -88, y: 0 });
      pos.set(unconnectedOthers[1]!.id, { x: 88, y: 0 });
    } else {
      const rings = chunkIntoRings(unconnectedOthers, MAX_RING_NODES);
      for (let r = 0; r < rings.length; r++) {
        const slice = rings[r]!;
        const minRx = hasPlacedInner ? innerRx + RING_RADIAL_GAP : 146;
        const minRy = hasPlacedInner ? innerRy + RING_RADIAL_GAP * 0.92 : 100;
        const stagger = hasPlacedInner
          ? Math.PI / Math.max(slice.length, 3) + (r % 2) * 0.2
          : 0;
        const fitted = fitEllipseRadii(
          slice.length,
          OUTER_RING_ARC,
          minRx,
          minRy,
          0.64,
          -Math.PI / 2 + stagger,
        );
        slice.forEach((node, idx) => {
          pos.set(node.id, fitted.points[idx]!);
        });
        innerRx = Math.max(innerRx, fitted.rx);
        innerRy = Math.max(innerRy, fitted.ry);
        hasPlacedInner = true;
      }
    }
  }

  // 4. Pairwise collision-separation pass (no rectangular clamping!)
  const orderedIds = nodes.map((n) => n.id);
  for (let iter = 0; iter < 100; iter++) {
    let anyOverlap = false;
    const deltas = new Map<string, Point>();
    for (const id of orderedIds) deltas.set(id, { x: 0, y: 0 });

    for (let i = 0; i < orderedIds.length; i++) {
      const idA = orderedIds[i]!;
      const pA = pos.get(idA)!;
      for (let j = i + 1; j < orderedIds.length; j++) {
        const idB = orderedIds[j]!;
        const pB = pos.get(idB)!;
        const dx = pB.x - pA.x;
        const dy = pB.y - pA.y;
        const dist = Math.hypot(dx, dy);

        if (dist < MIN_NODE_SPACING) {
          anyOverlap = true;
          let ux: number;
          let uy: number;
          if (dist < 1e-4) {
            const fallbackAngle = (((i * 7 + j * 13) % 360) * Math.PI) / 180;
            ux = Math.cos(fallbackAngle);
            uy = Math.sin(fallbackAngle);
          } else {
            ux = dx / dist;
            uy = dy / dist;
          }
          const push = (MIN_NODE_SPACING - dist) * 0.55;
          const dA = deltas.get(idA)!;
          const dB = deltas.get(idB)!;
          dA.x -= ux * push;
          dA.y -= uy * push;
          dB.x += ux * push;
          dB.y += uy * push;
        }
      }
    }

    if (!anyOverlap) break;
    for (const id of orderedIds) {
      const p = pos.get(id)!;
      const d = deltas.get(id)!;
      p.x += d.x;
      p.y += d.y;
    }
  }

  // 5. Dynamic viewBox sizing and centering
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const p of pos.values()) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }

  const contentW = maxX - minX + PAD_X * 2;
  const contentH = maxY - minY + PAD_Y_TOP + PAD_Y_BOTTOM;

  let width = Math.max(BASE_GRAPH_W, Math.ceil(contentW));
  let height = Math.max(BASE_GRAPH_H, Math.ceil(contentH));

  if (width / height > 2.0) {
    height = Math.ceil(width / 2.0);
  } else if (width / height < 1.35) {
    width = Math.ceil(height * 1.35);
  }

  const shiftX = width / 2 - (minX + maxX) / 2;
  const shiftY = (height + PAD_Y_TOP - PAD_Y_BOTTOM) / 2 - (minY + maxY) / 2;

  const positions: Record<string, Point> = {};
  for (const [id, p] of pos) {
    positions[id] = {
      x: Math.round((p.x + shiftX) * 100) / 100,
      y: Math.round((p.y + shiftY) * 100) / 100,
    };
  }

  return { positions, width, height };
}

export type ScholarGraphPartition<T extends GraphLayoutNode = GraphLayoutNode> = {
  connectedNodes: T[];
  isolatedNodes: T[];
  components: Array<{ members: T[]; totalWeight: number }>;
};

export type FocusedScholarGraphLayoutResult = GraphLayoutResult & {
  focalCenter: Point;
  connectedIds: string[];
  isolatedIds: string[];
  hasConnectedSubgraph: boolean;
};

export function partitionScholarGraphNodes<T extends GraphLayoutNode>(
  nodes: T[],
  edges: GraphLayoutEdge[],
): ScholarGraphPartition<T> {
  const nodeById = new Map<string, T>();
  for (const n of nodes) nodeById.set(n.id, n);

  const adj = new Map<string, Set<string>>();
  const degree = new Map<string, number>();
  const edgeWeightSum = new Map<string, number>();

  for (const e of edges) {
    if (!nodeById.has(e.source) || !nodeById.has(e.target) || e.source === e.target) {
      continue;
    }
    if (!adj.has(e.source)) adj.set(e.source, new Set());
    if (!adj.has(e.target)) adj.set(e.target, new Set());
    if (!adj.get(e.source)!.has(e.target)) {
      adj.get(e.source)!.add(e.target);
      adj.get(e.target)!.add(e.source);
      degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
      degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
    }
    edgeWeightSum.set(e.source, (edgeWeightSum.get(e.source) ?? 0) + e.weight);
    edgeWeightSum.set(e.target, (edgeWeightSum.get(e.target) ?? 0) + e.weight);
  }

  const visited = new Set<string>();
  const components: Array<{ members: T[]; totalWeight: number }> = [];

  for (const n of nodes) {
    if ((degree.get(n.id) ?? 0) === 0 || visited.has(n.id)) continue;
    const queue = [n.id];
    visited.add(n.id);
    const compNodes: T[] = [];
    let weightSum = 0;

    while (queue.length > 0) {
      const curr = queue.shift()!;
      const currNode = nodeById.get(curr)!;
      compNodes.push(currNode);
      weightSum += edgeWeightSum.get(curr) ?? 0;
      for (const next of adj.get(curr) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }

    compNodes.sort(
      (a, b) =>
        (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) ||
        Number(Boolean(b.followedAt)) - Number(Boolean(a.followedAt)) ||
        (b.citedByCount ?? -1) - (a.citedByCount ?? -1) ||
        a.displayName.localeCompare(b.displayName) ||
        a.openAlexId.localeCompare(b.openAlexId),
    );
    components.push({ members: compNodes, totalWeight: weightSum / 2 });
  }

  components.sort(
    (a, b) =>
      b.members.length - a.members.length ||
      b.totalWeight - a.totalWeight ||
      a.members[0]!.displayName.localeCompare(b.members[0]!.displayName),
  );

  const connectedNodes = components.flatMap((c) => c.members);
  const isolatedNodes = nodes
    .filter((n) => (degree.get(n.id) ?? 0) === 0)
    .sort(
      (a, b) =>
        Number(Boolean(b.followedAt)) - Number(Boolean(a.followedAt)) ||
        compareUnconnected(a, b),
    );

  return { connectedNodes, isolatedNodes, components };
}

/**
 * Focused fitBounds layout for the scholar graph:
 * - When co-authorship edges exist, lays out ONLY the connected subgraph tightly
 *   so every connected node renders large & legible without zooming, while
 *   isolated scholars are returned via `isolatedIds` for a dedicated tray.
 * - When no edges exist yet, falls back to compactly laying out all nodes.
 */
export function computeFocusedScholarGraphLayout(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
): FocusedScholarGraphLayoutResult {
  if (nodes.length === 0) {
    return {
      positions: {},
      width: 680,
      height: 400,
      focalCenter: { x: 340, y: 200 },
      connectedIds: [],
      isolatedIds: [],
      hasConnectedSubgraph: false,
    };
  }

  const { connectedNodes, isolatedNodes, components } =
    partitionScholarGraphNodes(nodes, edges);

  if (connectedNodes.length === 0) {
    const fallback = computeScholarGraphLayout(nodes, []);
    const pts = Object.values(fallback.positions);
    const focalCenter =
      pts.length > 0
        ? {
            x:
              Math.round(
                (pts.reduce((s, p) => s + p.x, 0) / pts.length) * 100,
              ) / 100,
            y:
              Math.round(
                (pts.reduce((s, p) => s + p.y, 0) / pts.length) * 100,
              ) / 100,
          }
        : { x: fallback.width / 2, y: fallback.height / 2 };

    return {
      ...fallback,
      focalCenter,
      connectedIds: [],
      isolatedIds: [],
      hasConnectedSubgraph: false,
    };
  }

  const degree = new Map<string, number>();
  const connectedSet = new Set(connectedNodes.map((n) => n.id));
  const seenPairs = new Set<string>();
  for (const e of edges) {
    if (!connectedSet.has(e.source) || !connectedSet.has(e.target) || e.source === e.target) {
      continue;
    }
    const pairKey =
      e.source < e.target ? `${e.source}:${e.target}` : `${e.target}:${e.source}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  const pos = new Map<string, Point>();
  const laidOut = components.map((c) => layoutSingleComponent(c.members, degree));

  if (laidOut.length === 1) {
    for (const [id, p] of laidOut[0]!.local) {
      pos.set(id, { ...p });
    }
  } else if (laidOut.length === 2) {
    const gap = 144;
    const totalSpan = laidOut[0]!.hw + laidOut[1]!.hw + gap;
    const leftCenter = -totalSpan / 2 + laidOut[0]!.hw;
    const rightCenter = totalSpan / 2 - laidOut[1]!.hw;
    for (const [id, p] of laidOut[0]!.local) {
      pos.set(id, { x: p.x + leftCenter, y: p.y });
    }
    for (const [id, p] of laidOut[1]!.local) {
      pos.set(id, { x: p.x + rightCenter, y: p.y });
    }
  } else {
    // Pack multiple components into clean balanced rows for crisp horizontal utilization
    const rowGap = 152;
    const colGap = 148;
    const maxPerRow = Math.min(3, Math.ceil(Math.sqrt(laidOut.length)));
    const rows: Array<typeof laidOut> = [];
    for (let i = 0; i < laidOut.length; i += maxPerRow) {
      rows.push(laidOut.slice(i, i + maxPerRow));
    }

    let cursorY = 0;
    const rowMeta = rows.map((row) => {
      const maxHh = row.reduce((m, c) => Math.max(m, c.hh), 48);
      const totalW =
        row.reduce((s, c) => s + Math.max(c.hw, 48) * 2, 0) +
        Math.max(0, row.length - 1) * colGap;
      const centerY = cursorY + maxHh;
      cursorY += maxHh * 2 + rowGap;
      return { row, totalW, centerY };
    });

    for (const { row, totalW, centerY } of rowMeta) {
      let cursorX = -totalW / 2;
      for (const comp of row) {
        const spanW = Math.max(comp.hw, 48);
        const cx = cursorX + spanW;
        for (const [id, p] of comp.local) {
          pos.set(id, { x: p.x + cx, y: p.y + centerY });
        }
        cursorX += spanW * 2 + colGap;
      }
    }
  }

  // Pairwise collision separation keeping labels & nodes crisp
  const focusedSpacing = 128;
  const orderedIds = connectedNodes.map((n) => n.id);
  for (let iter = 0; iter < 80; iter++) {
    let anyOverlap = false;
    const deltas = new Map<string, Point>();
    for (const id of orderedIds) deltas.set(id, { x: 0, y: 0 });

    for (let i = 0; i < orderedIds.length; i++) {
      const idA = orderedIds[i]!;
      const pA = pos.get(idA)!;
      for (let j = i + 1; j < orderedIds.length; j++) {
        const idB = orderedIds[j]!;
        const pB = pos.get(idB)!;
        const dx = pB.x - pA.x;
        const dy = pB.y - pA.y;
        const dist = Math.hypot(dx, dy);

        if (dist < focusedSpacing) {
          anyOverlap = true;
          const ux = dist < 1e-4 ? Math.cos(i * 1.3 + j) : dx / dist;
          const uy = dist < 1e-4 ? Math.sin(i * 1.3 + j) : dy / dist;
          const push = (focusedSpacing - dist) * 0.52;
          deltas.get(idA)!.x -= ux * push;
          deltas.get(idA)!.y -= uy * push;
          deltas.get(idB)!.x += ux * push;
          deltas.get(idB)!.y += uy * push;
        }
      }
    }

    if (!anyOverlap) break;
    for (const id of orderedIds) {
      const p = pos.get(id)!;
      const d = deltas.get(id)!;
      p.x += d.x;
      p.y += d.y;
    }
  }

  // Tight fitBounds viewBox so connected nodes stay large & readable at 100% zoom
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pos.values()) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }

  const fitPadX = 112;
  const fitPadTop = 64;
  const fitPadBottom = 76;

  let width = Math.max(640, Math.ceil(maxX - minX + fitPadX * 2));
  let height = Math.max(380, Math.ceil(maxY - minY + fitPadTop + fitPadBottom));

  if (width / height > 2.05) {
    height = Math.ceil(width / 2.05);
  } else if (width / height < 1.35) {
    width = Math.ceil(height * 1.35);
  }

  const shiftX = width / 2 - (minX + maxX) / 2;
  const shiftY = (height + fitPadTop - fitPadBottom) / 2 - (minY + maxY) / 2;

  const positions: Record<string, Point> = {};
  let sumX = 0;
  let sumY = 0;
  for (const [id, p] of pos) {
    const x = Math.round((p.x + shiftX) * 100) / 100;
    const y = Math.round((p.y + shiftY) * 100) / 100;
    positions[id] = { x, y };
    sumX += x;
    sumY += y;
  }

  const focalCenter = {
    x: Math.round((sumX / orderedIds.length) * 100) / 100,
    y: Math.round((sumY / orderedIds.length) * 100) / 100,
  };

  return {
    positions,
    width,
    height,
    focalCenter,
    connectedIds: orderedIds,
    isolatedIds: isolatedNodes.map((n) => n.id),
    hasConnectedSubgraph: true,
  };
}

export function zoomAroundAnchor({
  zoom,
  pan,
  nextZoom,
  anchor,
}: {
  zoom: number;
  pan: Point;
  nextZoom: number;
  anchor: Point;
}): { zoom: number; pan: Point } {
  const clamped = Math.max(0.6, Math.min(2.6, Number(nextZoom.toFixed(3))));
  const ratio = clamped / Math.max(0.01, zoom);
  return {
    zoom: clamped,
    pan: {
      x: Math.round((anchor.x - (anchor.x - pan.x) * ratio) * 100) / 100,
      y: Math.round((anchor.y - (anchor.y - pan.y) * ratio) * 100) / 100,
    },
  };
}
