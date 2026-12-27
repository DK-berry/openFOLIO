import { readFileSync } from "node:fs";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import type { ZodType } from "zod";
import {
  importActions,
  LegacyImportCard,
} from "@/components/settings/legacy-import-card";
import { renderLocalized as renderToStaticMarkup } from "./i18n-render";

const status = vi.hoisted(() => ({ response: {} }));
vi.mock("@/components/settings/desktop", () => ({
  useDesktop: () => ({ data: { desktop: true } }),
}));
vi.mock("@/components/api", () => ({
  useResource: (path: string, schema: ZodType) => ({
    data:
      path === "/api/desktop/import/status" ? schema.parse(status.response) : undefined,
  }),
}));

function card(fields: Record<string, unknown>) {
  status.response = {
    origin: "import",
    jobsPaused: true,
    runId: "imported",
    pendingReview: 2,
    ...fields,
  };
  return renderToStaticMarkup(createElement(LegacyImportCard));
}

it.each([true, false])(
  "explains paired rollback for a cross-generation copy (paused=%s)",
  (jobsPaused) => {
    const html = card({ jobsPaused, rollbackAvailable: false });
    expect(html).not.toContain("data-import-rollback-btn");
    expect(html).not.toContain("一键回滚");
    expect(html).toContain("旧版应用打开原文库");
    expect(html).toContain("不会自动合并");
    expect(html.includes("data-import-resume-btn")).toBe(jobsPaused);
  },
);

it("respects an active restore and stays compatible with status responses before 0.11", () => {
  for (const fields of [{ rollbackAvailable: true }, {}]) {
    const html = card(fields);
    expect(html).toContain("data-import-rollback-btn");
    expect(html).toContain("data-import-resume-btn");
    expect(html).not.toContain("旧版应用打开原文库");
  }
});

it("keeps a confirmed same-version restore reversible after resuming", () => {
  const html = card({ jobsPaused: false, rollbackAvailable: true });
  expect(html).toContain("data-import-rollback-btn");
  expect(html).not.toContain("data-import-resume-btn");
});

it("never treats the previous library's rollback grant as belonging to a staged import", () => {
  const current = { origin: "import", jobsPaused: true, runId: "old", pendingReview: 1 };
  for (const rollbackAvailable of [true, false])
    expect(importActions({ ...current, rollbackAvailable }, "new")).toEqual({});
  expect(importActions(undefined, "new")).toEqual({});
  expect(importActions(current, "new")).toEqual({ rollbackRunId: "new" });
});

it("does not suggest a previous library before the first import", () => {
  const html = card({
    origin: "existing",
    jobsPaused: false,
    runId: null,
    rollbackAvailable: false,
  });
  expect(html).not.toContain("data-import-rollback-btn");
  expect(html).not.toContain("旧版应用打开原文库");
});

it("keeps the profile chip editor click-based with no keyboard hint or implicit save", () => {
  const page = readFileSync("src/components/settings/settings-client.tsx", "utf8");
  expect(page).not.toMatch(/按回车|onKeyDown|type="submit"/);
  expect(page).toContain("onClick={onAdd}");
});
