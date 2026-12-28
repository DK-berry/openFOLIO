import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Locale } from "@/i18n/core/locale";
import { LibraryChanged } from "@/components/api";
import {
  CardReviewPanel,
  PlanHttpError,
  PlanTransportError,
  ReadingPlanPreview,
  assessCapabilitySafety,
  createReadingPlan,
  evaluateServerSubmitReadiness,
  getReadingPlan,
  hasOffRowApprovedGap,
  listReadingPlans,
  lookupReadingPlanByRequestId,
  mapPlanViewToPreviewProps,
  postReadingPlanAction,
  resolveCapabilities,
  resolveDeliveredStatuses,
  type PlanApiFetcher,
  type PlanCommitRow,
  type ReadingPlanPreviewProps,
} from "@/components/research-plan";
import type { PlanView } from "@/shared/plan-http-v2";
import { createSimulatedReadingPlanController } from "./fixtures";

function renderWithLocale(node: React.ReactElement): string {
  return renderToStaticMarkup(node);
}

function renderPreview(props: ReadingPlanPreviewProps, locale: Locale): string {
  return renderWithLocale(createElement(ReadingPlanPreview, { ...props, locale }));
}

const VALID_SHA = "a".repeat(64);
const VALID_PREVIEW_DIGEST = "c".repeat(64);

function makePlanView(overrides?: Partial<PlanView>): PlanView {
  const controller = createSimulatedReadingPlanController("en-US");
  const base = controller.getState();
  const draftRows = base.snapshot.draft!.rows;
  const rowByPaperId = new Map(draftRows.map((r) => [r.source.paperId, r.rowId]));
  const gapPaperId = base.papers.find((p) => !rowByPaperId.has(p.id))!.id;
  const baseView: PlanView = {
    snapshot: {
      ...base.snapshot,
      id: "11111111-1111-4111-8111-111111111111",
      selection: {
        ...base.snapshot.selection,
        count: base.papers.length,
      },
      draft: base.snapshot.draft
        ? {
            ...base.snapshot.draft,
            selectionDigest: base.snapshot.selection.selectionDigest,
          }
        : undefined,
      openGates: [
        {
          ...base.snapshot.openGates[0],
          itemId: "11111111-1111-4111-8111-111111111111",
          gateId: "22222222-2222-4222-8222-222222222222",
          previewDigest: VALID_PREVIEW_DIGEST,
        },
      ],
    },
    nowMs: base.nowMs,
    cardExpiresAt: base.cardExpiresAt,
    cardsValid: true,
    previewState: "open",
    papers: base.papers.map((p) => ({
      id: p.id,
      title: p.title,
      readStatus: p.readStatus,
      createdAt: p.createdAt,
    })),
    cards: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        paperId: draftRows[0].source.paperId,
        title: base.papers.find((p) => p.id === draftRows[0].source.paperId)!.title,
        page: 2,
        pdfSha256: VALID_SHA,
        pdfVersion: 1,
        quote: "We study bounded citation-graph reasoning on local corpora.",
        offset: 120,
        context: { before: "Section 1. ", after: " Further evaluation follows." },
      },
    ],
    gaps: [{ paperId: gapPaperId, reason: "reader_unavailable" }],
    eligibility: base.papers.map((p) => {
      const rowId = rowByPaperId.get(p.id);
      if (rowId) {
        return {
          paperId: p.id,
          rowId,
          originalValid: true,
          groupSupported: true,
          selectable: true,
          selected: rowId === draftRows[0].rowId,
          reason: null,
        };
      }
      return {
        paperId: p.id,
        originalValid: p.id !== gapPaperId,
        groupSupported: false,
        selectable: false,
        selected: false,
        reason: p.id === gapPaperId ? "reader_unavailable" : "not_approved",
      };
    }),
    includedPaperIds: draftRows.map((r) => r.source.paperId),
    count: draftRows.length,
    shortfall: 5 - draftRows.length,
    canUndoDraft: false,
    permit: {
      permitId: "44444444-4444-4444-8444-444444444444",
      selectedIds: [draftRows[0].rowId],
      submitRequestId: "55555555-5555-4555-8555-555555555555",
    },
    commitResult: null,
  };
  return { ...baseView, ...overrides };
}

describe("R4 Independent Review Boundary Closures", () => {
  it("Boundary #2 (claimed-live): clamps explicit live capability without callback handler to unavailable and blocks submit", () => {
    const resolved = resolveCapabilities({
      capabilities: {
        inspectSource: "live",
        editDraft: "live",
        undoDraft: "live",
        refreshPreview: "live",
        submitDecision: "live",
      },
      onEditDraft: () => {},
      onUndoDraft: () => {},
      onRefreshPreview: () => {},
      onSubmitDecision: () => {},
      // onInspectSource omitted intentionally!
    });
    expect(resolved.inspectSource).toBe("unavailable");
    expect(assessCapabilitySafety(resolved)).toEqual({
      status: "mixed_unsafe",
      allowSubmit: false,
      isSimulatedSubmit: false,
    });

    const controller = createSimulatedReadingPlanController("zh-CN");
    const state = controller.getState();
    const html = renderPreview(
      {
        snapshot: state.snapshot,
        papers: state.papers,
        nowMs: state.nowMs,
        capabilities: {
          inspectSource: "live",
          editDraft: "live",
          undoDraft: "live",
          refreshPreview: "live",
          submitDecision: "live",
        },
        onEditDraft: () => {},
        onUndoDraft: () => {},
        onRefreshPreview: () => {},
        onSubmitDecision: () => {},
      },
      "zh-CN",
    );
    expect(html).toContain('data-mixed-capability-banner="true"');
    expect(html).toMatch(/disabled=""[^>]*data-action="confirm-plan"/);
    expect(html).toMatch(/disabled=""[^>]*data-action="discard-plan"/);
  });

  it("Boundary #3 (off-row approved paper invalidation & non-open previewState): disables confirm even when openGates[0] is still present", () => {
    const controller = createSimulatedReadingPlanController("zh-CN");
    const state = controller.getState();
    const draft = state.snapshot.draft!;
    // Paper 58 is in confirmed group q0 alongside row1 (paper 178), and is NOT one of the 5 draft rows.
    const gapsWithOffRow58 = [
      ...state.gaps,
      { paperId: "58", reason: "attachment_changed" as const },
    ];
    expect(hasOffRowApprovedGap(draft, gapsWithOffRow58)).toBe(true);
    expect(hasOffRowApprovedGap(draft, state.gaps)).toBe(false);

    // Even if an independent approved 6th paper (e.g., paper 321 in q3, not in draft rows) is invalidated,
    // hasOffRowApprovedGap catches it regardless of whether its group shares a draft row.
    const gapsWithOffRow321 = [
      ...state.gaps,
      { paperId: "321", reason: "source_changed" as const },
    ];
    expect(hasOffRowApprovedGap(draft, gapsWithOffRow321)).toBe(true);

    // Check evaluateServerSubmitReadiness across previewState and permit constraints.
    expect(
      evaluateServerSubmitReadiness({
        previewState: "impact_changed",
        selectedIds: ["row1"],
        offRowApprovedGap: false,
      }).serverBlocksPreview,
    ).toBe(true);
    expect(
      evaluateServerSubmitReadiness({
        previewState: "source_changed",
        selectedIds: ["row1"],
        offRowApprovedGap: false,
      }).serverBlocksPreview,
    ).toBe(true);
    expect(
      evaluateServerSubmitReadiness({
        previewState: "open",
        serverPermit: null,
        selectedIds: ["row1"],
        offRowApprovedGap: false,
      }).permitMatchesSelection,
    ).toBe(false);

    // Render with openGates[0] still populated, but off-row paper 321 in gaps -> Confirm MUST be disabled!
    for (const locale of ["zh-CN", "en-US"] as const) {
      const locState = createSimulatedReadingPlanController(locale).getState();
      const locGaps321 = [
        ...locState.gaps,
        { paperId: "321", reason: "source_changed" as const },
      ];
      const html = renderPreview(
        {
          snapshot: locState.snapshot,
          papers: locState.papers,
          rowDetails: locState.rowDetails,
          gaps: locGaps321,
          nowMs: locState.nowMs,
          capabilities: {
            inspectSource: "live",
            editDraft: "live",
            undoDraft: "live",
            refreshPreview: "live",
            submitDecision: "live",
          },
          onInspectSource: () => {},
          onEditDraft: () => {},
          onUndoDraft: () => {},
          onRefreshPreview: () => {},
          onSubmitDecision: () => {},
        },
        locale,
      );
      expect(html).toContain('data-recovery-banner="true"');
      expect(html).toMatch(/disabled=""[^>]*data-action="confirm-plan"/);
      if (locale === "en-US") {
        expect(html).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }

    // Render with previewState="impact_changed" even while openGates[0] is still attached -> Confirm disabled & impact recovery banner shown!
    for (const locale of ["zh-CN", "en-US"] as const) {
      const locState = createSimulatedReadingPlanController(locale).getState();
      const html = renderPreview(
        {
          snapshot: locState.snapshot,
          papers: locState.papers,
          rowDetails: locState.rowDetails,
          gaps: locState.gaps,
          nowMs: locState.nowMs,
          previewState: "impact_changed",
          capabilities: {
            inspectSource: "live",
            editDraft: "live",
            undoDraft: "live",
            refreshPreview: "live",
            submitDecision: "live",
          },
          onInspectSource: () => {},
          onEditDraft: () => {},
          onUndoDraft: () => {},
          onRefreshPreview: () => {},
          onSubmitDecision: () => {},
        },
        locale,
      );
      expect(html).toContain('data-recovery-banner="true"');
      expect(html).toMatch(/disabled=""[^>]*data-action="confirm-plan"/);
      if (locale === "zh-CN") {
        expect(html).toContain("已有阅读任务发生变化，当前预览已失效");
      } else {
        expect(html).toContain("Existing reading tasks changed");
        expect(html).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });
});

describe("Live V2 HTTP Client (plan-api.ts) & 5-state undo rendering", () => {
  it("forwards X-Plan-Scope, handles 412 SCOPE_CHANGED, 503 BUSY, 500 INTERNAL_ERROR, and transport drops cleanly", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetcher: PlanApiFetcher = async (path, init) => {
      calls.push({ url: path, init });
      if (path === "/api/reading-plans" && init?.method === "GET") {
        return new Response(JSON.stringify({ v: 2, items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json", "X-Plan-Scope": "scope-alpha" },
        });
      }
      if (path === "/api/reading-plans?requestId=req-404") {
        return new Response(
          JSON.stringify({
            error: { code: "NOT_FOUND", messageKey: "work.notFound", retryable: false },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        );
      }
      if (path.includes("scope-fail")) {
        return new Response(
          JSON.stringify({
            error: { code: "SCOPE_CHANGED", messageKey: "work.scopeChanged", retryable: false },
          }),
          { status: 412, headers: { "Content-Type": "application/json" } },
        );
      }
      if (path.includes("busy-plan")) {
        return new Response(
          JSON.stringify({
            error: { code: "BUSY", messageKey: "work.busy", retryable: true },
          }),
          {
            status: 503,
            headers: { "Content-Type": "application/json", "Retry-After": "1" },
          },
        );
      }
      if (path.includes("internal-err")) {
        return new Response(
          JSON.stringify({
            error: { code: "INTERNAL_ERROR", messageKey: "work.internalError", retryable: false },
          }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        );
      }
      if (path.includes("drop-plan")) {
        return new Response("<html>502 Bad Gateway</html>", { status: 502 });
      }
      if (path.includes("lib-changed")) {
        throw new LibraryChanged();
      }
      return new Response(JSON.stringify(makePlanView()), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-Plan-Scope": "scope-alpha" },
      });
    };

    const listRes = await listReadingPlans({ fetcher: mockFetcher });
    expect(listRes.scope).toBe("scope-alpha");
    expect(listRes.data.items).toEqual([]);

    const created = await createReadingPlan({
      scope: "scope-alpha",
      requestId: "req-create-1",
      fetcher: mockFetcher,
    });
    expect(created.scope).toBe("scope-alpha");
    expect((calls[1].init?.headers as Record<string, string>)["X-Plan-Scope"]).toBe("scope-alpha");

    await expect(
      lookupReadingPlanByRequestId({
        scope: "scope-alpha",
        requestId: "req-404",
        fetcher: mockFetcher,
      }),
    ).rejects.toMatchObject({ isNotFound: true, status: 404 });

    await expect(
      getReadingPlan({ scope: "scope-alpha", planId: "scope-fail", fetcher: mockFetcher }),
    ).rejects.toMatchObject({ isScopeChanged: true, status: 412 });

    await expect(
      getReadingPlan({ scope: "scope-alpha", planId: "lib-changed", fetcher: mockFetcher }),
    ).rejects.toMatchObject({ isScopeChanged: true, status: 412 });

    await expect(
      postReadingPlanAction({
        scope: "scope-alpha",
        planId: "busy-plan",
        action: { v: 2, expectedSeq: 1, kind: "refresh", requestId: "req-busy-1" },
        fetcher: mockFetcher,
      }),
    ).rejects.toMatchObject({ isBusy: true, status: 503, retryAfterSeconds: 1 });

    await expect(
      getReadingPlan({ scope: "scope-alpha", planId: "internal-err", fetcher: mockFetcher }),
    ).rejects.toBeInstanceOf(PlanHttpError);

    await expect(
      getReadingPlan({ scope: "scope-alpha", planId: "drop-plan", fetcher: mockFetcher }),
    ).rejects.toBeInstanceOf(PlanTransportError);
  });

  it("renders all 5 live undo_commit per-row outcomes (removed, reused, changed, done, missing) consistently in both columns and locales", () => {
    const controller = createSimulatedReadingPlanController("zh-CN");
    const base = controller.getState();
    const rows = base.snapshot.draft!.rows;
    const deliveredSnapshot = {
      ...base.snapshot,
      state: "delivered" as const,
      openGates: [],
    };
    const commitRows: PlanCommitRow[] = [
      { rowId: rows[0].rowId, paperId: rows[0].source.paperId, taskId: "t1", action: "create", outcome: "removed" },
      { rowId: rows[1].rowId, paperId: rows[1].source.paperId, taskId: "t2", action: "reuse", outcome: "reused" },
      { rowId: rows[2].rowId, paperId: rows[2].source.paperId, taskId: "t3", action: "create", outcome: "changed" },
      { rowId: rows[3].rowId, paperId: rows[3].source.paperId, taskId: "t4", action: "create", outcome: "done" },
      { rowId: rows[4].rowId, paperId: rows[4].source.paperId, taskId: "t5", action: "create", outcome: "missing" },
    ];
    const commitResult = {
      mode: "live" as const,
      receiptId: "66666666-6666-4666-8666-666666666666",
      created: 4,
      reused: 1,
      committedRowIds: rows.map((r) => r.rowId),
      canUndo: false,
      undone: true,
      undoneCount: 1,
      preservedCount: 4,
    };

    const statuses = resolveDeliveredStatuses(deliveredSnapshot, commitResult, commitRows);
    expect(statuses.byRowId.get(rows[0].rowId)).toBe("undo_removed");
    expect(statuses.byRowId.get(rows[1].rowId)).toBe("undo_reused");
    expect(statuses.byRowId.get(rows[2].rowId)).toBe("undo_changed");
    expect(statuses.byRowId.get(rows[3].rowId)).toBe("undo_done");
    expect(statuses.byRowId.get(rows[4].rowId)).toBe("undo_missing");
    expect(statuses.byPaperId.get(rows[0].source.paperId)).toBe("undo_removed");
    expect(statuses.byPaperId.get(rows[2].source.paperId)).toBe("undo_changed");

    for (const locale of ["zh-CN", "en-US"] as const) {
      const locBase = createSimulatedReadingPlanController(locale).getState();
      const locDelivered = {
        ...locBase.snapshot,
        state: "delivered" as const,
        openGates: [],
      };
      const html = renderPreview(
        {
          snapshot: locDelivered,
          papers: locBase.papers,
          rowDetails: locBase.rowDetails,
          gaps: locBase.gaps,
          nowMs: locBase.nowMs,
          commitResult,
          commitRows,
          previewState: "delivered",
          capabilities: {
            inspectSource: "live",
            editDraft: "live",
            undoDraft: "live",
            refreshPreview: "live",
            submitDecision: "live",
            undoCommit: "live",
          },
          onInspectSource: () => {},
          onEditDraft: () => {},
          onUndoDraft: () => {},
          onRefreshPreview: () => {},
          onSubmitDecision: () => {},
          onUndoCommit: () => {},
        },
        locale,
      );

      // Must NOT show undo-commit button after already undone!
      expect(html).not.toContain('data-action="undo-commit"');
      // All 5 outcomes rendered cleanly in both summary and row badges
      expect(html).toContain('data-undo-count="removed"');
      expect(html).toContain('data-undo-count="reused"');
      expect(html).toContain('data-undo-count="changed"');
      expect(html).toContain('data-undo-count="done"');
      expect(html).toContain('data-undo-count="missing"');
      expect(html).toContain('data-impact-badge="undo-removed"');
      expect(html).toContain('data-overview-badge="undo-changed"');
      expect(html).toContain('data-overview-badge="undo-done"');
      if (locale === "zh-CN") {
        expect(html).toContain("已撤回");
        expect(html).toContain("保留既有复用任务");
        expect(html).toContain("保留人工改动");
        expect(html).toContain("保留已完成");
        expect(html).toContain("已不存在");
      } else {
        expect(html).toContain("Removed");
        expect(html).toContain("Preserved reused");
        expect(html).toContain("Preserved edited");
        expect(html).toContain("Preserved completed");
        expect(html).toContain("Already removed");
        expect(html).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });

  it("maps PlanView cleanly and renders CardReviewPanel with reader_unavailable gaps in both locales", () => {
    const view = makePlanView();
    const mapped = mapPlanViewToPreviewProps(view);
    expect(mapped.controlledSelectedIds).toEqual(["row1"]);
    expect(mapped.papers.some((p) => p.ineligibleReason === "reader_unavailable")).toBe(true);

    for (const locale of ["zh-CN", "en-US"] as const) {
      const html = renderWithLocale(
        createElement(CardReviewPanel, {
          view,
          nowMs: view.nowMs,
          locale,
          onRefreshCards: () => {},
          onApproveGroups: () => {},
        }),
      );
      expect(html).toContain('data-card-review-panel="true"');
      expect(html).toContain('data-gap-reason="reader_unavailable"');
      expect(html).toContain('data-action="approve-cards-preview"');
      if (locale === "zh-CN") {
        expect(html).toContain("含外部标识（DOI/arXiv），当前保守核对模式暂未纳入");
      } else {
        expect(html).toContain("Has external identifier (DOI/arXiv)");
        expect(html).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });
});
