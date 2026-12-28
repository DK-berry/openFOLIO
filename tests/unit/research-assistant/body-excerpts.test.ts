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

it.each([
  ["According to García (2022), retention fell by 2.75%.", "cited"],
  ["Davies and O’Connell (2018) found no effect.", "cited"],
  ["根据张华和陈平（2019）的报道，成功率为 2.5%。", "cited"],
  ["王明等（2021）未发现显著变化。", "cited"],
  ["No improvement was observed (Lee, 2020).", "uncertain"],
  ["Compared with Chan (2020), we found no gain at 1.25%.", "current"],
  ["与王明（2021）相比，我们未观察到 2.5% 的差异。", "current"],
  ["We did not reproduce the 2.5% increase.", "current"],
  ["We tested participants in 2022.", "current"],
])("distinguishes attribution and polarity in %s", async (text, expected) => {
  const { attributionOf } = await import("@/server/research/work/body-excerpts");
  expect(attributionOf(text)).toBe(expected);
});
