import { describe, expect, it } from "vitest";
import { regionRequest, regionRect } from "@/shared/reader-regions";
import { extractRegions } from "@/server/reader-regions/extract";
import { parseValue } from "@/shared/region-value";
import { inputBranches, tracePath, walk } from "@/components/reader/regions/trace";
import { countFormulaVisit } from "@/components/reader/regions/actions";
import { enterTemporarySession, leaveTemporarySession } from "@/components/interests/signal-adapter";

const run = (text: string, x: number, y: number, width = 0.08) => ({
  text,
  rect: { x, y, width, height: 0.012 },
});
const rect = { x: 0.02, y: 0.1, width: 0.9, height: 0.6 };

describe("versioned PDF regions", () => {
  it("counts only deliberate revisits to the same symbol, formula and attachment", () => {
    const seen = new Map<string, number>();
    const source = { paperId: "p", page: 2, rect, attachment: "generation-a", kind: "formula" } as const;
    expect(countFormulaVisit(seen, source)).toBe(1);
    expect(countFormulaVisit(seen, source, 0)).toBe(1);
    expect(countFormulaVisit(seen, source, 1)).toBe(1);
    expect(countFormulaVisit(seen, { ...source, temporarySessionId: "trip" }, 0)).toBe(0);
    enterTemporarySession("trip");
    try {
      expect(countFormulaVisit(seen, source, 0)).toBe(0);
    } finally {
      leaveTemporarySession("trip");
    }
    expect(countFormulaVisit(seen, { ...source, attachment: "generation-b" }, 0)).toBe(1);
    expect(countFormulaVisit(seen, { ...source, page: 3 }, 0)).toBe(1);
    expect(countFormulaVisit(seen, { ...source, rect: { ...rect, y: 0.2 } }, 0)).toBe(1);
    expect(countFormulaVisit(seen, source, 0)).toBe(2);
    expect(countFormulaVisit(seen, source)).toBe(2);
  });
  it("rejects missing generations, out of bounds rectangles and unsafe page numbers", () => {
    expect(regionRect.safeParse({ ...rect, x: 0.8 }).success).toBe(false);
    expect(regionRequest.safeParse({ paperId: "p", page: 1 }).success).toBe(false);
    expect(regionRequest.safeParse({ paperId: "p", page: 1001, attachment: "v" }).success).toBe(false);
  });
  it("preserves signs, units and holes without turning ranges or footnotes into values", () => {
    expect(["−1.5%", "—", "0", "12 ± 1", "2–8", "1,250", "3.1 × 10^5", "5.7*"].map(parseValue)).toEqual([
      -1.5,
      null,
      0,
      12,
      null,
      1250,
      310000,
      null,
    ]);
  });
  it("aligns a missing middle cell to its own column and keeps the physical cell rectangle", () => {
    const runs = [
      run("Table 1: Time by group", 0.1, 0.15, 0.3),
      ...["Group", "Score (%)", "Time (s)"].map((v, i) => run(v, 0.1 + i * 0.2, 0.2)),
      run("First", 0.1, 0.22),
      run("0", 0.3, 0.22),
      run("12", 0.5, 0.22),
      run("Second", 0.1, 0.24),
      run("17", 0.5, 0.24),
      run("Third", 0.1, 0.26),
      run("−1", 0.3, 0.26),
      run("—", 0.5, 0.26),
    ];
    const table = extractRegions({ page: 2, runs, shapes: [], context: [] }, { rect, kind: "table" })[0]
      .table!;
    expect(table.headers.map((h) => h.text)).toEqual(["Group", "Score (%)", "Time (s)"]);
    expect(table.rows.map((row) => row.slice(1).map((c) => c.value))).toEqual([
      [0, 12],
      [null, 17],
      [-1, null],
    ]);
    expect(table.rows[1][2].rect).toEqual(runs[8].rect);
  });
  it("retains wrapped categorical rows and never treats their codes as measurements", () => {
    const runs = [
      run("Goal", 0.1, 0.2),
      run("Label", 0.45, 0.2),
      run("Observe", 0.1, 0.22),
      run("S1: First", 0.45, 0.22),
      run("and report", 0.1, 0.24),
      run("type", 0.45, 0.24),
      run("Analyze", 0.1, 0.26),
      run("S2: Second", 0.45, 0.26),
    ];
    const table = extractRegions({ page: 3, runs, context: [], shapes: [] }, { rect, kind: "table" })[0]
      .table!;
    expect(table.categorical).toBe(true);
    expect(table.rows.map((row) => row.map((c) => c.text))).toEqual([
      ["Observe and report", "S1: First type"],
      ["Analyze", "S2: Second"],
    ]);
    expect(table.rows.flat().every((c) => c.value === null)).toBe(true);
  });
  it("keeps grouped categories aligned to the printed row and excludes every entry from plots", () => {
    const runs = [run("Group", 0.1, 0.2), run("Level", 0.3, 0.2), run("State", 0.5, 0.2)];
    for (const [i, group] of ["One", "Two"].entries()) {
      const y = 0.22 + 0.06 * i;
      runs.push(
        run(group, 0.1, y),
        run("Above", 0.3, y),
        run("First", 0.5, y),
        run("Below", 0.3, y + 0.02),
        run("Second", 0.5, y + 0.02),
        run("part", 0.5, y + 0.04),
      );
    }
    const table = extractRegions({ page: 4, runs, context: [], shapes: [] }, { rect, kind: "table" })[0]
      .table!;
    expect(table.rows[3].map((c) => c.text)).toEqual(["Two", "Below", "Second part"]);
    expect(table.rows[3][0]).toMatchObject({ shared: true, rect: table.rows[2][0].rect });
    expect(table.rows.flat().every((c) => c.value === null)).toBe(true);
  });
  it("explains a merge by its labeled upstream branches without inventing a direct connection", () => {
    const nodes = ["A", "B", "×", "S", "+", "Next"].map((name, i) => run(name, 0.1 + i * 0.1, 0.2));
    const edges = [
      [0, 2],
      [1, 2],
      [2, 4],
      [3, 4],
      [4, 5],
      [4, 2],
    ].map(([from, to]) => ({ from, to }));
    expect(inputBranches({ nodes, edges }, 5)).toEqual(["A, B", "S"]);
    expect(inputBranches({ nodes, edges }, 0)).toEqual([]);
  });
  it("switches to feedback only with a matching passage, compound input and a prediction", () => {
    const nodes = ["input", "encoder", "output", "(input, feedback)", "update"].map((label, i) => ({
      ...run(label, 0.1, 0.2 + i * 0.05),
      evidence: i === 2 ? { ...run("a probability", 0.1, 0.2), page: 1 } : undefined,
    }));
    const edges = [
      { from: 0, to: 1 },
      { from: 1, to: 2 },
      { from: 3, to: 4 },
    ];
    const transition = { ...run("After feedback for this input", 0.4, 0.5), page: 1 };
    expect(walk({ nodes, edges, transition })).toEqual({ path: [0, 1, 2, 3, 4], switchAt: 3 });
    expect(walk({ nodes, edges })).toEqual({ path: [0, 1, 2] });
    expect(walk({ nodes, edges, transition: { ...transition, text: "After another event" } })).toEqual({
      path: [0, 1, 2],
    });
    expect(walk({ nodes, edges, transition }, 3)).toEqual({ path: [3, 4] });
  });
  it("keeps the connected output beyond a short caption without including the next column", () => {
    const box = (x: number) => ({
      type: "box" as const, rect: { x, y: 0.15, width: 0.1, height: 0.06 },
    });
    const [region] = extractRegions({
      page: 2,
      context: [],
      runs: [run("Figure 2: Two sensor streams.", 0.15, 0.25, 0.4)],
      shapes: [
        box(0.15), box(0.35), box(0.57), box(0.8),
        { type: "line", rect: { x: 0.25, y: 0.18, width: 0.1, height: 0.001 } },
        { type: "line", rect: { x: 0.45, y: 0.18, width: 0.114, height: 0.001 } },
        { type: "tip", points: [[0.57, 0.18]], rect: { x: 0.56, y: 0.175, width: 0.01, height: 0.01 } },
      ],
    }, {});
    expect(region.rect.x + region.rect.width).toBeGreaterThanOrEqual(0.67);
    expect(region.rect.x + region.rect.width).toBeLessThan(0.8);
  });
  it("does not infer graph edges from spatial order or cross disconnected subfigures", () => {
    expect(tracePath(4, [], 2)).toEqual([2]);
    expect(
      tracePath(
        5,
        [
          { from: 2, to: 3 },
          { from: 0, to: 1 },
          { from: 3, to: 2 },
        ],
        2,
      ),
    ).toEqual([2, 3]);
  });
});
