import type { Point, Shape } from "./layout";

const distance = ([a, b]: Point, [x, y]: Point) => Math.hypot(a - x, (b - y) * 1.3);
const vector = ([a, b]: Point, [x, y]: Point): Point => [x - a, (y - b) * 1.3];
const cosine = ([x, y]: Point, [a, b]: Point) => (x * a + y * b) / (Math.hypot(x, y) * Math.hypot(a, b));

// Some exporters flatten a rounded triangular or chevron head to many tiny
// strokes/curves. Require the wedge silhouette (both base wings + convergent
// tip, no points bulging outside the triangle envelope) so disks, diamonds and
// trapezoids are never mistaken for arrowheads.
function roundedHead({ rect: r, points }: Shape) {
  if (!points || points.length < 8 || r.width < 0.0015 || r.height < 0.0015) return;
  const uv = points.map(([x, y]) => [(x - r.x) / r.width, (y - r.y) / r.height]);
  for (const axis of [0, 1])
    for (const sign of [1, -1]) {
      const local = uv.map((pair) => [sign === 1 ? pair[axis] : 1 - pair[axis], pair[1 - axis]]);
      if (![0, 1].every((v) => local.some(([x, y]) => x < 0.22 && Math.abs(y - v) < 0.16))) continue;
      const tipPoints = local.filter(([x]) => x > 0.82);
      if (!tipPoints.length || !tipPoints.every(([, y]) => Math.abs(y - 0.5) < 0.16)) continue;
      if (!local.some(([x, y]) => x > 0.92 && Math.abs(y - 0.5) < 0.14)) continue;
      if (!local.every(([x, y]) => Math.abs(y - 0.5) <= 0.5 * (1 - x) + 0.14)) continue;
      const end: Point = [
        r.x + r.width * (axis === 0 ? (1 + sign) / 2 : 0.5),
        r.y + r.height * (axis === 1 ? (1 + sign) / 2 : 0.5),
      ];
      const along: Point = axis === 0 ? [sign, 0] : [0, sign];
      return { end, along, length: axis === 0 ? r.width : r.height * 1.3 };
    }
  // Fallback for diagonal curved/chevron arrowheads.
  const cx = r.x + r.width / 2,
    cy = r.y + r.height / 2;
  let far = points[0],
    farD = -1;
  for (const p of points) {
    const d = distance([cx, cy], p);
    if (d > farD) {
      farD = d;
      far = p;
    }
  }
  const along = vector([cx, cy], far);
  const mag = Math.hypot(along[0], along[1]);
  if (mag < 0.0005) return;
  const ux = along[0] / mag,
    uy = along[1] / mag;
  const vx = -uy,
    vy = ux;
  const proj = points.map((p) => {
    const dv = vector([cx, cy], p);
    return [dv[0] * ux + dv[1] * uy, dv[0] * vx + dv[1] * vy] as Point;
  });
  const xs = proj.map((p) => p[0]),
    ys = proj.map((p) => p[1]);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  const spanX = maxX - minX,
    spanY = maxY - minY;
  if (spanX < 0.001 || spanY < 0.001) return;
  const local = proj.map(([x, y]) => [(x - minX) / spanX, (y - minY) / spanY]);
  if (![0, 1].every((v) => local.some(([x, y]) => x < 0.22 && Math.abs(y - v) < 0.16))) return;
  const tipPoints = local.filter(([x]) => x > 0.82);
  if (!tipPoints.length || !tipPoints.every(([, y]) => Math.abs(y - 0.5) < 0.16)) return;
  if (!local.every(([x, y]) => Math.abs(y - 0.5) <= 0.5 * (1 - x) + 0.14)) return;
  return { end: far, along, length: spanX };
}

// Match an isosceles head, not a PDF path's arbitrary starting vertex.
// A notched head also has an inward vertex. Return candidate outward apexes
// ordered by symmetry and altitude so equilateral or wide V heads disambiguate
// cleanly against the arriving shaft.
function apexCandidates(tip: Shape) {
  if ((tip.points?.length ?? 0) > 7) {
    const head = roundedHead(tip);
    return head ? [head] : [];
  }
  const points = tip.points?.slice() ?? [];
  if (points.length > 3 && distance(points[0], points.at(-1)!) < 0.0001) points.pop();
  if (points.length !== 3 && points.length !== 4) return [];
  const candidates = points.flatMap((end, i) => {
    const a = points[(i + 1) % points.length],
      b = points[(i + points.length - 1) % points.length];
    const middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const along = vector(middle, end),
      across = vector(a, b);
    const length = distance(middle, end);
    const skew = Math.abs(cosine(along, across));
    if (
      length < 0.0006 ||
      distance(a, b) < 0.0005 ||
      skew > 0.28 ||
      length < distance(a, b) * 0.63
    )
      return [];
    return [{ end, along, length, skew }];
  });
  // For a 4-vertex notched stealth arrowhead, keep only the longest outward apex.
  if (points.length === 4) {
    const best = candidates.sort((a, b) => b.length - a.length)[0];
    return best ? [best] : [];
  }
  return candidates.sort((a, b) => a.skew - b.skew || b.length - a.length);
}

export function directedShaft(tip: Shape, shafts: Shape[]) {
  const heads = apexCandidates(tip);
  if (!heads.length) return;
  const rounded = (tip.points?.length ?? 0) > 7;
  let best = Infinity,
    bestEnd: Point | undefined,
    shaft: Shape | undefined,
    reverse = false;
  for (const { end, along, length } of heads) {
    for (const s of shafts) {
      const points = s.points!;
      if (points.length < 2) continue;
      for (const backwards of [false, true]) {
        const at = backwards ? points[0] : points.at(-1)!;
        const gap = distance(at, end);
        if (gap > Math.max(length * 1.6, 0.008)) continue;
        if (gap > length * 0.15 && cosine(vector(at, end), along) < 0.65) continue;
        const shaftSpan = distance(points[0], points.at(-1)!);
        const probe = Math.min(length * (rounded ? 0.2 : 0.7), Math.max(0.0005, shaftSpan * 0.6));
        const behind = backwards
          ? points.find((p) => distance(p, at) > probe)
          : points.findLast((p) => distance(p, at) > probe);
        if (!behind) continue;
        const alignment = cosine(vector(behind, end), along);
        if (!(alignment > (rounded ? 0.75 : 0.62))) continue;
        if (rounded && !(cosine(vector(behind, at), along) > 0.75)) continue;
        const cost = gap + length * (1 - alignment);
        if (cost < best) {
          best = cost;
          bestEnd = end;
          shaft = s;
          reverse = backwards;
        }
      }
    }
  }
  if (!shaft || !bestEnd) return;
  const ordered = shaft.points!.slice();
  if (reverse) ordered.reverse();
  if (distance(ordered.at(-1)!, bestEnd) < 0.0001) ordered.pop();
  return { points: [...ordered, bestEnd], dashed: shaft.dashed };
}
