import { it, expect } from "vitest";
import { extractRegions } from "@/server/reader-regions/extract";
import type { PhysicalLayout } from "@/server/reader-regions/layout";
function run(text: string, x: number, y: number, width = 10, height = 12) {
  return { text, rect: { x: x / 1000, y: y / 1000, width: width / 1000, height: height / 1000 } };
}
const get = (runs: PhysicalLayout["runs"], shapes: PhysicalLayout["shapes"] = []) =>
  extractRegions({ page: 1, context: [], runs, shapes }, {});
const figure = { type: "image" as const, rect: run("", 120, 120, 760, 170).rect };
it.each(["|", "｜"])("reads the printed number even when %s is a separate run", (sep) => {
  const [r] = get(
    [run("Figure 17", 120, 300, 60), run(sep, 181, 300), run("An example caption", 192, 300, 300)],
    [figure],
  );
  expect(r.caption).toBe("Figure 17 " + sep + " An example caption");
});
const columns = [80, 96, 112, 128, 198, 242].flatMap((y) => [
  run("An unrelated paragraph on the left.", 96, y, 370),
  run("An unrelated paragraph on the right.", 520, y === 198 ? 169 : y, 375),
]);
it("separates two columns, unnumbered displays and prose at the same height", () => {
  const found = get([
    ...columns,
    run("a", 625, 198),
    run("=", 636, 198),
    run("∑", 654, 186, 23),
    run("i=1", 656, 215, 19, 8),
    run("Z", 681, 198),
    run("x", 694, 198),
    run("where the ratio is x = 1", 531, 265, 246),
  ]);
  expect(found).toHaveLength(1);
  expect(found[0].rect.x).toBeGreaterThan(0.52);
  expect(found[0].symbols!.map((s) => s.text)).toEqual(["a", "=", "∑_i=1", "Z", "x"]);
});
it("does not merge simultaneous right and left equations", () => {
  const found = get([
    ...columns.filter((m) => m.rect.y !== 0.198),
    run("y", 264, 198),
    run("=", 278, 198),
    run("Q", 292, 198),
    run("s", 684, 198),
    run("=", 698, 198),
    run("R", 712, 198),
  ]);
  expect(found.map((x) => x.text).sort()).toEqual(["s = R", "y = Q"]);
});
it("joins a centered equation tag to its two-line display, excluding neighboring tags and limits", () => {
  const found = get([
    run("k", 415, 173),
    run("=", 430, 173),
    run("0", 445, 173),
    run("(7)", 856, 173, 24),
    run("J", 140, 205),
    run("=", 156, 205),
    run("f", 175, 205),
    run("(", 184, 205),
    run("x", 194, 205),
    run(")", 205, 205),
    run("∑", 229, 223, 25),
    run("i=1", 230, 249, 21, 8),
    run("1", 303, 230),
    run("g", 302, 244),
    run("α", 319, 237),
    run("x", 342, 237),
    run("−", 410, 237),
    run("β", 433, 237),
    run("D", 462, 237),
    run("(8)", 856, 226, 24),
    run("f", 416, 274),
    run("=", 431, 274),
    run("3", 446, 274),
    run("(9)", 856, 274, 24),
  ]);
  expect(found.map((r) => r.caption)).toEqual(["(7)", "(8)", "(9)"]);
  expect(found[1].symbols?.map((s) => s.text)).toEqual(expect.arrayContaining(["J", "∑_i=1", "β", "D"]));
  expect(found[1].text).not.toMatch(/[k03]/);
});
it("does not promote an inline citation or a cross-column join to a display", () => {
  expect(
    get([
      run("The result is given in", 280, 200, 170),
      run("x", 460, 200),
      run("=", 476, 200),
      run("1", 490, 200),
      run("(8)", 506, 200, 20),
    ]),
  ).toEqual([]);
});
it("does not swallow real equations inside a page-sized PDF form", () => {
  const runs = [
    ...[100, 116, 132, 148].map((y) => run("Paragraph material across the entire page.", 150, y, 700)),
    run("P", 371, 315),
    run("=", 385, 315),
    run("Q", 400, 315),
    run("(2)", 825, 315, 30),
  ];
  expect(
    get(runs, [{ type: "form", rect: run("", 0, 30, 1000, 940).rect }]).map((r) => r.caption),
  ).toContain("(2)");
});

it("preserves complete caption lines beyond six rows and 600 characters, stopping before body text", () => {
  const sentence =
    "A much longer caption with multiple observations and supporting words across an entire printed line.";
  const rows = Array.from({ length: 9 }, (_, i) =>
    run((i ? "" : "Figure 8: ") + sentence, 120, 300 + i * 15, 760),
  );
  const [r] = get(
    [...rows, run("Final words.", 120, 435, 110), run("The following paragraph.", 120, 452, 760)],
    [figure],
  );
  expect(r.caption.length).toBeGreaterThan(900);
  expect(r.caption.endsWith("Final words.")).toBe(true);
  expect(r.caption).not.toContain("following paragraph");
});
it("stops a caption at the column edge and a change in type size", () => {
  const [r] = get(
    [
      run("Figure 9. First line.", 520, 300, 350),
      run("Second line of caption.", 520, 315, 350),
      run("The other column.", 100, 315, 350),
      run("An unrelated paragraph starts here.", 520, 330, 350, 15),
    ],
    [{ ...figure, rect: run("", 520, 120, 350, 170).rect }],
  );
  expect(r.caption).toBe("Figure 9. First line.\nSecond line of caption.");
});

it("keeps the tips of paired extensible delimiters when tightening a display crop", () => {
  const [r] = get([
    run("u", 386, 766),
    run("=", 407, 766),
    run("\uf8ed", 437, 764, 14),
    run("∑", 472, 754, 23),
    run("K", 479, 753, 10, 9),
    run("k=1", 473, 785, 23, 9),
    run("W", 554, 766),
    run("\uf8f8", 598, 764, 14),
    run("(6)", 820, 766, 24),
  ]);
  expect(r.rect.y).toBeLessThanOrEqual(0.749);
  expect(r.rect.y + r.rect.height).toBeGreaterThan(0.797);
});

const rule = (x: number, y: number, w: number) => ({
  type: "line" as const,
  rect: run("", x, y, w, 0.62).rect,
});
it("does not take an index equality in running text as a display", () => {
  const rows = [
    run("range", 361, 302, 56),
    run("of", 418, 302, 21),
    run("values", 440, 302, 64),
    run("{z", 509, 302, 12),
    run("}", 521, 302),
    run("K", 531, 298, 7, 8),
    run("j", 531, 307, 5, 8),
    run("=1", 536, 307, 13, 8),
  ];
  expect(get(rows)).toHaveLength(0);
});
it("uses a measured fraction line to keep a longer numerator and denominator", () => {
  const [r] = get(
    [
      run("y", 415, 200),
      run("=", 429, 200),
      run("x", 476, 192),
      run("−", 489, 192),
      run("E", 502, 192),
      run("√", 450, 200),
      run("V", 460, 210),
      run("+", 519, 210),
      run("δ", 533, 210),
    ],
    [rule(450, 207, 94), rule(460, 209, 84)],
  );
  expect(r.symbols!.map((a) => a.text)).toEqual(["y", "=", "x", "−", "E", "√", "V", "+", "δ"]);
  expect(r.symbols!.at(-1)?.part).toBe("denominator");
});
it("finds tight rows with aligned equals signs and fractions, without borrowing adjacent limits", () => {
  const rows = [201, 223, 252].flatMap((y, i) => [
    run("∂z", 300, y - 2, 12, 8),
    run("∂" + String.fromCharCode(97 + i), 299, y + 7, 14, 8),
    run("=", 322, y),
    run("∑", 342, y - 9, 17),
    run("m", 359, y - 3, 9, 8),
    run("k", 359, y + 7, 4, 8),
    run("=1", 363, y + 7, 12, 8),
    run("∂z", 382, y - 2, 12, 8),
    run("∂u", 381, y + 7, 13, 8),
  ]);
  const bars = [201, 223, 252].flatMap((y) => [rule(298, y + 7, 17), rule(380, y + 7, 15)]);
  const displays = get(rows, bars);
  expect(displays).toHaveLength(3);
  for (const [i, r] of displays.entries()) {
    const symbols = r.symbols!.map((t) => t.text);
    expect(symbols.filter((t) => t.startsWith("∑"))).toEqual(["∑_k=1^m"]);
    expect(symbols.filter((t) => t === "∂")).toHaveLength(4);
    expect(symbols).toContain(String.fromCharCode(97 + i));
    if (i)
      expect(displays[i - 1].rect.y + displays[i - 1].rect.height).toBeLessThanOrEqual(r.rect.y + 1e-6);
  }
});

it("keeps paired overhanging parentheses at the edge of a radical fraction, without the preceding line", () => {
  const [r] = get(
    [
      run("previous sentence", 330, 183, 180),
      run("y", 380, 201),
      run("=", 398, 201),
      run("(", 423, 191, 8),
      run("z", 433, 201),
      run("−", 448, 201),
      run("√", 464, 200, 13),
      run("x", 484, 198, 9, 8),
      run("a", 478, 211, 7, 8),
      run("+", 486, 211, 8, 8),
      run("b", 498, 211, 9, 8),
      run(")", 510, 191, 8),
    ],
    [rule(464, 208, 43)],
  );
  expect(r.rect.x + r.rect.width).toBeGreaterThan(0.518);
  expect(r.rect.y).toBeGreaterThan(0.195);
  expect(r.rect.y).toBeLessThan(0.198);
  expect(r.text).not.toContain("previous");
});
