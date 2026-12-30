import { expect, it } from "vitest";
import { extractRegions } from "@/server/reader-regions/extract";
import type { SourceMark } from "@/shared/reader-regions";

const run = (text: string, x: number, y: number, w: number): SourceMark => ({
  text,
  rect: { x: x / 1000, y: y / 1000, width: w / 1000, height: 0.012 },
});
function inspect(previous: SourceMark[]) {
  const [region] = extractRegions(
    {
      page: 2,
      runs: [run("y", 410, 240, 8), run("=", 426, 240, 8), run("λ", 443, 240, 10)],
      shapes: [],
      context: [{ page: 1, runs: previous }],
    },
    { kind: "formula", rect: { x: 0.38, y: 0.2, width: 0.25, height: 0.1 } },
  );
  return region.symbols!.find((s) => s.text === "λ")!.mentions;
}

// The centre gap is narrower than an ordinary formula's spacing. Opposite
// column baselines differ by less than half a line of type.
const margins = (x: number) =>
  [101, 116, 131, 146].flatMap((y) => [
    run("An independent paragraph in one column.", 110, y + 4, x - 126),
    run("An independent paragraph in another column.", x, y, 880 - x),
  ]);
it.each([508, 475])("keeps the full definition together inside a column starting at %i", (x) => {
  const definition = inspect([
    ...margins(x),
    run("An unrelated opening sentence.", 110, 204, x - 126),
    run("and its unrelated continuation.", 110, 219, x - 126),
    run("one previous result. Here", x, 200, 180),
    run("λ", x + 184, 200, 7),
    run("is the offset", x + 195, 200, 880 - x - 195),
    run("added to each measurement.", x, 215, 270),
    run("New and unrelated sentence.", x, 230, 260),
  ]);
  expect(definition).toHaveLength(1);
  expect(definition[0].text).toBe("Here λ is the offset\nadded to each measurement.");
  expect(definition[0].page).toBe(1);
  expect(definition[0].rect.x).toBeCloseTo(x / 1000);
  expect(definition[0].rect.y).toBeCloseTo(0.2);
  expect(definition[0].rect.height).toBeCloseTo(0.027);
});
it("retains a genuine wrap on a single-column page with no duplicate partial sentence", () => {
  const hits = inspect([
    run("A distinct sentence.", 120, 125, 700),
    run("Here λ is the smallest number", 120, 140, 750),
    run("in the interval.", 120, 155, 241),
  ]);
  expect(hits.map((m) => m.text)).toEqual(["Here λ is the smallest number\nin the interval."]);
});
it("leaves a wide display spanning a confirmed gutter intact", () => {
  const hits = inspect([
    ...margins(508),
    run("G(λ) = a", 220, 195, 250),
    run("+ b + c + d", 530, 195, 210),
  ]);
  expect(hits.map((m) => m.text)).toEqual(["G(λ) = a + b + c + d"]);
  expect(hits[0].rect.width).toBeCloseTo(0.52);
});

it("keeps the left source separate from aligned expressions and prose in the right column", () => {
  const hits = inspect([
    ...margins(508),
    run("Here λ is the offset", 110, 200, 382),
    run("Another term in this article.", 508, 200, 373),
    run("added to each measurement.", 110, 215, 279),
    run("x + y = a", 563, 215, 128),
    run("N + λ = t", 132, 285, 314),
    run("{a, b, c}", 536, 285, 93),
  ]);
  expect(hits.map((m) => m.text)).toEqual([
    "Here λ is the offset\nadded to each measurement.",
    "N + λ = t",
  ]);
  expect(hits.every((m) => m.rect.x + m.rect.width < 0.5)).toBe(true);
});
it("does not stitch text across a large vertical gap or a display", () => {
  const hits = inspect([
    run("Here λ is the offset", 110, 200, 782),
    run("a separate paragraph", 110, 240, 782),
    run("where λ is the parameter", 110, 290, 782),
    run("y = x + b", 314, 305, 358),
    run("another independent line.", 110, 320, 279),
  ]);
  expect(hits.map((m) => m.text)).toEqual(["Here λ is the offset", "where λ is the parameter"]);
});
it("does not guess a continuation from an isolated pair of aligned text blocks", () => {
  const hits = inspect([
    run("An unrelated note about data.", 110, 204, 382),
    run("Here λ is the offset", 508, 200, 372),
    run("another unrelated note.", 508, 215, 278),
  ]);
  expect(hits.map((m) => m.text)).toEqual(["Here λ is the offset"]);
});

it("does not let an operator on the opposite side extend a prose line", () => {
  const hits = inspect([
    ...margins(508),
    run("Here λ is the offset.", 110, 200, 382),
    run("+ a + b + c", 508, 200, 202),
  ]);
  expect(hits.map((m) => m.text)).toEqual(["Here λ is the offset."]);
});
it("withholds superimposed lines and disconnected fragments from quotations", () => {
  const hits = inspect([
    run("∑", 112, 204, 14),
    run("if we neglect λ.", 112, 200, 260),
    run("F[x]+λ", 515, 333, 82),
    run("H[x]+λ", 693, 333, 84),
  ]);
  expect(hits).toEqual([]);
});
