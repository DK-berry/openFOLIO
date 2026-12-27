import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { load } from "@/i18n/server/load";
import type { Namespace } from "@/i18n/registry";
import type { Assert, Catalog, Exact, Translator } from "@/i18n/core/types";
import { createT } from "@/i18n/core/translate";
import { formatFor } from "@/i18n/core/format";

type Spec = {
  retry: Record<never, never>;
  saved: { name: string };
  papers: { count: number };
};
const en = {
  retry: "Retry",
  saved: "Saved {name}",
  papers: { one: "{count} paper", other: "{count} papers" },
} as const satisfies Catalog<Spec>;
const extra = { ...en, wrong: "x" } as const;
const wrong = { ...en, saved: "Saved {other}" } as const;
const broken = { ...en, papers: { ...en.papers, other: "papers" } } as const;
export type Correct = Assert<Exact<Spec, typeof en>>;
// @ts-expect-error missing key
export type Missing = Assert<Exact<Spec, Omit<typeof en, "retry">>>;
// @ts-expect-error extra key via spread
export type Extra = Assert<Exact<Spec, typeof extra>>;
// @ts-expect-error wrong placeholder
export type Wrong = Assert<Exact<Spec, typeof wrong>>;
// @ts-expect-error missing plural placeholder
export type Broken = Assert<Exact<Spec, typeof broken>>;
export function negativeCalls(t: Translator<Spec>) {
  // @ts-expect-error missing params
  t("saved");
  // @ts-expect-error wrong type
  t("papers", { count: "2" });
  // @ts-expect-error unknown key
  t("absent");
}
function signature(value: unknown, english = false): unknown {
  if (typeof value === "string") {
    if (english && /\p{Script=Han}/u.test(value))
      throw Error("Untranslated: " + value);
    if (
      !value.trim() ||
      /[{}]/.test(value.replace(/\{[A-Za-z][A-Za-z0-9_]*\}/g, ""))
    )
      throw Error("Invalid message: " + value);
    return [...new Set(value.match(/\{[A-Za-z][A-Za-z0-9_]*\}/g) ?? [])].sort();
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Invalid catalog");
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, signature(v, english)]),
  );
}
describe("Bilingual contracts", () => {
  const domains = readdirSync("src/i18n/messages", { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name as Namespace);
  it.each(domains)("matches every key and placeholder in %s", async (ns) => {
    const [zh, us] = await Promise.all([load("zh-CN", ns), load("en-US", ns)]);
    expect(signature(us.messages, true)).toEqual(signature(zh.messages));
  });
  it("rejects regressions independently of TypeScript", () => {
    for (const invalid of [
      extra,
      wrong,
      broken,
      { saved: en.saved, papers: en.papers },
    ]) {
      expect(signature(invalid)).not.toEqual(signature(en));
    }
    for (const invalid of [" ", "Retry {", "重试"])
      expect(() => signature(invalid, true)).toThrow();
  });
  it("renders whole messages, formats count and does not interpolate data recursively", () => {
    const t = createT<Spec>("en-US", en);
    expect(t("saved", { name: "{count} $&" })).toBe("Saved {count} $&");
    expect([0, 1, 1200].map((count) => t("papers", { count }))).toEqual([
      "0 papers",
      "1 paper",
      "1,200 papers",
    ]);
    expect(formatFor("en-US").relative(-1, "day")).toBe("yesterday");
    expect(
      formatFor("zh-CN").date("2026-01-01T16:00:00Z", { day: "numeric" }),
    ).toContain("2");
  });
});
