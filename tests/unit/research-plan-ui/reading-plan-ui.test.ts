import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LocaleContext } from "@/i18n/client/provider";
import type { Locale } from "@/i18n/core/locale";
import {
  ReadingPlanPreview,
  assessCapabilitySafety,
  buildApplyDecision,
  buildDiscardDecision,
  buildMoveCommand,
  buildReplaceCommand,
  buildUpdateCommand,
  classifyGroups,
  formatCountdown,
  getActiveGate,
  getEligibleRowIds,
  getGateBinding,
  getGroupAffectedRowIds,
  getInvalidatedRowIds,
  getReplacementPool,
  isRetryBindingValid,
  listCapabilityGaps,
  makeSelectedIdsKey,
  normalizeFailure,
  partitionFrozenPapers,
  readingPlanEnUS,
  readingPlanZhCN,
  reconcileSelectedRowIds,
  resolveCapabilities,
  resolveDeliveredStatuses,
  scopeKeyOf,
  type ReadingPlanPreviewProps,
} from "@/components/research-plan";
import {
  buildEmptyDraftSnapshot,
  buildEmptySelectionSnapshot,
  createSimulatedReadingPlanController,
} from "./fixtures";

function renderPlan(props: ReadingPlanPreviewProps, locale: Locale = "zh-CN") {
  const ctx = {
    locale,
    preference: locale,
    nowMs: props.nowMs ?? 0,
    saving: false,
    savePreference: async () => ({ locale, preference: locale }),
  };
  return renderToStaticMarkup(
    createElement(
      LocaleContext.Provider,
      { value: ctx },
      createElement(ReadingPlanPreview, { ...props, locale }),
    ),
  );
}

function catalogSignature(value: unknown, checkEnglish = false): unknown {
  if (typeof value === "string") {
    if (checkEnglish && /\p{Script=Han}/u.test(value)) {
      throw Error("Untranslated Han characters in en-US: " + value);
    }
    if (!value.trim() || /[{}]/.test(value.replace(/\{[A-Za-z][A-Za-z0-9_]*\}/g, ""))) {
      throw Error("Invalid placeholder format: " + value);
    }
    return [...new Set(value.match(/\{[A-Za-z][A-Za-z0-9_]*\}/g) ?? [])].sort();
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw Error("Invalid catalog entry");
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, catalogSignature(v, checkEnglish)]),
  );
}

describe("ReadingPlanPreview bilingual catalog contracts", () => {
  it("matches every key and placeholder between zh-CN and en-US with no untranslated Han in English", () => {
    expect(catalogSignature(readingPlanEnUS, true)).toEqual(catalogSignature(readingPlanZhCN, false));
  });
});

describe("ReadingPlanPreview mutually exclusive 30-paper partition and guards", () => {
  it("enforces exact mutual exclusion by paperId across initial, partial invalidation, replacement, refresh, and delivered states", () => {
    const controller = createSimulatedReadingPlanController("en-US");

    function assertDisjointThirty(label: string) {
      const s = controller.getState();
      const part = partitionFrozenPapers(s.snapshot.draft, s.gaps, s.papers, s.rowDetails);
      expect(part.overviewCount + part.needsReviewCount, label).toBe(30);
      expect(part.totalPartitionedCount, label).toBe(30);

      // Strict disjointness across sameQuestion, relatedTopic, and needsReview
      for (const pid of part.sameQuestionPaperIds) {
        expect(part.relatedTopicPaperIds.has(pid), `${label}: sq vs rel ${pid}`).toBe(false);
        expect(part.needsReviewPaperIds.has(pid), `${label}: sq vs rev ${pid}`).toBe(false);
      }
      for (const pid of part.relatedTopicPaperIds) {
        expect(part.needsReviewPaperIds.has(pid), `${label}: rel vs rev ${pid}`).toBe(false);
      }

      // Every needs-review paper must be excluded from eligible draft rows AND replacement pool.
      const invalidated = getInvalidatedRowIds(
        s.snapshot.draft?.rows ?? [],
        s.rowDetails,
        s.gaps,
        part.needsReviewPaperIds,
      );
      const eligibleRows = getEligibleRowIds(
        s.snapshot.draft,
        s.snapshot.openGates[0] ?? null,
        invalidated,
      );
      for (const rowId of eligibleRows) {
        const row = s.snapshot.draft!.rows.find((r) => r.rowId === rowId)!;
        expect(part.needsReviewPaperIds.has(row.source.paperId), `${label}: eligible row ${rowId}`).toBe(false);
      }
      if (s.snapshot.draft?.rows[0]) {
        const pool = getReplacementPool(
          s.papers,
          s.snapshot.draft,
          s.gaps,
          s.snapshot.draft.rows[0].rowId,
        );
        for (const cand of pool.candidates) {
          expect(part.needsReviewPaperIds.has(cand.paper.id), `${label}: replacement ${cand.paper.id}`).toBe(false);
        }
      }
      return part;
    }

    // Initial: 27 overview (24 sameQuestion + 3 relatedTopic) + 3 needsReview = 30
    const p0 = assertDisjointThirty("initial");
    expect(p0.overviewCount).toBe(27);
    expect(p0.needsReviewCount).toBe(3);

    // Live partial invalidation of paper 527 BEFORE server refresh: 26 + 4 = 30 (never 27 + 4!)
    controller.invalidatePaper("527");
    const p1 = assertDisjointThirty("live-invalidation-527");
    expect(p1.overviewCount).toBe(26);
    expect(p1.needsReviewCount).toBe(4);
    expect(p1.sameQuestionPaperIds.has("527")).toBe(false);
    expect(p1.needsReviewPaperIds.has("527")).toBe(true);
    expect(p1.needsReviewEntries[0]).toMatchObject({
      paperId: "527",
      wasInvalidatedFromGroup: true,
      reason: "attachment_changed",
    });

    // Live partial invalidation of second paper 943: 25 + 5 = 30
    controller.invalidatePaper("943");
    const p2 = assertDisjointThirty("live-invalidation-943");
    expect(p2.overviewCount).toBe(25);
    expect(p2.needsReviewCount).toBe(5);

    // After refreshPreview: still 25 + 5 = 30
    const beforeRefresh = controller.getState();
    expect(
      controller.refreshPreview({
        reason: "source_changed",
        itemId: beforeRefresh.snapshot.id,
        planRev: beforeRefresh.snapshot.planRev,
      }).ok,
    ).toBe(true);
    const p3 = assertDisjointThirty("post-refresh");
    expect(p3.overviewCount).toBe(25);
    expect(p3.needsReviewCount).toBe(5);
    expect(controller.getState().snapshot.draft!.rows).toHaveLength(3);

    // Replace surviving row1 (178 -> 58): still 25 + 5 = 30
    const st = controller.getState();
    const binding = getGateBinding(st.snapshot.openGates[0])!;
    expect(
      controller.replacePaper({
        rowId: st.snapshot.draft!.rows[0].rowId,
        currentPaperId: "178",
        nextPaperId: "58",
        command: buildReplaceCommand("req-rep-1", st.snapshot.draft!, st.snapshot.draft!.rows[0].rowId, "58"),
        gateBinding: binding,
        requiresNewPreview: true,
      }).ok,
    ).toBe(true);
    const p4 = assertDisjointThirty("post-replace");
    expect(p4.overviewCount).toBe(25);
    expect(p4.needsReviewCount).toBe(5);

    // Confirm subset (2 of 3 rows) -> delivered state: still 25 + 5 = 30
    const st2 = controller.getState();
    const b2 = getGateBinding(st2.snapshot.openGates[0])!;
    expect(
      controller.submitDecision({
        decision: buildApplyDecision(
          "req-confirm-subset",
          b2,
          st2.snapshot.draft!.rows.slice(0, 2).map((r) => r.rowId),
        ),
      }).ok,
    ).toBe(true);
    const p5 = assertDisjointThirty("post-confirm-delivered");
    expect(p5.overviewCount).toBe(25);
    expect(p5.needsReviewCount).toBe(5);
  });

  it("strictly separates same-research-question, related-topic, and needs-review partitions", () => {
    const controller = createSimulatedReadingPlanController("en-US");
    const state = controller.getState();
    const classified = classifyGroups(state.snapshot.draft?.groups);

    expect(classified.sameQuestion.map((g) => g.id)).toEqual(["q0", "q1", "q2", "q3", "q4"]);
    expect(classified.relatedTopic.map((g) => g.id)).toEqual(["rel-eval"]);
    expect(classified.needsReview.map((g) => g.id)).toEqual(["review"]);
    expect([...classified.needsReviewPaperIds].sort()).toEqual(["105", "1088", "439"]);

    const pool = getReplacementPool(
      state.papers,
      state.snapshot.draft,
      state.gaps,
      state.snapshot.draft!.rows[0].rowId,
    );
    const candidateIds = pool.candidates.map((c) => c.paper.id);
    expect(candidateIds).toContain("58");
    expect(candidateIds).toContain("249");
    expect(candidateIds).toContain("321");
    for (const forbidden of ["1088", "105", "439", "255", "583", "887"]) {
      expect(candidateIds).not.toContain(forbidden);
    }
    expect(pool.excludedUnverifiedCount).toBeGreaterThan(0);
  });

  it("never extends gate expiry locally and enforces strict expiry boundary", () => {
    const controller = createSimulatedReadingPlanController("en-US");
    const state = controller.getState();
    const expiresAtMs = Date.parse(state.snapshot.openGates[0].expiresAt);

    const beforeExpiry = getActiveGate(state.snapshot, expiresAtMs - 1000);
    expect(beforeExpiry.isExpired).toBe(false);
    expect(beforeExpiry.remainingSeconds).toBe(1);
    expect(formatCountdown(beforeExpiry.remainingSeconds!)).toBe("0:01");

    expect(getActiveGate(state.snapshot, expiresAtMs).isExpired).toBe(true);
    expect(getActiveGate(state.snapshot, expiresAtMs + 60_000).isExpired).toBe(true);
  });

  it("excludes invalidated and needs-review rows from eligible confirmation selection", () => {
    const controller = createSimulatedReadingPlanController("en-US");
    const state = controller.getState();
    const draft = state.snapshot.draft!;
    const firstRow = draft.rows[0];
    const classified = classifyGroups(draft.groups);

    const invalidated = getInvalidatedRowIds(
      draft.rows,
      { [firstRow.rowId]: { sourceInvalidated: true, invalidationReason: "attachment_changed" } },
      state.gaps,
      classified.needsReviewPaperIds,
    );
    expect(invalidated.has(firstRow.rowId)).toBe(true);

    const eligible = getEligibleRowIds(draft, state.snapshot.openGates[0], invalidated);
    expect(eligible).not.toContain(firstRow.rowId);
    expect(eligible).toHaveLength(4);

    const reconciled = reconcileSelectedRowIds(
      [firstRow.rowId, "row2", "needs-review-1088"],
      eligible,
    );
    expect(reconciled).toEqual(["row2"]);
  });

  it("maps server error codes to closed-set ResearchFailure objects without leaking raw text", () => {
    expect(normalizeFailure(new Error("BUSY"))).toEqual({
      code: "BUSY",
      messageKey: "work.busy",
      retryable: true,
    });
    expect(normalizeFailure(new Error("SOURCE_CHANGED"))).toEqual({
      code: "SOURCE_CHANGED",
      messageKey: "work.sourceChanged",
      retryable: false,
    });
    expect(normalizeFailure(new Error("LIBRARY_CHANGED"))).toEqual({
      code: "SCOPE_CHANGED",
      messageKey: "work.scopeChanged",
      retryable: false,
    });
    const sanitized = normalizeFailure(new Error("ENOENT: /Users/private/secret.pdf"));
    expect(sanitized.code).toBe("CONFLICT");
    expect(JSON.stringify(sanitized)).not.toContain("private");
  });

  it("reports simulated and unwired capability gaps via exported helper for developer tooling", () => {
    const resolved = resolveCapabilities({
      capabilities: {
        inspectSource: "live",
        editDraft: "simulated",
        submitDecision: "simulated",
      },
      onInspectSource: () => {},
      onEditDraft: () => {},
      onSubmitDecision: () => {},
    });
    const gaps = listCapabilityGaps(resolved);
    expect(gaps.find((g) => g.key === "inspectSource")).toBeUndefined();
    expect(gaps.find((g) => g.key === "editDraft")).toEqual({ key: "editDraft", mode: "simulated" });
    expect(gaps.find((g) => g.key === "submitDecision")).toEqual({
      key: "submitDecision",
      mode: "simulated",
    });
    expect(gaps.find((g) => g.key === "undoCommit")).toEqual({
      key: "undoCommit",
      mode: "unavailable",
    });
  });

  it("enforces strict capability safety across all_live, simulated_only, mixed_unsafe, and submit_unavailable", () => {
    // Mixed: simulated edit + live submit -> mixed_unsafe, submit blocked!
    const mixedLive = assessCapabilitySafety(
      resolveCapabilities({
        capabilities: {
          inspectSource: "simulated",
          editDraft: "simulated",
          replacePaper: "simulated",
          undoDraft: "simulated",
          refreshPreview: "live",
          submitDecision: "live",
          undoCommit: "unavailable",
        },
        onSubmitDecision: () => {},
      }),
    );
    expect(mixedLive).toEqual({
      status: "mixed_unsafe",
      allowSubmit: false,
      isSimulatedSubmit: false,
    });

    // Mixed: live edit + simulated submit -> mixed_unsafe, submit blocked!
    const mixedSim = assessCapabilitySafety(
      resolveCapabilities({
        capabilities: {
          inspectSource: "live",
          editDraft: "live",
          replacePaper: "simulated",
          undoDraft: "simulated",
          refreshPreview: "simulated",
          submitDecision: "simulated",
          undoCommit: "unavailable",
        },
        onInspectSource: () => {},
        onEditDraft: () => {},
        onSubmitDecision: () => {},
      }),
    );
    expect(mixedSim).toEqual({
      status: "mixed_unsafe",
      allowSubmit: false,
      isSimulatedSubmit: true,
    });

    // Unavailable submit -> submit_unavailable, submit blocked!
    const unavail = assessCapabilitySafety(
      resolveCapabilities({
        capabilities: {
          inspectSource: "simulated",
          editDraft: "simulated",
          replacePaper: "simulated",
          undoDraft: "simulated",
          refreshPreview: "simulated",
          submitDecision: "unavailable",
          undoCommit: "unavailable",
        },
        onSubmitDecision: () => {},
      }),
    );
    expect(unavail).toEqual({
      status: "submit_unavailable",
      allowSubmit: false,
      isSimulatedSubmit: false,
    });

    // All required core + submit live (even if optional replacePaper/undoCommit are unavailable) -> all_live!
    const allLive = assessCapabilitySafety(
      resolveCapabilities({
        capabilities: {
          inspectSource: "live",
          editDraft: "live",
          replacePaper: "unavailable",
          undoDraft: "live",
          refreshPreview: "live",
          submitDecision: "live",
          undoCommit: "unavailable",
        },
        onInspectSource: () => {},
        onEditDraft: () => {},
        onUndoDraft: () => {},
        onRefreshPreview: () => {},
        onSubmitDecision: () => {},
      }),
    );
    expect(allLive).toEqual({
      status: "all_live",
      allowSubmit: true,
      isSimulatedSubmit: false,
    });

    // R4 Boundary #2: claimed-live without actual callback handlers must clamp to unavailable -> mixed_unsafe!
    const claimedLiveMissingHandler = resolveCapabilities({
      capabilities: {
        inspectSource: "live",
        editDraft: "live",
        replacePaper: "live",
        undoDraft: "live",
        refreshPreview: "live",
        submitDecision: "live",
      },
      // Intentionally missing onInspectSource and onEditDraft!
      onUndoDraft: () => {},
      onRefreshPreview: () => {},
      onSubmitDecision: () => {},
    });
    expect(claimedLiveMissingHandler.inspectSource).toBe("unavailable");
    expect(claimedLiveMissingHandler.editDraft).toBe("unavailable");
    expect(claimedLiveMissingHandler.replacePaper).toBe("unavailable");
    expect(assessCapabilitySafety(claimedLiveMissingHandler)).toEqual({
      status: "mixed_unsafe",
      allowSubmit: false,
      isSimulatedSubmit: false,
    });
  });

  it("binds BUSY retry strictly to scopeKey, selectedIds, and gate non-expiry", () => {
    const binding = {
      scopeKey: "item:needs_you:1:1:dig:g1:1:pd",
      action: "confirm" as const,
      selectedIdsKey: makeSelectedIdsKey(["row1", "row2"]),
      requestId: "req-busy-1",
    };
    // Exact same scope & selection (order-independent) & open gate -> valid
    expect(isRetryBindingValid(binding, binding.scopeKey, ["row2", "row1"], false)).toBe(true);
    // User unchecked row2 -> INVALID!
    expect(isRetryBindingValid(binding, binding.scopeKey, ["row1"], false)).toBe(false);
    // Version / scope changed -> INVALID!
    expect(isRetryBindingValid(binding, "item:needs_you:1:2:dig:g2:2:pd2", ["row1", "row2"], false)).toBe(false);
    // Gate expired -> INVALID!
    expect(isRetryBindingValid(binding, binding.scopeKey, ["row1", "row2"], true)).toBe(false);
  });

  it("flags group-coupled sibling draft rows when another paper in the same confirmed group is invalidated", () => {
    const controller = createSimulatedReadingPlanController("en-US");
    const state = controller.getState();
    const draft = state.snapshot.draft!;
    // Paper 58 belongs to confirmed group q0 alongside draft row1 (paper 178).
    // If paper 58 is invalidated via gaps, row1 (paper 178) is group-affected!
    const gapsWith58 = [
      ...state.gaps,
      { paperId: "58", reason: "attachment_changed" as const },
    ];
    const invalidated = getInvalidatedRowIds(draft.rows, state.rowDetails, gapsWith58, new Set(["58"]));
    expect(invalidated.has("row1")).toBe(false);
    const groupAffected = getGroupAffectedRowIds(draft, invalidated, gapsWith58, state.rowDetails);
    expect(groupAffected.has("row1")).toBe(true);
    expect(groupAffected.has("row2")).toBe(false);
  });
});

describe("Replayable flows: edit -> undo -> re-select -> re-verify -> confirm & delivered safety", () => {
  it("replays full lifecycle including undo, partial invalidation, re-verify, partial confirmation, and rejects post-delivered mutations", () => {
    const controller = createSimulatedReadingPlanController("en-US");
    let state = controller.getState();

    expect(state.snapshot.selection.count).toBe(30);
    expect(state.snapshot.draft?.rows).toHaveLength(5);
    expect(state.committedWritesCount).toBe(0);
    const initialRowIds = state.snapshot.draft!.rows.map((r) => r.rowId);
    const initialScope = scopeKeyOf(state.snapshot);

    // Reorder row1 down
    const binding1 = getGateBinding(state.snapshot.openGates[0])!;
    expect(
      controller.editDraft({
        command: buildMoveCommand("req-move-1", state.snapshot.draft!, initialRowIds[0], 1),
        gateBinding: binding1,
      }).ok,
    ).toBe(true);
    state = controller.getState();
    expect(state.snapshot.draft!.rows[1].rowId).toBe(initialRowIds[0]);
    expect(scopeKeyOf(state.snapshot)).not.toBe(initialScope);

    // Edit note with BUSY retry preserving requestId
    controller.setFailNextWithBusy(true);
    const binding2 = getGateBinding(state.snapshot.openGates[0])!;
    const updateCmd = buildUpdateCommand("req-note-1", state.snapshot.draft!, initialRowIds[0], {
      note: "Verify ablation table on p.2",
      dueDate: "2025-04-16",
    });
    expect(controller.editDraft({ command: updateCmd, gateBinding: binding2 })).toEqual({
      ok: false,
      error: { code: "BUSY", messageKey: "work.busy", retryable: true },
    });
    expect(controller.editDraft({ command: updateCmd, gateBinding: binding2 }).ok).toBe(true);
    state = controller.getState();
    expect(state.snapshot.draft!.rows.find((r) => r.rowId === initialRowIds[0])!.note).toBe(
      "Verify ablation table on p.2",
    );

    // Undo last edit -> note cleared, canUndoDraft becomes false
    const binding3 = getGateBinding(state.snapshot.openGates[0])!;
    expect(controller.undoDraft({ requestId: "req-undo-1", gateBinding: binding3 }).ok).toBe(true);
    state = controller.getState();
    expect(state.snapshot.draft!.rows.find((r) => r.rowId === initialRowIds[0])!.note).toBe("");
    expect(state.canUndoDraft).toBe(false);

    // Replace paper 178 -> 58
    const binding4 = getGateBinding(state.snapshot.openGates[0])!;
    expect(
      controller.replacePaper({
        rowId: initialRowIds[0],
        currentPaperId: "178",
        nextPaperId: "58",
        command: buildReplaceCommand("req-replace-1", state.snapshot.draft!, initialRowIds[0], "58"),
        gateBinding: binding4,
        requiresNewPreview: true,
      }).ok,
    ).toBe(true);
    state = controller.getState();
    expect(state.snapshot.planRev).toBe(2);

    // Partial invalidation + expiry together -> stale confirm blocked -> re-verify restores open gate with 4 rows
    controller.invalidatePaper("943");
    controller.advanceClock(300_000);
    const staleBinding = getGateBinding(state.snapshot.openGates[0])!;
    expect(
      controller.submitDecision({
        decision: buildApplyDecision("req-stale-confirm", staleBinding, [initialRowIds[0]]),
      }).ok,
    ).toBe(false);
    expect(state.committedWritesCount).toBe(0);

    expect(
      controller.refreshPreview({
        reason: "expired",
        itemId: state.snapshot.id,
        planRev: state.snapshot.planRev,
        draftRev: state.snapshot.draft!.draftRev,
        gateId: staleBinding.gateId,
      }).ok,
    ).toBe(true);
    state = controller.getState();
    expect(state.snapshot.draft!.rows).toHaveLength(4);
    expect(getActiveGate(state.snapshot, state.nowMs).isExpired).toBe(false);

    // Confirm subset of 2 rows (58 new + 527 reuse), leaving 2 rows unselected
    const rowFor58 = state.snapshot.draft!.rows.find((r) => r.source.paperId === "58")!;
    const rowFor527 = state.snapshot.draft!.rows.find((r) => r.source.paperId === "527")!;
    const finalBinding = getGateBinding(state.snapshot.openGates[0])!;
    const finalDecision = buildApplyDecision("req-final-apply", finalBinding, [
      rowFor58.rowId,
      rowFor527.rowId,
    ]);
    expect(controller.submitDecision({ decision: finalDecision }).ok).toBe(true);

    state = controller.getState();
    expect(state.snapshot.state).toBe("delivered");
    expect(state.commitResult).toMatchObject({
      mode: "simulated",
      created: 1,
      reused: 1,
      committedRowIds: [rowFor58.rowId, rowFor527.rowId],
    });
    expect(state.committedWritesCount).toBe(1);

    // Post-delivered guard: further edit, refresh, or second submit must be rejected!
    expect(
      controller.refreshPreview({
        reason: "manual",
        itemId: state.snapshot.id,
        planRev: state.snapshot.planRev,
      }).ok,
    ).toBe(false);
    expect(
      controller.submitDecision({
        decision: buildApplyDecision("req-dup-apply", finalBinding, [rowFor58.rowId]),
      }).ok,
    ).toBe(false);
    expect(controller.replayDecision({ decision: finalDecision })).toMatchObject({
      action: "none",
      deduplicated: true,
    });
  });

  it("supports explicit discard without writing any tasks", () => {
    const controller = createSimulatedReadingPlanController("zh-CN");
    const state = controller.getState();
    const binding = getGateBinding(state.snapshot.openGates[0])!;
    expect(
      controller.submitDecision({
        decision: buildDiscardDecision("req-discard-1", binding),
      }).ok,
    ).toBe(true);
    expect(controller.getState().snapshot.state).toBe("cancelled");
    expect(controller.getState().committedWritesCount).toBe(0);
  });
});

describe("ReadingPlanPreview bilingual UI rendering, merged recovery & delivered read-only regressions", () => {
  it("renders clean zh-CN and en-US previews with compact simulated notice, sample labels, and zero dev clutter or shortcuts", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const controller = createSimulatedReadingPlanController(locale);
      const state = controller.getState();
      const html = renderPlan(
        {
          snapshot: state.snapshot,
          papers: state.papers,
          rowDetails: state.rowDetails,
          gaps: state.gaps,
          cardExpiresAt: state.cardExpiresAt,
          nowMs: state.nowMs,
          canUndoDraft: false,
          capabilities: state.capabilities,
          onInspectSource: () => {},
          onEditDraft: () => {},
          onReplacePaper: () => {},
          onUndoDraft: () => {},
          onRefreshPreview: () => {},
          onSubmitDecision: () => {},
        },
        locale,
      );

      expect(html).toContain('data-reading-plan-preview="true"');
      expect(html).toContain(`data-locale="${locale}"`);
      expect(html).toContain('data-simulated-banner="true"');
      // Dev capability-gap list & internal version pills are kept out of ordinary user UI.
      expect(html).not.toContain('data-capability-gaps="true"');
      expect(html).not.toContain("Plan v1 · Draft v1");
      expect(html).not.toContain("方案 v1 · 草稿 v1");
      expect(html).not.toContain("accesskey=");
      // Exact 27 + 3 = 30 partition counts in tab badges
      expect(html).toContain('data-side-tab="overview" data-tab-count="27"');
      expect(html).toContain('data-side-tab="review" data-tab-count="3"');

      if (locale === "zh-CN") {
        expect(html).toContain("模拟预览：不会创建真实阅读任务。");
        expect(html).toContain("[示例]");
        expect(html).toContain("同一研究问题");
        expect(html).toContain("相关主题（非同一研究问题）");
        expect(html).toContain("PDF 第 2 页");
        expect(html).not.toContain("已冻结");
        expect(html).not.toContain("未落库");
      } else {
        expect(html).toContain("Simulated preview: will not create real reading tasks.");
        expect(html).toContain("[Sample]");
        expect(html).toContain("Same research question");
        expect(html).toContain("Related topic (not same question)");
        expect(html).toContain("PDF p. 2");
        expect(html).not.toContain("frozen");
        expect(html).not.toContain("no DB write");
        expect(html).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });

  it("merges expired gate and partial invalidation into ONE banner with ONE primary recheck CTA and 26 + 4 = 30 counts", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const controller = createSimulatedReadingPlanController(locale);
      controller.invalidatePaper("527");
      controller.advanceClock(300_000);
      const state = controller.getState();

      const html = renderPlan(
        {
          snapshot: state.snapshot,
          papers: state.papers,
          rowDetails: state.rowDetails,
          gaps: state.gaps,
          nowMs: state.nowMs,
          capabilities: state.capabilities,
          onRefreshPreview: () => {},
          onSubmitDecision: () => {},
        },
        locale,
      );

      // Exact mutually exclusive 26 + 4 = 30 tab counts (never 27 + 4!)
      expect(html).toContain('data-side-tab="overview" data-tab-count="26"');
      expect(html).toContain('data-side-tab="review" data-tab-count="4"');
      // Paper 527 must NOT appear in overview list while invalidated
      expect(html).not.toContain('data-overview-paper="527"');

      // Merged single recovery banner with single primary recheck button (no header duplicate, no shortfall duplicate)
      expect(html).toContain('data-recovery-banner="true"');
      expect(html).toContain('data-expired-banner="true"');
      expect(html).toContain('data-invalidation-banner="true"');
      expect(html).toContain('data-action="recheck-recovery"');
      expect(html).not.toContain('data-action="refresh-preview"');
      expect(html).not.toContain('data-shortfall-banner="true"');
      // Must NOT guess remaining selectable count before server recheck!
      expect(html).toContain('data-selected-counter="locked"');
      expect(html).not.toContain("当前剩余 4 篇已核对建议可选");
      expect(html).not.toContain("4 verified suggestions remain selectable");
      expect(html).not.toContain("已生成 4 / 5 篇可核对建议");
      expect(html).not.toContain("4 of 5 verified suggestions ready");

      if (locale === "zh-CN") {
        expect(html).toContain("暂不估算剩余可选数量");
        expect(html).toContain("请先重新核对");
      } else {
        expect(html).toContain("remaining count is withheld until server recheck");
        expect(html).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });

  it("disables confirm and discard in mixed capability states and never claims no-write when submitDecision is live", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const controller = createSimulatedReadingPlanController(locale);
      const state = controller.getState();
      const html = renderPlan(
        {
          snapshot: state.snapshot,
          papers: state.papers,
          rowDetails: state.rowDetails,
          gaps: state.gaps,
          nowMs: state.nowMs,
          capabilities: {
            inspectSource: "simulated",
            editDraft: "simulated",
            replacePaper: "simulated",
            undoDraft: "simulated",
            refreshPreview: "live",
            submitDecision: "live",
            undoCommit: "unavailable",
          },
          onInspectSource: () => {},
          onEditDraft: () => {},
          onRefreshPreview: () => {},
          onSubmitDecision: () => {},
        },
        locale,
      );

      expect(html).toContain('data-mixed-capability-banner="true"');
      expect(html).not.toContain('data-simulated-banner="true"');
      expect(html).not.toContain("不会创建真实阅读任务");
      expect(html).not.toContain("will not create real reading tasks");
      // Confirm and discard buttons must be disabled
      expect(html).toMatch(/disabled=""[^>]*data-action="confirm-plan"/);
      expect(html).toMatch(/disabled=""[^>]*data-action="discard-plan"/);
    }
  });

  it("keeps left and right columns 100% consistent after partial confirm with replacement, reuse, and invalidation in zh-CN and en-US", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const controller = createSimulatedReadingPlanController(locale);
      // 1) Replace row1 (178 -> 58)
      const s0 = controller.getState();
      const b0 = getGateBinding(s0.snapshot.openGates[0])!;
      expect(
        controller.replacePaper({
          rowId: "row1",
          currentPaperId: "178",
          nextPaperId: "58",
          command: buildReplaceCommand("req-r58", s0.snapshot.draft!, "row1", "58"),
          gateBinding: b0,
          requiresNewPreview: true,
        }).ok,
      ).toBe(true);

      // 2) Invalidate 943 and recheck -> 4 surviving rows (58, 527 reuse, 924, 159), 26 + 4 = 30
      controller.invalidatePaper("943");
      const s1 = controller.getState();
      expect(
        controller.refreshPreview({
          reason: "source_changed",
          itemId: s1.snapshot.id,
          planRev: s1.snapshot.planRev,
        }).ok,
      ).toBe(true);

      // 3) Partial confirm: select row1 (58, new) and row2 (527, reuse), leave row4 (924) and row5 (159) unselected
      const s2 = controller.getState();
      const b2 = getGateBinding(s2.snapshot.openGates[0])!;
      expect(
        controller.submitDecision({
          decision: buildApplyDecision("req-partial-confirm", b2, ["row1", "row2"]),
        }).ok,
      ).toBe(true);
      const delivered = controller.getState();

      // Verify pure helper consistency between rowId and paperId
      const statusMap = resolveDeliveredStatuses(delivered.snapshot, delivered.commitResult);
      expect(statusMap.hasPerRowImpactProof).toBe(true);
      expect(statusMap.byPaperId.get("58")).toBe("included_new");
      expect(statusMap.byPaperId.get("527")).toBe("included_reused");
      expect(statusMap.byPaperId.get("924")).toBe("not_included");
      expect(statusMap.byPaperId.get("159")).toBe("not_included");
      expect(statusMap.byPaperId.get("178")).toBeUndefined();

      const html = renderPlan(
        {
          snapshot: delivered.snapshot,
          papers: delivered.papers,
          rowDetails: delivered.rowDetails,
          gaps: delivered.gaps,
          nowMs: delivered.nowMs,
          commitResult: delivered.commitResult,
          capabilities: delivered.capabilities,
          onRefreshPreview: () => {},
          onEditDraft: () => {},
          onReplacePaper: () => {},
          onSubmitDecision: () => {},
        },
        locale,
      );

      // Both columns agree on paper 58 (simulated-added), 527 (simulated-reused), 924/159 (not-included)
      expect(html).toContain('data-overview-paper="58" data-overview-status="included_new"');
      expect(html).toContain('data-overview-paper="527" data-overview-status="included_reused"');
      expect(html).toContain('data-overview-paper="924" data-overview-status="not_included"');
      // ZERO "in-draft" tags after delivery in either column!
      expect(html).not.toContain('data-overview-badge="in-draft"');
      expect(html).not.toContain("在草稿中");
      expect(html).not.toContain("In draft");
      // Exactly 26 + 4 = 30
      expect(html).toContain('data-side-tab="overview" data-tab-count="26"');
      expect(html).toContain('data-side-tab="review" data-tab-count="4"');
      // Only ONE simulated notice (the receipt banner itself, no duplicated top simulated notice!)
      expect(html.match(/data-simulated-banner="true"/g)?.length).toBe(1);
      // Strictly read-only: no checkboxes, bulk controls, recheck, mutators, or confirmation footer
      expect(html).not.toContain("data-row-checkbox=");
      expect(html).not.toContain('data-action="clear-selection"');
      expect(html).not.toContain('data-action="select-all"');
      expect(html).not.toContain('data-action="refresh-preview"');
      expect(html).not.toContain('data-action="move-down"');
      expect(html).not.toContain('data-action="edit-row"');
      expect(html).not.toContain('data-action="replace-row"');
      expect(html).not.toContain('data-confirmation-footer="true"');
      // Still allows inspecting verified source pages
      expect(html).toContain('data-action="inspect-source"');

      if (locale === "zh-CN") {
        expect(html).toContain("模拟确认完成");
        expect(html).toContain("已模拟确认");
        expect(html).toContain("已模拟沿用");
        expect(html).toContain("本次未纳入");
        expect(html).toContain("当前为只读，不会创建真实阅读任务");
        expect(html).not.toContain("可逐项核对、调整后再确认");
        expect(html).not.toContain("拟新增任务");
        expect(html).not.toContain("已冻结");
        expect(html).not.toContain("未落库");
      } else {
        expect(html).toContain("Simulated confirm");
        expect(html).toContain("Simulated reuse");
        expect(html).toContain("Not included");
        expect(html).toContain("Read-only; no real tasks were created.");
        expect(html).not.toContain("Review and adjust before confirming");
        expect(html).not.toContain("New task");
        expect(html).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });

  it("uses provable neutral inclusion status without guessing when per-row impact facts are absent or mismatched", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const controller = createSimulatedReadingPlanController(locale);
      const s = controller.getState();
      const b = getGateBinding(s.snapshot.openGates[0])!;
      expect(
        controller.submitDecision({
          decision: buildApplyDecision("req-neutral", b, ["row1", "row2"]),
        }).ok,
      ).toBe(true);
      const delivered = controller.getState();
      // Remove per-row impact projection from delivered snapshot to simulate a server without per-row facts
      const snapshotNoImpact = { ...delivered.snapshot, impact: undefined };
      const liveReceipt = { ...delivered.commitResult!, mode: "live" as const };

      const statusMap = resolveDeliveredStatuses(snapshotNoImpact, liveReceipt);
      expect(statusMap.hasPerRowImpactProof).toBe(false);
      expect(statusMap.byRowId.get("row1")).toBe("included_neutral");
      expect(statusMap.byRowId.get("row2")).toBe("included_neutral");
      expect(statusMap.byRowId.get("row3")).toBe("not_included");

      const html = renderPlan(
        {
          snapshot: snapshotNoImpact,
          papers: delivered.papers,
          rowDetails: delivered.rowDetails,
          gaps: delivered.gaps,
          nowMs: delivered.nowMs,
          commitResult: liveReceipt,
          capabilities: {
            inspectSource: "live",
            editDraft: "live",
            replacePaper: "live",
            undoDraft: "live",
            refreshPreview: "live",
            submitDecision: "live",
            undoCommit: "live",
          },
        },
        locale,
      );

      expect(html).toContain('data-impact-badge="included"');
      expect(html).toContain('data-overview-badge="included"');
      expect(html).not.toContain('data-impact-badge="added"');
      expect(html).not.toContain('data-impact-badge="reused"');
      expect(html).not.toContain('data-overview-badge="in-draft"');
      if (locale === "zh-CN") {
        expect(html).toContain("已纳入确认");
        expect(html).toContain("本次未纳入");
      } else {
        expect(html).toContain("Included");
        expect(html).toContain("Not included");
        expect(html).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });

  it("handles delivered state with missing confirmation receipt cleanly in both zh-CN and en-US without guessing", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const controller = createSimulatedReadingPlanController(locale);
      const s = controller.getState();
      const b = getGateBinding(s.snapshot.openGates[0])!;
      expect(
        controller.submitDecision({
          decision: buildApplyDecision("req-no-receipt", b, ["row1", "row2"]),
        }).ok,
      ).toBe(true);
      const delivered = controller.getState();

      const statusMap = resolveDeliveredStatuses(delivered.snapshot, null);
      expect(statusMap.byRowId.get("row1")).toBe("receipt_missing");
      expect(statusMap.byPaperId.get("178")).toBe("receipt_missing");

      const html = renderPlan(
        {
          snapshot: delivered.snapshot,
          papers: delivered.papers,
          rowDetails: delivered.rowDetails,
          gaps: delivered.gaps,
          nowMs: delivered.nowMs,
          commitResult: null,
          capabilities: delivered.capabilities,
        },
        locale,
      );

      expect(html).toContain('data-missing-receipt-banner="true"');
      expect(html).toContain('data-impact-badge="receipt-missing"');
      expect(html).toContain('data-overview-badge="receipt-missing"');
      expect(html).not.toContain('data-overview-badge="in-draft"');
      expect(html).not.toContain("data-row-checkbox=");
      expect(html).not.toContain('data-confirmation-footer="true"');
      if (locale === "zh-CN") {
        expect(html).toContain("已完成确认，暂未收到逐项回执");
        expect(html).toContain("待核回执");
        expect(html).not.toContain("拟新增任务");
        expect(html).not.toContain("在草稿中");
      } else {
        expect(html).toContain("Confirmed, but per-item receipt is unavailable");
        expect(html).toContain("Receipt pending");
        expect(html).not.toContain("New task");
        expect(html).not.toContain("In draft");
        expect(html).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });

  it("never displays a page number for an abstract-only row and renders BUSY, SOURCE_CHANGED, and empty states cleanly", () => {
    const controller = createSimulatedReadingPlanController("en-US");
    const state = controller.getState();
    const draft = state.snapshot.draft!;
    const abstractDraft = {
      ...draft,
      rows: [
        {
          ...draft.rows[0],
          source: {
            sourceKind: "abstract" as const,
            paperId: "321",
            quote: "Sample abstract passage for adaptive retrieval stopping.",
          },
        },
        ...draft.rows.slice(1),
      ],
    };
    const absHtml = renderPlan(
      {
        snapshot: { ...state.snapshot, draft: abstractDraft },
        papers: state.papers,
        nowMs: state.nowMs,
        capabilities: state.capabilities,
      },
      "en-US",
    );
    expect(absHtml).toContain('data-source-kind="abstract"');
    expect(absHtml).toContain("Abstract excerpts do not carry a page number");
    expect(absHtml).toContain("Open paper details");

    const busyHtml = renderPlan(
      {
        snapshot: state.snapshot,
        papers: state.papers,
        nowMs: state.nowMs,
        failure: { code: "BUSY", messageKey: "work.busy", retryable: true },
        capabilities: state.capabilities,
      },
      "en-US",
    );
    expect(busyHtml).toContain('data-failure-banner="BUSY"');
    expect(busyHtml).toContain('data-action="retry-busy"');

    const conflictHtml = renderPlan(
      {
        snapshot: state.snapshot,
        papers: state.papers,
        nowMs: state.nowMs,
        failure: { code: "SOURCE_CHANGED", messageKey: "work.sourceChanged", retryable: false },
        capabilities: state.capabilities,
        onRefreshPreview: () => {},
      },
      "en-US",
    );
    expect(conflictHtml).toContain('data-failure-banner="SOURCE_CHANGED"');
    expect(conflictHtml).toContain('data-action="refresh-on-error"');
    expect(conflictHtml).not.toContain('data-action="retry-busy"');

    const emptySelHtml = renderPlan(
      { snapshot: buildEmptySelectionSnapshot(), papers: [], nowMs: state.nowMs },
      "zh-CN",
    );
    expect(emptySelHtml).toContain('data-empty-state="no-selection"');

    const emptyDraft = buildEmptyDraftSnapshot();
    const emptyDraftHtml = renderPlan(
      {
        snapshot: emptyDraft.snapshot,
        papers: emptyDraft.papers,
        gaps: emptyDraft.gaps,
        nowMs: state.nowMs,
        onRefreshPreview: () => {},
      },
      "en-US",
    );
    expect(emptyDraftHtml).toContain('data-empty-state="empty-draft"');
    expect(emptyDraftHtml).not.toContain('data-confirmation-footer="true"');
  });
});
