import type {
  DeskBoardGroupV1 as Group, DeskBoardNodeV1 as Node,
  DeskBoardStateV1 as Board,
} from "@/shared/desk-board-v1";

type Layout = Pick<Board, "nodes" | "groups" | "edges">;
type Box = { x: number; y: number; width: number; height?: number };
export const limit = 1_000_000;
const gap = 40, cardHeight = 320;

function position(a: Box & { id: string }, b: typeof a) {
  return a.y - b.y || a.x - b.x || a.id.localeCompare(b.id, "en");
}

export function presentation({ groups, nodes }: Layout) {
  const ordered = [...groups].sort((a, b) => a.order - b.order || position(a, b));
  const rank = new Map(ordered.map((group, i) => [group.id, i]));
  const group = (n: Node) => rank.get(n.groupId ?? "") ?? groups.length;
  return [...nodes].sort((a, b) => group(a) - group(b) || position(a, b)).map((n) => n.id);
}

function intersects(a: Box, b: Box) {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap &&
    a.y < b.y + (b.height ?? cardHeight) + gap && b.y < a.y + (a.height ?? cardHeight) + gap;
}

function vacancy(occupied: Box[], box: Box, columns = 1) {
  const { width, height = cardHeight } = box;
  // At a canvas boundary the preferred strip may have no free rows. Try
  // other columns, including the negative half of the canvas, before giving up.
  for (let strip = -2; strip < 20; strip++) {
    const x = strip === -2 ? Math.min(box.x, limit - width) : strip === -1 ? gap : -limit + strip * 100_000;
    let y = strip === -2 ? box.y : strip === -1 ? gap : -limit;
    while (y + height <= limit) {
      let next = Infinity;
      for (let col = 0; col < columns; col++) {
        const spot = { x: x + col * (width + gap), y, width, height };
        const hit = occupied.find((other) => intersects(spot, other));
        if (!hit) return { x: spot.x, y };
        next = Math.min(next, hit.y + (hit.height ?? cardHeight) + gap);
      }
      y = next;
    }
  }
  throw new Error("桌面没有空余位置");
}

export function reconcile(layout: Layout, ids: string[]): Layout {
  const active = new Set(ids), groups = new Set(layout.groups.map((g) => g.id));
  const nodes = layout.nodes.filter((node) => node.kind === "synthesis_card" || active.has(node.id))
    .map((node) => node.groupId && !groups.has(node.groupId) ? { ...node, groupId: null } : node);
  const known = new Set(nodes.map((node) => node.id));
  for (const id of ids) {
    if (known.has(id)) continue;
    nodes.push({
      id, kind: "desk_item", deskItemId: id, width: 280,
      ...vacancy([...nodes, ...layout.groups], { x: gap, y: gap, width: 280 }, 4),
    });
  }
  const edges = layout.edges.filter((e) => e.fromNodeId !== e.toNodeId &&
    known.has(e.fromNodeId) && known.has(e.toNodeId));
  return { nodes, edges, groups: layout.groups };
}

export function besideSelection(board: Layout, selected: Node[], width: number) {
  const ids = new Set(selected.map((n) => n.groupId));
  const bounds = [...selected, ...board.groups.filter((g) => ids.has(g.id))];
  const x = Math.max(...bounds.map((n) => n.x + n.width)) + gap;
  return vacancy([...board.nodes, ...board.groups], { x, y: Math.min(...bounds.map((n) => n.y)), width });
}

// Pack sections in reading order. A partial selection gets a free strip below
// other sections, leaving every unselected card, group and connection in place.
export function arrange(board: Layout, sections: { title: string; nodes: Node[] }[]) {
  const selected = new Set(sections.flatMap((s) => s.nodes.map((n) => n.id)));
  const nodes = board.nodes.filter((n) => !selected.has(n.id));
  const remaining = new Set(nodes.map((n) => n.groupId));
  const moved = new Set(sections.flatMap((s) => s.nodes.map((n) => n.groupId)));
  const groups = board.groups.filter((g) => remaining.has(g.id) || (nodes.length && !moved.has(g.id)));
  const lastOrder = Math.max(-1, ...groups.map((g) => g.order));
  const frames: (Group & { columns: number; stride: number })[] = [];
  let x = 0, y = 0, rowHeight = 0, serial = 0;
  const tones: Group["tone"][] = ["blue", "emerald", "amber", "violet"];
  for (const [i, section] of sections.entries()) {
    if (i === 2) {
      x = 0;
      y += rowHeight + gap;
    }
    const columns = Math.min(3, Math.ceil(Math.sqrt(section.nodes.length)));
    const stride = Math.max(...section.nodes.map((n) => n.width)) + gap;
    const width = columns * stride + gap;
    const height = Math.ceil(section.nodes.length / columns) * (cardHeight + gap) + 72;
    let id: string;
    do { id = "group_" + serial++; } while (groups.some((g) => g.id === id));
    const order = Math.min(Number.MAX_SAFE_INTEGER, lastOrder + i + 1);
    frames.push({ id, x, y, width, height, order, columns, stride, tone: tones[i], title: section.title });
    rowHeight = Math.max(rowHeight, height);
    x += width + gap;
  }
  const occupied = [...nodes, ...groups];
  const origin = vacancy(occupied, {
    x: gap, y: Math.max(0, ...nodes.map((n) => n.y + cardHeight), ...groups.map((g) => g.y + g.height)) + gap,
    width: Math.max(...frames.map((g) => g.x + g.width)),
    height: Math.max(...frames.map((g) => g.y + g.height)),
  });
  frames.forEach(({ columns, stride, ...frame }, i) => {
    const group = { ...frame, x: origin.x + frame.x, y: origin.y + frame.y };
    groups.push(group);
    const section = sections[i];
    section.nodes.forEach((node, j) => {
      nodes.push({
        ...node, groupId: group.id, x: group.x + gap + (j % columns) * stride,
        y: group.y + 72 + Math.floor(j / columns) * (cardHeight + gap),
      });
    });
  });
  return { ...board, nodes, groups };
}
