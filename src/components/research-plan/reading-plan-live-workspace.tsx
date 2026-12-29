"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  BookOpen,
  FilePlus2,
  LoaderCircle,
  RefreshCw,
  Search,
  ShieldAlert,
} from "lucide-react";
import type { Locale } from "@/i18n/core/locale";
import type { PlanList, PlanSummary, PlanView } from "@/shared/plan-http-v2";
import { useReadingPlanT } from "./i18n";
import { defaultCreateRequestId, getGateBinding, normalizeFailure } from "./logic";
import {
  PlanHttpError,
  PlanTransportError,
  createReadingPlan,
  getReadingPlan,
  listReadingPlans,
  lookupReadingPlanByRequestId,
  mapPlanViewToPreviewProps,
  postReadingPlanAction,
  type PlanApiFetcher,
} from "./plan-api";
import { CardReviewPanel, type ReviewGroupsPayload } from "./card-review-panel";
import { ReadingPlanPreview } from "./reading-plan-preview";
import type {
  CheckSubmissionStatusEvent,
  EditDraftEvent,
  InspectSourceEvent,
  ReadingPlanActionOutcome,
  ReadingPlanCapabilities,
  ReadingPlanFailureError,
  SelectionChangeEvent,
  SubmitDecisionEvent,
  UndoCommitEvent,
  UndoDraftEvent,
} from "./types";
import styles from "./reading-plan.module.css";

const LIVE_CAPABILITIES: ReadingPlanCapabilities = {
  inspectSource: "live",
  editDraft: "live",
  replacePaper: "unavailable",
  undoDraft: "live",
  refreshPreview: "live",
  submitDecision: "live",
  undoCommit: "live",
};

export type ReadingPlanLiveWorkspaceProps = Readonly<{
  locale?: Locale;
  fetcher?: PlanApiFetcher;
  createRequestId?: () => string;
  onNavigateReader?: (paperId: string, page?: number) => void;
  onReloadScope?: () => void;
}>;

function upsertPlanSummary(list: readonly PlanSummary[], view: PlanView): PlanSummary[] {
  const phase: PlanSummary["phase"] =
    view.previewState === "delivered"
      ? "delivered"
      : view.previewState === "cancelled"
        ? "cancelled"
        : "open";
  const next: PlanSummary = {
    id: view.snapshot.id,
    seq: view.snapshot.latestSeq,
    phase,
  };
  const idx = list.findIndex((item) => item.id === next.id);
  if (idx === -1) return [next, ...list];
  const copy = [...list];
  copy[idx] = next;
  return copy;
}

export function ReadingPlanLiveWorkspace(props: ReadingPlanLiveWorkspaceProps) {
  const {
    locale: overrideLocale,
    fetcher,
    createRequestId = defaultCreateRequestId,
    onNavigateReader,
    onReloadScope,
  } = props;

  const router = useRouter();
  const { locale, t } = useReadingPlanT(overrideLocale);

  const [scope, setScope] = useState<string | null>(null);
  const scopeRef = useRef<string | null>(null);
  const [plans, setPlans] = useState<readonly PlanSummary[]>([]);
  const [activeView, setActiveView] = useState<PlanView | null>(null);
  const activeViewRef = useRef<PlanView | null>(null);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [creatingPlan, setCreatingPlan] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [showCardReview, setShowCardReview] = useState(false);
  const [scopeChanged, setScopeChanged] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<ReadingPlanFailureError | null>(null);

  // Receipt lookup state (GET /api/reading-plans?requestId=...)
  const [lookupInput, setLookupInput] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupNotice, setLookupNotice] = useState<string | null>(null);

  // Serialized POST select state
  const [selecting, setSelecting] = useState(false);
  const [pendingSelectedIds, setPendingSelectedIds] = useState<readonly string[] | null>(null);
  const selectInFlightRef = useRef(false);
  const queuedSelectionRef = useRef<readonly string[] | null>(null);

  // Late-response fencing
  const generationRef = useRef(0);
  const reqSeqRef = useRef(0);
  const appliedReqSeqRef = useRef(0);

  // Server-anchored clock (anchored strictly to view.nowMs, never adds 5 min to local clock)
  const [clockAnchor, setClockAnchor] = useState<{ serverNowMs: number; capturedAt: number } | null>(
    null,
  );
  const [tickMs, setTickMs] = useState(() => Date.now());

  const effectiveNowMs = useMemo(() => {
    if (!clockAnchor) return activeView?.nowMs ?? tickMs;
    const elapsed = Math.max(0, tickMs - clockAnchor.capturedAt);
    return clockAnchor.serverNowMs + elapsed;
  }, [clockAnchor, activeView?.nowMs, tickMs]);

  useEffect(() => {
    if (
      !activeView ||
      activeView.previewState === "delivered" ||
      activeView.previewState === "cancelled"
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setTickMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeView]);

  const handleScopeChanged = useCallback(() => {
    generationRef.current += 1;
    queuedSelectionRef.current = null;
    selectInFlightRef.current = false;
    scopeRef.current = null;
    activeViewRef.current = null;
    setScope(null);
    setPlans([]);
    setActiveView(null);
    setPendingSelectedIds(null);
    setSelecting(false);
    setLoadingList(false);
    setLoadingPlan(false);
    setCreatingPlan(false);
    setLookupBusy(false);
    setReviewBusy(false);
    setShowCardReview(false);
    setWorkspaceError(null);
    setLookupNotice(null);
    setScopeChanged(true);
  }, []);

  const applyViewIfFresh = useCallback(
    (
      nextView: PlanView,
      nextScope: string,
      expectedGen: number,
      reqSeq: number,
    ): boolean => {
      if (expectedGen !== generationRef.current) return false;
      const current = activeViewRef.current;
      if (current && current.snapshot.id === nextView.snapshot.id) {
        if (nextView.snapshot.latestSeq < current.snapshot.latestSeq) return false;
        if (
          nextView.snapshot.latestSeq === current.snapshot.latestSeq &&
          reqSeq < appliedReqSeqRef.current
        ) {
          return false;
        }
      }
      appliedReqSeqRef.current = reqSeq;
      scopeRef.current = nextScope;
      activeViewRef.current = nextView;
      const now = Date.now();
      setScope(nextScope);
      setActiveView(nextView);
      setClockAnchor({ serverNowMs: nextView.nowMs, capturedAt: now });
      setTickMs(now);
      setPlans((prev) => upsertPlanSummary(prev, nextView));
      return true;
    },
    [],
  );

  const loadPlanById = useCallback(
    async (planId: string, currentScope: string, options?: { openReviewIfAbsent?: boolean }) => {
      const gen = ++generationRef.current;
      const seq = ++reqSeqRef.current;
      queuedSelectionRef.current = null;
      selectInFlightRef.current = false;
      setPendingSelectedIds(null);
      setSelecting(false);
      setLoadingList(false);
      setCreatingPlan(false);
      setLookupBusy(false);
      setReviewBusy(false);
      setLoadingPlan(true);
      setWorkspaceError(null);
      setLookupNotice(null);
      try {
        const res = await getReadingPlan({ scope: currentScope, planId, fetcher });
        if (applyViewIfFresh(res.data, res.scope, gen, seq)) {
          if (options?.openReviewIfAbsent !== false) {
            setShowCardReview(res.data.previewState === "absent");
          }
        }
      } catch (err) {
        if (gen !== generationRef.current) return;
        if (err instanceof PlanHttpError && err.isScopeChanged) {
          handleScopeChanged();
          return;
        }
        setWorkspaceError(
          err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
        );
      } finally {
        if (gen === generationRef.current) setLoadingPlan(false);
      }
    },
    [applyViewIfFresh, fetcher, handleScopeChanged],
  );

  const loadInitialWorkspace = useCallback(async () => {
    const gen = ++generationRef.current;
    queuedSelectionRef.current = null;
    selectInFlightRef.current = false;
    setPendingSelectedIds(null);
    setSelecting(false);
    setLoadingList(true);
    setLoadingPlan(false);
    setCreatingPlan(false);
    setLookupBusy(false);
    setReviewBusy(false);
    setScopeChanged(false);
    setWorkspaceError(null);
    setLookupNotice(null);
    try {
      const res: { data: PlanList; scope: string } = await listReadingPlans({
        scope: null,
        fetcher,
      });
      if (gen !== generationRef.current) return;
      scopeRef.current = res.scope;
      setScope(res.scope);
      setPlans(res.data.items);
      setLoadingList(false);
      if (res.data.items.length > 0) {
        await loadPlanById(res.data.items[0].id, res.scope);
      } else {
        activeViewRef.current = null;
        setActiveView(null);
        setShowCardReview(false);
      }
    } catch (err) {
      if (gen !== generationRef.current) return;
      if (err instanceof PlanHttpError && err.isScopeChanged) {
        handleScopeChanged();
        return;
      }
      setWorkspaceError(
        err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
      );
    } finally {
      if (gen === generationRef.current) setLoadingList(false);
    }
  }, [fetcher, handleScopeChanged, loadPlanById]);

  useEffect(() => {
    const gen = ++generationRef.current;
    const controller = new AbortController();
    void listReadingPlans({ scope: null, fetcher, signal: controller.signal })
      .then(async (res: { data: PlanList; scope: string }) => {
        if (gen !== generationRef.current) return;
        scopeRef.current = res.scope;
        setScope(res.scope);
        setPlans(res.data.items);
        setLoadingList(false);
        if (res.data.items.length > 0) {
          setLoadingPlan(true);
          const seq = ++reqSeqRef.current;
          const first = await getReadingPlan({
            scope: res.scope,
            planId: res.data.items[0].id,
            fetcher,
            signal: controller.signal,
          });
          if (applyViewIfFresh(first.data, first.scope, gen, seq)) {
            setShowCardReview(first.data.previewState === "absent");
          }
        } else {
          activeViewRef.current = null;
          setActiveView(null);
          setShowCardReview(false);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || gen !== generationRef.current) return;
        if (err instanceof PlanHttpError && err.isScopeChanged) {
          handleScopeChanged();
          return;
        }
        setWorkspaceError(
          err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
        );
      })
      .finally(() => {
        if (gen === generationRef.current) {
          setLoadingList(false);
          setLoadingPlan(false);
        }
      });
    return () => {
      controller.abort();
    };
  }, [applyViewIfFresh, fetcher, handleScopeChanged]);

  // Auto-refetch active open plan on window focus / visibility change to keep server clock & expiry truthful.
  useEffect(() => {
    const refreshOnFocus = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const currentScope = scopeRef.current;
      const currentView = activeViewRef.current;
      if (
        !currentScope ||
        !currentView ||
        selectInFlightRef.current ||
        currentView.previewState === "delivered" ||
        currentView.previewState === "cancelled"
      ) {
        return;
      }
      const gen = generationRef.current;
      const seq = ++reqSeqRef.current;
      void getReadingPlan({
        scope: currentScope,
        planId: currentView.snapshot.id,
        fetcher,
      })
        .then((res) => {
          applyViewIfFresh(res.data, res.scope, gen, seq);
        })
        .catch((err) => {
          if (gen !== generationRef.current) return;
          if (err instanceof PlanHttpError && err.isScopeChanged) {
            handleScopeChanged();
          }
        });
    };

    window.addEventListener("focus", refreshOnFocus);
    document.addEventListener("visibilitychange", refreshOnFocus);
    return () => {
      window.removeEventListener("focus", refreshOnFocus);
      document.removeEventListener("visibilitychange", refreshOnFocus);
    };
  }, [applyViewIfFresh, fetcher, handleScopeChanged]);

  async function handleCreatePlan() {
    if (creatingPlan || loadingList || !scopeRef.current) return;
    const gen = ++generationRef.current;
    const seq = ++reqSeqRef.current;
    queuedSelectionRef.current = null;
    selectInFlightRef.current = false;
    setPendingSelectedIds(null);
    setSelecting(false);
    setLoadingList(false);
    setLoadingPlan(false);
    setLookupBusy(false);
    setReviewBusy(false);
    setCreatingPlan(true);
    setWorkspaceError(null);
    setLookupNotice(null);
    try {
      const res = await createReadingPlan({
        scope: scopeRef.current,
        requestId: createRequestId(),
        fetcher,
      });
      if (applyViewIfFresh(res.data, res.scope, gen, seq)) {
        setShowCardReview(res.data.previewState === "absent");
      }
    } catch (err) {
      if (gen !== generationRef.current) return;
      if (err instanceof PlanHttpError && err.isScopeChanged) {
        handleScopeChanged();
        return;
      }
      setWorkspaceError(
        err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
      );
    } finally {
      if (gen === generationRef.current) setCreatingPlan(false);
    }
  }

  async function handleLookupReceipt(e: React.FormEvent) {
    e.preventDefault();
    const requestId = lookupInput.trim();
    if (!requestId || lookupBusy || loadingList || !scopeRef.current) return;
    const gen = ++generationRef.current;
    const seq = ++reqSeqRef.current;
    queuedSelectionRef.current = null;
    selectInFlightRef.current = false;
    setPendingSelectedIds(null);
    setSelecting(false);
    setLoadingList(false);
    setLoadingPlan(false);
    setCreatingPlan(false);
    setReviewBusy(false);
    setLookupBusy(true);
    setLookupNotice(null);
    setWorkspaceError(null);
    try {
      const res = await lookupReadingPlanByRequestId({
        scope: scopeRef.current,
        requestId,
        fetcher,
      });
      if (applyViewIfFresh(res.data, res.scope, gen, seq)) {
        setShowCardReview(res.data.previewState === "absent");
      }
    } catch (err) {
      if (gen !== generationRef.current) return;
      if (err instanceof PlanHttpError && err.isScopeChanged) {
        handleScopeChanged();
        return;
      }
      if (err instanceof PlanHttpError && err.isNotFound) {
        setLookupNotice(t("liveLookupNotFound"));
        return;
      }
      setWorkspaceError(
        err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
      );
    } finally {
      if (gen === generationRef.current) setLookupBusy(false);
    }
  }

  const syncAfterConflict = useCallback(
    async (planId: string, currentScope: string, expectedGen: number) => {
      try {
        const seq = ++reqSeqRef.current;
        const fresh = await getReadingPlan({ scope: currentScope, planId, fetcher });
        applyViewIfFresh(fresh.data, fresh.scope, expectedGen, seq);
      } catch (err) {
        if (err instanceof PlanHttpError && err.isScopeChanged) {
          handleScopeChanged();
        }
      }
    },
    [applyViewIfFresh, fetcher, handleScopeChanged],
  );

  async function handleRefreshCards() {
    const currentView = activeViewRef.current;
    const currentScope = scopeRef.current;
    if (!currentView || !currentScope || reviewBusy) return;
    const gen = generationRef.current;
    const seq = ++reqSeqRef.current;
    setReviewBusy(true);
    setWorkspaceError(null);
    try {
      const res = await postReadingPlanAction({
        scope: currentScope,
        planId: currentView.snapshot.id,
        action: {
          v: 2,
          expectedSeq: currentView.snapshot.latestSeq,
          kind: "refresh",
          requestId: createRequestId(),
        },
        fetcher,
      });
      applyViewIfFresh(res.data, res.scope, gen, seq);
    } catch (err) {
      if (gen !== generationRef.current) return;
      if (err instanceof PlanHttpError && err.isScopeChanged) {
        handleScopeChanged();
        return;
      }
      if (err instanceof PlanHttpError && err.status === 409) {
        await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
      }
      setWorkspaceError(
        err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
      );
    } finally {
      if (gen === generationRef.current) setReviewBusy(false);
    }
  }

  async function handleApproveGroups(groups: ReviewGroupsPayload) {
    const currentView = activeViewRef.current;
    const currentScope = scopeRef.current;
    if (!currentView || !currentScope || reviewBusy) return;
    const gen = generationRef.current;
    const seq = ++reqSeqRef.current;
    setReviewBusy(true);
    setWorkspaceError(null);
    try {
      // Attach 5-field supersede ONLY when previewState === "open" and a live open gate exists.
      // For absent/expired/source_changed/impact_changed, omit supersede (0068708 P1-6 contract).
      const supersede =
        currentView.previewState === "open"
          ? getGateBinding(currentView.snapshot.openGates[0] ?? null) ?? undefined
          : undefined;
      const res = await postReadingPlanAction({
        scope: currentScope,
        planId: currentView.snapshot.id,
        action: {
          v: 2,
          expectedSeq: currentView.snapshot.latestSeq,
          kind: "preview",
          requestId: createRequestId(),
          groups,
          ...(supersede ? { supersede } : {}),
        },
        fetcher,
      });
      if (applyViewIfFresh(res.data, res.scope, gen, seq)) {
        setPendingSelectedIds(null);
        setShowCardReview(false);
      }
    } catch (err) {
      if (gen !== generationRef.current) return;
      if (err instanceof PlanHttpError && err.isScopeChanged) {
        handleScopeChanged();
        return;
      }
      if (err instanceof PlanHttpError && err.status === 409) {
        await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
      }
      setWorkspaceError(
        err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
      );
    } finally {
      if (gen === generationRef.current) setReviewBusy(false);
    }
  }

  const drainSelectionQueue = useCallback(async () => {
    if (selectInFlightRef.current) return;
    selectInFlightRef.current = true;
    setSelecting(true);
    try {
      while (queuedSelectionRef.current !== null) {
        const nextIds = queuedSelectionRef.current;
        queuedSelectionRef.current = null;
        const currentView = activeViewRef.current;
        const currentScope = scopeRef.current;
        const gen = generationRef.current;
        if (!currentView || !currentScope) break;
        const binding = getGateBinding(currentView.snapshot.openGates[0] ?? null);
        if (!binding || currentView.previewState !== "open") break;
        const seq = ++reqSeqRef.current;
        try {
          const res = await postReadingPlanAction({
            scope: currentScope,
            planId: currentView.snapshot.id,
            action: {
              v: 2,
              expectedSeq: currentView.snapshot.latestSeq,
              kind: "select",
              requestId: createRequestId(),
              binding,
              selectedIds: [...nextIds],
            },
            fetcher,
          });
          applyViewIfFresh(res.data, res.scope, gen, seq);
        } catch (err) {
          if (gen !== generationRef.current) break;
          if (err instanceof PlanHttpError && err.isScopeChanged) {
            handleScopeChanged();
            break;
          }
          if (err instanceof PlanHttpError && err.status === 409) {
            await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
          }
          setWorkspaceError(
            err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
          );
          queuedSelectionRef.current = null;
          break;
        }
      }
    } finally {
      selectInFlightRef.current = false;
      setSelecting(false);
      setPendingSelectedIds(null);
    }
  }, [applyViewIfFresh, createRequestId, fetcher, handleScopeChanged, syncAfterConflict]);

  const handleSelectionChange = useCallback(
    (event: SelectionChangeEvent) => {
      setWorkspaceError(null);
      setPendingSelectedIds([...event.selectedIds]);
      queuedSelectionRef.current = [...event.selectedIds];
      void drainSelectionQueue();
    },
    [drainSelectionQueue],
  );

  const handleInspectPaper = useCallback(
    (paperId: string, page?: number) => {
      if (onNavigateReader) {
        onNavigateReader(paperId, page);
        return;
      }
      const query = page ? `?page=${page}` : "";
      router.push(`/reader/${encodeURIComponent(paperId)}${query}`);
    },
    [onNavigateReader, router],
  );

  const handleInspectSource = useCallback(
    (event: InspectSourceEvent) => {
      handleInspectPaper(
        event.paperId,
        event.source.sourceKind === "pdf_quote" ? event.source.page : undefined,
      );
    },
    [handleInspectPaper],
  );

  const handleEditDraft = useCallback(
    async (event: EditDraftEvent): Promise<ReadingPlanActionOutcome> => {
      const currentView = activeViewRef.current;
      const currentScope = scopeRef.current;
      if (!currentView || !currentScope) {
        return { ok: false, error: normalizeFailure("SCOPE_CHANGED") };
      }
      const gen = generationRef.current;
      const seq = ++reqSeqRef.current;
      try {
        const res = await postReadingPlanAction({
          scope: currentScope,
          planId: currentView.snapshot.id,
          action: {
            v: 2,
            expectedSeq: currentView.snapshot.latestSeq,
            kind: "edit",
            binding: event.gateBinding,
            command: event.command,
          },
          fetcher,
        });
        applyViewIfFresh(res.data, res.scope, gen, seq);
        setPendingSelectedIds(null);
        return { ok: true };
      } catch (err) {
        if (err instanceof PlanHttpError && err.isScopeChanged) {
          handleScopeChanged();
          return { ok: false, error: err.failure };
        }
        if (err instanceof PlanHttpError && err.status === 409) {
          await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
          return { ok: false, error: err.failure };
        }
        return {
          ok: false,
          error: err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
        };
      }
    },
    [applyViewIfFresh, fetcher, handleScopeChanged, syncAfterConflict],
  );

  const handleUndoDraft = useCallback(
    async (event: UndoDraftEvent): Promise<ReadingPlanActionOutcome> => {
      const currentView = activeViewRef.current;
      const currentScope = scopeRef.current;
      if (!currentView || !currentScope) {
        return { ok: false, error: normalizeFailure("SCOPE_CHANGED") };
      }
      const gen = generationRef.current;
      const seq = ++reqSeqRef.current;
      try {
        const res = await postReadingPlanAction({
          scope: currentScope,
          planId: currentView.snapshot.id,
          action: {
            v: 2,
            expectedSeq: currentView.snapshot.latestSeq,
            kind: "undo_draft",
            requestId: event.requestId,
            binding: event.gateBinding,
          },
          fetcher,
        });
        applyViewIfFresh(res.data, res.scope, gen, seq);
        setPendingSelectedIds(null);
        return { ok: true };
      } catch (err) {
        if (err instanceof PlanHttpError && err.isScopeChanged) {
          handleScopeChanged();
          return { ok: false, error: err.failure };
        }
        if (err instanceof PlanHttpError && err.status === 409) {
          await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
          return { ok: false, error: err.failure };
        }
        return {
          ok: false,
          error: err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
        };
      }
    },
    [applyViewIfFresh, fetcher, handleScopeChanged, syncAfterConflict],
  );

  const handleRefreshPreview = useCallback(
    async (): Promise<ReadingPlanActionOutcome> => {
      const currentView = activeViewRef.current;
      const currentScope = scopeRef.current;
      if (!currentView || !currentScope) {
        return { ok: false, error: normalizeFailure("SCOPE_CHANGED") };
      }
      const gen = generationRef.current;
      const seq = ++reqSeqRef.current;
      try {
        const res = await postReadingPlanAction({
          scope: currentScope,
          planId: currentView.snapshot.id,
          action: {
            v: 2,
            expectedSeq: currentView.snapshot.latestSeq,
            kind: "refresh",
            requestId: createRequestId(),
          },
          fetcher,
        });
        if (applyViewIfFresh(res.data, res.scope, gen, seq)) {
          // If the refreshed plan no longer has an open gate, transition directly to fresh card review.
          if (
            res.data.previewState !== "open" &&
            res.data.previewState !== "delivered" &&
            res.data.previewState !== "cancelled"
          ) {
            setShowCardReview(true);
          }
        }
        return { ok: true };
      } catch (err) {
        if (err instanceof PlanHttpError && err.isScopeChanged) {
          handleScopeChanged();
          return { ok: false, error: err.failure };
        }
        if (err instanceof PlanHttpError && err.status === 409) {
          await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
          return { ok: false, error: err.failure };
        }
        return {
          ok: false,
          error: err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
        };
      }
    },
    [applyViewIfFresh, createRequestId, fetcher, handleScopeChanged, syncAfterConflict],
  );

  const handleSubmitDecision = useCallback(
    async (event: SubmitDecisionEvent): Promise<ReadingPlanActionOutcome> => {
      const currentView = activeViewRef.current;
      const currentScope = scopeRef.current;
      if (!currentView || !currentScope) {
        return { ok: false, error: normalizeFailure("SCOPE_CHANGED") };
      }
      const gen = generationRef.current;
      const seq = ++reqSeqRef.current;

      if (event.decision.choice === "discard") {
        try {
          const res = await postReadingPlanAction({
            scope: currentScope,
            planId: currentView.snapshot.id,
            action: {
              v: 2,
              expectedSeq: currentView.snapshot.latestSeq,
              kind: "discard",
              requestId: event.decision.requestId,
            },
            fetcher,
          });
          applyViewIfFresh(res.data, res.scope, gen, seq);
          return { ok: true };
        } catch (err) {
          if (err instanceof PlanTransportError) {
            throw err;
          }
          if (err instanceof PlanHttpError && err.isScopeChanged) {
            handleScopeChanged();
            return { ok: false, error: err.failure };
          }
          if (err instanceof PlanHttpError && err.status === 409) {
            await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
            return { ok: false, error: err.failure };
          }
          return {
            ok: false,
            error: err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
          };
        }
      }

      if (event.decision.choice !== "apply_selected") {
        return { ok: false, error: normalizeFailure("INVALID_INPUT") };
      }

      const permit = currentView.permit;
      if (!permit || permit.submitRequestId !== event.decision.requestId) {
        return { ok: false, error: normalizeFailure("CONFLICT") };
      }

      try {
        const res = await postReadingPlanAction({
          scope: currentScope,
          planId: currentView.snapshot.id,
          action: {
            v: 2,
            expectedSeq: currentView.snapshot.latestSeq,
            kind: "submit",
            permitId: permit.permitId,
            decision: event.decision,
          },
          fetcher,
        });
        applyViewIfFresh(res.data, res.scope, gen, seq);
        setPendingSelectedIds(null);
        return { ok: true };
      } catch (err) {
        // Transport errors (connection drop / 502 / aborted response) MUST throw so
        // ReadingPlanPreview locks Confirm/Discard in `isUnknownSubmitOutcome` and offers
        // explicit `GET /api/reading-plans?requestId=...` status recovery.
        if (err instanceof PlanTransportError) {
          throw err;
        }
        if (err instanceof PlanHttpError && err.isScopeChanged) {
          handleScopeChanged();
          return { ok: false, error: err.failure };
        }
        if (err instanceof PlanHttpError && err.status === 409) {
          await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
          return { ok: false, error: err.failure };
        }
        return {
          ok: false,
          error: err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
        };
      }
    },
    [applyViewIfFresh, fetcher, handleScopeChanged, syncAfterConflict],
  );

  const handleCheckSubmissionStatus = useCallback(
    async (event: CheckSubmissionStatusEvent): Promise<ReadingPlanActionOutcome> => {
      const currentScope = scopeRef.current;
      const currentView = activeViewRef.current;
      if (!currentScope || !currentView) {
        return { ok: false, error: normalizeFailure("SCOPE_CHANGED") };
      }
      const gen = generationRef.current;
      const seq = ++reqSeqRef.current;
      try {
        const res = await lookupReadingPlanByRequestId({
          scope: currentScope,
          requestId: event.requestId,
          fetcher,
        });
        applyViewIfFresh(res.data, res.scope, gen, seq);
        setShowCardReview(false);
        return { ok: true };
      } catch (err) {
        if (err instanceof PlanHttpError && err.isScopeChanged) {
          handleScopeChanged();
          return { ok: false, error: err.failure };
        }
        if (err instanceof PlanHttpError && err.isNotFound) {
          // Confirmed not committed: refresh current plan view so seq/permit are up to date.
          await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
          return { ok: true };
        }
        return {
          ok: false,
          error: err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
        };
      }
    },
    [applyViewIfFresh, fetcher, handleScopeChanged, syncAfterConflict],
  );

  const handleUndoCommit = useCallback(
    async (event: UndoCommitEvent): Promise<ReadingPlanActionOutcome> => {
      const currentView = activeViewRef.current;
      const currentScope = scopeRef.current;
      if (!currentView || !currentScope) {
        return { ok: false, error: normalizeFailure("SCOPE_CHANGED") };
      }
      const gen = generationRef.current;
      const seq = ++reqSeqRef.current;
      try {
        const res = await postReadingPlanAction({
          scope: currentScope,
          planId: currentView.snapshot.id,
          action: {
            v: 2,
            expectedSeq: currentView.snapshot.latestSeq,
            kind: "undo_commit",
            requestId: event.requestId,
            receiptId: event.receiptId,
          },
          fetcher,
        });
        applyViewIfFresh(res.data, res.scope, gen, seq);
        return { ok: true };
      } catch (err) {
        if (err instanceof PlanHttpError && err.isScopeChanged) {
          handleScopeChanged();
          return { ok: false, error: err.failure };
        }
        if (err instanceof PlanHttpError && err.status === 409) {
          await syncAfterConflict(currentView.snapshot.id, currentScope, gen);
          return { ok: false, error: err.failure };
        }
        return {
          ok: false,
          error: err instanceof PlanHttpError ? err.failure : normalizeFailure(err),
        };
      }
    },
    [applyViewIfFresh, fetcher, handleScopeChanged, syncAfterConflict],
  );

  const mappedPreview = useMemo(
    () => (activeView ? mapPlanViewToPreviewProps(activeView) : null),
    [activeView],
  );

  function phaseLabel(phase: PlanSummary["phase"]): string {
    switch (phase) {
      case "open":
        return t("livePlanPhaseOpen");
      case "delivered":
        return t("livePlanPhaseDelivered");
      case "cancelled":
        return t("livePlanPhaseCancelled");
    }
  }

  return (
    <div
      className={styles.liveShell}
      data-reading-plan-live-workspace="true"
      data-locale={locale}
    >
      {/* ── Live Workspace Header & Plan Bar ── */}
      <header className={styles.liveTopBar}>
        <div className={styles.liveTopTitleBlock}>
          <h1 className={styles.livePageTitle}>{t("liveWorkspaceTitle")}</h1>
          <p className={styles.livePageSubtitle}>{t("liveWorkspaceSubtitle")}</p>
        </div>

        <div className={styles.liveTopActions}>
          <form
            className={styles.lookupForm}
            onSubmit={(e) => {
              void handleLookupReceipt(e);
            }}
            data-receipt-lookup-form="true"
          >
            <label className={styles.srOnly} htmlFor="plan-receipt-lookup">
              {t("liveLookupLabel")}
            </label>
            <input
              id="plan-receipt-lookup"
              type="text"
              className={styles.lookupInput}
              placeholder={t("liveLookupPlaceholder")}
              value={lookupInput}
              disabled={lookupBusy || loadingList || scopeChanged || !scope}
              onChange={(e) => setLookupInput(e.target.value)}
              data-lookup-input="true"
            />
            <button
              type="submit"
              className={`${styles.btn} ${styles.btnCompact}`}
              disabled={lookupBusy || loadingList || scopeChanged || !scope || !lookupInput.trim()}
              data-action="lookup-receipt"
            >
              {lookupBusy ? (
                <LoaderCircle className={styles.spin} aria-hidden="true" />
              ) : (
                <Search aria-hidden="true" />
              )}
              <span>{t("liveLookupButton")}</span>
            </button>
          </form>

          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary}`}
            disabled={creatingPlan || loadingList || scopeChanged || !scope}
            onClick={() => {
              void handleCreatePlan();
            }}
            data-action="create-plan"
          >
            {creatingPlan ? (
              <LoaderCircle className={styles.spin} aria-hidden="true" />
            ) : (
              <FilePlus2 aria-hidden="true" />
            )}
            <span>{creatingPlan ? t("liveCreatingPlan") : t("liveNewPlan")}</span>
          </button>
        </div>
      </header>

      {/* ── Scope Changed Banner (412 SCOPE_CHANGED) ── */}
      {scopeChanged && (
        <div
          className={`${styles.banner} ${styles.bannerDanger}`}
          role="alert"
          data-scope-changed-banner="true"
        >
          <div className={styles.bannerBody}>
            <ShieldAlert className={styles.bannerIcon} aria-hidden="true" />
            <div className={styles.bannerText}>
              <span className={styles.bannerTitle}>{t("liveScopeChangedTitle")}</span>
              <span className={styles.bannerDesc}>{t("liveScopeChangedBody")}</span>
            </div>
          </div>
          <div className={styles.bannerActions}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={() => {
                if (onReloadScope) {
                  onReloadScope();
                } else {
                  void loadInitialWorkspace();
                }
              }}
              data-action="reload-library"
            >
              <RefreshCw aria-hidden="true" />
              <span>{t("liveReloadLibrary")}</span>
            </button>
          </div>
        </div>
      )}

      {workspaceError && !scopeChanged && (
        <div
          className={`${styles.banner} ${styles.bannerDanger}`}
          role="alert"
          data-workspace-error={workspaceError.code}
        >
          <div className={styles.bannerBody}>
            <AlertCircle className={styles.bannerIcon} aria-hidden="true" />
            <div className={styles.bannerText}>
              <span className={styles.bannerTitle}>
                {workspaceError.code === "BUSY"
                  ? t("errorBusy")
                  : workspaceError.code === "SOURCE_CHANGED"
                    ? t("errorSourceChanged")
                    : workspaceError.code === "INTERNAL_ERROR"
                      ? t("errorInternal")
                      : workspaceError.code === "NOT_FOUND"
                        ? t("errorNotFound")
                        : t("errorConflict")}
              </span>
            </div>
          </div>
        </div>
      )}

      {lookupNotice && !scopeChanged && (
        <div
          className={`${styles.banner} ${styles.bannerInfo}`}
          role="status"
          data-lookup-notice="true"
        >
          <div className={styles.bannerBody}>
            <AlertCircle className={styles.bannerIcon} aria-hidden="true" />
            <div className={styles.bannerText}>
              <span className={styles.bannerDesc}>{lookupNotice}</span>
            </div>
          </div>
        </div>
      )}

      {/* ── Plan History Selector ── */}
      {!scopeChanged && plans.length > 0 && (
        <nav
          className={styles.planListBar}
          aria-label={t("livePlanListTitle")}
          data-plan-list="true"
        >
          <span className={styles.planListLabel}>{t("livePlanListTitle")}</span>
          <div className={styles.planChips}>
            {plans.map((item, idx) => {
              const isCurrent = activeView?.snapshot.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`${styles.planChip} ${isCurrent ? styles.planChipActive : ""}`}
                  disabled={loadingList || loadingPlan}
                  onClick={() => {
                    if (scopeRef.current && item.id !== activeView?.snapshot.id) {
                      void loadPlanById(item.id, scopeRef.current);
                    }
                  }}
                  data-plan-item={item.id}
                  data-plan-phase={item.phase}
                  aria-current={isCurrent ? "page" : undefined}
                >
                  <span>#{plans.length - idx}</span>
                  <span
                    className={`${styles.pill} ${
                      item.phase === "delivered"
                        ? styles.pillSuccess
                        : item.phase === "cancelled"
                          ? styles.pillNeutral
                          : styles.pillAccent
                    }`}
                  >
                    {phaseLabel(item.phase)}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* ── Active Plan Surface ── */}
      {scopeChanged ? null : loadingList || loadingPlan ? (
        <div className={styles.emptyState} data-empty-state="workspace-loading">
          <LoaderCircle className={`${styles.emptyIcon} ${styles.spin}`} aria-hidden="true" />
          <h2 className={styles.emptyTitle}>{t("loadingPlanTitle")}</h2>
          <p className={styles.emptyBody}>{t("loadingPlanBody")}</p>
        </div>
      ) : !activeView || !mappedPreview ? (
        <div className={styles.emptyState} data-empty-state="no-plans">
          <BookOpen className={styles.emptyIcon} aria-hidden="true" />
          <h2 className={styles.emptyTitle}>{t("liveWorkspaceTitle")}</h2>
          <p className={styles.emptyBody}>{t("livePlanListEmpty")}</p>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary}`}
            disabled={creatingPlan || !scope}
            onClick={() => {
              void handleCreatePlan();
            }}
            data-action="create-first-plan"
          >
            {creatingPlan ? (
              <LoaderCircle className={styles.spin} aria-hidden="true" />
            ) : (
              <FilePlus2 aria-hidden="true" />
            )}
            <span>{creatingPlan ? t("liveCreatingPlan") : t("liveNewPlan")}</span>
          </button>
        </div>
      ) : showCardReview &&
        activeView.previewState !== "delivered" &&
        activeView.previewState !== "cancelled" ? (
        <CardReviewPanel
          view={activeView}
          nowMs={effectiveNowMs}
          busy={reviewBusy}
          locale={locale}
          canReturnToPreview={Boolean(activeView.snapshot.draft)}
          onInspectPaper={handleInspectPaper}
          onRefreshCards={() => {
            void handleRefreshCards();
          }}
          onApproveGroups={(groups) => {
            void handleApproveGroups(groups);
          }}
          onReturnToPreview={() => setShowCardReview(false)}
        />
      ) : (
        <ReadingPlanPreview
          snapshot={activeView.snapshot}
          papers={mappedPreview.papers}
          rowDetails={mappedPreview.rowDetails}
          gaps={activeView.gaps}
          cardExpiresAt={activeView.cardExpiresAt}
          locale={locale}
          nowMs={effectiveNowMs}
          canUndoDraft={activeView.canUndoDraft}
          commitResult={mappedPreview.commitResult}
          commitRows={activeView.commitResult?.rows}
          previewState={activeView.previewState}
          eligibility={activeView.eligibility}
          controlledSelectedIds={pendingSelectedIds ?? mappedPreview.controlledSelectedIds}
          serverPermit={selecting ? null : activeView.permit}
          selecting={selecting}
          capabilities={LIVE_CAPABILITIES}
          createRequestId={createRequestId}
          onInspectSource={handleInspectSource}
          onSelectionChange={handleSelectionChange}
          onEditDraft={handleEditDraft}
          onUndoDraft={handleUndoDraft}
          onRefreshPreview={handleRefreshPreview}
          onSubmitDecision={handleSubmitDecision}
          onCheckSubmissionStatus={handleCheckSubmissionStatus}
          onUndoCommit={handleUndoCommit}
          onOpenCardReview={() => setShowCardReview(true)}
        />
      )}
    </div>
  );
}
