import { sourceSpelling } from "@/shared/reader-regions";
import type {
  FlowGraph,
  RegionRect as Rect,
  SourceMark,
  RegionEvidence,
  FlowNode,
} from "@/shared/reader-regions";
import { bottom, cx, cy, lines, words, right, within, union, type Point, type Shape } from "./layout";
import { directedShaft } from "./arrow";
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
function blocks(shapes: Shape[], labels: SourceMark[]) {
  const unique = new Map<string, Rect>();
  for (const { rect, type } of shapes) {
    if (type !== "box" && type !== "round") continue;
    if (type === "round" && (rect.width > 0.048 || rect.height > 0.042)) {
      // Allow larger oval/rounded-box module frames when they enclose a label
      // and have reasonable module dimensions, while discarding decorative rings.
      const labelled =
        rect.width <= 0.36 &&
        rect.height <= 0.2 &&
        labels.some((l) => within(rect, l.rect));
      if (!labelled) continue;
    }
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
  if (!shapes.some((s) => s.type === "tip") || shapes.length > 3600 || runs.length > 1400) return;
  const attached = new Set<SourceMark>();
  const names = runs.map((label) => {
    if (!/^\p{L}+$/u.test(label.text)) return label;
    const r = label.rect;
    const scripts = runs.filter(
      (a) =>
        a.rect.height < r.height * 0.84 &&
        Math.abs(a.rect.x - right(r)) < r.height * 0.2 &&
        Math.abs(cy(a.rect) - cy(r)) < r.height * 0.63 &&
        /^[\p{L}\d′]+$/u.test(a.text),
    );
    const accent = runs.find(
      (a) =>
        a.text === "~" &&
        cy(a.rect) < cy(r) - r.height * 0.4 &&
        cy(r) - cy(a.rect) < r.height &&
        Math.abs(cx(a.rect) - cx(r)) < r.height * 0.3,
    );
    const index = scripts.find((s) => cy(s.rect) > cy(r));
    const tail =
      index &&
      runs.find(
        (a) =>
          /^[+−-]\d+$/u.test(a.text) &&
          Math.abs(a.rect.x - right(index.rect)) < 0.001 &&
          Math.abs(cy(a.rect) - cy(index.rect)) < 0.001,
      );
    const group = [...scripts, ...(accent ? [accent] : []), ...(tail ? [tail] : [])];
    if (!group.length) return label;
    for (const a of group) attached.add(a);
    const lower = index && index.text + (tail?.text ?? "");
    const upper = scripts.find((s) => cy(s.rect) < cy(r))?.text;
    const text =
      label.text +
      (accent ? "\u0303" : "") +
      (lower ? "_" + lower : "") +
      (upper === "′" ? upper : upper ? "^" + upper : "");
    return { rect: union([r, ...group.map((a) => a.rect)]), text };
  });
  const labels = lines(names.filter((m, i) => !attached.has(runs[i]) && !/^(?:~|\d+|′)$/.test(m.text)))
    .flatMap((row) => words(row.parts, 0.004))
    .filter((m) => m.text.length <= 54);
  const grouped = blocks(shapes, labels).filter(
    (rect, _, boxes) =>
      boxes.filter(
        (g) =>
          g !== rect && within(rect, g) && g.width < rect.width * 0.75 && g.height < rect.height * 0.75,
      ).length < 2,
  );
  const strokes = shapes.filter((s) => s.type === "line" && s.points?.length);
  const shafts = strokes.filter(
    (s) =>
      !grouped.some(
        (r) => within(r, s.rect) && s.rect.width <= r.width * 1.1 && s.rect.height <= r.height * 1.1,
      ),
  );
  const nodes: FlowNode[] = [],
    edges: FlowGraph["edges"] = [];
  const node = (rect: Rect, name: string) => {
    const text = sourceSpelling(name);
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
    nodes.push({ text: name, rect, evidence: explicit ?? mentions[0] });
    return nodes.length - 1;
  };
  for (const rect of grouped) {
    if (nodes.length >= 72) break;
    const hits = labels.filter((l) => within(rect, l.rect)).map((l) => l.text);
    const round = shapes.some((s) => s.type === "round" && s.rect.x === rect.x && s.rect.y === rect.y);
    const cross = strokes.filter(
      (s) => within(rect, s.rect) && s.rect.width < rect.width * 1.05 && s.rect.height < rect.height * 1.05,
    );
    const plus = cross.some((s) => s.rect.height < 0.001) && cross.some((s) => s.rect.width < 0.001);
    const times = cross.filter((s) => s.rect.height > 0.004 && s.rect.width > 0.004).length === 2;
    const freeLabels = labels.filter(
      (l) => !grouped.some((other) => other !== rect && within(other, l.rect)),
    );
    const nearest = closest(
      freeLabels,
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
    // Unlabelled circles are still real, selectable endpoints. Preserve
    // their physical identity instead of borrowing an adjacent edge label.
    const smallCircle = round && rect.width >= 0.01 && rect.width <= 0.048 && rect.height <= 0.042;
    const fallback = smallCircle ? "○" + (nodes.length + 1) : nearest?.text;
    const text = hits.join(" ") || (plus ? "+" : times ? "×" : fallback);
    if (text) node(rect, text);
  }
  function lookup(p: Point) {
    const found = closest(
      nodes,
      (n) => (n.text.startsWith("◇") ? distance(p, centre(n.rect)) * 8 : gap(p, n.rect)),
      0.015,
    );
    if (found) return nodes.indexOf(found);
    // A free label at the end of an arrow (e.g. x) is an endpoint.
    const label = closest(labels, (l) => gap(p, l.rect), 0.02);
    return label && nodes.length < 80 ? node(label.rect, label.text) : -1;
  }
  function pushEdge(source: number, target: number, ordered: Point[], dashed?: boolean) {
    if (
      source < 0 ||
      target < 0 ||
      (source === target &&
        (ordered.length < 4 || !ordered.some((p) => gap(p, nodes[source].rect) > 0.009)))
    )
      return;
    const end = ordered.at(-1)!;
    const previous = edges.find((e) => e.from === source && e.to === target);
    if (previous) {
      const alternatives = previous.parallel ?? [];
      const distinct = [previous, ...alternatives].every(
        (e) => e.points && distance(e.points.at(-1)!, end) > 0.001,
      );
      if (distinct && alternatives.length < 7)
        previous.parallel = [...alternatives, { points: ordered, dashed }];
    } else edges.push({ from: source, to: target, points: ordered, dashed });
  }
  // When an exporter draws a single straight arrow shaft behind a stack of
  // aligned modules (e.g. Conv -> SSM -> Linear projection), collect the
  // modules whose interior the shaft passes straight through in travel order.
  function traversedNodes(start: Point, end: Point, exclude: Set<number>) {
    const dx = end[0] - start[0],
      dy = end[1] - start[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < 0.0004) return [];
    const hits: { index: number; t: number }[] = [];
    for (let i = 0; i < nodes.length; i++) {
      if (exclude.has(i) || nodes[i].text.startsWith("◇")) continue;
      const r = nodes[i].rect;
      const t = ((cx(r) - start[0]) * dx + (cy(r) - start[1]) * dy) / len2;
      if (t <= 0.03 || t >= 0.97) continue;
      const px = start[0] + t * dx,
        py = start[1] + t * dy;
      if (px >= r.x && px <= right(r) && py >= r.y && py <= bottom(r)) {
        hits.push({ index: i, t });
      }
    }
    return hits.sort((a, b) => a.t - b.t).map((h) => h.index);
  }
  const arrows: NonNullable<FlowGraph["arrows"]> = [];
  let openPoints = 0;
  const endpoint = ([x, y]: Point) => {
    if (openPoints >= 12 || nodes.length >= 80 || x < 0.005 || y < 0.004 || x > 0.995 || y > 0.996)
      return -1;
    return node({ x: x - 0.005, y: y - 0.004, width: 0.01, height: 0.008 }, "◇" + ++openPoints);
  };
  for (const tip of shapes.filter((s) => s.type === "tip").slice(0, 260)) {
    const complex = (tip.points?.length ?? 0) > 7;
    const shaft = directedShaft(tip, complex ? strokes : shafts);
    if (!shaft) continue;
    const ordered = shaft.points;
    const end = ordered.at(-1)!;
    if (
      arrows.length < 120 &&
      !arrows.some(
        (a) => distance(a.points[0], ordered[0]) < 0.001 && distance(a.points.at(-1)!, end) < 0.001,
      )
    )
      arrows.push(shaft);
    let target = lookup(end);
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
    const straightShaft =
      ordered.length <= 3 &&
      ordered.every(
        (p) =>
          Math.abs(
            (end[1] - ordered[0][1]) * (p[0] - ordered[0][0]) -
              (end[0] - ordered[0][0]) * (p[1] - ordered[0][1]),
          ) < 0.0005,
      );
    if (straightShaft) {
      const middle = traversedNodes(ordered[0], end, new Set([source, target].filter((i) => i >= 0)));
      if (middle.length) {
        const chain = [
          ...(source >= 0 ? [source] : []),
          ...middle,
          ...(target >= 0 ? [target] : []),
        ];
        if (chain.length >= 2) {
          for (let k = 0; k + 1 < chain.length; k++) {
            const fromRect = nodes[chain[k]].rect;
            const toRect = nodes[chain[k + 1]].rect;
            pushEdge(chain[k], chain[k + 1], [centre(fromRect), centre(toRect)], shaft.dashed);
          }
          continue;
        }
      }
    }
    // A switch or open port may have no label and no enclosure. Track
    // the exact endpoint, without jumping the gap to a nearby module.
    if (source >= 0 && target < 0) target = endpoint(end);
    else if (target >= 0 && source < 0) source = endpoint(ordered[0]);
    pushEdge(source, target, ordered, shaft.dashed);
  }
  if (!edges.some((e) => ![nodes[e.from], nodes[e.to]].some((n) => n.text.startsWith("◇"))))
    return arrows.length
      ? {
          nodes: [],
          edges: [],
          arrows: arrows.sort(
            (l, r) => distance(r.points[0], r.points.at(-1)!) - distance(l.points[0], l.points.at(-1)!),
          ),
        }
      : undefined;
  // Equations can establish a dependency not shown as a separate arrow.
  // Retain the exact equation and never draw that as a physical connector.
  for (const e of evidence) {
    if (!e.text.includes("=") || edges.length >= 140) continue;
    for (const line of e.text.split("\n")) {
      const match = /^([\p{L}]{1,6})\s*=\s*(.{2,96})$/u.exec(line.trim());
      if (!match) continue;
      const targets = nodes.flatMap((n, i) => (sourceSpelling(n.text) === match[1] ? [i] : []));
      if (targets.length !== 1) continue;
      const to = targets[0];
      for (const [from, n] of nodes.entries()) {
        if (
          sourceSpelling(n.text).length < 2 ||
          !edges.some((edge) => edge.from === from || edge.to === from) ||
          from === to ||
          !/^\p{L}+$/u.test(sourceSpelling(n.text)) ||
          !symbolMatches(sourceSpelling(n.text), [{ ...e, text: match[2] }]).length ||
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
