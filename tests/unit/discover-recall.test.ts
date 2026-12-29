import { expect, it } from "vitest";
import { fragments, scored } from "@/server/discover/passages";
import { clues, match } from "@/server/discover/rank";
import { readingOrder } from "@/server/discover/reading-order";
import { extractBuiltinInWorker } from "@/server/pipeline/pdf-worker";
import { buildFixturePdf } from "../fixtures/reader-pdf";

it("restores wrapped words in the correct column and keeps full-width captions intact", () => {
  const page = [
    "Table 7: This caption spans the two columns and must stay together.",
    "A short final line.",
    "",
    "Figure 3: Multimodal anno-".padEnd(36) + "Figure 4: Seasonal rain-",
    "tation of aerial photo\u00ad".padEnd(36) + "fall during a continen-",
    "graphs and maps.".padEnd(36) + "tal field experiment.",
    "",
    "The survey included a follow-up and measured x = -2.",
  ].join("\n");
  expect(
    fragments(page)
      .filter((f) => f.kind === "figure")
      .map((f) => f.excerpt),
  ).toEqual([
    "Figure 3: Multimodal annotation of aerial photographs and maps.",
    "Figure 4: Seasonal rainfall during a continental field experiment.",
  ]);
  expect(readingOrder(page)).toContain("a follow-up and measured x = -2");
  expect(fragments(page).find((f) => f.kind === "table")?.excerpt).toMatch(/A short final line\.$/);
  expect(readingOrder("An unbroken paragraph.\n\nstate-of-the-art techniques.")).toBe(
    "An unbroken paragraph.\n\nstate-of-the-art techniques.",
  );
});

it("retains the column break in the builtin PDF.js page index without command line tools", async () => {
  const pdf = buildFixturePdf([""], undefined, {
    1: [
      "BT /F1 12 Tf 42 710 Td (Figure 2: Estimated inter-) Tj ET",
      "BT /F1 12 Tf 42 696 Td (vention effects.) Tj ET",
      "BT /F1 12 Tf 330 710 Td (The next column begins here.) Tj ET",
    ].join("\n"),
  });
  const [page] = await extractBuiltinInWorker(pdf);
  expect(fragments(page.text).find((f) => f.kind === "figure")?.excerpt).toBe(
    "Figure 2: Estimated intervention effects.",
  );
});

it.each([
  ["低开放性", "Openness: low", "Openness: high"],
  ["high pressure", "high pressure", "low pressure"],
  ["small sample", "small sample", "large sample"],
  ["without feedback", "without feedback", "with feedback"],
  ["after intervention", "after intervention", "before intervention"],
  ["正相关", "Positive correlation", "Negative correlation"],
  ["两种策略", "two strategies", "4 strategies"],
  ["three prompts", "3 prompts", "two prompts"],
  ["4 algorithms", "four algorithms", "3 algorithms"],
])("distinguishes opposing or numerical constraints on %s", (query, good, bad) => {
  const q = clues(query);
  const rank = (text: string) => match(q, text, "figure")!.score;
  expect(rank(good)).toBeGreaterThan(rank(bad));
  expect(match(q, "Figure 3: four birds in a small pond", "figure")).toBeUndefined();
});

it("associates a qualifier with its subject rather than a separate sentence or figure number", () => {
  const q = clues("low variance");
  const rank = (text: string) => match(q, text, "figure")!.score;
  expect(rank("Low variance. High temperature.")).toBeGreaterThan(rank("High variance. Low temperature."));
  expect(rank("Variance. Low temperature.")).toEqual(rank("Variance."));
  const count = clues("three strategies");
  expect(match(count, "Figure 3: Strategies", "figure")?.score).toBe(
    match(count, "Strategies", "figure")?.score,
  );
});

it.each([
  ["好像有张图和性格、外向性以及照片标注有关", "Extraversion and personality in photograph annotation."],
  ["想找讲排序算法的辅导策略，哪一篇来着", "Teaching strategies for sorting algorithms."],
  ["记得是讲树的 recursive 遍历和学生互动的", "Students interactively explore recursive trees."],
  ["大概是研究随机干预与因果关系的，印象不太深", "Causal effects of a randomized intervention."],
  ["可能是图像描述的实验，还记得一个词叫 Cascade", "Image analysis with Cascade."],
])("finds cross-language evidence despite conversational words in %s", (query, description) => {
  const q = clues(query);
  expect(scored(q, "Figure 8: " + description)[0]?.kind).toBe("figure");
  expect(match(q, "Figure 2: Single-cell protein concentration.", "figure")).toBeUndefined();
});

it("does not substitute a matching teaching activity or media type for an explicit subject", () => {
  const query = clues("有人提到排序课上对学生的辅导提示");
  expect(match(query, "Coaching students with prompts on fractions.", "figure")).toBeUndefined();
  expect(match(query, "Teaching a sorting algorithm.", "figure")?.strong).toBe(2);
  expect(
    match(clues("图片描述和回归分析"), "Image descriptions for a field guide.", "figure"),
  ).toBeUndefined();
  expect(match(clues("学生辅导"), "Coaching students with prompts on fractions.", "figure")?.strong).toBe(2);
});
