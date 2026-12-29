import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SETTINGS_GROUPS,
  resolveSettingsTarget,
} from "@/components/settings/settings-groups";
import { computeSelectionPopoverPlacement } from "@/components/reader/selection-popover";
import {
  drainQaSseBuffer,
  sanitizeReaderError,
} from "@/components/reader/ai-inspector";
import { isNearScrollBottom } from "@/components/steward/panel";

const ROOT = process.cwd();

describe("v0.9.0 macOS Sequoia /settings group routing", () => {
  it("exposes exactly 5 ordered Sequoia preference groups", () => {
    expect(SETTINGS_GROUPS.map((g) => g.id)).toEqual([
      "appearance",
      "models",
      "research",
      "publishers",
      "backup",
    ]);
    expect(SETTINGS_GROUPS.map((g) => g.label)).toEqual([
      "外观与语言",
      "AI 模型与路由",
      "科研画像与记忆",
      "PDF 与插件",
      "备份、迁移与更新",
    ]);
  });

  it("maps every legacy #hash and ?tab= deep link without data loss", () => {
    expect(resolveSettingsTarget(null, "")).toEqual({ group: "appearance" });
    expect(resolveSettingsTarget("models", "")).toEqual({ group: "models" });
    expect(resolveSettingsTarget(null, "#models")).toEqual({ group: "models" });
    expect(resolveSettingsTarget(null, "#channel-credentials")).toEqual({
      group: "models",
      subAnchor: "channel-credentials",
    });
    expect(resolveSettingsTarget(null, "#memory")).toEqual({
      group: "research",
      subAnchor: "memory",
    });
    expect(resolveSettingsTarget("memory", "")).toEqual({
      group: "research",
      subAnchor: "memory",
    });
    expect(resolveSettingsTarget("research", "#interests")).toEqual({
      group: "research",
      subAnchor: "interests",
    });
    expect(resolveSettingsTarget(null, "#interests")).toEqual({
      group: "research",
      subAnchor: "interests",
    });
    expect(resolveSettingsTarget("profile", "#interests")).toEqual({
      group: "research",
      subAnchor: "profile",
    });
    expect(resolveSettingsTarget("profile", "")).toEqual({
      group: "research",
      subAnchor: "profile",
    });
    expect(resolveSettingsTarget(null, "#profile")).toEqual({
      group: "research",
      subAnchor: "profile",
    });
    expect(resolveSettingsTarget(null, "#publishers")).toEqual({
      group: "publishers",
    });
    expect(resolveSettingsTarget("connector", "")).toEqual({
      group: "publishers",
    });
    expect(resolveSettingsTarget(null, "#backup")).toEqual({ group: "backup" });
    expect(resolveSettingsTarget(null, "#legacy-import")).toEqual({
      group: "backup",
    });
    expect(resolveSettingsTarget(null, "#desktop-update")).toEqual({
      group: "backup",
      subAnchor: "desktop-update",
    });
    expect(resolveSettingsTarget(null, "#sync-health")).toEqual({
      group: "appearance",
      subAnchor: "sync-health",
    });
    expect(resolveSettingsTarget("proxy", "")).toEqual({
      group: "appearance",
      subAnchor: "desktop-proxy",
    });
    // Query param takes precedence over stale hash
    expect(resolveSettingsTarget("backup", "#models")).toEqual({
      group: "backup",
    });
  });
});

describe("v0.9.0 PDF selection popover viewport clamping", () => {
  it("floats centered above a normal mid-page selection", () => {
    const pos = computeSelectionPopoverPlacement({
      rects: [{ x: 0.3, y: 0.4, width: 0.4, height: 0.025 }],
      pageWidth: 800,
      pageHeight: 1100,
      pageRectInViewport: { left: 100, top: 80, width: 800, height: 1100 },
      paneRectInViewport: { left: 0, right: 1000, top: 50, bottom: 850 },
    });
    expect(pos.above).toBe(true);
    expect(pos.leftPx).toBeCloseTo(400, 1);
    expect(pos.topPx).toBeCloseTo(440, 1);
    expect(pos.caretOffsetPx).toBeCloseTo(0, 1);
  });

  it("flips below the selection when clearance above is under 64px", () => {
    const pos = computeSelectionPopoverPlacement({
      rects: [{ x: 0.25, y: 0.04, width: 0.35, height: 0.02 }],
      pageWidth: 800,
      pageHeight: 1100,
      pageRectInViewport: { left: 100, top: 60, width: 800, height: 1100 },
      paneRectInViewport: { left: 0, right: 1000, top: 60, bottom: 850 },
    });
    expect(pos.above).toBe(false);
    expect(pos.topPx).toBeCloseTo(0.06 * 1100, 1);
  });

  it("clamps horizontally within the visible scroll pane at 250% zoom", () => {
    // Page is 2000px wide, scrolled right so viewport pane covers page x=[900..1600]
    const pos = computeSelectionPopoverPlacement({
      rects: [{ x: 0.78, y: 0.3, width: 0.04, height: 0.02 }], // ideal center = 1600px (at right pane edge)
      pageWidth: 2000,
      pageHeight: 2600,
      pageRectInViewport: { left: -900, top: 0, width: 2000, height: 2600 },
      paneRectInViewport: { left: 0, right: 700, top: 0, bottom: 800 },
      halfWidth: 166,
    });
    // Visible right edge on page is 1600; max center = 1600 - 166 - 12 = 1422
    expect(pos.leftPx).toBeLessThanOrEqual(1422);
    expect(pos.leftPx).toBeGreaterThanOrEqual(900 + 166 + 12);
    // Caret shifts right toward the actual selection anchor
    expect(pos.caretOffsetPx).toBeGreaterThan(0);
    expect(pos.caretOffsetPx).toBeLessThanOrEqual(144);
  });
});

describe("v0.9.0 Reader true SSE stream framing & Steward scroll threshold", () => {
  it("parses chunked meta/delta/reset/citation/done/error SSE frames and tolerates CRLF & comments", () => {
    const part1 =
      ": keep-alive\r\n\r\n" +
      'event: meta\r\ndata: {"type":"meta","mode":"llm","modelLabel":"DeepSeek","startedAt":"2026-12-25T10:00:00.000Z"}\r\n\r\n' +
      'event: delta\ndata: {"type":"delta","text":"第一段"}\n\n' +
      'event: delta\ndata: {"type":"delta","text":"最终整段","reset":tr';
    const first = drainQaSseBuffer(part1);
    expect(first.events).toHaveLength(2);
    expect(first.events[0]).toMatchObject({ type: "meta", modelLabel: "DeepSeek" });
    expect(first.events[1]).toMatchObject({ type: "delta", text: "第一段" });
    expect(first.rest).toContain('"reset":tr');

    const part2 =
      first.rest +
      'ue}\n\n' +
      'data: {"type":"citation","citation":{"page":3,"quote":"Key ablation"}}\n\n' +
      'data: {"type":"done","turnId":"t_1","result":{"answer":"最终整段 [p.3]","citations":[{"page":3,"quote":"Key ablation"}],"mode":"llm","tokens":42}}\n\n' +
      'data: not-json-ignored\n\n';
    const second = drainQaSseBuffer(part2);
    expect(second.rest).toBe("");
    expect(second.events).toHaveLength(3);
    expect(second.events[0]).toEqual({
      type: "delta",
      text: "最终整段",
      reset: true,
    });
    expect(second.events[1]).toMatchObject({
      type: "citation",
      citation: { page: 3, quote: "Key ablation" },
    });
    expect(second.events[2]).toMatchObject({
      type: "done",
      turnId: "t_1",
    });
  });

  it("redacts raw Zod/JSON parse errors while keeping human-readable messages", () => {
    expect(sanitizeReaderError(new Error("[invalid_type] Expected string"))).toBe(
      "AI 响应格式异常，请稍后重试",
    );
    expect(sanitizeReaderError(new Error("模型连接超时，请稍后重试"))).toBe(
      "模型连接超时，请稍后重试",
    );
  });

  it("accurately detects near-bottom scroll state for non-hijacking stream follow", () => {
    expect(
      isNearScrollBottom({ scrollTop: 500, clientHeight: 300, scrollHeight: 820 }),
    ).toBe(true); // 20px from bottom
    expect(
      isNearScrollBottom({ scrollTop: 400, clientHeight: 300, scrollHeight: 820 }),
    ).toBe(false); // 120px above bottom
  });
});

describe("v0.9.0 HIG & Owner iron-law static invariants", () => {
  it("uses unified Apple HIG <Select> across the 18 audited UI files", () => {
    const migratedFiles = [
      "src/components/backfill/backfill-view.tsx",
      "src/components/backfill/year-range-picker.tsx",
      "src/components/library/import-modal.tsx",
      "src/components/library/library-view.tsx",
      "src/components/memory/memory-manager.tsx",
      "src/components/pulse/pulse-view.tsx",
      "src/components/reader/reader-shell.tsx",
      "src/components/scholars/academic-insights.tsx",
      "src/components/settings/ai-models-card.tsx",
      "src/components/settings/backup-card.tsx",
      "src/components/settings/desktop-ai-panel.tsx",
      "src/components/settings/model-routing-card.tsx",
      "src/components/steward/panel.tsx",
      "src/components/tasks/watch-rules.tsx",
      "src/components/tracking.tsx",
      "src/components/venues/deadlines-view.tsx",
    ];
    for (const rel of migratedFiles) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      expect(src, `${rel} should not contain raw <select`).not.toMatch(/<select[\s>]/);
      expect(src, `${rel} should import unified Select`).toContain("Select");
    }
  });

  it("keeps zero custom keyboard shortcuts and zero banned AI buzzwords in new v0.9.0 UI files", () => {
    const files = [
      "src/components/ui/select.tsx",
      "src/components/reader/pdf-page.tsx",
      "src/components/reader/ai-inspector.tsx",
      "src/components/settings/settings-groups.ts",
      "src/components/settings/legacy-import-card.tsx",
      "src/components/memory/memory-suggestion-bar.tsx",
      "src/components/update/update-sheet.tsx",
      "src/app/(workspace)/settings/page.tsx",
    ];
    for (const rel of files) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      expect(src, `${rel} must not contain <kbd>`).not.toMatch(/<kbd[\s>]/i);
      expect(src, `${rel} must not contain aria-keyshortcuts`).not.toContain(
        "aria-keyshortcuts",
      );
      expect(src, `${rel} must not contain AI buzzwords`).not.toMatch(
        /赋能|闭环|一站式|抓手|沉淀/,
      );
      expect(src, `${rel} must not use innerHTML`).not.toContain("innerHTML");
    }
  });

  it("orders -webkit-backdrop-filter before standard backdrop-filter across all CSS files so LightningCSS never drops standard blur", () => {
    const cssFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) walk(full);
        else if (entry.endsWith(".css")) cssFiles.push(full);
      }
    };
    walk(join(ROOT, "src"));

    for (const file of cssFiles) {
      const lines = readFileSync(file, "utf8").split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        if (/^\s*backdrop-filter\s*:/.test(lines[i]!)) {
          const next = lines[i + 1] ?? "";
          expect(
            /^\s*-webkit-backdrop-filter\s*:/.test(next),
            `${file}:${i + 1} must put -webkit-backdrop-filter BEFORE standard backdrop-filter`,
          ).toBe(false);
        }
      }
    }
  });
});
