import { expect, it } from "vitest";
import { fieldCues, otherField } from "@/shared/discover-fields";
import { scored } from "@/server/discover/passages";
import { clues, match } from "@/server/discover/rank";

it("finds a paired gated diagram across languages despite an approximate year and wrong venue", () => {
  const q = clues("好像是 2022 年 CVPR，有张图画了两条分支，最后用门控合并");
  const result = match(q, "The two streams are combined through gated fusion.", "figure");
  expect(result?.terms).toEqual(expect.arrayContaining(["two streams", "gated"]));
  expect(match(q, "A two-branch river delta and the flood gate.", "figure")).toBeUndefined();
  expect(match(q, "2022 CVPR. Residual connections.", "table")).toBeUndefined();
});

it("bridges interval modelling vocabulary without counting confidence intervals", () => {
  const q = clues("时间间隔建模有关的公式和图表");
  expect(match(q, "The interevent times follow a broad distribution.", "figure")?.strong).toBe(1);
  expect(match(q, "Elapsed time since the last observation affects decay.", "formula")?.strong).toBe(1);
  expect(match(q, "An accuracy threshold δt determines the image error.", "formula")).toBeUndefined();
  expect(match(q, "The confidence interval of the estimated time is shown.", "table")).toBeUndefined();
});

it("keeps a generic residual sum out of gated residual results and accepts a weak layout hint", () => {
  const q = clues("带门控的残差模块");
  expect(match(q, "We add a residual shortcut to the input.", "formula")).toBeUndefined();
  expect(match(clues("双流门控"), "Gated units", "figure", true)?.layout).toBe(true);
  expect(match(clues("双流门控"), "River crossing", "figure", true)).toBeUndefined();
});

it("does not assign a caption to the previous equation or an ordinary residual network", () => {
  const q = clues("预测，过去输入、未来输入，门控残差");
  expect(match(q, "Residual connections make the network deeper.", "text")).toBeUndefined();
  expect(
    scored(q, "Range x = y + z.\nFigure 2: Gated residual networks with past inputs and future inputs.").map(
      (x) => x.kind,
    ),
  ).not.toContain("formula");
  expect(
    scored(clues("heatmap"), "Refer to Fig. 2. Here is the heatmap.").some((x) => x.kind === "figure"),
  ).toBe(false);
});

it("does not reinterpret ambiguous initials as a gate or generic attention as scaled attention", () => {
  expect(match(clues("门控"), "A gene regulatory network (GRN) is shown.", "figure")).toBeUndefined();
  expect(
    match(clues("scaled dot product attention"), "Attention to the controls.", "figure"),
  ).toBeUndefined();
});

it("finds the local definition instead of borrowing the next sentence for an unrelated equation", () => {
  const formulas = scored(
    clues("时间间隔建模"),
    "The mask is given by M = I(x). We define the time interval as t(i) = t(i+1) − t(i).",
  ).filter((f) => f.kind === "formula");
  expect(formulas).toHaveLength(1);
  expect(formulas[0].quote).toContain("time interval");
  expect(formulas[0].quote).not.toContain("M =");
});

it("uses subject cues locally without labelling same-field or unknown work as transfer", () => {
  const source = fieldCues("Time intervals in clinical measurements");
  expect(otherField(source, "Seismic interevent times")).toBe("Seismic");
  expect(otherField(source, "Patient records and elapsed time")).toBeUndefined();
  expect(otherField(source, "Time series analysis")).toBeUndefined();
  expect(otherField([], "Seismic interevent times")).toBeUndefined();
});
