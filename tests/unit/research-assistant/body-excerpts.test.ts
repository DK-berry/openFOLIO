import { it, expect } from "vitest";
import { bodyExcerpts } from "@/server/research/work/body-excerpts";

function first(text: string) {
  return Array.from(bodyExcerpts([{ page: 1, text }], "Transmission study").get(1) ?? []);
}

it("keeps the grammatical subject and polarity of results and excludes cited claims", () => {
  const goal = "Results do not support a change of 3.4%.";
  const text = [
    "Transmission study",
    "Abstract:",
    "Smith et al. reported a major change.",
    goal,
    "References",
    "The change was positive.",
  ].join("\n");
  expect(first(text)).toEqual([goal]);
});

it("does not guess an author statement from unmarked front matter, overlong material or later bibliography pages", () => {
  expect(first("Transmission study\nA. Author\nArticle DOI: 10.5555/example.")).toEqual([]);
  expect(first("Transmission study\nAbstract\n" + "b".repeat(301) + ".")).toEqual([]);
  const excerpts = bodyExcerpts(
    [
      { page: 1, text: "Transmission study\n摘要：我们估计差异为 1.2%。\n参考文献" },
      { page: 2, text: "Something seemingly related." },
    ],
    "Transmission study",
  );
  expect(Array.from(excerpts.get(1) ?? [])).toEqual(["我们估计差异为 1.2%。"]);
  expect(excerpts.has(2)).toBe(false);
});
