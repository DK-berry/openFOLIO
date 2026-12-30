import type { Point, Shape } from "./layout";

const distance = ([a, b]: Point, [x, y]: Point) => Math.hypot(a - x, (b - y) * 1.3);
const vector = ([a, b]: Point, [x, y]: Point): Point => [x - a, (y - b) * 1.3];
const cosine = ([x, y]: Point, [a, b]: Point) => (x * a + y * b) / (Math.hypot(x, y) * Math.hypot(a, b));

// Some exporters flatten a rounded triangular head to many tiny strokes.
// Require the complete outline of an axis-aligned triangle, including the
// two base corners, instead of interpreting a disk or diamond as a head.
function roundedHead({ rect: r, points }: Shape) {
  if (!points || points.length < 8 || r.width < 0.002 || r.height < 0.002) return;
  const uv = points.map(([x, y]) => [(x - r.x) / r.width, (y - r.y) / r.height]);
  for (const axis of [0, 1])
    for (const sign of [1, -1]) {
      const local = uv.map((pair) => [sign === 1 ? pair[axis] : 1 - pair[axis], pair[1 - axis]]);
      if (![0, 1].every((v) => local.some(([x, y]) => x < 0.09 && Math.abs(y - v) < 0.09))) continue;
      if (!local.every(([x, y]) => x < 0.09 || Math.abs(Math.abs(y - 0.5) - 0.5 * (1 - x)) < 0.09))
        continue;
      const end: Point = [
        r.x + r.width * (axis === 0 ? (1 + sign) / 2 : 0.5),
        r.y + r.height * (axis === 1 ? (1 + sign) / 2 : 0.5),
      ];
      const along: Point = axis === 0 ? [sign, 0] : [0, sign];
      return { end, along, length: axis === 0 ? r.width : r.height * 1.3 };
    }
}

// Match an isosceles head, not a PDF path's arbitrary starting vertex.
// A notched head also has an inward vertex. Only the longer, outward
// altitude can be its tip, and the shaft must arrive in that direction.
function apex(tip: Shape) {
  if ((tip.points?.length ?? 0) > 7) return roundedHead(tip);
  const points = tip.points?.slice() ?? [];
  if (points.length > 3 && distance(points[0], points.at(-1)!) < 0.0001) points.pop();
  if (points.length !== 3 && points.length !== 4) return;
  const candidates = points.flatMap((end, i) => {
    const a = points[(i + 1) % points.length],
      b = points[(i + points.length - 1) % points.length];
    const middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const along = vector(middle, end),
      across = vector(a, b);
    const length = distance(middle, end);
    if (
      length < 0.0006 ||
      distance(a, b) < 0.0005 ||
      Math.abs(cosine(along, across)) > 0.28 ||
      length < distance(a, b) * 0.63
    )
      return [];
    return [{ end, along, length }];
  });
  return candidates.sort((a, b) => b.length - a.length)[0];
}

export function directedShaft(tip: Shape, shafts: Shape[]) {
  const head = apex(tip);
  if (!head) return;
  const { end, along, length } = head;
  const rounded = (tip.points?.length ?? 0) > 7;
  let best = Infinity,
    shaft: Shape | undefined,
    reverse = false;
  for (const s of shafts) {
    const points = s.points!;
    if (points.length < 2) continue;
    for (const backwards of [false, true]) {
      const at = backwards ? points[0] : points.at(-1)!;
      const gap = distance(at, end);
      if (gap > length * 1.35) continue;
      if (gap > length * 0.15 && cosine(vector(at, end), along) < 0.68) continue;
      const probe = length * (rounded ? 0.2 : 0.7);
      const behind = backwards
        ? points.find((p) => distance(p, at) > probe)
        : points.findLast((p) => distance(p, at) > probe);
      if (!behind) continue;
      const alignment = cosine(vector(behind, end), along);
      if (!(alignment > (rounded ? 0.96 : 0.62))) continue;
      if (rounded && !(cosine(vector(behind, at), along) > 0.96)) continue;
      const cost = gap + length * (1 - alignment);
      if (cost < best) {
        best = cost;
        shaft = s;
        reverse = backwards;
      }
    }
  }
  if (!shaft) return;
  const ordered = shaft.points!.slice();
  if (reverse) ordered.reverse();
  if (distance(ordered.at(-1)!, end) < 0.0001) ordered.pop();
  return { points: [...ordered, end], dashed: shaft.dashed };
}
