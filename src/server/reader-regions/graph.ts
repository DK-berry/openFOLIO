import type {
  FlowGraph,
  RegionRect as Rect,
  SourceMark,
  RegionEvidence,
  FlowNode,
} from "@/shared/reader-regions";
import { bottom, cx, cy, lines, words, right, within, type Point, type Shape } from "./layout";
import { symbolMatches } from "./formula";

function gap([x, y]: Point, r: Rect) {
  return Math.hypot(Math.max(0, r.x - x, x - right(r)), Math.max(0, r.y - y, y - bottom(r)) * 1.3);
}
const distance = ([a, b]: Point, [x, y]: Point) => Math.hypot(a - x, (b - y) * 1.3);
const centre = (r: Rect): Point => [cx(r), cy(r)];
function closest<T>(items: T[], metric: (item: T) => number, limit: number) {
  let best: T | undefined;
  for (const item of items) {
    const d = metric(item);
    if (d < limit) {
      limit = d;
      best = item;
    }
  }
  return best;
}
function blocks(shapes: Shape[]) {
  const unique = new Map<string, Rect>();
  for (const { rect, type } of shapes) {
    if (type !== "box" && type !== "round") continue;
    if (type === "round" && (rect.width < 0.01 || rect.width > 0.042 || rect.height > 0.042)) continue;
    const key = Object.values(rect)
      .map((v) => v.toFixed(3))
      .join("-");
    unique.set(key, rect);
  }
  const result: Rect[] = [];
  // Adjacent runs of identical narrow slots form a single array.
  for (const r of [...unique.values()].sort((a, b) => a.x - b.x)) {
    const previous = result.find(
      (p) =>
        Math.abs(p.y - r.y) < 0.001 &&
        Math.abs(p.height - r.height) < 0.001 &&
        Math.abs(right(p) - r.x) < 0.003 &&
        r.width < 0.021,
    );
    if (previous) previous.width = right(r) - previous.x;
    else result.push({ ...r });
  }
  return result;
}

export function readGraph(
  runs: SourceMark[],
  shapes: Shape[],
  evidence: RegionEvidence[],
): FlowGraph | undefined {
  if (!shapes.some((s) => s.type === "tip") || shapes.length > 1600 || runs.length > 700) return;
  const labels = lines(runs)
    .flatMap((row) => words(row.parts, 0.004))
    .filter((m) => m.text.length <= 54);
  for (const label of labels) {
    if (!/^\p{L}$/u.test(label.text)) continue;
    const sub = runs.find(
      (r) =>
        r.rect.height < label.rect.height * 0.82 &&
        Math.abs(r.rect.x - right(label.rect)) < 0.001 &&
        Math.abs(cy(r.rect) - cy(label.rect)) < label.rect.height * 0.55 &&
        /^\p{L}$/u.test(r.text),
    );
    if (sub) label.text += sub.text;
  }
  const grouped = blocks(shapes);
  const strokes = shapes.filter((s) => s.type === "line" && s.points?.length);
  const shafts = strokes.filter(
    (s) =>
      !grouped.some(
        (r) => within(r, s.rect) && s.rect.width <= r.width * 1.1 && s.rect.height <= r.height * 1.1,
      ),
  );
  const nodes: FlowNode[] = [],
    edges: FlowGraph["edges"] = [];
  const node = (rect: Rect, text: string) => {
    const mentions = symbolMatches(text, evidence).filter((e) => e.text.length >= 25);
    const rank = (e: RegionEvidence) => {
      const s = e.text.replace(/\s+/g, " ");
      const terms = [" is ", " comes", " (of size", " of dimension", " is computed"];
      return (
        (terms.some((w) => s.includes(text + w)) ? 4 : 0) +
        (/size|dimension|stored in|retrieved|probability|erase vector|add vector|summary vector|computed from|read content|input exercise|embedding|预测|维度/i.test(
          s,
        )
          ? 2
          : 0) +
        (s.includes("vector " + text) || s.includes("embedding " + text) || s.includes("matrix " + text)
          ? 2
          : 0) +
        (s.includes("weight vector " + text) || s.includes("correlation weight " + text) ? 3 : 0)
      );
    };
    const explicit = mentions.sort((a, b) => rank(b) - rank(a))[0];
    nodes.push({ text, rect, evidence: explicit ?? mentions[0] });
    return nodes.length - 1;
  };
  for (const rect of grouped) {
    if (nodes.length >= 72) break;
    const hits = labels.filter((l) => within(rect, l.rect)).map((l) => l.text);
    const cross = strokes.filter(
      (s) => within(rect, s.rect) && s.rect.width < rect.width * 1.05 && s.rect.height < rect.height * 1.05,
    );
    const plus = cross.some((s) => s.rect.height < 0.001) && cross.some((s) => s.rect.width < 0.001);
    const times = cross.filter((s) => s.rect.height > 0.004 && s.rect.width > 0.004).length === 2;
    const nearest = closest(
      labels,
      (l) => {
        const p = centre(l.rect);
        const aligned = cy(l.rect) >= rect.y && cy(l.rect) <= bottom(rect);
        const isArray = rect.width > rect.height * 2 && rect.height > 0.02;
        const tuple = l.text.startsWith("(") && l.text.includes(",");
        return (
          gap(p, rect) +
          distance(centre(rect), p) * 0.07 +
          (isArray && !aligned ? 0.018 : 0) +
          (tuple ? -0.009 : 0)
        );
      },
      0.033,
    );
    const text = hits.join(" ") || (plus ? "+" : times ? "×" : nearest?.text);
    if (text) node(rect, text);
  }
  function lookup(p: Point) {
    const found = closest(nodes, (n) => gap(p, n.rect), 0.012);
    if (found) return nodes.indexOf(found);
    // A free label at the end of an arrow (e.g. x) is an endpoint.
    const label = closest(labels, (l) => gap(p, l.rect), 0.017);
    return label && nodes.length < 80 ? node(label.rect, label.text) : -1;
  }
  for (const tip of shapes.filter((s) => s.type === "tip").slice(0, 220)) {
    const end = tip.points![0];
    const shaft = closest(
      shafts,
      (s) => {
        const p = s.points!;
        return Math.min(distance(p[0], end), distance(p.at(-1)!, end));
      },
      Math.max(tip.rect.width, tip.rect.height) * 1.6,
    );
    if (!shaft) continue;
    const p = shaft.points!;
    const ordered = distance(p[0], end) < distance(p.at(-1)!, end) ? [...p].reverse() : p;
    const target = lookup(end);
    let source = lookup(ordered[0]);
    // The second branch of a dashed fork can start at a junction along
    // the first shaft. Only join when it has the same x or y alignment.
    if (source >= 0 && labels.some((l) => l.rect === nodes[source].rect)) {
      const trunk = edges.find(
        (e) =>
          e.points &&
          distance(e.points[0], ordered[0]) < 0.014 &&
          Math.abs(e.points[0][0] - ordered[0][0]) < 0.002 &&
          nodes[e.from].rect.width > 0.005,
      );
      if (trunk) source = trunk.from;
    }
    if (
      source < 0 ||
      target < 0 ||
      source === target ||
      edges.some((e) => e.from === source && e.to === target)
    )
      continue;
    const points = [...ordered, end];
    edges.push({ from: source, to: target, points });
  }
  if (!edges.length) return;
  // Equations can establish a dependency not shown as a separate arrow.
  // Retain the exact equation and never draw that as a physical connector.
  for (const e of evidence) {
    if (!e.text.includes("=") || edges.length >= 140) continue;
    for (const line of e.text.split("\n")) {
      const match = /^([\p{L}]{1,6})\s*=\s*(.{2,96})$/u.exec(line.trim());
      if (!match) continue;
      const targets = nodes.flatMap((n, i) => (n.text === match[1] ? [i] : []));
      if (targets.length !== 1) continue;
      const to = targets[0];
      for (const [from, n] of nodes.entries()) {
        if (
          n.text.length < 2 ||
          !edges.some((edge) => edge.from === from || edge.to === from) ||
          from === to ||
          !/^\p{L}+$/u.test(n.text) ||
          !symbolMatches(n.text, [{ ...e, text: match[2] }]).length ||
          nodes.some((v, i) => i !== from && v.text === n.text) ||
          edges.some((edge) => edge.from === from && edge.to === to)
        )
          continue;
        if (edges.length < 140) edges.push({ from, to, evidence: e });
      }
    }
  }
  const transition = evidence
    .filter((e) =>
      /(?:after|once)\b.{0,65}(?:answer|response|feedback|observ)|(?:答题|作答|观测|反馈)后/i.test(e.text),
    )
    .sort(
      (a, b) =>
        Number(/update|write|更新/i.test(b.text)) - Number(/update|write|更新/i.test(a.text)) ||
        b.text.length - a.text.length,
    )[0];
  const ids = [...new Set(edges.flatMap((e) => [e.from, e.to]))];
  if (!ids.length) return;
  const constant = evidence.find(
    (e) =>
      /\b(?:immutable|fixed throughout|remains unchanged|kept constant)\b|保持不变|固定不变/i.test(
        e.text,
      ) && /\b(?:matrix|component|state|parameter|weight|memory)\b|矩阵|参数|状态/i.test(e.text),
  );
  return {
    transition,
    constant,
    nodes: ids.map((i) => nodes[i]),
    edges: edges.map((e) => ({ ...e, from: ids.indexOf(e.from), to: ids.indexOf(e.to) })),
  };
}
