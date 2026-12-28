import { expect, it, vi } from "vitest";
import { layoutPages, numberedPages } from "@/server/pipeline/pdf-boundaries";

it("retains blank pages, columns, tables and embedded form feeds on a physical page", async () => {
  const text = ["", "left       right\n1          2\nx\fmiddle\fy", "", "\fend\f", ""];
  const read = vi.fn(async (a: number, b: number) => text.slice(a - 1, b).join("\f") + "\f");
  expect(await layoutPages(text.length, read)).toEqual(
    text.map((text, i) => ({ page: i + 1, text })),
  );
  expect(read).toHaveBeenCalledWith(2, 2);
});

it("accepts unambiguous output in one call and rejects truncated or over-budget retries", async () => {
  const ok = vi.fn(async () => "left\f\fright\f");
  expect(await layoutPages(3, ok)).toHaveLength(3);
  expect(ok).toHaveBeenCalledTimes(1);
  expect(await layoutPages(3, async () => "not terminated")).toBeNull();
  const tooMany = vi.fn(async () => "inner\fpage\fextra\f");
  expect(await layoutPages(1000, tooMany)).toBeNull();
  expect(tooMany.mock.calls.length).toBeLessThanOrEqual(17);
});

it("does not manufacture missing coordinates or coerce duplicate, fractional or out-of-order numbers", () => {
  const rows = [
    { page: 1, text: "a" },
    { page: 2, markdown: "b" },
  ];
  expect(numberedPages(rows, 2)).toEqual([
    { page: 1, text: "a" },
    { page: 2, text: "b" },
  ]);
  expect(numberedPages(rows, 3)).toBeNull();
  for (const page of [undefined, 0, 1, 1.8, 3])
    expect(numberedPages([rows[0], { page, text: "b" }], 2)).toBeNull();
  expect(numberedPages(rows.toReversed(), 2)).toBeNull();
});
