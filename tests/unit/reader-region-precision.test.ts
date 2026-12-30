import { readGraph } from "@/server/reader-regions/graph";
import { describe, expect, it } from "vitest";
import { extractRegions } from "@/server/reader-regions/extract";
import type { Shape } from "@/server/reader-regions/layout";
import type { SourceMark } from "@/shared/reader-regions";

function mark(text: string, x: number, y: number, width = 0.012, height = 0.012) {
  return { text, rect: { x, y, width, height } };
}
const read = (runs: SourceMark[], shapes: Shape[] = []) =>
  extractRegions(
    { page: 1, context: [], runs, shapes },
    {
      kind: "formula",
      rect: { x: 0.1, y: 0.1, width: 0.8, height: 0.5 },
    },
  )[0];

describe("PDF glyph geometry", () => {
  it("keeps simultaneous scripts together, with every occurrence in reading order", () => {
    const result = read([
      mark("α", 0.28, 0.25),
      mark("k", 0.292, 0.248, 0.006, 0.008),
      mark("ij", 0.292, 0.256, 0.01, 0.008),
      mark("=", 0.31, 0.25),
      mark("α", 0.33, 0.25),
      mark("ij", 0.342, 0.256, 0.01, 0.008),
      mark("β", 0.28, 0.27),
      mark("′", 0.292, 0.268, 0.005, 0.008),
      mark("2", 0.292, 0.276, 0.006, 0.008),
    ]);
    expect(result.symbols?.map((s) => s.text)).toEqual(["α_ij^k", "=", "α_ij", "β_2^′"]);
    expect(result.symbols![0].rect.height).toBeCloseTo(0.016);
  });

  it("reads above the rule then below it, even with a shorter numerator", () => {
    const result = read(
      [
        mark("X", 0.3, 0.2),
        mark("=", 0.32, 0.2),
        mark("Y", 0.37, 0.192),
        mark("a", 0.35, 0.209),
        mark("+", 0.37, 0.209),
        mark("a", 0.39, 0.209),
      ],
      [{ type: "line", rect: mark("", 0.345, 0.206, 0.065, 0).rect }],
    );
    expect(result.symbols?.map((s) => s.text)).toEqual(["X", "=", "Y", "a", "+", "a"]);
    expect(result.symbols?.map((s) => s.part)).toEqual([
      undefined,
      undefined,
      "numerator",
      "denominator",
      "denominator",
      "denominator",
    ]);
  });

  it("never decodes unknown font glyphs by guessing, or promotes a tag to an operand", () => {
    const result = read([
      mark("x", 0.3, 0.2),
      mark("=", 0.32, 0.2),
      mark("\ue3ff", 0.36, 0.2),
      mark("(12)", 0.78, 0.2),
    ]);
    expect(result.symbols?.map((s) => s.text)).toEqual(["x", "="]);
    expect(result.uncertainGlyphs).toBe(true);
    expect(result.text).not.toContain("\ue3ff");
  });
});

describe("PDF arrow geometry", () => {
  it("joins a filled triangle to its shaft using the actual apex and retains subscripts", () => {
    const graph = readGraph(
      [mark("S", 0.281, 0.194), mark("2", 0.293, 0.199, 0.006, 0.008), mark("T", 0.402, 0.194)],
      [
        {
          type: "line",
          rect: mark("", 0.3, 0.2, 0.099, 0).rect,
          points: [
            [0.3, 0.2],
            [0.399, 0.2],
          ],
        },
        {
          type: "tip",
          rect: mark("", 0.39, 0.197, 0.01, 0.006).rect,
          points: [
            [0.39, 0.197],
            [0.4, 0.2],
            [0.39, 0.203],
          ],
        },
      ],
      [],
    );
    expect(graph?.nodes.map((n) => n.text)).toEqual(["S_2", "T"]);
    expect(graph?.edges[0].points?.at(-1)).toEqual([0.4, 0.2]);
  });
});

it("preserves a curved feedback edge and refuses the same head facing against its shaft", () => {
  const node = mark("A", 0.3, 0.2, 0.024, 0.024);
  const curve: Shape = {
    type: "line",
    rect: mark("", 0.3, 0.15, 0.06, 0.05).rect,
    dashed: true,
    points: [
      [0.3, 0.2],
      [0.28, 0.15],
      [0.322, 0.15],
      [0.322, 0.199],
    ],
  };
  const head: Shape = {
    type: "tip",
    rect: mark("", 0.319, 0.19, 0.006, 0.01).rect,
    points: [
      [0.319, 0.19],
      [0.322, 0.2],
      [0.325, 0.19],
    ],
  };
  const graph = readGraph([node], [curve, head], []);
  expect(graph?.edges).toMatchObject([{ from: 0, to: 0, dashed: true }]);
  expect(
    readGraph(
      [node],
      [
        curve,
        {
          ...head,
          points: [
            [0.319, 0.21],
            [0.322, 0.2],
            [0.325, 0.21],
          ],
        },
      ],
      [],
    ),
  ).toBeUndefined();
});

it("keeps separate sum limits, even with a repeated index", () => {
  const result = read([
    mark("K", 0.31, 0.2, 0.007, 0.008),
    mark("∑", 0.305, 0.202, 0.018),
    mark("k", 0.305, 0.229, 0.006, 0.008),
    mark("=1", 0.311, 0.229, 0.012, 0.008),
    mark("∑", 0.335, 0.202, 0.018),
    mark("k", 0.341, 0.229, 0.006, 0.008),
    mark("β", 0.36, 0.214, 0.012),
    mark("k", 0.372, 0.212, 0.006, 0.008),
  ]);
  expect(result.symbols?.map((s) => s.text)).toEqual(["∑_k=1^K", "∑_k", "β^k"]);
});

it("keeps a radical with the operand underneath the fraction rule", () => {
  const result = read(
    [
      mark("P, Q", 0.23, 0.2, 0.04),
      mark("=", 0.28, 0.2),
      mark("PQ", 0.31, 0.192, 0.024),
      mark("T", 0.334, 0.19, 0.006, 0.008),
      mark("√", 0.31, 0.2),
      mark("d", 0.322, 0.21),
    ],
    [{ type: "line", rect: mark("", 0.31, 0.207, 0.035, 0).rect }],
  );
  expect(result.symbols?.slice(-4).map((s) => [s.text, s.part])).toEqual([
    ["P", "numerator"],
    ["Q^T", "numerator"],
    ["√", "denominator"],
    ["d", "denominator"],
  ]);
});

it("tracks distinct parallel arrowheads but ignores duplicate PDF paint passes", () => {
  const arrow = (y: number): Shape[] => [
    {
      type: "line",
      rect: mark("", 0.3, y, 0.099, 0).rect,
      points: [
        [0.3, y],
        [0.399, y],
      ],
    },
    {
      type: "tip",
      rect: mark("", 0.39, y - 0.003, 0.01, 0.006).rect,
      points: [
        [0.39, y - 0.003],
        [0.4, y],
        [0.39, y + 0.003],
      ],
    },
  ];
  const graph = readGraph(
    [mark("P", 0.284, 0.19, 0.015, 0.023), mark("Q", 0.402, 0.19, 0.015, 0.023)],
    [...arrow(0.2), ...arrow(0.2), ...arrow(0.21)],
    [],
  );
  expect(graph?.edges).toHaveLength(1);
  expect(graph?.edges[0].parallel).toHaveLength(1);
});

it("detects a matrix by paired delimiter extents and orders entries by row", () => {
  const runs = [
    mark("R", 0.23, 0.23),
    mark("=", 0.25, 0.23),
    mark("(2)", 0.75, 0.23, 0.025),
    ...[0.28, 0.56].flatMap((x) => [0.2, 0.22, 0.24, 0.26].map((y) => mark("\ue9ff", x, y))),
    ...[0.31, 0.42].flatMap((x, i) => [0.2, 0.23, 0.26].map((y, j) => mark(String(i + j * 2), x, y))),
  ];
  const [r] = extractRegions({ page: 1, context: [], shapes: [], runs }, { kind: "formula" });
  expect(r.matrix).toBe(true);
  expect(r.symbols?.map((s) => s.text)).toEqual(["R", "=", "0", "1", "2", "3", "4", "5"]);
  expect(r.rect.y).toBeLessThan(0.2);
  expect(r.rect.y + r.rect.height).toBeGreaterThan(0.27);
});

it("keeps an unlabelled rounded triangular cap as a physical arrow only", () => {
  const points: [number, number][] = [
    [0.4, 0.198],
    [0.409, 0.1998],
    [0.41, 0.2],
    [0.409, 0.2002],
    [0.4, 0.202],
    [0.4, 0.2019],
    [0.4, 0.1982],
    [0.4, 0.198],
  ];
  const shapes: Shape[] = [
    {
      type: "line",
      points: [
        [0.2, 0.2],
        [0.4, 0.2],
      ],
      rect: mark("", 0.2, 0.2, 0.2, 0).rect,
    },
    { type: "tip", points, rect: mark("", 0.4, 0.198, 0.01, 0.004).rect },
  ];
  const graph = readGraph([], shapes, []);
  expect(graph?.arrows).toHaveLength(1);
  expect(graph?.edges).toEqual([]);
  expect(graph?.nodes).toEqual([]);
  points[3] = [0.41, 0.202];
  expect(readGraph([], shapes, [])).toBeUndefined();
});

it("keeps the last row when both extension glyphs end above the drawn matrix", () => {
  const runs = [
    mark("R", 0.23, 0.252),
    mark("=", 0.25, 0.252),
    mark("(2)", 0.75, 0.252, 0.025),
    ...[0.28, 0.56].flatMap((x) => [0.196, 0.216, 0.236, 0.256, 0.278].map((y) => mark("\ue9ff", x, y))),
    ...[0.31, 0.42].flatMap((x, i) =>
      [0.205, 0.226, 0.247, 0.277, 0.297].map((y, j) => mark(String(i + j * 2), x, y)),
    ),
    mark("where the indices are", 0.3, 0.322, 0.22),
    mark("n", 0.525, 0.322),
  ];
  const [r] = extractRegions({ page: 1, context: [], shapes: [], runs }, { kind: "formula" });
  expect(r.symbols?.slice(-2).map((s) => s.text)).toEqual(["8", "9"]);
  expect(r.rect.y + r.rect.height).toBeGreaterThan(0.309);
  expect(r.rect.y + r.rect.height).toBeLessThan(0.322);
});
