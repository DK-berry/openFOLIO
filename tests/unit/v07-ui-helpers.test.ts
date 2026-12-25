import { describe, expect, it } from "vitest";
import { isMultiStepPlan } from "@/components/steward/step-checklist";
import { sanitizeHumanSummary } from "@/components/steward/tool-pill";
import {
  computeApiYear,
  computeYearRange,
  formatRangeFilter,
  parseYearFilter,
  resolveRangeBounds,
} from "@/components/backfill/year-range-picker";
import { resolveTimelineAxisMode } from "@/components/backfill/evolution-timeline-layout";
import {
  effectiveRoleEndpoint,
  formatEndpointLabel,
} from "@/components/settings/model-routing-utils";
import type { ModelRoutingConfig } from "@/shared/model-routing";
import { maxYear, minYear } from "@/shared/backfill-range";

describe("v0.7.0 Steward 2.0 UI helpers", () => {
  it("hides step checklist on simple Q&A and displays it for multi-step research tasks", () => {
    expect(isMultiStepPlan([])).toBe(false);
    expect(
      isMultiStepPlan([
        { id: "prepare", title: "准备上下文", status: "done" },
        { id: "answer", title: "整理回答", status: "in_progress" },
      ]),
    ).toBe(false);
    expect(
      isMultiStepPlan([
        { id: "prepare", title: "准备上下文", status: "done" },
        { id: "search", title: "检索本地文库", status: "done" },
        { id: "answer", title: "生成对比简报", status: "in_progress" },
      ]),
    ).toBe(true);
    expect(
      isMultiStepPlan([
        { id: "search_openalex", title: "查询 OpenAlex", status: "in_progress" },
      ]),
    ).toBe(true);
  });

  it("sanitizes tool summaries so raw JSON and internal snake_case identifiers never leak", () => {
    expect(
      sanitizeHumanSummary(
        "检索本地文库",
        '{"query":"climate","limit":20}',
      ),
    ).toBe("检索本地文库 · 已完成");
    expect(
      sanitizeHumanSummary("检索本地文库", "search_local_library returned 12"),
    ).toBe("检索本地文库 · 已完成");
    expect(
      sanitizeHumanSummary("检索本地文库", "命中 14 篇高相关论文"),
    ).toBe("检索本地文库 · 命中 14 篇高相关论文");
  });
});

describe("v0.7.0 dynamic 2000–present backfill range helpers", () => {
  const current = maxYear();

  it("parses, formats, and clamps dynamic 2000–present ranges cleanly", () => {
    expect(parseYearFilter("all", minYear, current)).toBe("all");
    expect(parseYearFilter("classic", minYear, current)).toBe("classic");
    expect(parseYearFilter("2000", minYear, current)).toBe("2000");
    expect(parseYearFilter("2005-2015", minYear, current)).toBe("2005-2015");
    expect(parseYearFilter(`${minYear}-${current}`, minYear, current)).toBe("all");
    expect(parseYearFilter("1999-2010", minYear, current)).toBeNull();
    expect(parseYearFilter("2015-2010", minYear, current)).toBeNull();

    expect(resolveRangeBounds("all", minYear, current)).toEqual([minYear, current]);
    expect(resolveRangeBounds("2008", minYear, current)).toEqual([2008, 2008]);
    expect(resolveRangeBounds("2005-2015", minYear, current)).toEqual([2005, 2015]);

    expect(formatRangeFilter(2005, 2015, minYear, current)).toBe("2005-2015");
    expect(formatRangeFilter(2008, 2008, minYear, current)).toBe("2008");
    expect(formatRangeFilter(minYear, current, minYear, current)).toBe("all");

    expect(computeApiYear("2008")).toBe("2008");
    expect(computeApiYear("classic")).toBe("classic");
    expect(computeApiYear("2005-2015")).toBeUndefined();
    expect(computeYearRange("2005-2015")).toEqual([2005, 2015]);
    expect(computeYearRange("all")).toBeUndefined();
  });

  it("narrows timeline multi-year axis when a custom range is active while preserving all-years mode", () => {
    const narrowed = resolveTimelineAxisMode(undefined, [2005, 2015]);
    expect(narrowed.kind).toBe("multi_year");
    if (narrowed.kind === "multi_year") {
      expect(narrowed.years[0]).toBe(2005);
      expect(narrowed.years[narrowed.years.length - 1]).toBe(2015);
      expect(narrowed.years).toHaveLength(11);
    }

    const full = resolveTimelineAxisMode("all", [2015, current]);
    expect(full.kind).toBe("multi_year");
    if (full.kind === "multi_year") {
      expect(full.years[0]).toBe(2000);
      expect(full.years[full.years.length - 1]).toBe(current);
    }
  });
});

describe("v0.7.0 dual-role model routing helpers", () => {
  it("resolves fast and deep endpoints independently or unified", () => {
    const split: ModelRoutingConfig = {
      version: 2,
      fast: { channel: "deepseek_api", model: "deepseek-chat" },
      deep: { channel: "agy", model: "gemini-4-neon-high", effort: "high" },
      unified: false,
    };
    expect(effectiveRoleEndpoint(split, "fast")).toEqual(split.fast);
    expect(effectiveRoleEndpoint(split, "deep")).toEqual(split.deep);
    expect(formatEndpointLabel(split.fast)).toContain("DeepSeek");
    expect(formatEndpointLabel(split.deep)).toContain("Antigravity");

    const unified: ModelRoutingConfig = { ...split, unified: true };
    expect(effectiveRoleEndpoint(unified, "fast")).toEqual(split.deep);
  });
});
