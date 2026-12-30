import { it, expect } from "vitest";
import { physicalLayout } from "@/server/pipeline/pdf-geometry.mjs";
import { extractRegions } from "@/server/reader-regions/extract";
import type { SourceMark } from "@/shared/reader-regions";

function mark(text: string, x: number, y: number, width = 10, height = 12) {
  return { text, rect: { x: x / 1000, y: y / 1000, width: width / 1000, height: height / 1000 } };
}
const sample = (runs: SourceMark[]) =>
  extractRegions(
    { page: 1, runs, context: [], shapes: [] },
    { kind: "formula", rect: { x: 0.1, y: 0.15, width: 0.8, height: 0.2 } },
  )[0];
const labels = (runs: SourceMark[]) => sample(runs).symbols!.map((s) => s.text);
it("distinguishes the CMEX display operator from a literal X using the font, glyph and its limits", async () => {
  const items = [
    ["X", 210, 201, "ext"],
    ["X", 260, 201, "body"],
    ["X", 310, 201, "ext"],
    ["X", 360, 201, "ambiguous"],
    ["M", 215, 200, "body"],
    ["i=1", 211, 231, "body"],
    ["j∈B", 261, 231, "body"],
  ].map(([str, x, y, fontName], i) => {
    const h = i < 4 ? 12 : 8;
    return {
      str,
      fontName,
      width: i < 4 ? 17.334 : 12,
      height: h,
      transform: [h, 0, 0, h, x, Number(y) + 0.82 * h],
    };
  });
  const font = (name: string) => ({ name });
  const page = {
    getViewport: () => ({
      width: 1000,
      height: 1000,
      convertToViewportPoint: (x: number, y: number) => [x, y],
      transform: [1, 0, 0, 1, 0, 0],
    }),
    getTextContent: () => ({ items }),
    cleanup() {},
    commonObjs: { has: () => true, get: (key: string) => font(key === "body" ? "CMR10" : "ABCDEF+CMEX10") },
    getOperatorList: () => ({
      fnArray: [1, 2, 1, 2],
      argsArray: [
        ["ext", 12],
        [[{ unicode: "X", originalCharCode: 88, width: 1444.5, isInFont: true }]],
        ["ambiguous", 12],
        [[{ unicode: "X", originalCharCode: 90, width: 1444.5, isInFont: true }]],
      ],
    }),
  };
  const l = await physicalLayout({ numPages: 1, getPage: () => page }, 1, {
    OPS: { setFont: 1, showText: 2 },
    Util: {},
  });
  expect(l.runs.slice(0, 4).map((m: SourceMark) => m.text)).toEqual(["∑", "X", "□", "□"]);
  expect(labels(l.runs)).toContain("∑_i=1^M");
  expect(sample(l.runs).uncertainGlyphs).toBe(true);
  expect(labels(l.runs)).toContain("□");
});
it("combines only geometrically coincident accents and keeps separate labels at each location", () => {
  const runs = [205, 290].flatMap((x) => [
    mark("ˆ", x + 2, 198, 5),
    mark("𝐴", x, 200),
    mark("𝑖", x + 10, 204, 4, 9),
    mark(",", x + 14, 203, 3, 10),
    mark("𝑡", x + 17, 204, 4, 9),
  ]);
  const s = sample(runs).symbols!;
  expect(s.map((x) => x.text)).toEqual(["𝐴̂_𝑖,𝑡", "𝐴̂_𝑖,𝑡"]);
  expect(s[0].rect.x + s[0].rect.width).toBeLessThan(s[1].rect.x);
  expect(
    labels([
      mark("(ˆ", 202, 200, 16),
      mark("s", 209, 200, 9),
      mark("y", 218, 205, 7, 8),
      mark("j", 225, 208, 5, 6),
      mark("∥", 244, 200),
      mark("2", 254, 198, 6, 8),
      mark("2", 254, 206, 6, 8),
    ]),
  ).toEqual(["ŝ_y_j", "∥_2^2"]);
});
it("preserves comparison signs, thin kerning and operators inside a script without consuming baseline arithmetic", () => {
  expect(
    labels([
      mark("π", 200, 200),
      mark("𝑟𝑒 𝑓", 210, 205, 16, 8),
      mark("𝑜", 231, 200),
      mark("𝑖", 241, 205, 4, 8),
      mark(",", 245, 205, 3, 8),
      mark("<𝑡", 248, 205, 12, 8),
      mark("o", 275, 200),
      mark("≤", 285, 205, 8, 8),
      mark("t", 293, 205, 4, 8),
    ]),
  ).toEqual(["π_𝑟𝑒𝑓", "𝑜_𝑖,<𝑡", "o_≤t"]);
  expect(
    labels([
      mark("M", 200, 200),
      mark("t", 210, 205, 4, 9),
      mark("−", 216, 205, 8, 9),
      mark("1", 224, 205, 5, 9),
      mark("−", 234, 200),
      mark("X", 247, 200),
      mark("−", 258, 200),
      mark("1", 269, 200),
    ]),
  ).toEqual(["M_t−1", "−", "X", "−", "1"]);
});
it("keeps the adjacent paragraph out of large displays", () => {
  const runs = [
    mark("M", 320, 200),
    mark("=", 334, 200),
    mark("∑", 350, 188, 17),
    mark("i=1", 351, 216, 15, 8),
    mark("a", 370, 200),
    mark("k", 380, 205, 5, 9),
    mark("(9)", 800, 200),
    mark("Î", 325, 230, 14),
    mark("other prose below", 350, 239, 102),
  ];
  const [r] = extractRegions({ page: 1, runs, shapes: [], context: [] }, { kind: "formula" });
  expect(r.symbols?.map((s) => s.text)).not.toContain("Î");
  expect(r.rect.y + r.rect.height).toBeLessThan(0.231);
});

it("retains a matching pair of bars around a nested index in a sum limit, without pairing across rows or arguments", () => {
  const upper = [
    mark("|", 200, 196, 3, 9),
    mark("x", 204, 196, 6, 8),
    mark("i", 210, 199, 4, 6),
    mark("|", 215, 196, 3, 9),
  ];
  expect(labels([...upper, mark("∑", 199, 197, 20), mark("j=1", 201, 225, 16, 8)])).toEqual([
    "∑_j=1^|x_i|",
  ]);
  expect(
    labels([mark("q", 192, 196), ...upper.slice(0, -1), mark("|", 215, 220, 3, 9), mark("t", 219, 220)]),
  ).not.toContain("|x_i|");
  expect(
    labels([mark("|", 199, 200, 3), mark("x", 203, 200), mark("y", 216, 200), mark("|", 227, 200, 3)]),
  ).not.toContain("|x|");
});

it("keeps repeated operator steps bound to distinct source indices", async () => {
  const { derive } = await import("@/components/reader/regions/formula");
  const r = sample([
    mark("=", 140, 212),
    ...[200, 300].flatMap((x) => [mark("∑", x, 197, 20), mark("j=1", x + 1, 225, 16, 8)]),
  ]);
  const steps = derive(r, (zh: string) => zh);
  expect(steps).toHaveLength(2);
  expect(new Set(steps.map((s) => ("symbolIndex" in s ? s.symbolIndex : undefined))).size).toEqual(2);
});

it("keeps a prime inside an upper limit and leaves literal X and times alone", () => {
  const got = labels([
    mark("X", 160, 205),
    mark("×", 180, 205),
    mark("∑", 206, 197, 21),
    mark("C", 210, 196, 8, 9),
    mark("′", 218, 193, 4, 6),
    mark("s=1", 209, 225, 16, 8),
  ]);
  expect(got).toEqual(["X", "×", "∑_s=1^C′"]);
});
it("binds a zero-advance circumflex only to a unique aligned base and reads thin solid masks", async () => {
  const items = [
    ["̂", 205, 0],
    ["z", 205, 9],
    ["̂", 260, 0],
  ].map(([str, x, width]) => ({ str, width, height: 12, transform: [12, 0, 0, 12, x, 210] }));
  const page = {
    getViewport: () => ({
      width: 1000,
      height: 1000,
      convertToViewportPoint: (x: number, y: number) => [x, y],
      transform: [1, 0, 0, 1, 0, 0],
    }),
    getTextContent: () => ({ items }),
    cleanup() {},
    getOperatorList: () => ({
      fnArray: [1, 2, 1, 2],
      argsArray: [[20, 0, 0, -0.6, 200, 224], [], [25, 0, 0, 26, 200, 240], []],
    }),
  };
  const l = await physicalLayout({ numPages: 1, getPage: () => page }, 1, {
    OPS: { transform: 1, paintSolidColorImageMask: 2 },
    Util: { transform: (_: unknown, a: number[]) => a },
  });
  expect(labels(l.runs)).toEqual(["ẑ", "□"]);
  expect(sample(l.runs).uncertainGlyphs).toBe(true);
  expect(l.shapes).toHaveLength(1);
  expect(l.shapes[0].type).toBe("line");
});

it("keeps a nearby partial derivative out of a damaged side limit and flags the location", () => {
  const result = sample([
    mark("∑", 260, 200, 18),
    mark("k", 278, 216, 4, 8),
    mark("=1", 282, 216, 12, 8),
    mark("∂u", 299, 205, 12, 8),
    mark("∂v", 299, 215, 12, 8),
  ]);
  const symbols = result.symbols!.map((p) => p.text);
  expect(symbols.filter((t) => t === "∂")).toHaveLength(2);
  expect(symbols).toContain("∑□");
  expect(result.uncertainGlyphs).toBe(true);
});
it("does not assign a zero-advance hat with two coincident bases", () => {
  const out = sample([mark("\u0302", 211, 210, 8), mark("u", 210, 210), mark("v", 211, 210)]);
  expect(out.uncertainGlyphs).toBe(true);
  expect(out.symbols?.map((s) => s.text)).toEqual(expect.arrayContaining(["u", "v", "□"]));
});

it("uses the embedded math-italic epsilon slot only where glyph and advance agree", async () => {
  // A ToUnicode map can disagree with the embedded font's /epsilon1.
  // The seven-bit drawing code, Unicode text and font are independent.
  const cases = [
    { str: "ǫ", font: "CMMI10", code: 15, width: 405, want: "ϵ" },
    { str: "ǫ", font: "CMMI7", code: 15, width: 476, want: "ϵ" },
    { str: "ǫ", font: "CMR10", code: 15, width: 405, want: "ǫ" },
    { str: "ǫ", font: "CMMI10", code: 15, width: 405, name: "rho1", want: "□" },
    { str: "ǫ", font: "CMMI10", code: 26, width: 405, want: "□" },
    { str: "ǫ", font: "CMMI10", code: 15, width: 405, advance: 640, want: "□" },
    ...["ρ", "ϱ", "ε", "ϵ"].map((str) => ({ str, font: "CMMI10", code: 15, width: 405, want: str })),
  ];
  const items = cases.map(({ str, width, advance }, i) => ({
    str,
    width: (advance ?? width) * 0.012,
    height: 12,
    fontName: String(i),
    transform: [12, 0, 0, 12, 204 + 25 * i, 213],
  }));
  const page = {
    getViewport: () => ({
      width: 1000,
      height: 1000,
      convertToViewportPoint: (x: number, y: number) => [x, y],
    }),
    getTextContent: () => ({ items }),
    commonObjs: {
      has: () => true,
      get: (id: string) => ({
        name: "ABCDEF+" + cases[Number(id)].font,
        differences: new Map([[15, cases[Number(id)].name ?? "epsilon1"]]),
      }),
    },
    getOperatorList: () => ({
      fnArray: cases.flatMap(() => [1, 2]),
      argsArray: cases.flatMap(({ str, code, width }, i) => [
        [String(i), 12],
        [[{ isInFont: true, originalCharCode: code, unicode: str, width }]],
      ]),
    }),
    cleanup() {},
  };
  const layout = await physicalLayout({ numPages: 1, getPage: () => page }, 1, {
    OPS: { setFont: 1, showText: 2 },
    Util: {},
  });
  const region = sample(layout.runs);
  expect(region.symbols!.map((s) => s.text)).toEqual(cases.map((c) => c.want));
  expect(region.symbols!.map((s) => s.rect.x)).toEqual(items.map((i) => i.transform[4] / 1000));
  expect(region.uncertainGlyphs).toBe(true);
});

it.each([
  ["the identical font and unique advance", true, 0, 405, true],
  ["a different font object with the same name", false, 0, 405, false],
  ["two slots with matching advances", true, 405, 405, false],
  ["a different advance", true, 0, 560, false],
] as const)(
  "checks previous-page definitions against %s",
  async (_, shared, duplicate, advance, matched) => {
    const widths: number[] = [];
    widths[15] = 405;
    widths[25] = duplicate;
    const font = { name: "CMMI10", differences: new Map([[15, "epsilon1"]]), widths, defaultWidth: 500 };
    let scans = 0;
    const getPage = (page: number) => ({
      getViewport: () => ({
        width: 1000,
        height: 1000,
        convertToViewportPoint: (x: number, y: number) => [x, y],
      }),
      getTextContent: () => ({
        items: [
          {
            str: "ǫ",
            fontName: "a",
            width: (page === 2 ? 405 : advance) * 0.012,
            height: 12,
            transform: [12, 0, 0, 12, 200, 220],
          },
          {
            str: page === 2 ? "= 1" : "is a constant.",
            width: 100,
            height: 12,
            transform: [12, 0, 0, 12, 210, 220],
          },
        ],
      }),
      commonObjs: { has: () => true, get: () => (shared || page === 2 ? font : { ...font }) },
      getOperatorList: () => {
        scans++;
        return {
          fnArray: [1, 2],
          argsArray: [["a", 12], [[{ isInFont: true, originalCharCode: 15, unicode: "ǫ", width: 405 }]]],
        };
      },
      cleanup() {},
    });
    const layout = await physicalLayout({ numPages: 2, getPage }, 2, {
      OPS: { setFont: 1, showText: 2 },
      Util: {},
    });
    expect(layout.shapes).toEqual([]);
    const [r] = extractRegions(
      { ...layout, shapes: [] },
      {
        kind: "formula",
        rect: { x: 0.1, y: 0.15, width: 0.8, height: 0.2 },
      },
    );
    const symbol = r.symbols![0];
    expect(symbol.text).toBe("ϵ");
    expect(symbol.mentions.some((m) => m.page === 1 && m.text === "ϵ is a constant.")).toBe(matched);
    expect(scans).toBe(1);
  },
);
