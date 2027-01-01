import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { physicalLayout } from "@/server/pipeline/pdf-geometry.mjs";
import { extractRegions } from "@/server/reader-regions/extract";
import { readGraph } from "@/server/reader-regions/graph";
import { interpret, projectInsight, recipient } from "@/server/reader-regions/interpret";
import { chatJson } from "@/server/ai/provider";
import type { Repository } from "@/server/db";
import type { SourceMark } from "@/shared/reader-regions";

const state = vi.hoisted(() => ({
  model: "vision-model",
  image: "verified",
  text: "verified",
  checkedAt: "t1",
}));
vi.mock("@/server/ai/capabilities", () => ({
  capabilitiesFor: () => ({ ...state, channel: "codex" }),
  capabilityIdentity: () => state.model,
}));
vi.mock("@/server/ai/routing", () => ({
  routing: () => ({ deep: { channel: "codex", model: state.model } }),
}));
vi.mock("@/server/ai/provider", () => ({
  resolveAiConfig: vi.fn(() => ({
    model: state.model,
    provider: "openai",
    modelLabel: state.model,
    providerLabel: "codex",
    baseUrl: "https://cli.invalid/codex",
    selection: { mode: "codex" },
  })),
  chatJson: vi.fn(),
}));
vi.mock("@/server/reader-regions/index", () => ({
  readRegions: vi.fn(async () => ({
    regions: [{ text: "SSM block", caption: "Figure 3", symbols: [], evidence: [] }],
  })),
  verifyRegion: vi.fn(async () => ({ verified: true })),
}));

const OPS = {
  save: 10,
  restore: 11,
  transform: 12,
  setDash: 13,
  setFont: 14,
  showText: 15,
  constructPath: 16,
  stroke: 20,
  fill: 22,
  eoFill: 23,
  endPath: 28,
  paintImageXObject: 85,
  paintFormXObjectBegin: 90,
  paintFormXObjectEnd: 91,
};

function run(text: string, x: number, y: number, width = 0.01, height = 0.0126): SourceMark {
  return { text, rect: { x, y, width, height } };
}

function mockPage(
  items: Array<{ str: string; x: number; y: number; w?: number; h?: number; fontName?: string }>,
  opsList: { fnArray: number[]; argsArray: unknown[] },
  fonts: Record<string, unknown> = {},
) {
  return {
    getViewport: () => ({
      width: 1000,
      height: 1000,
      convertToViewportPoint: (x: number, y: number) => [x, y],
      transform: [1, 0, 0, 1, 0, 0],
    }),
    getTextContent: () => ({
      items: items.map(({ str, x, y, w = 10, h = 12, fontName = "f0" }) => ({
        str,
        width: w,
        height: h,
        fontName,
        transform: [h, 0, 0, h, x, y + 0.82 * h],
      })),
    }),
    commonObjs: {
      has: (k: string) => Object.hasOwn(fonts, k),
      get: (k: string) => fonts[k],
    },
    getOperatorList: () => opsList,
    cleanup() {},
  };
}

describe("P0-3 PDF vector arrows, rounded boxes & raster figures", () => {
  it("extracts compound filled chevron arrows (shaft + curved chevron tip) and dashed multi-bar arrows", async () => {
    // Models Mamba Fig.1 / Fig.3 PowerPoint/Keynote fill path: MLLLZ | MLLCCLLLCCZ
    const solidArrowPath = [
      // sub[0]: thin horizontal shaft bar from x=200..392 at y=200
      0, 200, 199.5, 1, 392, 199.5, 1, 392, 200.5, 1, 200, 200.5, 4,
      // sub[1]: filled chevron head pointing right to (400, 200) with 4 tiny wing curves
      0, 394, 197, 1, 400, 200, 1, 394, 203,
      2, 393.5, 203.2, 393, 203, 393, 202.5,
      2, 393, 202.2, 393.3, 202, 393.7, 201.8,
      1, 397.5, 200, 1, 393.7, 198.2, 1, 393.5, 198,
      2, 393.1, 197.8, 393, 197.5, 393.2, 197.2,
      2, 393.4, 197, 393.8, 196.9, 394, 197, 4,
    ];
    // Dashed multi-bar arrow pointing right from x=460..592 to x=600
    const dashedArrowPath = [
      0, 460, 199.5, 1, 490, 199.5, 1, 490, 200.5, 1, 460, 200.5, 4,
      0, 505, 199.5, 1, 535, 199.5, 1, 535, 200.5, 1, 505, 200.5, 4,
      0, 550, 199.5, 1, 592, 199.5, 1, 592, 200.5, 1, 550, 200.5, 4,
      0, 594, 197, 1, 600, 200, 1, 594, 203,
      2, 593.5, 203.2, 593, 203, 593, 202.5,
      2, 593, 202.2, 593.3, 202, 593.7, 201.8,
      1, 597.5, 200, 1, 593.7, 198.2, 1, 593.5, 198,
      2, 593.1, 197.8, 593, 197.5, 593.2, 197.2,
      2, 593.4, 197, 593.8, 196.9, 594, 197, 4,
    ];
    // Large rounded rectangle box (4 corner arcs + 4 straight sides, > 0.048 x 0.042)
    const roundedBox = (x: number, y: number, w: number, h: number, r = 6) => [
      0, x + r, y,
      1, x + w - r, y,
      2, x + w, y, x + w, y, x + w, y + r,
      1, x + w, y + h - r,
      2, x + w, y + h, x + w, y + h, x + w - r, y + h,
      1, x + r, y + h,
      2, x, y + h, x, y + h, x, y + h - r,
      1, x, y + r,
      2, x, y, x, y, x + r, y,
      4,
    ];
    const page = mockPage(
      [
        { str: "Encoder", x: 135, y: 194, w: 50 },
        { str: "SSM", x: 418, y: 194, w: 28 },
        { str: "Decoder", x: 615, y: 194, w: 50 },
      ],
      {
        fnArray: [
          OPS.constructPath,
          OPS.constructPath,
          OPS.constructPath,
          OPS.constructPath,
          OPS.constructPath,
        ],
        argsArray: [
          [OPS.stroke, [roundedBox(120, 172, 80, 56)]],
          [OPS.stroke, [roundedBox(400, 172, 60, 56)]],
          [OPS.stroke, [roundedBox(600, 172, 80, 56)]],
          [OPS.fill, [solidArrowPath]],
          [OPS.fill, [dashedArrowPath]],
        ],
      },
    );
    const layout = await physicalLayout({ numPages: 1, getPage: () => page }, 1, {
      OPS,
      Util: { transform: (_a: number[], b: number[]) => b },
    });
    expect(layout.shapes.filter((s: { type: string }) => s.type === "box")).toHaveLength(3);
    expect(layout.shapes.filter((s: { type: string }) => s.type === "tip")).toHaveLength(2);
    const graph = readGraph(layout.runs, layout.shapes, []);
    expect(graph).toBeDefined();
    expect(graph!.nodes.map((n) => n.text)).toEqual(["Encoder", "SSM", "Decoder"]);
    expect(graph!.edges).toHaveLength(2);
    expect(graph!.edges[0]).toMatchObject({ from: 0, to: 1 });
    expect(graph!.edges[1]).toMatchObject({ from: 1, to: 2, dashed: true });
  });

  it("recognizes open V-shaped stroked arrowheads without turning right-angle corners into tips", async () => {
    const shaft = [0, 200, 200, 1, 350, 200];
    const openV = [0, 342, 196, 1, 350, 200, 1, 342, 204];
    const rightAngleElbow = [0, 500, 200, 1, 510, 200, 1, 510, 210];
    const box = (x: number, y: number, w: number, h: number) => [
      0, x, y, 1, x + w, y, 1, x + w, y + h, 1, x, y + h, 4,
    ];
    const page = mockPage(
      [
        { str: "Input", x: 145, y: 194, w: 35 },
        { str: "Output", x: 365, y: 194, w: 40 },
      ],
      {
        fnArray: [
          OPS.constructPath,
          OPS.constructPath,
          OPS.constructPath,
          OPS.constructPath,
          OPS.constructPath,
        ],
        argsArray: [
          [OPS.stroke, [box(130, 180, 70, 40)]],
          [OPS.stroke, [box(350, 180, 70, 40)]],
          [OPS.stroke, [shaft]],
          [OPS.stroke, [openV]],
          [OPS.stroke, [rightAngleElbow]],
        ],
      },
    );
    const layout = await physicalLayout({ numPages: 1, getPage: () => page }, 1, {
      OPS,
      Util: { transform: (_a: number[], b: number[]) => b },
    });
    expect(layout.shapes.filter((s: { type: string }) => s.type === "tip")).toHaveLength(1);
    const graph = readGraph(layout.runs, layout.shapes, []);
    expect(graph?.nodes.map((n) => n.text)).toEqual(["Input", "Output"]);
    expect(graph?.edges).toHaveLength(1);
    expect(graph?.edges[0]).toMatchObject({ from: 0, to: 1 });
  });

  it("marks pure raster bitmap figures as rasterFigure so UI prompts vision analysis", () => {
    const [region] = extractRegions(
      {
        page: 3,
        context: [],
        runs: [run("Figure 1: The Transformer - model architecture.", 0.31, 0.52, 0.38)],
        shapes: [{ type: "image", rect: { x: 0.31, y: 0.09, width: 0.37, height: 0.41 } }],
      },
      {},
    );
    expect(region.kind).toBe("figure");
    expect(region.graph).toBeUndefined();
    expect(region.rasterFigure).toBe(true);
  });
});

describe("P0-3 partial fault-tolerance for vision interpretation", () => {
  const image = readFileSync("extensions/folio-connector/icons/folio-32.png").toString("base64");

  beforeEach(() => {
    vi.stubEnv("FOLIO_DISABLE_LLM", "0");
    Object.assign(state, { model: "vision-model", image: "verified", text: "verified", checkedAt: "t1" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it("filters out a single off-margin edge while preserving valid nodes, edges, intuition and steps", async () => {
    const payload = {
      intuition: "Input passes through Conv and SSM before output projection.",
      steps: [{ expression: "x -> Conv -> SSM", reason: "Sequential feature extraction." }],
      symbols: [],
      nodes: [
        { text: "Input", rect: { x: 0.1, y: 0.4, width: 0.15, height: 0.15 }, input: "", output: "", meaning: "" },
        { text: "Conv", rect: { x: 0.4, y: 0.4, width: 0.15, height: 0.15 }, input: "", output: "", meaning: "" },
        { text: "SSM", rect: { x: 0.75, y: 0.4, width: 0.15, height: 0.15 }, input: "", output: "", meaning: "" },
      ],
      edges: [
        { from: 0, to: 1, path: [[0.25, 0.47], [0.4, 0.47]] },
        // Off-margin by > 5.5% on target endpoint: must be filtered, not drop whole response!
        { from: 1, to: 2, path: [[0.55, 0.47], [0.62, 0.47]] },
      ],
      grid: [],
    };
    vi.mocked(chatJson).mockResolvedValue({ data: payload, tokens: 120 });
    const res = await interpret(
      {} as Repository,
      {
        recipient: recipient()!.id,
        mode: "image",
        kind: "figure",
        depth: "intro",
        consent: true,
        paperId: "p1",
        page: 8,
        attachment: "att-1",
        rect: { x: 0.15, y: 0.08, width: 0.72, height: 0.23 },
        image,
      },
      new AbortController().signal,
      true,
    );
    expect(res.unavailable).toBeUndefined();
    expect(res.insight?.intuition).toContain("Conv and SSM");
    expect(res.insight?.steps).toHaveLength(1);
    expect(res.insight?.graph?.nodes).toHaveLength(3);
    expect(res.insight?.graph?.edges).toHaveLength(1);
    expect(res.insight?.graph?.edges[0]).toMatchObject({ from: 0, to: 1 });
    expect(res.insight?.uncertainEdges).toBe(1);
  });

  it("still retains intuition and steps even if all returned edges exceed tolerance", () => {
    const insight = projectInsight(
      {
        intuition: "Diagram overview",
        steps: [{ expression: "A -> B", reason: "Main path" }],
        symbols: [],
        nodes: [
          { text: "A", rect: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 }, input: "", output: "", meaning: "" },
          { text: "B", rect: { x: 0.8, y: 0.1, width: 0.1, height: 0.1 }, input: "", output: "", meaning: "" },
        ],
        edges: [{ from: 0, to: 1, path: [[0.5, 0.5], [0.6, 0.5]] }],
        grid: [],
      },
      { x: 0.1, y: 0.1, width: 0.8, height: 0.5 },
    );
    expect(insight.intuition).toBe("Diagram overview");
    expect(insight.graph).toBeUndefined();
    expect(insight.uncertainEdges).toBe(1);
  });
});

describe("P0-3 formula side-by-side splitting, overbars, operators & scripts", () => {
  it("splits Mamba p.3 side-by-side equations (2a)/(2b)/(3a)/(3b) and associates overbars cleanly", () => {
    const runs: SourceMark[] = [
      // (2a): h_t = \bar{A} h_{t-1} + \bar{B} x_t
      run("ℎ", 0.4201, 0.5178, 0.0084),
      run("𝑡", 0.4287, 0.5225, 0.0042, 0.0092),
      run("=", 0.4394, 0.5178, 0.0096),
      run("𝑨", 0.4536, 0.5178, 0.0121),
      run("ℎ", 0.4647, 0.5178, 0.0084),
      run("𝑡", 0.4733, 0.5225, 0.0042, 0.0092),
      run("−", 0.4791, 0.5225, 0.0076, 0.0092),
      run("1", 0.4872, 0.5225, 0.0055, 0.0092),
      run("+", 0.4971, 0.5178, 0.0092),
      run("𝑩", 0.5099, 0.5178, 0.0102),
      run("𝑥", 0.5203, 0.5178, 0.0077),
      run("𝑡", 0.5283, 0.5225, 0.0042, 0.0092),
      run("(2a)", 0.5739, 0.5178, 0.0247),
      // (3a): \bar{K} = (C\bar{B}, C\bar{A}\bar{B}, ..., C\bar{A}^k\bar{B}, ...)
      run("𝑲", 0.651, 0.5178, 0.0107),
      run("=", 0.6679, 0.5178, 0.0096),
      run("(", 0.6828, 0.5178, 0.0054),
      run("𝑪𝑩", 0.6892, 0.5178, 0.0209),
      run(",", 0.7103, 0.5178, 0.0036),
      run("𝑪𝑨𝑩", 0.7171, 0.5178, 0.0327),
      run(", . . . ,", 0.7499, 0.5178, 0.0301),
      run("𝑪𝑨", 0.7832, 0.5178, 0.0228),
      run("𝑘", 0.8052, 0.5123, 0.0062, 0.0092),
      run("𝑩", 0.8132, 0.5178, 0.0102),
      run(", . . .", 0.8235, 0.5178, 0.024),
      run(")", 0.8504, 0.5178, 0.0054),
      run("(3a)", 0.8859, 0.5178, 0.0247),
      // (2b): y_t = C h_t
      run("𝑦", 0.4204, 0.5367, 0.0083),
      run("𝑡", 0.4287, 0.5413, 0.0042, 0.0092),
      run("=", 0.4394, 0.5367, 0.0096),
      run("𝑪", 0.4539, 0.5367, 0.0094),
      run("ℎ", 0.4638, 0.5367, 0.0084),
      run("𝑡", 0.4724, 0.5413, 0.0042, 0.0092),
      run("(2b)", 0.5733, 0.5367, 0.0253),
      // (3b): y = x ∗ \bar{K}
      run("𝑦", 0.6542, 0.5389, 0.0083),
      run("=", 0.6679, 0.5389, 0.0096),
      run("𝑥", 0.6815, 0.5389, 0.0077),
      run("∗", 0.6944, 0.5389, 0.0077),
      run("𝑲", 0.706, 0.5389, 0.0107),
      run("(3b)", 0.8853, 0.5389, 0.0253),
    ];
    const bar = (x: number, y: number, w: number) => ({
      type: "line" as const,
      rect: { x, y, width: w, height: 0 },
    });
    const shapes = [
      bar(0.4536, 0.5173, 0.0119),
      bar(0.5099, 0.5176, 0.0108),
      bar(0.6506, 0.5176, 0.0127),
      bar(0.6999, 0.5176, 0.0108),
      bar(0.7277, 0.5173, 0.0119),
      bar(0.7396, 0.5176, 0.0108),
      bar(0.7939, 0.5173, 0.0119),
      bar(0.8132, 0.5176, 0.0108),
      bar(0.7056, 0.5387, 0.0127),
    ];
    const regions = extractRegions({ page: 3, context: [], runs, shapes }, { kind: "formula" });
    expect(regions.map((r) => r.caption)).toEqual(["(2a)", "(2b)", "(3a)", "(3b)"]);
    expect(regions[0].symbols?.map((s) => s.text)).toEqual(["ℎ_𝑡", "=", "𝑨̄", "ℎ_𝑡−1", "+", "𝑩̄", "𝑥_𝑡"]);
    expect(regions[1].symbols?.map((s) => s.text)).toEqual(["𝑦_𝑡", "=", "𝑪", "ℎ_𝑡"]);
    expect(regions[2].symbols?.map((s) => s.text)).toEqual([
      "𝑲̄", "=", "(", "𝑪", "𝑩̄", "𝑪", "𝑨̄", "𝑩̄", "𝑪", "𝑨̄^𝑘", "𝑩̄", ")",
    ]);
    expect(regions[2].rect.x).toBeGreaterThan(0.6);
    expect(regions[3].symbols?.map((s) => s.text)).toEqual(["𝑦", "=", "𝑥", "∗", "𝑲̄"]);
  });

  it("distinguishes \\bar{A} from A and preserves (ΔA)^−1 and dot operator in Mamba Eq.(4)", () => {
    const runs: SourceMark[] = [
      run("𝑨", 0.351, 0.6291, 0.0121),
      run("=", 0.3674, 0.6291, 0.0096),
      run("exp", 0.3816, 0.6291, 0.0236),
      run("(", 0.406, 0.6291, 0.0054),
      run("Δ", 0.4122, 0.6291, 0.0104),
      run("𝑨", 0.4227, 0.6291, 0.0121),
      run(")", 0.4346, 0.6291, 0.0054),
      run("𝑩", 0.4734, 0.6291, 0.0102),
      run("=", 0.4887, 0.6291, 0.0096),
      run("(", 0.5037, 0.6291, 0.0054),
      run("Δ", 0.5099, 0.6291, 0.0104),
      run("𝑨", 0.5204, 0.6291, 0.0121),
      run(")", 0.5323, 0.6291, 0.0054),
      run("−", 0.539, 0.6267, 0.0076, 0.0092),
      run("1", 0.547, 0.6267, 0.0055, 0.0092),
      run("(", 0.5542, 0.6291, 0.0054),
      run("exp", 0.5602, 0.6291, 0.0236),
      run("(", 0.5846, 0.6291, 0.0054),
      run("Δ", 0.5909, 0.6291, 0.0104),
      run("𝑨", 0.6014, 0.6291, 0.0121),
      run(") −", 0.6132, 0.6291, 0.0202),
      run("𝑰", 0.6373, 0.6291, 0.0053),
      run(") ·", 0.6449, 0.6291, 0.0141),
      run("Δ", 0.6629, 0.6291, 0.0104),
      run("𝑩", 0.6734, 0.6291, 0.0102),
      run("(4)", 0.9014, 0.6291, 0.0173),
    ];
    const shapes = [
      { type: "line" as const, rect: { x: 0.351, y: 0.6286, width: 0.0119, height: 0 } },
      { type: "line" as const, rect: { x: 0.4734, y: 0.6289, width: 0.0108, height: 0 } },
    ];
    const [eq4] = extractRegions({ page: 3, context: [], runs, shapes }, { kind: "formula" });
    const texts = eq4.symbols!.map((s) => s.text);
    expect(texts).toContain("𝑨̄");
    expect(texts).toContain("𝑩̄");
    expect(texts).toContain(")^−1");
    expect(texts).toContain("·");
    expect(texts.filter((t) => t === "𝑨̄")).toHaveLength(1);
    expect(texts.filter((t) => t === "𝑨")).toHaveLength(3);
    expect(eq4.rect.y).toBeLessThan(0.6286);
  });

  it("preserves PE_(pos,2i), 10000^2i/d_model, FFN and splits xW_1 in Transformer formulas", () => {
    const ffnRuns: SourceMark[] = [
      run("FFN(", 0.3708, 0.7169, 0.0398),
      run("x", 0.4105, 0.7169, 0.0093),
      run(") = max(0", 0.4198, 0.7169, 0.0728),
      run(", xW", 0.4927, 0.7169, 0.0319),
      run("1", 0.5246, 0.7219, 0.0065, 0.0088),
      run("+", 0.5355, 0.7169, 0.0127),
      run("b", 0.5518, 0.7169, 0.007),
      run("1", 0.5588, 0.7219, 0.0065, 0.0088),
      run(")", 0.5661, 0.7169, 0.0063),
      run("W", 0.5724, 0.7169, 0.0154),
      run("2", 0.5878, 0.7219, 0.0065, 0.0088),
      run("+", 0.5987, 0.7169, 0.0127),
      run("b", 0.615, 0.7169, 0.007),
      run("2", 0.6219, 0.7219, 0.0065, 0.0088),
      run("(2)", 0.8056, 0.7169, 0.019),
    ];
    const [ffn] = extractRegions({ page: 5, context: [], runs: ffnRuns, shapes: [] }, { kind: "formula" });
    expect(ffn.symbols?.map((s) => s.text)).toEqual([
      "FFN", "(", "x", ")", "=", "max", "(", "0", "x", "W_1", "+", "b_1", ")", "W_2", "+", "b_2",
    ]);

    const peRuns: SourceMark[] = [
      run("P E", 0.3848, 0.4262, 0.0247),
      run("(", 0.4095, 0.4316, 0.0051, 0.0088),
      run("pos,", 0.4146, 0.4316, 0.0231, 0.0088),
      run("2", 0.4378, 0.4316, 0.0065, 0.0088),
      run("i", 0.4443, 0.4316, 0.0046, 0.0088),
      run(")", 0.4489, 0.4316, 0.0051, 0.0088),
      run("=", 0.4593, 0.4262, 0.0127),
      run("sin", 0.4765, 0.4262, 0.023),
      run("(", 0.4995, 0.4262, 0.0063),
      run("pos/", 0.5058, 0.4262, 0.0319),
      run("10000", 0.5377, 0.4262, 0.0407),
      run("2", 0.5784, 0.4241, 0.0065, 0.0088),
      run("i/d", 0.5849, 0.4241, 0.0181, 0.0088),
      run("model", 0.6029, 0.4274, 0.0203, 0.0063),
      run(")", 0.6249, 0.4262, 0.0063),
    ];
    const [pe] = extractRegions({ page: 6, context: [], runs: peRuns, shapes: [] }, { kind: "formula" });
    expect(pe.symbols?.map((s) => s.text)).toEqual([
      "PE_(pos,2i)", "=", "sin", "(", "pos", "/", "10000^2i/d_model", ")",
    ]);
  });

  it("decodes high-frequency CMSY TeX operator slots and flags unmapped glyphs", async () => {
    const cases = [
      { str: "!", code: 3, name: "asteriskmath", want: "∗" },
      { str: '"', code: 1, name: "periodcentered", want: "·" },
      { str: "#", code: 2, name: "multiply", want: "×" },
      { str: "$", code: 33, name: "arrowright", want: "→" },
      { str: "%", code: 49, name: "infinity", want: "∞" },
    ];
    const page = mockPage(
      cases.map(({ str }, i) => ({ str, x: 200 + i * 20, y: 200, fontName: "cmsy" })),
      {
        fnArray: [OPS.setFont, OPS.showText],
        argsArray: [
          ["cmsy", 12],
          [
            cases.map(({ str, code }) => ({
              isInFont: true,
              originalCharCode: code,
              unicode: str,
              width: 500,
            })),
          ],
        ],
      },
      {
        cmsy: {
          name: "ABCDEF+CMSY10",
          differences: new Map(cases.map(({ code, name }) => [code, name])),
        },
      },
    );
    const layout = await physicalLayout({ numPages: 1, getPage: () => page }, 1, {
      OPS,
      Util: {},
    });
    expect(layout.runs.map((r: SourceMark) => r.text)).toEqual(["∗", "·", "×", "→", "∞"]);

    // Unmapped non-token glyph must set uncertainGlyphs = true.
    const [unmapped] = extractRegions(
      {
        page: 1,
        context: [],
        runs: [run("x", 0.3, 0.2), run("=", 0.32, 0.2), run("§", 0.34, 0.2), run("y", 0.36, 0.2)],
        shapes: [],
      },
      { kind: "formula", rect: { x: 0.2, y: 0.15, width: 0.5, height: 0.15 } },
    );
    expect(unmapped.uncertainGlyphs).toBe(true);
  });
});
