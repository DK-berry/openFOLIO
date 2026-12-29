import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, scope = "scope-rc-ui-1", status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "X-Plan-Scope": scope },
  });
}

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | null {
  if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
    return null;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (isValidElement(node)) {
    const el = node as ReactElement<Record<string, unknown>>;
    if (predicate(el)) return el;
    return findElement(el.props.children as ReactNode, predicate);
  }
  return null;
}

function depsChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

async function mountLiveWorkspaceHarness(
  props: {
    locale: Locale;
    fetcher: PlanApiFetcher;
    createRequestId?: () => string;
  },
) {
  vi.resetModules();
  const actualReact = await vi.importActual<typeof import("react")>("react");
  const states: unknown[] = [];
  const refs: Array<{ current: unknown }> = [];
  const memos: Array<{ value: unknown; deps: readonly unknown[] | undefined }> = [];
  const effects: Array<{
    fn: () => void | (() => void);
    deps: readonly unknown[] | undefined;
    cleanup?: () => void;
  }> = [];
  const pendingEffects: number[] = [];

  let stateIdx = 0;
  let refIdx = 0;
  let memoIdx = 0;
  let effectIdx = 0;
  let rendered: ReactNode = null;
  let mounted = true;
  let scheduled = false;
  let ComponentRef: ((p: typeof props) => ReactNode) | null = null;

  function renderNow() {
    if (!mounted || !ComponentRef) return;
    stateIdx = 0;
    refIdx = 0;
    memoIdx = 0;
    effectIdx = 0;
    rendered = ComponentRef(props);
    while (pendingEffects.length > 0) {
      const idx = pendingEffects.shift()!;
      const eff = effects[idx];
      if (eff.cleanup) {
        eff.cleanup();
        eff.cleanup = undefined;
      }
      const cleanup = eff.fn();
      if (typeof cleanup === "function") eff.cleanup = cleanup;
    }
  }

  function scheduleRender() {
    if (!mounted || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      renderNow();
    });
  }

  vi.doMock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  }));

  vi.doMock("react", () => ({
    ...actualReact,
    useState<T>(init: T | (() => T)) {
      const idx = stateIdx++;
      if (idx >= states.length) {
        states[idx] = typeof init === "function" ? (init as () => T)() : init;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        const prev = states[idx] as T;
        const val = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        if (!Object.is(prev, val)) {
          states[idx] = val;
          scheduleRender();
        }
      };
      return [states[idx] as T, setState] as const;
    },
    useRef<T>(init: T) {
      const idx = refIdx++;
      if (idx >= refs.length) refs[idx] = { current: init };
      return refs[idx] as { current: T };
    },
    useMemo<T>(factory: () => T, deps?: readonly unknown[]) {
      const idx = memoIdx++;
      if (idx >= memos.length || depsChanged(memos[idx].deps, deps)) {
        memos[idx] = { value: factory(), deps };
      }
      return memos[idx].value as T;
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]) {
      const idx = memoIdx++;
      if (idx >= memos.length || depsChanged(memos[idx].deps, deps)) {
        memos[idx] = { value: fn, deps };
      }
      return memos[idx].value as T;
    },
    useEffect(fn: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = effectIdx++;
      if (idx >= effects.length) {
        effects[idx] = { fn, deps };
        pendingEffects.push(idx);
      } else if (depsChanged(effects[idx].deps, deps)) {
        effects[idx].fn = fn;
        effects[idx].deps = deps;
        pendingEffects.push(idx);
      }
    },
    useContext<T>(ctx: { _currentValue?: T }) {
      return ctx._currentValue as T;
    },
  }));

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      setInterval: () => 1,
      clearInterval: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      visibilityState: "visible",
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });

  const { ReadingPlanLiveWorkspace } = await import(
    "@/components/research-plan/reading-plan-live-workspace"
  );
  ComponentRef = ReadingPlanLiveWorkspace as (p: typeof props) => ReactNode;
  renderNow();

  async function flush() {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (let j = 0; j < 6; j++) {
        await Promise.resolve();
        if (scheduled) {
          scheduled = false;
          renderNow();
        }
      }
    }
  }

  return {
    getTree: () => rendered,
    flush,
    unmount() {
      mounted = false;
      for (const eff of effects) {
        if (eff.cleanup) eff.cleanup();
      }
      Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
      Object.defineProperty(globalThis, "document", { configurable: true, value: prevDocument });
      vi.doUnmock("react");
      vi.doUnmock("next/navigation");
      vi.resetModules();
    },
  };
}

describe("RC-UI-1: ReadingPlanLiveWorkspace initial loading race regressions", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  const PLAN_1_ID = "11111111-1111-4111-8111-111111111111";
  const PLAN_2_ID = "22222222-2222-4222-8222-222222222222";

  function makeViewForPlan(planId: string, state: "open" | "delivered" = "open"): PlanView {
    const base = makePlanView();
    if (state === "open") {
      return {
        ...base,
        previewState: "open",
        snapshot: {
          ...base.snapshot,
          id: planId,
          state: "needs_you",
          openGates: [{ ...base.snapshot.openGates[0], itemId: planId }],
        },
      };
    }
    const firstRow = base.snapshot.draft!.rows[0];
    return {
      ...base,
      previewState: "delivered",
      cardsValid: false,
      snapshot: {
        ...base.snapshot,
        id: planId,
        state: "delivered",
        openGates: [],
      },
      eligibility: base.eligibility.map((e) => ({
        ...e,
        selectable: false,
        selected: false,
        reason: "terminal",
      })),
      canUndoDraft: false,
      permit: null,
      commitResult: {
        mode: "live",
        receiptId: "77777777-7777-4777-8777-777777777777",
        requestId: "req-lookup-rc-ui-1",
        committedRowIds: [firstRow.rowId],
        created: 1,
        reused: 0,
        canUndo: true,
        undone: false,
        undoneCount: 0,
        preservedCount: 0,
        rows: [
          {
            rowId: firstRow.rowId,
            paperId: firstRow.source.paperId,
            taskId: "task-rc-ui-1",
            action: "create",
            outcome: "pending",
          },
        ],
      },
    };
  }

  for (const locale of ["zh-CN", "en-US"] as const) {
    it(`prevents loading deadlock when switching to a history plan while initial getReadingPlan is pending (${locale})`, async () => {
      const listDeferred = createDeferred<Response>();
      const plan1Deferred = createDeferred<Response>();
      const plan2Deferred = createDeferred<Response>();
      const plan1View = makeViewForPlan(PLAN_1_ID, "open");
      const plan2View = makeViewForPlan(PLAN_2_ID, "open");

      const fetcher: PlanApiFetcher = async (path, init) => {
        if (path === "/api/reading-plans" && (!init?.method || init.method === "GET")) {
          return await listDeferred.promise;
        }
        if (path === `/api/reading-plans/${PLAN_1_ID}`) {
          return await plan1Deferred.promise;
        }
        if (path === `/api/reading-plans/${PLAN_2_ID}`) {
          return await plan2Deferred.promise;
        }
        throw new Error(`Unexpected path: ${path}`);
      };

      const harness = await mountLiveWorkspaceHarness({ locale, fetcher });
      cleanups.push(() => harness.unmount());

      // While listReadingPlans itself is pending, lookup and create-plan must be disabled.
      const lookupInputBefore = findElement(harness.getTree(), (el) => el.props["data-lookup-input"] === "true");
      const createBtnBefore = findElement(harness.getTree(), (el) => el.props["data-action"] === "create-plan");
      expect(lookupInputBefore?.props.disabled).toBe(true);
      expect(createBtnBefore?.props.disabled).toBe(true);

      // Resolve listReadingPlans while initial getReadingPlan(PLAN_1_ID) stays pending.
      listDeferred.resolve(
        jsonResponse({
          v: 2,
          items: [
            { id: PLAN_1_ID, seq: 2, phase: "open" },
            { id: PLAN_2_ID, seq: 1, phase: "open" },
          ],
        }),
      );
      await harness.flush();

      // Plan chips must be disabled while initial plan fetch is loading.
      const plan2Chip = findElement(harness.getTree(), (el) => el.props["data-plan-item"] === PLAN_2_ID);
      expect(plan2Chip).not.toBeNull();
      expect(plan2Chip?.props.disabled).toBe(true);

      // Even if a click race invokes loadPlanById(PLAN_2_ID) while initial getReadingPlan(PLAN_1_ID) is still pending,
      // loadingList/loadingPlan must NOT deadlock after PLAN_2_ID resolves.
      (plan2Chip!.props.onClick as () => void)();
      await harness.flush();

      plan2Deferred.resolve(jsonResponse(plan2View));
      await harness.flush();

      // Stale initial PLAN_1_ID resolves later and must be ignored without re-sticking loading.
      plan1Deferred.resolve(jsonResponse(plan1View));
      await harness.flush();

      const loadingSpinner = findElement(
        harness.getTree(),
        (el) => el.props["data-empty-state"] === "workspace-loading",
      );
      const createBtnAfter = findElement(
        harness.getTree(),
        (el) => el.props["data-action"] === "create-plan",
      );
      const previewEl = findElement(
        harness.getTree(),
        (el) =>
          typeof el.props.snapshot === "object" &&
          el.props.snapshot !== null &&
          (el.props.snapshot as { id?: string }).id === PLAN_2_ID,
      );

      expect(loadingSpinner).toBeNull();
      expect(createBtnAfter?.props.disabled).toBe(false);
      expect(previewEl).not.toBeNull();
    });

    it(`prevents loading deadlock when submitting receipt lookup while initial getReadingPlan is pending (${locale})`, async () => {
      const plan1Deferred = createDeferred<Response>();
      const lookupDeferred = createDeferred<Response>();
      const plan1View = makeViewForPlan(PLAN_1_ID, "open");
      const plan2Delivered = makeViewForPlan(PLAN_2_ID, "delivered");

      const fetcher: PlanApiFetcher = async (path, init) => {
        if (path === "/api/reading-plans" && (!init?.method || init.method === "GET")) {
          return jsonResponse({
            v: 2,
            items: [
              { id: PLAN_1_ID, seq: 2, phase: "open" },
              { id: PLAN_2_ID, seq: 3, phase: "delivered" },
            ],
          });
        }
        if (path === `/api/reading-plans/${PLAN_1_ID}`) {
          return await plan1Deferred.promise;
        }
        if (path === "/api/reading-plans?requestId=req-lookup-rc-ui-1") {
          return await lookupDeferred.promise;
        }
        throw new Error(`Unexpected path: ${path}`);
      };

      const harness = await mountLiveWorkspaceHarness({ locale, fetcher });
      cleanups.push(() => harness.unmount());
      await harness.flush();

      // Initial list resolved; getReadingPlan(PLAN_1_ID) is still pending.
      // Enter requestId and submit receipt lookup while initial getReadingPlan is in-flight.
      const lookupInput = findElement(harness.getTree(), (el) => el.props["data-lookup-input"] === "true");
      expect(lookupInput).not.toBeNull();
      expect(lookupInput?.props.disabled).toBe(false);
      (lookupInput!.props.onChange as (e: { target: { value: string } }) => void)({
        target: { value: "req-lookup-rc-ui-1" },
      });
      await harness.flush();

      const lookupForm = findElement(harness.getTree(), (el) => el.props["data-receipt-lookup-form"] === "true");
      expect(lookupForm).not.toBeNull();
      (lookupForm!.props.onSubmit as (e: { preventDefault: () => void }) => void)({
        preventDefault: () => {},
      });
      await harness.flush();

      lookupDeferred.resolve(jsonResponse(plan2Delivered));
      await harness.flush();

      // Stale initial PLAN_1_ID resolves afterwards and must not overwrite or deadlock.
      plan1Deferred.resolve(jsonResponse(plan1View));
      await harness.flush();

      const loadingSpinner = findElement(
        harness.getTree(),
        (el) => el.props["data-empty-state"] === "workspace-loading",
      );
      const createBtnAfter = findElement(
        harness.getTree(),
        (el) => el.props["data-action"] === "create-plan",
      );
      const previewEl = findElement(
        harness.getTree(),
        (el) =>
          typeof el.props.snapshot === "object" &&
          el.props.snapshot !== null &&
          (el.props.snapshot as { id?: string }).id === PLAN_2_ID,
      );

      expect(loadingSpinner).toBeNull();
      expect(createBtnAfter?.props.disabled).toBe(false);
      expect(previewEl).not.toBeNull();
    });

    it(`clears loadingList cleanly on reload-library (loadInitialWorkspace) when existing plans exist (${locale})`, async () => {
      let listCalls = 0;
      const plan1View = makeViewForPlan(PLAN_1_ID, "open");
      const plan2View = makeViewForPlan(PLAN_2_ID, "open");

      const fetcher: PlanApiFetcher = async (path, init) => {
        if (path === "/api/reading-plans" && (!init?.method || init.method === "GET")) {
          listCalls += 1;
          if (listCalls === 1) {
            return jsonResponse(
              { error: { code: "SCOPE_CHANGED", messageKey: "work.scopeChanged", retryable: false } },
              "scope-old",
              412,
            );
          }
          return jsonResponse(
            {
              v: 2,
              items: [
                { id: PLAN_1_ID, seq: 2, phase: "open" },
                { id: PLAN_2_ID, seq: 1, phase: "open" },
              ],
            },
            "scope-new",
          );
        }
        if (path === `/api/reading-plans/${PLAN_1_ID}`) {
          return jsonResponse(plan1View, "scope-new");
        }
        if (path === `/api/reading-plans/${PLAN_2_ID}`) {
          return jsonResponse(plan2View, "scope-new");
        }
        throw new Error(`Unexpected path: ${path}`);
      };

      const harness = await mountLiveWorkspaceHarness({ locale, fetcher });
      cleanups.push(() => harness.unmount());
      await harness.flush();

      const reloadBtn = findElement(harness.getTree(), (el) => el.props["data-action"] === "reload-library");
      expect(reloadBtn).not.toBeNull();
      (reloadBtn!.props.onClick as () => void)();
      await harness.flush();

      const loadingSpinner = findElement(
        harness.getTree(),
        (el) => el.props["data-empty-state"] === "workspace-loading",
      );
      const createBtnAfter = findElement(
        harness.getTree(),
        (el) => el.props["data-action"] === "create-plan",
      );
      const previewEl = findElement(
        harness.getTree(),
        (el) =>
          typeof el.props.snapshot === "object" &&
          el.props.snapshot !== null &&
          (el.props.snapshot as { id?: string }).id === PLAN_1_ID,
      );

      expect(loadingSpinner).toBeNull();
      expect(createBtnAfter?.props.disabled).toBe(false);
      expect(previewEl).not.toBeNull();
    });
  }
});
