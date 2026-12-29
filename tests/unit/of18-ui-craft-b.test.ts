import { createElement } from "react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LocaleContext } from "@/i18n/client/provider";
import {
  AgentCurveLoader,
  AgentStepStatus,
  DEFAULT_SAMPLE_COUNT,
  HorizontalThinScrollbar,
  MagneticSortableList,
  RIPPLE_BASE_PX,
  RIPPLE_DECAY,
  RIPPLE_STEP_DELAY_MS,
  SegmentedCapsule,
  StreamingProse,
  buildClosedPath,
  buildCometArcPath,
  computeInsertionSlot,
  computeMagneticRipples,
  computeThumbMetrics,
  computeTurnTickPositions,
  easeStrongOut,
  extractAnswerLead,
  formatElapsedCompact,
  kineticsForState,
  morphCurvePoints,
  reorderArray,
  resampleCurveByArcLength,
  resolveTargetIndex,
  rippleForLayer,
  scrollOffsetFromDrag,
  splitSentenceChunks,
  splitWordChunks,
  type AgentCurveState,
} from "@/components/ui-craft";
import { ReadingPlanPreview } from "@/components/research-plan";
import { createSimulatedReadingPlanController } from "./research-plan-ui/fixtures";

const ROOT = process.cwd();

describe("Pack B #031 — AgentCurveLoader arc-length resampling & 5-state transitions", () => {
  it("resamples thinking/working/waiting curves uniformly by arc length to 200 points within the 64x64 canvas", () => {
    expect(DEFAULT_SAMPLE_COUNT).toBeGreaterThanOrEqual(180);
    expect(DEFAULT_SAMPLE_COUNT).toBeLessThanOrEqual(240);

    for (const state of ["thinking", "working", "waiting"] as const) {
      const pts = resampleCurveByArcLength(state, DEFAULT_SAMPLE_COUNT);
      expect(pts).toHaveLength(DEFAULT_SAMPLE_COUNT);

      // Every point stays cleanly inside [6, 58] on the 64x64 canvas
      for (const p of pts) {
        expect(p.x).toBeGreaterThanOrEqual(6);
        expect(p.x).toBeLessThanOrEqual(58);
        expect(p.y).toBeGreaterThanOrEqual(6);
        expect(p.y).toBeLessThanOrEqual(58);
      }

      // Starting anchor aligns at 12 o'clock (x ≈ 32, y < 32) to prevent morph twist
      expect(pts[0]!.x).toBeCloseTo(32, 1);
      expect(pts[0]!.y).toBeLessThan(20);

      // Consecutive segment lengths must be uniform (CV < 3%)
      const lengths: number[] = [];
      for (let i = 0; i < pts.length; i += 1) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        lengths.push(Math.hypot(b.x - a.x, b.y - a.y));
      }
      const mean = lengths.reduce((sum, v) => sum + v, 0) / lengths.length;
      const variance =
        lengths.reduce((sum, v) => sum + (v - mean) ** 2, 0) / lengths.length;
      const cv = Math.sqrt(variance) / mean;
      expect(cv, `${state} arc-length uniformity`).toBeLessThan(0.03);
    }
  });

  it("morphs smoothly across active geometries and preserves speed ordering across states", () => {
    const thinking = resampleCurveByArcLength("thinking");
    const working = resampleCurveByArcLength("working");
    const waiting = resampleCurveByArcLength("waiting");

    const start = morphCurvePoints(thinking, working, 0);
    const mid = morphCurvePoints(thinking, working, 0.5);
    const end = morphCurvePoints(thinking, working, 1);

    expect(start[0]!.x).toBeCloseTo(thinking[0]!.x, 4);
    expect(end[0]!.x).toBeCloseTo(working[0]!.x, 4);
    expect(mid[15]!.x).toBeCloseTo((thinking[15]!.x + working[15]!.x) / 2, 4);

    // Rotation keeps distance to center invariant
    const rotated = morphCurvePoints(waiting, waiting, 1, Math.PI / 2);
    const rOrig = Math.hypot(waiting[0]!.x - 32, waiting[0]!.y - 32);
    const rRot = Math.hypot(rotated[0]!.x - 32, rotated[0]!.y - 32);
    expect(rRot).toBeCloseTo(rOrig, 3);

    // Easing curve is monotonic strong ease-out
    expect(easeStrongOut(0)).toBe(0);
    expect(easeStrongOut(1)).toBe(1);
    expect(easeStrongOut(0.5)).toBeGreaterThan(0.7);
    expect(easeStrongOut(0.75)).toBeGreaterThan(easeStrongOut(0.5));

    // Speed order: working > thinking > waiting, only working rotates
    const kWork = kineticsForState("working");
    const kThink = kineticsForState("thinking");
    const kWait = kineticsForState("waiting");
    expect(kWork.headRevPerSec).toBeGreaterThan(kThink.headRevPerSec);
    expect(kThink.headRevPerSec).toBeGreaterThan(kWait.headRevPerSec);
    expect(kWork.rotateRadPerSec).toBeGreaterThan(0);
    expect(kThink.rotateRadPerSec).toBe(0);
    expect(kWait.rotateRadPerSec).toBe(0);

    expect(buildClosedPath(thinking)).toMatch(/^M .+ Z$/);
    const comet = buildCometArcPath(working, 0.25, 0.2);
    expect(comet.path).toMatch(/^M /);
    expect(comet.tip.x).toBeGreaterThan(0);
  });

  it("renders all 5 semantic states with terminal checkmark/cross and minimalist single-loader step log", () => {
    const states: AgentCurveState[] = [
      "thinking",
      "working",
      "waiting",
      "done",
      "error",
    ];
    for (const s of states) {
      const html = renderToStaticMarkup(
        createElement(AgentCurveLoader, { state: s, size: 20 }),
      );
      expect(html).toContain(`data-state="${s}"`);
      expect(html).toContain('viewBox="0 0 64 64"');
      expect(html).toContain(`data-sample-count="${DEFAULT_SAMPLE_COUNT}"`);
      if (s === "done") {
        expect(html).toContain('data-curve-terminal="done"');
        expect(html).not.toContain('data-curve-terminal="error"');
      } else if (s === "error") {
        expect(html).toContain('data-curve-terminal="error"');
        expect(html).not.toContain('data-curve-terminal="done"');
      } else {
        expect(html).not.toContain("data-curve-terminal");
      }
    }

    const logHtml = renderToStaticMarkup(
      createElement(AgentStepStatus, {
        state: "working",
        statusText: "Searching local library…",
        completedSteps: [
          { id: "s1", label: "Resolved research scope", elapsedMs: 380, ok: true },
          { id: "s2", label: "Checked 14 papers", elapsedMs: 1420, ok: true },
        ],
      }),
    );
    expect(logHtml).toContain("Resolved research scope");
    expect(logHtml).toContain("400ms");
    expect(logHtml).toContain("1.4s");
    // Only ONE morphing loader rendered at the bottom
    expect(logHtml.match(/data-agent-curve-loader="true"/g)).toHaveLength(1);
    expect(formatElapsedCompact(50)).toBe("100ms");
    expect(formatElapsedCompact(2350)).toBe("2.4s");
  });
});

describe("Pack B #032 — TurnScrollbar & HorizontalThinScrollbar geometry", () => {
  it("clamps thumb size to <= 40% of track and >= 32px while inverting drag deltas cleanly", () => {
    // Non-scrollable content
    expect(
      computeThumbMetrics({
        viewportSize: 500,
        contentSize: 500,
        scrollOffset: 0,
        trackSize: 492,
      }).scrollable,
    ).toBe(false);

    // Nearly fitting content: raw thumb would be ~90%, MUST cap at 40%
    const capped = computeThumbMetrics({
      viewportSize: 900,
      contentSize: 1000,
      scrollOffset: 50,
      trackSize: 500,
    });
    expect(capped.scrollable).toBe(true);
    expect(capped.thumbSize).toBeCloseTo(200, 1); // 40% of 500
    expect(capped.progress).toBeCloseTo(0.5, 4);
    expect(capped.thumbOffset).toBeCloseTo(150, 1); // 0.5 * (500 - 200)

    // Very tall content: raw thumb would be ~5px, MUST clamp up to 32px minimum
    const floored = computeThumbMetrics({
      viewportSize: 400,
      contentSize: 40000,
      scrollOffset: 19800,
      trackSize: 400,
    });
    expect(floored.thumbSize).toBe(32);
    expect(floored.progress).toBeCloseTo(0.5, 2);

    // Drag inverse check
    const nextScroll = scrollOffsetFromDrag({
      startScrollOffset: 0,
      pointerDelta: 150,
      trackSize: 500,
      thumbSize: 200,
      maxScroll: 1000,
    });
    expect(nextScroll).toBeCloseTo(500, 1);
  });

  it("maps conversation turn offsets monotonically onto track ticks with de-overlapping and clean answer previews", () => {
    const ticks = computeTurnTickPositions(
      [
        { id: "t1", index: 1, topPx: 0, prompt: "First question" },
        { id: "t2", index: 2, topPx: 12, prompt: "Very close second question" },
        { id: "t3", index: 3, topPx: 1200, prompt: "Middle question" },
        { id: "t4", index: 4, topPx: 2400, prompt: "Last question" },
      ],
      2600,
      400,
      { paddingTop: 10, paddingBottom: 10, minGapPx: 12 },
    );
    expect(ticks).toHaveLength(4);
    for (let i = 1; i < ticks.length; i += 1) {
      expect(ticks[i]!.yPx).toBeGreaterThanOrEqual(ticks[i - 1]!.yPx + 11.9);
      expect(ticks[i]!.yPx).toBeLessThanOrEqual(390);
    }

    expect(
      extractAnswerLead("## 结论\n**稀疏谱注意力**可降低 38% 延迟。后续讨论略。"),
    ).toBe("稀疏谱注意力可降低 38% 延迟。");
    expect(
      extractAnswerLead("```ts\nconst x = 1;\n```\nWe observed [strong gains](https://example.org) across benchmarks. More details follow."),
    ).toBe("We observed strong gains across benchmarks.");

    const tableHtml = renderToStaticMarkup(
      createElement(
        HorizontalThinScrollbar,
        { dataAttr: { "data-markdown-table": "true" } },
        createElement("table", null),
      ),
    );
    expect(tableHtml).toContain('data-markdown-table="true"');
  });
});

describe("Pack B #030 — StreamingProse tokenization, sentence cadence & history zero-animation", () => {
  it("preserves exact text losslessly in both word and academic sentence modes", () => {
    const bilingual =
      "We evaluate Fig. 1 (p.3, AUC = 0.95, e.g., spectral models). 稀疏注意力将显存开销降低 38%！Next sentence in progress";

    const words = splitWordChunks(bilingual);
    expect(words.map((w) => w.text).join("")).toBe(bilingual);
    expect(words.some((w) => w.isWhitespace)).toBe(true);

    const sentences = splitSentenceChunks(bilingual);
    expect(sentences.settled.join("") + sentences.pending).toBe(bilingual);
    expect(sentences.settled).toHaveLength(2);
    expect(sentences.settled[0]).toContain("Fig. 1");
    expect(sentences.settled[0]).toContain("0.95");
    expect(sentences.settled[0]).toContain("e.g.");
    expect(sentences.settled[1]).toContain("38%！");
    expect(sentences.pending).toBe("Next sentence in progress");
  });

  it("renders zero animation spans in historical/static mode and active spans only while streaming", () => {
    const sample = "First sentence. Second half";
    const staticHtml = renderToStaticMarkup(
      createElement(StreamingProse, { text: sample, streaming: false, mode: "word" }),
    );
    expect(staticHtml).toContain('data-streaming-prose="static"');
    expect(staticHtml).not.toContain("data-prose-token");
    expect(staticHtml).not.toContain("data-prose-sentence");

    const wordHtml = renderToStaticMarkup(
      createElement(StreamingProse, { text: sample, streaming: true, mode: "word" }),
    );
    expect(wordHtml).toContain('data-streaming-prose="active"');
    expect(wordHtml).toContain("data-prose-token");

    const sentenceHtml = renderToStaticMarkup(
      createElement(StreamingProse, {
        text: sample,
        streaming: true,
        mode: "sentence",
      }),
    );
    expect(sentenceHtml).toContain('data-prose-mode="sentence"');
    expect(sentenceHtml).toContain('data-prose-sentence="0"');
    expect(sentenceHtml).toContain('data-prose-pending="true"');
  });
});

describe("Pack B #027/#015/#001 — Selection choreography, SegmentedCapsule & read-only right pane", () => {
  it("renders SegmentedCapsule with exact tablist and group ARIA semantics", () => {
    const tabHtml = renderToStaticMarkup(
      createElement(SegmentedCapsule, {
        role: "tablist",
        fullWidth: true,
        ariaLabel: "Views",
        value: "ai",
        onChange: () => {},
        items: [
          { id: "notes", label: "Notes" },
          { id: "ai", label: "AI" },
        ],
      }),
    );
    expect(tabHtml).toContain('role="tablist"');
    expect(tabHtml).toContain('role="tab"');
    expect(tabHtml).toContain('aria-selected="true"');
    expect(tabHtml).toContain('aria-selected="false"');

    const groupHtml = renderToStaticMarkup(
      createElement(SegmentedCapsule, {
        role: "group",
        ariaLabel: "Interaction mode",
        value: "crop",
        onChange: () => {},
        items: [
          { id: "text", label: "Select" },
          { id: "crop", label: "Crop" },
        ],
      }),
    );
    expect(groupHtml).toContain('role="group"');
    expect(groupHtml).toContain('aria-pressed="true"');
    expect(groupHtml).toContain('aria-pressed="false"');
  });

  it("enforces bounce-free selection entrance (30ms / -10px inner slide) and zero selection triggers on read-only parallel right pane", () => {
    const tactileCss = readFileSync(
      join(ROOT, "src/components/ui-craft/craft-tactile.module.css"),
      "utf8",
    );
    expect(tactileCss).toContain("cubic-bezier(0.32, 0.72, 0, 1)");
    expect(tactileCss).toContain("30ms");
    expect(tactileCss).toContain("-10px");
    expect(tactileCss).toContain("prefers-reduced-motion: reduce");

    const parallelPaneSrc = readFileSync(
      join(ROOT, "src/components/reader/parallel-pane.tsx"),
      "utf8",
    );
    expect(parallelPaneSrc).not.toContain("data-selection-popover");
    expect(parallelPaneSrc).not.toContain("computeSelectionPopoverPlacement");
    expect(parallelPaneSrc).not.toContain("TextLayer");
  });
});

describe("Pack B #005 — MagneticSortableList ripple physics, reorder & Reading Plan locks", () => {
  it("computes exact ripple displacement 10px * 0.7^n and delay 24ms * n on both sides of insertion line", () => {
    expect(RIPPLE_BASE_PX).toBe(10);
    expect(RIPPLE_DECAY).toBe(0.7);
    expect(RIPPLE_STEP_DELAY_MS).toBe(24);

    expect(rippleForLayer(0)).toEqual({ magnitudePx: 10, delayMs: 0 });
    expect(rippleForLayer(1)).toEqual({ magnitudePx: 7, delayMs: 24 });
    expect(rippleForLayer(2)).toEqual({ magnitudePx: 4.9, delayMs: 48 });
    expect(rippleForLayer(3)).toEqual({ magnitudePx: 3.43, delayMs: 72 });

    // Dragging index 0 to gap slot 3 (between index 2 and index 3) in a 6-item list
    const ripples = computeMagneticRipples(6, 0, 3);
    expect(ripples.has(0)).toBe(false); // dragged item excluded
    // Above slot 3: index 2 is n=0 (-10px, 0ms), index 1 is n=1 (-7px, 24ms)
    expect(ripples.get(2)).toEqual({ distance: 0, shiftPx: -10, delayMs: 0 });
    expect(ripples.get(1)).toEqual({ distance: 1, shiftPx: -7, delayMs: 24 });
    // Below slot 3: index 3 is n=0 (+10px, 0ms), index 4 is n=1 (+7px, 24ms), index 5 is n=2 (+4.9px, 48ms)
    expect(ripples.get(3)).toEqual({ distance: 0, shiftPx: 10, delayMs: 0 });
    expect(ripples.get(4)).toEqual({ distance: 1, shiftPx: 7, delayMs: 24 });
    expect(ripples.get(5)).toEqual({ distance: 2, shiftPx: 4.9, delayMs: 48 });

    // No-op slots return empty map
    expect(computeMagneticRipples(6, 2, 2).size).toBe(0);
    expect(computeMagneticRipples(6, 2, 3).size).toBe(0);
  });

  it("maps insertion slots to exact final indices and reorders immutably", () => {
    const items = ["A", "B", "C", "D"];
    expect(computeInsertionSlot(15, [20, 60, 100, 140])).toBe(0);
    expect(computeInsertionSlot(85, [20, 60, 100, 140])).toBe(2);
    expect(computeInsertionSlot(200, [20, 60, 100, 140])).toBe(4);

    // Drag A(0) to slot 2 (between B and C) -> destination index 1 -> [B, A, C, D]
    const downTarget = resolveTargetIndex(0, 2, items.length);
    expect(downTarget).toBe(1);
    expect(reorderArray(items, 0, downTarget!)).toEqual(["B", "A", "C", "D"]);

    // Drag D(3) to slot 1 (between A and B) -> destination index 1 -> [A, D, B, C]
    const upTarget = resolveTargetIndex(3, 1, items.length);
    expect(upTarget).toBe(1);
    expect(reorderArray(items, 3, upTarget!)).toEqual(["A", "D", "B", "C"]);

    // Same-slot drops are null
    expect(resolveTargetIndex(1, 1, items.length)).toBeNull();
    expect(resolveTargetIndex(1, 2, items.length)).toBeNull();

    const listHtml = renderToStaticMarkup(
      createElement(MagneticSortableList<string>, {
        items,
        getKey: (item: string) => item,
        onReorder: () => {},
        renderItem: ({ item, handle }) =>
          createElement("div", null, handle, createElement("span", null, item)),
      }),
    );
    expect(listHtml).toContain('data-magnetic-sortable="true"');
    expect(listHtml).toContain('data-drag-handle="A"');
  });

  it("locks ReadingPlanPreview drag handles whenever the plan is delivered or expired", () => {
    const controller = createSimulatedReadingPlanController("en-US");
    const openState = controller.getState();
    const localeCtx = {
      locale: "en-US" as const,
      preference: "en-US" as const,
      nowMs: openState.nowMs,
      saving: false,
      savePreference: async () => ({
        locale: "en-US" as const,
        preference: "en-US" as const,
      }),
    };

    const openHtml = renderToStaticMarkup(
      createElement(
        LocaleContext.Provider,
        { value: localeCtx },
        createElement(ReadingPlanPreview, {
          ...openState,
          onEditDraft: async () => ({ ok: true as const }),
          locale: "en-US",
        }),
      ),
    );
    expect(openHtml).toContain('data-magnetic-sortable="true"');
    expect(openHtml).toContain("data-drag-handle=");

    // Expired gate must disable drag handles so expired plans cannot mutate draft order
    const expiredHtml = renderToStaticMarkup(
      createElement(
        LocaleContext.Provider,
        { value: localeCtx },
        createElement(ReadingPlanPreview, {
          ...openState,
          nowMs: openState.nowMs + 10 * 60_000,
          onEditDraft: async () => ({ ok: true as const }),
          locale: "en-US",
        }),
      ),
    );
    const expiredHandles = expiredHtml.match(/<button[^>]*data-drag-handle="[^"]+"[^>]*>/g) ?? [];
    expect(expiredHandles.length).toBeGreaterThan(0);
    for (const tag of expiredHandles) {
      expect(tag).toContain("disabled");
    }
  });
});

describe("Pack B static hygiene & shared CSS token invariants", () => {
  it("contains zero keyboard shortcuts, zero innerHTML, zero banned buzzwords, and proper backdrop-filter ordering", () => {
    const craftDir = join(ROOT, "src/components/ui-craft");
    const files: string[] = [];
    for (const entry of readdirSync(craftDir)) {
      const full = join(craftDir, entry);
      if (statSync(full).isFile()) files.push(full);
    }
    expect(files.length).toBeGreaterThanOrEqual(10);

    for (const file of files) {
      const src = readFileSync(file, "utf8");
      expect(src, `${file} must not add keydown listeners`).not.toMatch(
        /addEventListener\s*\(\s*["']key(?:down|up|press)["']|onKey(?:Down|Up|Press)/,
      );
      expect(src, `${file} must not contain <kbd>`).not.toMatch(/<kbd[\s>]/i);
      expect(src, `${file} must not contain aria-keyshortcuts`).not.toContain(
        "aria-keyshortcuts",
      );
      expect(src, `${file} must not use innerHTML`).not.toContain("innerHTML");
      expect(src, `${file} must not contain banned buzzwords`).not.toMatch(
        /赋能|闭环|一站式|抓手|沉淀/,
      );

      if (file.endsWith(".css")) {
        expect(src, `${file} must include reduced-motion support`).toContain(
          "prefers-reduced-motion: reduce",
        );
        const lines = src.split("\n");
        for (let i = 0; i < lines.length; i += 1) {
          if (/^\s*backdrop-filter\s*:/.test(lines[i]!)) {
            const next = lines[i + 1] ?? "";
            expect(
              /^\s*-webkit-backdrop-filter\s*:/.test(next),
              `${file}:${i + 1} must put -webkit-backdrop-filter before backdrop-filter`,
            ).toBe(false);
          }
        }
      }
    }
  });
});
