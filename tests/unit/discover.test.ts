import { expect, it } from "vitest";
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
  expect(match(q, "The confidence interval of the estimated time is shown.", "table")).toBeUndefined();
});

it("keeps a generic residual sum out of gated residual results and accepts a weak layout hint", () => {
  const q = clues("带门控的残差模块");
  expect(match(q, "We add a residual shortcut to the input.", "formula")).toBeUndefined();
  expect(match(clues("双流门控"), "Gated units", "figure", true)?.layout).toBe(true);
  expect(match(clues("双流门控"), "River crossing", "figure", true)).toBeUndefined();
});
