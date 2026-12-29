"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileSearch,
  FileText,
  FlaskConical,
  Info,
  LoaderCircle,
  PencilLine,
  RefreshCw,
  Repeat2,
  ShieldAlert,
  Undo2,
  XCircle,
} from "lucide-react";
import { formatFor } from "@/i18n/core/format";
import { useReadingPlanT, type ReadingPlanTranslator } from "./i18n";
import {
  READING_PLAN_TARGET_COUNT,
  assessCapabilitySafety,
  buildApplyDecision,
  buildDiscardDecision,
  buildMoveCommand,
  buildReplaceCommand,
  buildUpdateCommand,
  defaultCreateRequestId,
  evaluateServerSubmitReadiness,
  formatCountdown,
  getActiveGate,
  getEligibleRowIds,
  getGateBinding,
  getGroupAffectedRowIds,
  getInvalidatedRowIds,
  getReplacementPool,
  hasOffRowApprovedGap,
  isRefreshSuggestedError,
  isRetryBindingValid,
  makeSelectedIdsKey,
  normalizeFailure,
  partitionFrozenPapers,
  reconcileSelectedRowIds,
  resolveCapabilities,
  resolveDeliveredStatuses,
  scopeKeyOf,
  type DeliveredRowOutcome,
  type RetryActionKind,
  type RetryBinding,
} from "./logic";
import type {
  ReadingPlanActionOutcome,
  ReadingPlanFailureError,
  ReadingPlanGapReason,
  ReadingPlanGroup,
  ReadingPlanPaperReadStatus,
  ReadingPlanPreviewProps,
  ReadingPlanReasonTag,
  ReadingPlanRow,
} from "./types";
import {
  AgentCurveLoader,
  MagneticSortableList,
  SegmentedCapsule,
  type AgentCurveState,
} from "../ui-craft";
import styles from "./reading-plan.module.css";

type BusyAction = RetryActionKind;

function stateLabel(
  state: ReadingPlanPreviewProps["snapshot"]["state"],
  commitMode: "live" | "simulated" | undefined,
  t: ReadingPlanTranslator,
): string {
  switch (state) {
    case "queued":
      return t("stateQueued");
    case "running":
      return t("stateRunning");
    case "needs_you":
      return t("stateNeedsYou");
    case "partial":
      return t("statePartial");
    case "delivered":
      return commitMode === "simulated" ? t("deliveredBadgeSimulated") : t("stateDelivered");
    case "cancelled":
      return t("stateCancelled");
    case "failed":
      return t("stateFailed");
  }
}

function readStatusLabel(status: ReadingPlanPaperReadStatus, t: ReadingPlanTranslator): string {
  switch (status) {
    case "unread":
      return t("readStatusUnread");
    case "reading":
      return t("readStatusReading");
    case "read":
      return t("readStatusRead");
    case "archived":
      return t("readStatusArchived");
  }
}

function reasonLabel(tag: ReadingPlanReasonTag, t: ReadingPlanTranslator): string {
  switch (tag) {
    case "pdf_verified":
      return t("reasonPdfVerified");
    case "new_question":
      return t("reasonNewQuestion");
    case "unread_priority":
      return t("reasonUnreadPriority");
    case "reading_priority":
      return t("reasonReadingPriority");
    case "saved_order":
      return t("reasonSavedOrder");
    case "abstract_fallback":
      return t("reasonAbstractFallback");
  }
}

function gapReasonLabel(reason: ReadingPlanGapReason, t: ReadingPlanTranslator): string {
  switch (reason) {
    case "no_original":
      return t("gapNoOriginal");
    case "source_changed":
      return t("gapSourceChanged");
    case "attachment_changed":
      return t("gapAttachmentChanged");
    case "page_mismatch":
      return t("gapPageMismatch");
    case "cache_mismatch":
      return t("gapCacheMismatch");
    case "index_unknown":
      return t("gapIndexUnknown");
    case "identity_conflict":
      return t("gapIdentityConflict");
    case "no_supported_objective":
      return t("gapNoSupportedObjective");
    case "unclear_objective":
      return t("gapUnclearObjective");
    case "no_peer":
      return t("gapNoPeer");
    case "reader_unavailable":
      return t("gapReaderUnavailable");
  }
}

function failureLabel(error: ReadingPlanFailureError, t: ReadingPlanTranslator): string {
  switch (error.code) {
    case "INVALID_INPUT":
      return t("errorInvalidInput");
    case "UNSUPPORTED_WORK_VERSION":
      return t("errorUnsupportedVersion");
    case "FORBIDDEN":
      return t("errorForbidden");
    case "NOT_FOUND":
      return t("errorNotFound");
    case "CONFLICT":
      return t("errorConflict");
    case "SOURCE_CHANGED":
      return t("errorSourceChanged");
    case "SCOPE_CHANGED":
      return t("errorScopeChanged");
    case "SLOT_CHANGED":
      return t("errorSlotChanged");
    case "SELECTION_CHANGED":
      return t("errorSelectionChanged");
    case "INTERNAL_ERROR":
      return t("errorInternal");
    case "BUSY":
      return t("errorBusy");
  }
}

function relationLabel(relation: ReadingPlanGroup["relation"], t: ReadingPlanTranslator): string {
  switch (relation) {
    case "confirmed":
      return t("relationConfirmed");
    case "independent":
      return t("relationIndependent");
    case "related":
      return t("relationRelated");
    case "candidate":
      return t("relationCandidate");
    case "needs_review":
      return t("relationNeedsReview");
    default:
      return t("relationRelated");
  }
}

function deliveredBadgeMeta(
  outcome: DeliveredRowOutcome,
  mode: "live" | "simulated" | undefined,
  t: ReadingPlanTranslator,
): { label: string; tone: string; attr: string } {
  const simulated = mode === "simulated";
  switch (outcome) {
    case "included_new":
      return {
        label: simulated ? t("deliveredRowSimulatedAdded") : t("deliveredRowAdded"),
        tone: simulated ? styles.pillWarning : styles.pillSuccess,
        attr: simulated ? "simulated-added" : "added",
      };
    case "included_reused":
      return {
        label: simulated ? t("deliveredRowSimulatedReused") : t("deliveredRowReused"),
        tone: styles.pillNeutral,
        attr: simulated ? "simulated-reused" : "reused",
      };
    case "included_neutral":
      return {
        label: simulated
          ? t("deliveredRowSimulatedIncludedNeutral")
          : t("deliveredRowIncludedNeutral"),
        tone: simulated ? styles.pillWarning : styles.pillSuccess,
        attr: simulated ? "simulated-included" : "included",
      };
    case "not_included":
      return {
        label: t("deliveredRowNotIncluded"),
        tone: styles.pillNeutral,
        attr: "not-included",
      };
    case "receipt_missing":
      return {
        label: t("deliveredRowReceiptMissing"),
        tone: styles.pillNeutral,
        attr: "receipt-missing",
      };
    case "undo_removed":
      return {
        label: t("undoOutcomeRemoved"),
        tone: styles.pillAccent,
        attr: "undo-removed",
      };
    case "undo_reused":
      return {
        label: t("undoOutcomeReused"),
        tone: styles.pillNeutral,
        attr: "undo-reused",
      };
    case "undo_changed":
      return {
        label: t("undoOutcomeChanged"),
        tone: styles.pillWarning,
        attr: "undo-changed",
      };
    case "undo_done":
      return {
        label: t("undoOutcomeDone"),
        tone: styles.pillSuccess,
        attr: "undo-done",
      };
    case "undo_missing":
      return {
        label: t("undoOutcomeMissing"),
        tone: styles.pillNeutral,
        attr: "undo-missing",
      };
  }
}

export function ReadingPlanPreview(props: ReadingPlanPreviewProps) {
  const {
    snapshot,
    papers,
    rowDetails,
    gaps = [],
    cardExpiresAt,
    locale: overrideLocale,
    nowMs: controlledNowMs,
    canUndoDraft = false,
    failure: controlledFailure = null,
    commitResult = null,
    commitRows,
    previewState,
    eligibility,
    controlledSelectedIds,
    serverPermit,
    selecting = false,
    createRequestId = defaultCreateRequestId,
    onInspectSource,
    onSelectionChange,
    onEditDraft,
    onReplacePaper,
    onUndoDraft,
    onRefreshPreview,
    onSubmitDecision,
    onCheckSubmissionStatus,
    onUndoCommit,
    onOpenCardReview,
  } = props;

  const { locale, t } = useReadingPlanT(overrideLocale);
  const formatter = useMemo(() => formatFor(locale), [locale]);

  const [tickNowMs, setTickNowMs] = useState<number>(() =>
    controlledNowMs ?? Date.parse(snapshot.selection.asOf),
  );
  const effectiveNowMs = controlledNowMs ?? tickNowMs;

  const openGateRaw = snapshot.openGates[0] ?? null;
  useEffect(() => {
    if (controlledNowMs !== undefined) return;
    if (!openGateRaw && !cardExpiresAt) return;
    const timer = window.setInterval(() => {
      setTickNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [controlledNowMs, openGateRaw, cardExpiresAt]);

  const scopeKey = useMemo(() => scopeKeyOf(snapshot), [snapshot]);
  const scopeKeyRef = useRef(scopeKey);
  const opSeqRef = useRef(0);
  const [pendingRetry, setPendingRetry] = useState<RetryBinding | null>(null);
  const pendingRetryRunRef = useRef<
    ((requestId: string) => Promise<ReadingPlanActionOutcome | void>) | null
  >(null);
  const activeInlinePanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scopeKeyRef.current = scopeKey;
    if (pendingRetry && pendingRetry.scopeKey !== scopeKey) {
      pendingRetryRunRef.current = null;
    }
  }, [scopeKey, pendingRetry]);

  const capabilities = useMemo(
    () =>
      resolveCapabilities({
        capabilities: props.capabilities,
        onInspectSource,
        onEditDraft,
        onReplacePaper,
        onUndoDraft,
        onRefreshPreview,
        onSubmitDecision,
        onUndoCommit,
      }),
    [
      props.capabilities,
      onInspectSource,
      onEditDraft,
      onReplacePaper,
      onUndoDraft,
      onRefreshPreview,
      onSubmitDecision,
      onUndoCommit,
    ],
  );
  const capabilitySafety = useMemo(
    () => assessCapabilitySafety(capabilities),
    [capabilities],
  );
  const submitIsSimulated = capabilitySafety.isSimulatedSubmit;
  const allowSubmitAction = capabilitySafety.allowSubmit;
  const isMixedUnsafe = capabilitySafety.status === "mixed_unsafe";
  const isSubmitUnavailable = capabilitySafety.status === "submit_unavailable";
  const isPureSimulated = capabilitySafety.status === "simulated_only";

  const isDelivered = snapshot.state === "delivered";
  const isTerminal =
    isDelivered || snapshot.state === "cancelled" || snapshot.state === "failed";

  const activeGate = useMemo(
    () => getActiveGate(snapshot, effectiveNowMs),
    [snapshot, effectiveNowMs],
  );
  const gateBinding = useMemo(() => getGateBinding(activeGate.gate), [activeGate.gate]);

  const cardWindow = useMemo(() => {
    if (!cardExpiresAt) return null;
    const ms = Date.parse(cardExpiresAt);
    if (!Number.isFinite(ms)) return null;
    const remaining = ms - effectiveNowMs;
    return {
      expired: remaining <= 0,
      remainingSeconds: Math.max(0, Math.ceil(remaining / 1000)),
    };
  }, [cardExpiresAt, effectiveNowMs]);

  const draft = snapshot.draft;
  const paperMap = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers]);
  const gapMap = useMemo(() => new Map(gaps.map((g) => [g.paperId, g])), [gaps]);
  const impactMap = useMemo(
    () => new Map((snapshot.impact ?? []).map((entry) => [entry.rowId, entry])),
    [snapshot.impact],
  );

  // Single strictly mutually exclusive partition by paperId across all 30 frozen papers.
  const partition = useMemo(
    () => partitionFrozenPapers(draft, gaps, papers, rowDetails),
    [draft, gaps, papers, rowDetails],
  );

  const invalidatedRowIds = useMemo(
    () =>
      getInvalidatedRowIds(
        draft?.rows ?? [],
        rowDetails,
        gaps,
        partition.needsReviewPaperIds,
      ),
    [draft?.rows, rowDetails, gaps, partition.needsReviewPaperIds],
  );

  const groupAffectedRowIds = useMemo(
    () => getGroupAffectedRowIds(draft, invalidatedRowIds, gaps, rowDetails),
    [draft, invalidatedRowIds, gaps, rowDetails],
  );

  const offRowApprovedGap = useMemo(
    () => hasOffRowApprovedGap(draft, gaps),
    [draft, gaps],
  );

  const serverPreviewInvalidated =
    previewState === "source_changed" || previewState === "impact_changed";
  const serverPreviewExpired = previewState === "expired";

  const hasInvalidationUncertainty =
    !isDelivered &&
    (invalidatedRowIds.size > 0 ||
      groupAffectedRowIds.size > 0 ||
      offRowApprovedGap ||
      serverPreviewInvalidated);

  const preliminaryServerBlocks =
    !isDelivered &&
    (serverPreviewExpired ||
      serverPreviewInvalidated ||
      offRowApprovedGap ||
      (eligibility !== undefined &&
        previewState !== "cancelled" &&
        !eligibility.some((entry) => entry.selectable)));

  const hasUnverifiedEligibility =
    !isDelivered &&
    (hasInvalidationUncertainty || activeGate.isExpired || preliminaryServerBlocks);

  const eligibleRowIds = useMemo(
    () =>
      isDelivered || hasUnverifiedEligibility
        ? []
        : getEligibleRowIds(draft, activeGate.gate, invalidatedRowIds),
    [isDelivered, hasUnverifiedEligibility, draft, activeGate.gate, invalidatedRowIds],
  );

  const deliveredStatuses = useMemo(
    () => resolveDeliveredStatuses(snapshot, commitResult, commitRows),
    [snapshot, commitResult, commitRows],
  );
  const deliveredMode: "live" | "simulated" =
    commitResult?.mode ?? (submitIsSimulated ? "simulated" : "live");
  const isMissingReceipt = isDelivered && !commitResult;

  // Scoped selection state resets cleanly whenever the server snapshot scope changes.
  const [selectionState, setSelectionState] = useState<{
    scope: string;
    ids: string[];
  } | null>(null);

  const isControlledSelection =
    controlledSelectedIds !== undefined && Boolean(onSelectionChange);

  const selectedIds = useMemo(() => {
    if (isDelivered) return [];
    if (isControlledSelection) {
      const eligibleSet = new Set(eligibleRowIds);
      return controlledSelectedIds.filter((id) => eligibleSet.has(id));
    }
    return reconcileSelectedRowIds(
      selectionState?.scope === scopeKey ? selectionState.ids : null,
      eligibleRowIds,
    );
  }, [
    isDelivered,
    isControlledSelection,
    controlledSelectedIds,
    selectionState,
    scopeKey,
    eligibleRowIds,
  ]);

  const serverReadiness = useMemo(
    () =>
      evaluateServerSubmitReadiness({
        previewState,
        eligibility,
        serverPermit,
        selectedIds,
        selecting,
        offRowApprovedGap,
      }),
    [previewState, eligibility, serverPermit, selectedIds, selecting, offRowApprovedGap],
  );

  const [busyState, setBusyState] = useState<{
    scope: string;
    seq: number;
    action: BusyAction | "checkStatus";
  } | null>(null);
  const busyAction = busyState?.scope === scopeKey ? busyState.action : null;
  const isBusy = busyAction !== null;

  const [localFailureState, setLocalFailureState] = useState<{
    scope: string;
    error: ReadingPlanFailureError;
    unknownOutcome?: boolean;
    unknownSubmitRequestId?: string;
  } | null>(null);
  const localFailureEntry =
    localFailureState?.scope === scopeKey ? localFailureState : null;
  const activeFailure = controlledFailure ?? localFailureEntry?.error ?? null;
  const isUnknownSubmitOutcome = Boolean(
    !controlledFailure && localFailureEntry?.unknownOutcome,
  );
  const unknownSubmitRequestId = localFailureEntry?.unknownSubmitRequestId ?? null;

  const [retryClearedScope, setRetryClearedScope] = useState<string | null>(null);
  const showRetryClearedNotice = retryClearedScope === scopeKey;

  const activePendingRetry =
    pendingRetry && pendingRetry.scopeKey === scopeKey ? pendingRetry : null;
  const retryBindingValid = isRetryBindingValid(
    activePendingRetry,
    scopeKey,
    selectedIds,
    activeGate.isExpired,
  );
  const canShowRetryButton = Boolean(
    activeFailure?.retryable &&
      (retryBindingValid ||
        (Boolean(controlledFailure?.retryable) &&
          !localFailureEntry &&
          !activePendingRetry)),
  );

  const [lateNoticeScope, setLateNoticeScope] = useState<string | null>(null);
  const showLateNotice = lateNoticeScope === scopeKey;

  const [feedbackState, setFeedbackState] = useState<{
    scope: string;
    message: string;
  } | null>(null);
  const feedbackMessage =
    feedbackState?.scope === scopeKey ? feedbackState.message : null;

  const [editingRowState, setEditingRowState] = useState<{
    scope: string;
    rowId: string;
    note: string;
    dueDate: string;
  } | null>(null);
  const editingRow =
    !isTerminal && editingRowState?.scope === scopeKey ? editingRowState : null;

  const [replacingRowState, setReplacingRowState] = useState<{
    scope: string;
    rowId: string;
  } | null>(null);
  const replacingRowId =
    !isTerminal && replacingRowState?.scope === scopeKey ? replacingRowState.rowId : null;

  const [expandedContextRows, setExpandedContextRows] = useState<Record<string, boolean>>({});
  const [activeSideTab, setActiveSideTab] = useState<"overview" | "review">("overview");

  // Keep opened inline editor / replacement panel cleanly visible above the sticky confirmation footer.
  useEffect(() => {
    const panel = activeInlinePanelRef.current;
    if (!panel || typeof panel.scrollIntoView !== "function") return;
    panel.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [editingRow?.rowId, replacingRowId]);

  const draftPaperIds = useMemo(
    () => new Set((draft?.rows ?? []).map((r) => r.source.paperId)),
    [draft?.rows],
  );

  const selectedImpactCounts = useMemo(() => {
    let create = 0;
    let reuse = 0;
    for (const rowId of selectedIds) {
      const impact = impactMap.get(rowId);
      if (impact?.action === "reuse") reuse++;
      else create++;
    }
    return { create, reuse };
  }, [selectedIds, impactMap]);

  async function runScopedAction(
    action: BusyAction,
    requestId: string,
    executor: (reqId: string) => Promise<ReadingPlanActionOutcome | void>,
    options?: {
      allowRetryOnBusy?: boolean;
      selectedIdsSnapshot?: readonly string[];
      onSuccess?: () => void;
    },
  ) {
    if (isBusy) return;
    const seq = ++opSeqRef.current;
    const startScope = scopeKey;
    const selectedIdsKey = makeSelectedIdsKey(options?.selectedIdsSnapshot ?? selectedIds);
    setBusyState({ scope: startScope, seq, action });
    setLocalFailureState(null);
    setLateNoticeScope(null);
    setRetryClearedScope(null);

    try {
      const result = await executor(requestId);
      if (opSeqRef.current !== seq || scopeKeyRef.current !== startScope) {
        setLateNoticeScope(scopeKeyRef.current);
        return;
      }
      if (result && result.ok === false) {
        const normalized = normalizeFailure(result.error);
        setLocalFailureState({ scope: startScope, error: normalized });
        if (normalized.code === "BUSY" && normalized.retryable && options?.allowRetryOnBusy) {
          setPendingRetry({
            scopeKey: startScope,
            action,
            selectedIdsKey,
            requestId,
          });
          pendingRetryRunRef.current = executor;
        } else {
          setPendingRetry(null);
          pendingRetryRunRef.current = null;
        }
        return;
      }
      setPendingRetry(null);
      pendingRetryRunRef.current = null;
      options?.onSuccess?.();
    } catch (err) {
      if (opSeqRef.current !== seq || scopeKeyRef.current !== startScope) {
        setLateNoticeScope(scopeKeyRef.current);
        return;
      }
      const isSubmitAction = action === "confirm" || action === "discard";
      if (isSubmitAction) {
        // When a submit throws unexpectedly, the commit outcome is unknown;
        // lock confirm/discard and require an explicit status check by requestId.
        setPendingRetry(null);
        pendingRetryRunRef.current = null;
        setLocalFailureState({
          scope: startScope,
          error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false },
          unknownOutcome: true,
          unknownSubmitRequestId: requestId,
        });
        return;
      }
      const normalized = normalizeFailure(err);
      setLocalFailureState({ scope: startScope, error: normalized });
      if (normalized.code === "BUSY" && normalized.retryable && options?.allowRetryOnBusy) {
        setPendingRetry({
          scopeKey: startScope,
          action,
          selectedIdsKey,
          requestId,
        });
        pendingRetryRunRef.current = executor;
      } else {
        setPendingRetry(null);
        pendingRetryRunRef.current = null;
      }
    } finally {
      setBusyState((current) =>
        current && current.seq === seq ? null : current,
      );
    }
  }

  function handleRetryBusy() {
    if (
      !activePendingRetry ||
      !pendingRetryRunRef.current ||
      !isRetryBindingValid(activePendingRetry, scopeKey, selectedIds, activeGate.isExpired) ||
      isBusy
    ) {
      return;
    }
    if (
      (activePendingRetry.action === "confirm" || activePendingRetry.action === "discard") &&
      !allowSubmitAction
    ) {
      return;
    }
    const executor = pendingRetryRunRef.current;
    void runScopedAction(activePendingRetry.action, activePendingRetry.requestId, executor, {
      allowRetryOnBusy: true,
      selectedIdsSnapshot: selectedIds,
    });
  }

  function clearStaleRetryOnSelectionChange(nextIds: readonly string[]) {
    if (
      activePendingRetry &&
      activePendingRetry.action === "confirm" &&
      activePendingRetry.selectedIdsKey !== makeSelectedIdsKey(nextIds)
    ) {
      setPendingRetry(null);
      pendingRetryRunRef.current = null;
      setLocalFailureState(null);
      setRetryClearedScope(scopeKey);
    }
  }

  function applySelectionChange(next: string[]) {
    clearStaleRetryOnSelectionChange(next);
    if (isControlledSelection && onSelectionChange && gateBinding) {
      void Promise.resolve(
        onSelectionChange({
          selectedIds: next,
          gateBinding,
        }),
      );
      return;
    }
    setSelectionState({ scope: scopeKey, ids: next });
  }

  function handleToggleRow(rowId: string) {
    if (
      isBusy ||
      isDelivered ||
      isUnknownSubmitOutcome ||
      hasUnverifiedEligibility ||
      !eligibleRowIds.includes(rowId)
    ) {
      return;
    }
    const next = selectedIds.includes(rowId)
      ? selectedIds.filter((id) => id !== rowId)
      : [...selectedIds, rowId];
    applySelectionChange(next);
  }

  function handleSelectAll() {
    if (isBusy || isDelivered || isUnknownSubmitOutcome || hasUnverifiedEligibility) return;
    applySelectionChange([...eligibleRowIds]);
  }

  function handleClearSelection() {
    if (isBusy || isDelivered || isUnknownSubmitOutcome || hasUnverifiedEligibility) return;
    applySelectionChange([]);
  }

  function handleInspect(row: ReadingPlanRow) {
    const simulatedSuffix =
      capabilities.inspectSource !== "live" ? ` ${t("actionFeedbackSimulatedNote")}` : "";
    const msg =
      row.source.sourceKind === "pdf_quote"
        ? `${t("actionFeedbackInspected", { page: row.source.page })}${simulatedSuffix}`
        : `${t("actionFeedbackInspectedAbstract")}${simulatedSuffix}`;
    setFeedbackState({ scope: scopeKey, message: msg });
    if (onInspectSource) {
      void Promise.resolve(
        onInspectSource({
          paperId: row.source.paperId,
          rowId: row.rowId,
          source: row.source,
        }),
      );
    }
  }

  function handleMove(row: ReadingPlanRow, targetIndex: number) {
    if (
      !draft ||
      !gateBinding ||
      activeGate.isExpired ||
      isDelivered ||
      hasInvalidationUncertainty ||
      capabilities.editDraft === "unavailable" ||
      !onEditDraft
    ) {
      return;
    }
    const reqId = createRequestId();
    void runScopedAction(
      "move",
      reqId,
      async (id) => {
        const command = buildMoveCommand(id, draft, row.rowId, targetIndex);
        return await onEditDraft({ command, gateBinding });
      },
      { allowRetryOnBusy: true },
    );
  }

  function handleOpenEditor(row: ReadingPlanRow) {
    if (isDelivered || capabilities.editDraft === "unavailable") return;
    if (editingRow?.rowId === row.rowId) {
      setEditingRowState(null);
      return;
    }
    setReplacingRowState(null);
    setEditingRowState({
      scope: scopeKey,
      rowId: row.rowId,
      note: row.note,
      dueDate: row.dueDate ?? "",
    });
  }

  function handleSaveEditor(row: ReadingPlanRow) {
    if (
      !draft ||
      !gateBinding ||
      activeGate.isExpired ||
      isDelivered ||
      hasInvalidationUncertainty ||
      capabilities.editDraft === "unavailable" ||
      !onEditDraft ||
      !editingRow
    ) {
      return;
    }
    const dueDateValue = editingRow.dueDate.trim() ? editingRow.dueDate.trim() : null;
    const noteValue = editingRow.note;
    const reqId = createRequestId();
    void runScopedAction(
      "update",
      reqId,
      async (id) => {
        const command = buildUpdateCommand(id, draft, row.rowId, {
          note: noteValue,
          dueDate: dueDateValue,
        });
        return await onEditDraft({ command, gateBinding });
      },
      {
        allowRetryOnBusy: true,
        onSuccess: () => setEditingRowState(null),
      },
    );
  }

  function handleToggleReplace(row: ReadingPlanRow) {
    if (isDelivered || capabilities.replacePaper === "unavailable") return;
    if (replacingRowId === row.rowId) {
      setReplacingRowState(null);
      return;
    }
    setEditingRowState(null);
    setReplacingRowState({ scope: scopeKey, rowId: row.rowId });
  }

  function handleApplyReplace(row: ReadingPlanRow, nextPaperId: string) {
    if (
      !draft ||
      !gateBinding ||
      activeGate.isExpired ||
      isDelivered ||
      capabilities.replacePaper === "unavailable" ||
      !onReplacePaper
    ) {
      return;
    }
    const reqId = createRequestId();
    void runScopedAction(
      "replace",
      reqId,
      async (id) => {
        const command = buildReplaceCommand(id, draft, row.rowId, nextPaperId);
        return await onReplacePaper({
          rowId: row.rowId,
          currentPaperId: row.source.paperId,
          nextPaperId,
          command,
          gateBinding,
          requiresNewPreview: true,
        });
      },
      {
        allowRetryOnBusy: true,
        onSuccess: () => setReplacingRowState(null),
      },
    );
  }

  function handleUndoDraft() {
    if (
      !gateBinding ||
      activeGate.isExpired ||
      isDelivered ||
      !canUndoDraft ||
      capabilities.undoDraft === "unavailable" ||
      !onUndoDraft
    ) {
      return;
    }
    const reqId = createRequestId();
    void runScopedAction(
      "undoDraft",
      reqId,
      async (id) => await onUndoDraft({ requestId: id, gateBinding }),
      { allowRetryOnBusy: true },
    );
  }

  function handleRefresh(reason: "manual" | "expired" | "conflict" | "source_changed") {
    if (isDelivered || capabilities.refreshPreview === "unavailable" || !onRefreshPreview) return;
    const reqId = createRequestId();
    void runScopedAction(
      "refresh",
      reqId,
      async () =>
        await onRefreshPreview({
          reason,
          itemId: snapshot.id,
          planRev: snapshot.planRev,
          draftRev: draft?.draftRev,
          gateId: activeGate.gate?.gateId,
        }),
      { allowRetryOnBusy: true },
    );
  }

  function handleConfirm() {
    if (
      !allowSubmitAction ||
      !gateBinding ||
      activeGate.isExpired ||
      isDelivered ||
      isUnknownSubmitOutcome ||
      hasUnverifiedEligibility ||
      !serverReadiness.permitMatchesSelection ||
      selectedIds.length === 0 ||
      !onSubmitDecision
    ) {
      return;
    }
    const reqId = serverPermit ? serverPermit.submitRequestId : createRequestId();
    const chosen = serverPermit ? [...serverPermit.selectedIds] : [...selectedIds];
    void runScopedAction(
      "confirm",
      reqId,
      async (id) => {
        const decision = buildApplyDecision(id, gateBinding, chosen);
        return await onSubmitDecision({ decision });
      },
      { allowRetryOnBusy: true, selectedIdsSnapshot: chosen },
    );
  }

  function handleDiscard() {
    if (
      !allowSubmitAction ||
      !gateBinding ||
      activeGate.isExpired ||
      isDelivered ||
      isUnknownSubmitOutcome ||
      !onSubmitDecision
    ) {
      return;
    }
    const reqId = createRequestId();
    void runScopedAction(
      "discard",
      reqId,
      async (id) => {
        const decision = buildDiscardDecision(id, gateBinding);
        return await onSubmitDecision({ decision });
      },
      { allowRetryOnBusy: true },
    );
  }

  async function handleCheckSubmissionStatus() {
    if (isBusy || !isUnknownSubmitOutcome || !unknownSubmitRequestId) return;
    const startScope = scopeKey;
    const seq = ++opSeqRef.current;
    setBusyState({ scope: startScope, seq, action: "checkStatus" });
    try {
      if (onCheckSubmissionStatus) {
        const result = await onCheckSubmissionStatus({
          requestId: unknownSubmitRequestId,
          itemId: snapshot.id,
        });
        if (opSeqRef.current !== seq || scopeKeyRef.current !== startScope) {
          return;
        }
        if (result && result.ok === false) {
          // Keep unknownOutcome locked until status is actually confirmed.
          setLocalFailureState({
            scope: startScope,
            error: normalizeFailure(result.error),
            unknownOutcome: true,
            unknownSubmitRequestId,
          });
          return;
        }
        setLocalFailureState(null);
        setFeedbackState({
          scope: startScope,
          message: t("submissionConfirmedNotWritten"),
        });
        return;
      }
      if (onRefreshPreview && capabilities.refreshPreview !== "unavailable") {
        const result = await onRefreshPreview({
          reason: "conflict",
          itemId: snapshot.id,
          planRev: snapshot.planRev,
          draftRev: draft?.draftRev,
          gateId: activeGate.gate?.gateId,
        });
        if (opSeqRef.current !== seq || scopeKeyRef.current !== startScope) {
          return;
        }
        if (result && result.ok === false) {
          setLocalFailureState({
            scope: startScope,
            error: normalizeFailure(result.error),
            unknownOutcome: true,
            unknownSubmitRequestId,
          });
          return;
        }
        setLocalFailureState(null);
        setFeedbackState({
          scope: startScope,
          message: t("submissionConfirmedNotWritten"),
        });
      }
    } catch (err) {
      if (opSeqRef.current !== seq || scopeKeyRef.current !== startScope) {
        return;
      }
      setLocalFailureState({
        scope: startScope,
        error: normalizeFailure(err),
        unknownOutcome: true,
        unknownSubmitRequestId,
      });
    } finally {
      setBusyState((current) => (current && current.seq === seq ? null : current));
    }
  }

  function handleUndoCommit() {
    if (
      !commitResult?.receiptId ||
      capabilities.undoCommit === "unavailable" ||
      !onUndoCommit
    ) {
      return;
    }
    const receiptId = commitResult.receiptId;
    const reqId = createRequestId();
    void runScopedAction(
      "undoCommit",
      reqId,
      async (id) =>
        await onUndoCommit({
          requestId: id,
          receiptId,
          itemId: snapshot.id,
        }),
      { allowRetryOnBusy: true },
    );
  }

  const canMutateDraft =
    Boolean(draft && gateBinding) &&
    !activeGate.isExpired &&
    !isBusy &&
    !selecting &&
    !isUnknownSubmitOutcome &&
    !hasInvalidationUncertainty &&
    !serverReadiness.serverBlocksPreview &&
    snapshot.state === "needs_you";

  const canConfirm =
    canMutateDraft &&
    allowSubmitAction &&
    !hasUnverifiedEligibility &&
    !isUnknownSubmitOutcome &&
    serverReadiness.permitMatchesSelection &&
    selectedIds.length > 0 &&
    Boolean(onSubmitDecision);

  const canDiscard =
    Boolean(draft && gateBinding) &&
    !activeGate.isExpired &&
    !isBusy &&
    !selecting &&
    !isUnknownSubmitOutcome &&
    snapshot.state === "needs_you" &&
    allowSubmitAction &&
    Boolean(onSubmitDecision);

  const validRowCount = Math.max(0, (draft?.rows.length ?? 0) - invalidatedRowIds.size);
  const shortfall = draft
    ? Math.max(0, READING_PLAN_TARGET_COUNT - validRowCount)
    : READING_PLAN_TARGET_COUNT;

  const isLoadingState = snapshot.state === "queued" || snapshot.state === "running";
  const planCurveState: AgentCurveState =
    isBusy || snapshot.state === "running"
      ? "working"
      : snapshot.state === "queued"
        ? "thinking"
        : snapshot.state === "delivered"
          ? "done"
          : snapshot.state === "failed"
            ? "error"
            : "waiting";
  const isEmptySelection = snapshot.selection.count === 0;
  const isEmptyDraft =
    !isLoadingState &&
    !isEmptySelection &&
    snapshot.state !== "cancelled" &&
    snapshot.state !== "failed" &&
    (!draft || draft.rows.length === 0);

  // Merge expiry and/or partial/off-row/impact invalidation into ONE clear recovery banner with ONE primary CTA.
  const hasUnifiedRecovery =
    !isDelivered &&
    !isLoadingState &&
    !isEmptySelection &&
    (activeGate.isExpired ||
      serverPreviewExpired ||
      invalidatedRowIds.size > 0 ||
      offRowApprovedGap ||
      serverPreviewInvalidated);
  const recoveryReason: "expired" | "source_changed" | "conflict" =
    previewState === "impact_changed"
      ? "conflict"
      : activeGate.isExpired || serverPreviewExpired
        ? "expired"
        : "source_changed";
  const showHeaderRecheckButton =
    !isDelivered &&
    !hasUnifiedRecovery &&
    !(activeFailure && isRefreshSuggestedError(activeFailure)) &&
    capabilities.refreshPreview !== "unavailable" &&
    Boolean(onRefreshPreview);

  const frozenAtFormatted = useMemo(() => {
    try {
      return formatter.date(snapshot.selection.asOf, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return snapshot.selection.asOf;
    }
  }, [formatter, snapshot.selection.asOf]);

  const showTopSimulatedNotice =
    isPureSimulated && commitResult?.mode !== "simulated";

  const hasBanners =
    showTopSimulatedNotice ||
    (isMixedUnsafe && !isDelivered) ||
    (isSubmitUnavailable && !isDelivered) ||
    hasUnifiedRecovery ||
    Boolean(cardWindow?.expired && !activeGate.isExpired && !isDelivered) ||
    Boolean(activeFailure) ||
    showRetryClearedNotice ||
    showLateNotice ||
    Boolean(commitResult) ||
    isMissingReceipt;

  return (
    <section
      className={styles.root}
      aria-label={t("regionAria")}
      data-reading-plan-preview="true"
      data-plan-state={snapshot.state}
      data-plan-rev={snapshot.planRev}
      data-draft-rev={draft?.draftRev ?? 0}
      data-gate-expired={activeGate.isExpired ? "true" : "false"}
      data-locale={locale}
    >
      {/* ── Header ── */}
      <header className={styles.header}>
        <div className={styles.headerTitleBlock}>
          <div className={styles.titleRow}>
            <h2 className={styles.title}>{t("title")}</h2>
            <span
              className={`${styles.pill} ${
                snapshot.state === "delivered"
                  ? deliveredMode === "simulated"
                    ? styles.pillWarning
                    : styles.pillSuccess
                  : snapshot.state === "failed"
                    ? styles.pillDanger
                    : snapshot.state === "needs_you"
                      ? styles.pillWarning
                      : styles.pillAccent
              }`}
              data-plan-state-badge="true"
            >
              <AgentCurveLoader state={planCurveState} size={15} />
              {stateLabel(snapshot.state, deliveredMode, t)}
            </span>
          </div>
          <p className={styles.subtitle}>
            {isDelivered
              ? commitResult?.mode === "simulated" || (isMissingReceipt && submitIsSimulated)
                ? t("subtitleDeliveredSimulated", { count: snapshot.selection.count })
                : t("subtitleDeliveredLive", { count: snapshot.selection.count })
              : snapshot.state === "cancelled"
                ? t("subtitleCancelled", { count: snapshot.selection.count })
                : t("subtitle", { count: snapshot.selection.count })}
          </p>
          <div className={styles.metaRow}>
            <span className={`${styles.pill} ${styles.pillNeutral}`}>
              <BookOpen aria-hidden="true" />
              {t("selectionBadge", { count: snapshot.selection.count })}
            </span>
            <span className={styles.metaText}>
              {t("frozenAt", { value: frozenAtFormatted })}
            </span>
          </div>
        </div>

        <div className={styles.headerControls}>
          {!isDelivered && activeGate.gate ? (
            activeGate.isExpired ? (
              <span
                className={`${styles.pill} ${styles.pillDanger}`}
                data-gate-timer="expired"
              >
                <Clock aria-hidden="true" />
                {t("gateExpiredBadge")}
              </span>
            ) : (
              <span
                className={`${styles.pill} ${
                  (activeGate.remainingSeconds ?? 0) <= 60
                    ? styles.pillWarning
                    : styles.pillAccent
                }`}
                data-gate-timer="open"
              >
                <Clock aria-hidden="true" />
                {t("gateCountdown", {
                  value: formatCountdown(activeGate.remainingSeconds ?? 0),
                })}
              </span>
            )
          ) : (
            snapshot.state === "needs_you" && (
              <span className={`${styles.pill} ${styles.pillNeutral}`} data-gate-timer="missing">
                <ShieldAlert aria-hidden="true" />
                {t("gateMissingBadge")}
              </span>
            )
          )}

          {!isDelivered && canUndoDraft && (
            <button
              type="button"
              className={styles.btn}
              disabled={
                !canMutateDraft ||
                capabilities.undoDraft === "unavailable" ||
                !onUndoDraft
              }
              onClick={handleUndoDraft}
              data-action="undo-draft"
            >
              {busyAction === "undoDraft" ? (
                <LoaderCircle className={styles.spin} aria-hidden="true" />
              ) : (
                <Undo2 aria-hidden="true" />
              )}
              <span>{busyAction === "undoDraft" ? t("undoing") : t("undoLastEdit")}</span>
            </button>
          )}

          {!isDelivered && snapshot.state !== "cancelled" && onOpenCardReview && (
            <button
              type="button"
              className={styles.btn}
              disabled={isBusy || isUnknownSubmitOutcome}
              onClick={onOpenCardReview}
              data-action="open-card-review"
            >
              <FileSearch aria-hidden="true" />
              <span>{t("openCardReview")}</span>
            </button>
          )}

          {showHeaderRecheckButton && (
            <button
              type="button"
              className={styles.btn}
              disabled={isBusy}
              onClick={() => handleRefresh("manual")}
              data-action="refresh-preview"
            >
              <RefreshCw
                className={busyAction === "refresh" ? styles.spin : undefined}
                aria-hidden="true"
              />
              <span>{busyAction === "refresh" ? t("rechecking") : t("refreshPreview")}</span>
            </button>
          )}
        </div>
      </header>

      {/* ── Banners ── */}
      {hasBanners && (
        <div className={styles.banners}>
          {showTopSimulatedNotice && (
            <div
              className={styles.simNotice}
              role="note"
              data-simulated-banner="true"
            >
              <FlaskConical aria-hidden="true" />
              <span>{t("simulatedNoticeCompact")}</span>
            </div>
          )}

          {isMixedUnsafe && !isDelivered && (
            <div
              className={`${styles.banner} ${styles.bannerDanger}`}
              role="alert"
              data-mixed-capability-banner="true"
            >
              <div className={styles.bannerBody}>
                <ShieldAlert className={styles.bannerIcon} aria-hidden="true" />
                <div className={styles.bannerText}>
                  <span className={styles.bannerTitle}>{t("mixedCapabilityTitle")}</span>
                  <span className={styles.bannerDesc}>{t("mixedCapabilityBody")}</span>
                </div>
              </div>
            </div>
          )}

          {isSubmitUnavailable && !isDelivered && (
            <div
              className={`${styles.banner} ${styles.bannerWarning}`}
              role="note"
              data-submit-unavailable-banner="true"
            >
              <div className={styles.bannerBody}>
                <ShieldAlert className={styles.bannerIcon} aria-hidden="true" />
                <div className={styles.bannerText}>
                  <span className={styles.bannerTitle}>{t("submitUnavailableTitle")}</span>
                  <span className={styles.bannerDesc}>{t("submitUnavailableBody")}</span>
                </div>
              </div>
            </div>
          )}

          {hasUnifiedRecovery && (
            <div
              className={`${styles.banner} ${
                activeGate.isExpired || serverPreviewExpired
                  ? styles.bannerDanger
                  : styles.bannerWarning
              }`}
              role="alert"
              data-recovery-banner="true"
              data-expired-banner={
                activeGate.isExpired || serverPreviewExpired ? "true" : undefined
              }
              data-invalidation-banner={
                invalidatedRowIds.size > 0 || offRowApprovedGap || serverPreviewInvalidated
                  ? "true"
                  : undefined
              }
            >
              <div className={styles.bannerBody}>
                {activeGate.isExpired || serverPreviewExpired ? (
                  <Clock className={styles.bannerIcon} aria-hidden="true" />
                ) : (
                  <AlertTriangle className={styles.bannerIcon} aria-hidden="true" />
                )}
                <div className={styles.bannerText}>
                  <span className={styles.bannerTitle}>
                    {previewState === "impact_changed"
                      ? t("recoveryImpactChangedTitle")
                      : (activeGate.isExpired || serverPreviewExpired) &&
                          invalidatedRowIds.size > 0
                        ? t("recoveryExpiredAndInvalidatedTitle", {
                            count: invalidatedRowIds.size,
                          })
                        : invalidatedRowIds.size > 0
                          ? t("recoveryInvalidatedOnlyTitle", {
                              count: invalidatedRowIds.size,
                            })
                          : offRowApprovedGap || previewState === "source_changed"
                            ? t("recoveryOffRowSourceChangedTitle")
                            : t("recoveryExpiredOnlyTitle")}
                  </span>
                  <span className={styles.bannerDesc}>
                    {previewState === "impact_changed"
                      ? t("recoveryImpactChangedBody")
                      : (activeGate.isExpired || serverPreviewExpired) &&
                          invalidatedRowIds.size > 0
                        ? t("recoveryExpiredAndInvalidatedBodyNoGuess")
                        : invalidatedRowIds.size > 0
                          ? t("recoveryInvalidatedOnlyBodyNoGuess")
                          : offRowApprovedGap || previewState === "source_changed"
                            ? t("recoveryOffRowSourceChangedBody")
                            : t("recoveryExpiredOnlyBodyNoGuess")}
                  </span>
                </div>
              </div>
              {onRefreshPreview && capabilities.refreshPreview !== "unavailable" && (
                <div className={styles.bannerActions}>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={isBusy || isUnknownSubmitOutcome}
                    onClick={() => handleRefresh(recoveryReason)}
                    data-action="recheck-recovery"
                    data-recheck-reason={recoveryReason}
                  >
                    <RefreshCw
                      className={busyAction === "refresh" ? styles.spin : undefined}
                      aria-hidden="true"
                    />
                    <span>{busyAction === "refresh" ? t("rechecking") : t("recheckNow")}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {cardWindow?.expired && !activeGate.isExpired && !isDelivered && (
            <div
              className={`${styles.banner} ${styles.bannerWarning}`}
              role="status"
              data-card-expired-banner="true"
            >
              <div className={styles.bannerBody}>
                <AlertTriangle className={styles.bannerIcon} aria-hidden="true" />
                <div className={styles.bannerText}>
                  <span className={styles.bannerDesc}>{t("cardExpiredNotice")}</span>
                </div>
              </div>
            </div>
          )}

          {activeFailure && (
            <div
              className={`${styles.banner} ${styles.bannerDanger}`}
              role="alert"
              data-failure-banner={activeFailure.code}
              data-unknown-submit-outcome={isUnknownSubmitOutcome ? "true" : undefined}
            >
              <div className={styles.bannerBody}>
                <AlertCircle className={styles.bannerIcon} aria-hidden="true" />
                <div className={styles.bannerText}>
                  <span className={styles.bannerTitle}>
                    {isUnknownSubmitOutcome
                      ? t("submitOutcomeUnknown")
                      : failureLabel(activeFailure, t)}
                  </span>
                </div>
              </div>
              <div className={styles.bannerActions}>
                {isUnknownSubmitOutcome &&
                  unknownSubmitRequestId &&
                  (onCheckSubmissionStatus ||
                    (onRefreshPreview && capabilities.refreshPreview !== "unavailable")) && (
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      disabled={isBusy}
                      onClick={() => {
                        void handleCheckSubmissionStatus();
                      }}
                      data-action="check-submission-status"
                    >
                      {busyAction === "checkStatus" ? (
                        <LoaderCircle className={styles.spin} aria-hidden="true" />
                      ) : (
                        <RefreshCw aria-hidden="true" />
                      )}
                      <span>
                        {busyAction === "checkStatus"
                          ? t("checkingSubmissionStatus")
                          : t("checkSubmissionStatus")}
                      </span>
                    </button>
                  )}
                {canShowRetryButton && !isUnknownSubmitOutcome && (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={isBusy}
                    onClick={handleRetryBusy}
                    data-action="retry-busy"
                  >
                    <RefreshCw aria-hidden="true" />
                    <span>{t("retryAction")}</span>
                  </button>
                )}
                {!isUnknownSubmitOutcome &&
                  isRefreshSuggestedError(activeFailure) &&
                  !hasUnifiedRecovery &&
                  !isDelivered &&
                  onRefreshPreview &&
                  capabilities.refreshPreview !== "unavailable" && (
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      disabled={isBusy}
                      onClick={() =>
                        handleRefresh(
                          activeFailure.code === "SOURCE_CHANGED" ? "source_changed" : "conflict",
                        )
                      }
                      data-action="refresh-on-error"
                    >
                      <RefreshCw aria-hidden="true" />
                      <span>{t("recheckNow")}</span>
                    </button>
                  )}
              </div>
            </div>
          )}

          {showRetryClearedNotice && (
            <div
              className={`${styles.banner} ${styles.bannerInfo}`}
              role="status"
              data-retry-cleared-notice="true"
            >
              <div className={styles.bannerBody}>
                <Info className={styles.bannerIcon} aria-hidden="true" />
                <div className={styles.bannerText}>
                  <span className={styles.bannerDesc}>{t("retryClearedBySelection")}</span>
                </div>
              </div>
            </div>
          )}

          {showLateNotice && (
            <div
              className={`${styles.banner} ${styles.bannerInfo}`}
              role="status"
              data-late-response-notice="true"
            >
              <div className={styles.bannerBody}>
                <Info className={styles.bannerIcon} aria-hidden="true" />
                <div className={styles.bannerText}>
                  <span className={styles.bannerDesc}>{t("lateResponseIgnored")}</span>
                </div>
              </div>
            </div>
          )}

          {commitResult && (
            <div
              className={`${styles.banner} ${
                commitResult.mode === "live" ? styles.bannerSuccess : styles.bannerWarning
              }`}
              role="status"
              data-commit-result={commitResult.mode}
              data-simulated-banner={commitResult.mode === "simulated" ? "true" : undefined}
            >
              <div className={styles.bannerBody}>
                <CheckCircle2 className={styles.bannerIcon} aria-hidden="true" />
                <div className={styles.bannerText}>
                  <span className={styles.bannerTitle}>
                    {commitResult.mode === "live"
                      ? t("commitLiveTitle")
                      : t("commitSimulatedTitle")}
                  </span>
                  <span className={styles.bannerDesc}>
                    {commitResult.undone
                      ? t("commitUndoneSummary", {
                          undone: commitResult.undoneCount ?? 0,
                          preserved: commitResult.preservedCount ?? 0,
                        })
                      : commitResult.mode === "simulated"
                        ? t("commitSummarySimulated", {
                            created: commitResult.created,
                            reused: commitResult.reused,
                          })
                        : t("commitSummary", {
                            created: commitResult.created,
                            reused: commitResult.reused,
                          })}
                  </span>
                  {commitResult.undone && commitRows && commitRows.length > 0 && (
                    <div className={styles.rowMetaBadges} data-undo-outcome-summary="true">
                      {(
                        [
                          ["removed", t("undoOutcomeRemoved"), styles.pillAccent],
                          ["reused", t("undoOutcomeReused"), styles.pillNeutral],
                          ["changed", t("undoOutcomeChanged"), styles.pillWarning],
                          ["done", t("undoOutcomeDone"), styles.pillSuccess],
                          ["missing", t("undoOutcomeMissing"), styles.pillNeutral],
                        ] as const
                      ).map(([outcomeKey, label, tone]) => {
                        const count = commitRows.filter((r) => r.outcome === outcomeKey).length;
                        if (count === 0) return null;
                        return (
                          <span
                            key={outcomeKey}
                            className={`${styles.pill} ${tone}`}
                            data-undo-count={outcomeKey}
                          >
                            {label} · {count}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
              {commitResult.canUndo && !commitResult.undone && commitResult.receiptId && (
                <div className={styles.bannerActions}>
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={isBusy || capabilities.undoCommit === "unavailable" || !onUndoCommit}
                    onClick={handleUndoCommit}
                    data-action="undo-commit"
                  >
                    <Undo2 aria-hidden="true" />
                    <span>{t("undoCommitButton")}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {isMissingReceipt && (
            <div
              className={`${styles.banner} ${styles.bannerInfo}`}
              role="status"
              data-missing-receipt-banner="true"
            >
              <div className={styles.bannerBody}>
                <Info className={styles.bannerIcon} aria-hidden="true" />
                <div className={styles.bannerText}>
                  <span className={styles.bannerTitle}>{t("missingReceiptBannerTitle")}</span>
                  <span className={styles.bannerDesc}>{t("missingReceiptBannerBody")}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Main Content ── */}
      {isLoadingState ? (
        <div className={styles.workspace}>
          <div className={styles.emptyState} data-empty-state="loading">
            <AgentCurveLoader
              state={snapshot.state === "running" ? "working" : "thinking"}
              size={28}
              tone="accent"
            />
            <h3 className={styles.emptyTitle}>{t("loadingPlanTitle")}</h3>
            <p className={styles.emptyBody}>{t("loadingPlanBody")}</p>
          </div>
        </div>
      ) : isEmptySelection ? (
        <div className={styles.workspace}>
          <div className={styles.emptyState} data-empty-state="no-selection">
            <BookOpen className={styles.emptyIcon} aria-hidden="true" />
            <h3 className={styles.emptyTitle}>{t("emptySelectionTitle")}</h3>
            <p className={styles.emptyBody}>{t("emptySelectionBody")}</p>
          </div>
        </div>
      ) : snapshot.state === "cancelled" ? (
        <div className={styles.workspace}>
          <div className={styles.emptyState} data-empty-state="cancelled">
            <XCircle className={styles.emptyIcon} aria-hidden="true" />
            <h3 className={styles.emptyTitle}>{t("cancelledTitle")}</h3>
            <p className={styles.emptyBody}>{t("cancelledBody")}</p>
          </div>
        </div>
      ) : snapshot.state === "failed" ? (
        <div className={styles.workspace}>
          <div className={styles.emptyState} data-empty-state="failed">
            <AlertCircle className={styles.emptyIcon} aria-hidden="true" />
            <h3 className={styles.emptyTitle}>{t("failedTitle")}</h3>
            <p className={styles.emptyBody}>{t("failedBody")}</p>
            {onRefreshPreview && (
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={isBusy}
                onClick={() => handleRefresh("manual")}
                data-action="retry-failed-state"
              >
                <RefreshCw aria-hidden="true" />
                <span>{t("recheckNow")}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className={styles.workspace}>
          {/* Left Column: Priority Reading Suggestions */}
          <div className={styles.column}>
            <div className={styles.sectionBar}>
              <div className={styles.sectionHeading}>
                <h3 className={styles.sectionTitle}>{t("prioritySectionTitle")}</h3>
                <span className={styles.sectionSub} data-section-sub="true">
                  {isDelivered
                    ? t("sectionProgressDelivered")
                    : hasInvalidationUncertainty
                      ? t("sectionSubNeedsRecheckInvalidated")
                      : activeGate.isExpired
                        ? t("sectionSubNeedsRecheckExpired")
                        : t("prioritySummary", {
                            count: validRowCount,
                            target: READING_PLAN_TARGET_COUNT,
                          })}
                </span>
              </div>

              {draft && draft.rows.length > 0 && (
                isDelivered ? (
                  <span className={styles.selectedCounter} data-delivered-summary="true">
                    {!commitResult
                      ? t("deliveredSummaryMissingReceipt")
                      : commitResult.mode === "simulated"
                        ? t("deliveredSummarySimulated", {
                            committed: commitResult.committedRowIds.length,
                            created: commitResult.created,
                            reused: commitResult.reused,
                          })
                        : t("deliveredSummaryLive", {
                            committed: commitResult.committedRowIds.length,
                            created: commitResult.created,
                            reused: commitResult.reused,
                          })}
                  </span>
                ) : hasUnverifiedEligibility ? (
                  <span className={styles.selectedCounter} data-selected-counter="locked">
                    {t("selectionLockedForRecheck")}
                  </span>
                ) : (
                  <div className={styles.bulkControls}>
                    <span
                      className={styles.selectedCounter}
                      aria-live="polite"
                      data-selected-counter="true"
                    >
                      {t("selectedCount", {
                        selected: selectedIds.length,
                        total: eligibleRowIds.length,
                      })}
                    </span>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnSubtle} ${styles.btnCompact}`}
                      disabled={
                        isBusy ||
                        isUnknownSubmitOutcome ||
                        eligibleRowIds.length === 0 ||
                        selectedIds.length === eligibleRowIds.length
                      }
                      onClick={handleSelectAll}
                      data-action="select-all"
                    >
                      {t("selectAll")}
                    </button>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnSubtle} ${styles.btnCompact}`}
                      disabled={isBusy || isUnknownSubmitOutcome || selectedIds.length === 0}
                      onClick={handleClearSelection}
                      data-action="clear-selection"
                    >
                      {t("clearSelection")}
                    </button>
                  </div>
                )
              )}
            </div>

            {isEmptyDraft ? (
              <div className={styles.emptyState} data-empty-state="empty-draft">
                <FileSearch className={styles.emptyIcon} aria-hidden="true" />
                <h3 className={styles.emptyTitle}>{t("emptyDraftTitle")}</h3>
                <p className={styles.emptyBody}>
                  {t("emptyDraftBody", { count: snapshot.selection.count })}
                </p>
                {onRefreshPreview && (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={isBusy}
                    onClick={() => handleRefresh("manual")}
                    data-action="recheck-empty-draft"
                  >
                    <RefreshCw aria-hidden="true" />
                    <span>{t("recheckNow")}</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                {shortfall > 0 && !hasUnifiedRecovery && !isDelivered && (
                  <div
                    className={`${styles.banner} ${styles.bannerInfo}`}
                    role="status"
                    data-shortfall-banner="true"
                  >
                    <div className={styles.bannerBody}>
                      <Info className={styles.bannerIcon} aria-hidden="true" />
                      <div className={styles.bannerText}>
                        <span className={styles.bannerDesc}>
                          {t("shortfallBanner", { count: shortfall })}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                <MagneticSortableList
                  as="ol"
                  items={draft?.rows ?? []}
                  getKey={(row) => row.rowId}
                  className={styles.rowsList}
                  listDataAttrs={{ "data-priority-rows": "true" }}
                  disabled={
                    !canMutateDraft ||
                    capabilities.editDraft === "unavailable" ||
                    !onEditDraft
                  }
                  isItemDraggable={(row) =>
                    !isDelivered &&
                    !invalidatedRowIds.has(row.rowId) &&
                    editingRow?.rowId !== row.rowId &&
                    replacingRowId !== row.rowId
                  }
                  dragHandleLabel={(row) =>
                    t("dragReorderAria", {
                      title: paperMap.get(row.source.paperId)?.title ?? row.source.paperId,
                    })
                  }
                  onReorder={({ item, toIndex }) => handleMove(item, toIndex)}
                  renderItem={({ item: row, index, handle }) => {
                    const paper = paperMap.get(row.source.paperId);
                    const title = paper?.title ?? row.source.paperId;
                    const detail = rowDetails?.[row.rowId];
                    const gap = gapMap.get(row.source.paperId);
                    const isInvalidated = !isDelivered && invalidatedRowIds.has(row.rowId);
                    const isGroupAffected = !isDelivered && groupAffectedRowIds.has(row.rowId);
                    const isChecked = !isDelivered && selectedIds.includes(row.rowId);
                    const deliveredOutcome = isDelivered
                      ? deliveredStatuses.byRowId.get(row.rowId)
                      : undefined;
                    const isCommitted =
                      deliveredOutcome === "included_new" ||
                      deliveredOutcome === "included_reused" ||
                      deliveredOutcome === "included_neutral" ||
                      deliveredOutcome === "undo_removed" ||
                      deliveredOutcome === "undo_reused" ||
                      deliveredOutcome === "undo_changed" ||
                      deliveredOutcome === "undo_done" ||
                      deliveredOutcome === "undo_missing";
                    const isSkippedOnDeliver = deliveredOutcome === "not_included";
                    const impact = impactMap.get(row.rowId);
                    const rowGroup = draft?.groups.find((g) =>
                      g.paperIds.includes(row.source.paperId),
                    );
                    const isEditing = editingRow?.rowId === row.rowId;
                    const isReplacing = replacingRowId === row.rowId;
                    const contextOpen = Boolean(expandedContextRows[row.rowId]);
                    const hasContext = Boolean(detail?.context?.before || detail?.context?.after);
                    const replacementPool = isReplacing
                      ? getReplacementPool(papers, draft, gaps, row.rowId)
                      : null;

                    const reasons: ReadingPlanReasonTag[] = detail?.reasons
                      ? [...detail.reasons]
                      : [
                          row.source.sourceKind === "pdf_quote"
                            ? "pdf_verified"
                            : "abstract_fallback",
                        ];
                    const reasonText = [
                      ...reasons.map((tag) => reasonLabel(tag, t)),
                      ...(detail?.reasonSummary ? [detail.reasonSummary] : []),
                    ].join(" · ");

                    const venueLabel =
                      paper?.venue && !title.includes(paper.venue)
                        ? `${paper.venue}${paper.year ? ` ${paper.year}` : ""}`
                        : null;

                    let statusBadgeLabel: string | null = null;
                    let statusBadgeTone = styles.pillNeutral;
                    let statusBadgeAttr: string | undefined;

                    if (isDelivered && deliveredOutcome) {
                      const meta = deliveredBadgeMeta(deliveredOutcome, commitResult?.mode, t);
                      statusBadgeLabel = meta.label;
                      statusBadgeTone = meta.tone;
                      statusBadgeAttr = meta.attr;
                    } else if (!isDelivered && impact) {
                      statusBadgeLabel =
                        impact.action === "reuse" ? t("impactReuse") : t("impactCreate");
                      statusBadgeTone =
                        impact.action === "reuse" ? styles.pillNeutral : styles.pillSuccess;
                      statusBadgeAttr = impact.action;
                    }

                    return (
                        <article
                          className={`${styles.rowCard} ${
                            isInvalidated
                              ? styles.rowCardInvalidated
                              : isSkippedOnDeliver
                                ? styles.rowCardMuted
                                : isChecked
                                  ? styles.rowCardChecked
                                  : ""
                          }`}
                          data-plan-row={row.rowId}
                          data-paper-id={row.source.paperId}
                          data-invalidated={isInvalidated ? "true" : "false"}
                          data-group-affected={isGroupAffected ? "true" : "false"}
                          data-committed={isCommitted ? "true" : "false"}
                        >
                          <div className={styles.rowHead}>
                            {!isDelivered && (
                              <>
                                {handle}
                                <label className={styles.checkboxLabel}>
                                  <input
                                    type="checkbox"
                                    className={styles.checkbox}
                                    checked={isChecked}
                                    disabled={
                                      isBusy ||
                                      isUnknownSubmitOutcome ||
                                      isInvalidated ||
                                      hasUnverifiedEligibility ||
                                      !eligibleRowIds.includes(row.rowId)
                                    }
                                    aria-label={t("rowCheckboxAria", { index: index + 1, title })}
                                    onChange={() => handleToggleRow(row.rowId)}
                                    data-row-checkbox={row.rowId}
                                  />
                                </label>
                              </>
                            )}
                            <div className={styles.rowTitleArea}>
                              <h4 className={styles.rowTitle}>{title}</h4>
                              <div className={styles.rowMetaBadges}>
                                {isGroupAffected ? (
                                  <span
                                    className={`${styles.pill} ${styles.pillWarning}`}
                                    data-group-affected-badge="true"
                                  >
                                    {t("groupAffectedBadge")}
                                  </span>
                                ) : (
                                  statusBadgeLabel && (
                                    <span
                                      className={`${styles.pill} ${statusBadgeTone}`}
                                      data-impact-badge={statusBadgeAttr}
                                    >
                                      {statusBadgeLabel}
                                    </span>
                                  )
                                )}
                                {paper && (
                                  <span className={`${styles.pill} ${styles.pillNeutral}`}>
                                    {readStatusLabel(paper.readStatus, t)}
                                  </span>
                                )}
                                {venueLabel && (
                                  <span className={styles.metaText}>{venueLabel}</span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className={styles.goalRow}>
                            <span
                              className={`${styles.pill} ${
                                rowGroup?.relation === "confirmed" ||
                                rowGroup?.relation === "independent"
                                  ? styles.pillAccent
                                  : styles.pillIndigo
                              }`}
                            >
                              {relationLabel(rowGroup?.relation, t)}
                            </span>
                            <span className={styles.goalText}>{row.goal}</span>
                          </div>

                          {reasonText && (
                            <div className={styles.reasonsLine}>
                              <span>{t("reasonsPrefix")}</span>
                              <span>{reasonText}</span>
                            </div>
                          )}

                          {/* Source Evidence Box */}
                          <div
                            className={`${styles.evidenceBox} ${
                              isInvalidated
                                ? styles.evidenceBoxInvalidated
                                : row.source.sourceKind === "abstract"
                                  ? styles.evidenceBoxAbstract
                                  : ""
                            }`}
                            data-source-kind={row.source.sourceKind}
                          >
                            <div className={styles.evidenceHeader}>
                              <div className={styles.evidenceBadges}>
                                {isInvalidated ? (
                                  <span className={`${styles.pill} ${styles.pillDanger}`}>
                                    <AlertTriangle aria-hidden="true" />
                                    {t("sourceInvalidatedBadge")}
                                  </span>
                                ) : row.source.sourceKind === "pdf_quote" ? (
                                  <span className={`${styles.pill} ${styles.pillAccent}`}>
                                    <FileText aria-hidden="true" />
                                    {t("sourcePdfBadge", { page: row.source.page })}
                                  </span>
                                ) : (
                                  <>
                                    <span className={`${styles.pill} ${styles.pillWarning}`}>
                                      <FileText aria-hidden="true" />
                                      {t("sourceAbstractBadge")}
                                    </span>
                                    <span className={styles.evidenceHint}>
                                      {t("sourceAbstractNoPageHint")}
                                    </span>
                                  </>
                                )}
                                {isInvalidated && (detail?.invalidationReason || gap?.reason) && (
                                  <span className={styles.evidenceHint}>
                                    {gapReasonLabel(
                                      detail?.invalidationReason ?? gap!.reason,
                                      t,
                                    )}
                                  </span>
                                )}
                              </div>

                              <div className={styles.evidenceActions}>
                                {hasContext && !isInvalidated && (
                                  <button
                                    type="button"
                                    className={`${styles.btn} ${styles.btnSubtle} ${styles.btnCompact}`}
                                    onClick={() =>
                                      setExpandedContextRows((prev) => ({
                                        ...prev,
                                        [row.rowId]: !prev[row.rowId],
                                      }))
                                    }
                                    data-action="toggle-context"
                                  >
                                    {contextOpen ? (
                                      <ChevronUp aria-hidden="true" />
                                    ) : (
                                      <ChevronDown aria-hidden="true" />
                                    )}
                                    <span>
                                      {contextOpen ? t("hideContext") : t("showContext")}
                                    </span>
                                  </button>
                                )}
                                {!isInvalidated && (
                                  <button
                                    type="button"
                                    className={`${styles.btn} ${styles.btnAccentGhost} ${styles.btnCompact}`}
                                    onClick={() => handleInspect(row)}
                                    data-action="inspect-source"
                                  >
                                    <BookOpen aria-hidden="true" />
                                    <span>
                                      {row.source.sourceKind === "pdf_quote"
                                        ? t("viewOriginalPage", { page: row.source.page })
                                        : t("viewPaperAbstract")}
                                    </span>
                                  </button>
                                )}
                              </div>
                            </div>

                            <blockquote className={styles.quote}>{row.source.quote}</blockquote>

                            {contextOpen && hasContext && !isInvalidated && (
                              <div className={styles.quoteContext} data-quote-context="true">
                                {detail?.context?.before}
                                <span className={styles.quoteHighlight}>{row.source.quote}</span>
                                {detail?.context?.after}
                              </div>
                            )}
                          </div>

                          {/* Row Footer: Schedule, Note, Reorder & Edit Actions */}
                          <div className={styles.rowFooter}>
                            <div className={styles.rowScheduleInfo}>
                              <span
                                className={styles.scheduleChip}
                                data-row-due-date={row.dueDate ?? ""}
                              >
                                <Calendar aria-hidden="true" />
                                {row.dueDate ?? t("dueDateEmpty")}
                              </span>
                              <span
                                className={styles.notePreview}
                                data-row-note-preview={row.rowId}
                              >
                                {row.note.trim() ? row.note : t("noteEmpty")}
                              </span>
                            </div>

                            {!isDelivered && (
                              <div className={styles.rowActions}>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnCompact}`}
                                  disabled={
                                    !canMutateDraft ||
                                    capabilities.editDraft === "unavailable" ||
                                    !onEditDraft ||
                                    index === 0 ||
                                    isInvalidated
                                  }
                                  aria-label={t("moveUpAria", { title })}
                                  onClick={() => handleMove(row, index - 1)}
                                  data-action="move-up"
                                >
                                  <ArrowUp aria-hidden="true" />
                                  <span>{t("moveUp")}</span>
                                </button>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnCompact}`}
                                  disabled={
                                    !canMutateDraft ||
                                    capabilities.editDraft === "unavailable" ||
                                    !onEditDraft ||
                                    index === (draft?.rows.length ?? 1) - 1 ||
                                    isInvalidated
                                  }
                                  aria-label={t("moveDownAria", { title })}
                                  onClick={() => handleMove(row, index + 1)}
                                  data-action="move-down"
                                >
                                  <ArrowDown aria-hidden="true" />
                                  <span>{t("moveDown")}</span>
                                </button>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnCompact}`}
                                  disabled={
                                    !canMutateDraft ||
                                    capabilities.editDraft === "unavailable" ||
                                    !onEditDraft ||
                                    isInvalidated
                                  }
                                  aria-expanded={isEditing}
                                  onClick={() => handleOpenEditor(row)}
                                  data-action="edit-row"
                                >
                                  <PencilLine aria-hidden="true" />
                                  <span>{isEditing ? t("closeEditor") : t("editDetails")}</span>
                                </button>
                                {onReplacePaper && (
                                  <button
                                    type="button"
                                    className={`${styles.btn} ${styles.btnCompact}`}
                                    disabled={
                                      !canMutateDraft ||
                                      capabilities.replacePaper === "unavailable" ||
                                      Boolean(cardWindow?.expired)
                                    }
                                    aria-expanded={isReplacing}
                                    onClick={() => handleToggleReplace(row)}
                                    data-action="replace-row"
                                  >
                                    <Repeat2 aria-hidden="true" />
                                    <span>
                                      {isReplacing ? t("closeReplace") : t("replacePaper")}
                                    </span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Inline Note & Due Date Editor */}
                          {isEditing && editingRow && (
                            <div
                              ref={activeInlinePanelRef}
                              className={styles.inlinePanel}
                              data-row-editor={row.rowId}
                            >
                              <div className={styles.fieldGrid}>
                                <label className={styles.field}>
                                  <span className={styles.fieldLabel}>{t("dueDateLabel")}</span>
                                  <input
                                    type="date"
                                    className={styles.input}
                                    value={editingRow.dueDate}
                                    disabled={isBusy}
                                    onChange={(e) =>
                                      setEditingRowState({
                                        ...editingRow,
                                        dueDate: e.target.value,
                                      })
                                    }
                                    data-editor-due-date={row.rowId}
                                  />
                                </label>
                                <label className={styles.field}>
                                  <span className={styles.fieldLabel}>{t("noteLabel")}</span>
                                  <textarea
                                    className={styles.textarea}
                                    maxLength={4000}
                                    placeholder={t("notePlaceholder")}
                                    value={editingRow.note}
                                    disabled={isBusy}
                                    onChange={(e) =>
                                      setEditingRowState({
                                        ...editingRow,
                                        note: e.target.value,
                                      })
                                    }
                                    data-editor-note={row.rowId}
                                  />
                                </label>
                              </div>
                              <div className={styles.inlinePanelFooter}>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnCompact}`}
                                  disabled={isBusy}
                                  onClick={() => setEditingRowState(null)}
                                  data-action="cancel-edit"
                                >
                                  {t("cancelEdit")}
                                </button>
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnPrimary} ${styles.btnCompact}`}
                                  disabled={isBusy || activeGate.isExpired}
                                  onClick={() => handleSaveEditor(row)}
                                  data-action="save-edit"
                                >
                                  {busyAction === "update" ? (
                                    <LoaderCircle className={styles.spin} aria-hidden="true" />
                                  ) : null}
                                  <span>
                                    {busyAction === "update" ? t("savingEdit") : t("saveEdit")}
                                  </span>
                                </button>
                              </div>
                            </div>
                          )}

                          {/* Inline Verified Replacement Picker */}
                          {isReplacing && replacementPool && (
                            <div
                              ref={activeInlinePanelRef}
                              className={styles.inlinePanel}
                              data-replace-panel={row.rowId}
                            >
                              <strong className={styles.fieldLabel}>{t("replacePanelTitle")}</strong>
                              <div className={styles.replaceWarning}>
                                <AlertTriangle aria-hidden="true" />
                                <span>{t("replacePanelWarning")}</span>
                              </div>
                              {replacementPool.candidates.length === 0 ? (
                                <p className={styles.mutedNote}>{t("replaceEmpty")}</p>
                              ) : (
                                <div className={styles.candidateList}>
                                  {replacementPool.candidates.map(
                                    ({ paper: cand, group: candGroup }) => (
                                      <div
                                        key={cand.id}
                                        className={styles.candidateItem}
                                        data-replace-candidate={cand.id}
                                      >
                                        <div className={styles.candidateInfo}>
                                          <span className={styles.candidateTitle}>
                                            {cand.title}
                                          </span>
                                          <div className={styles.candidateMeta}>
                                            <span>{candGroup.question}</span>
                                            <span>·</span>
                                            <span>
                                              {cand.verifiedSource?.sourceKind === "pdf_quote"
                                                ? t("replaceCandidateVerified", {
                                                    page: cand.verifiedSource.page,
                                                  })
                                                : t("replaceCandidateAbstract")}
                                            </span>
                                          </div>
                                        </div>
                                        <button
                                          type="button"
                                          className={`${styles.btn} ${styles.btnPrimary} ${styles.btnCompact}`}
                                          disabled={isBusy || activeGate.isExpired}
                                          onClick={() => handleApplyReplace(row, cand.id)}
                                          data-action={`apply-replace-${cand.id}`}
                                        >
                                          {t("replaceApply")}
                                        </button>
                                      </div>
                                    ),
                                  )}
                                </div>
                              )}
                              {replacementPool.excludedUnverifiedCount > 0 && (
                                <p className={styles.mutedNote} data-replace-excluded="true">
                                  {t("replaceExcludedCount", {
                                    count: replacementPool.excludedUnverifiedCount,
                                  })}
                                </p>
                              )}
                            </div>
                          )}
                        </article>
                    );
                  }}
                />
              </>
            )}
          </div>

          {/* Right Column: 30-Paper Mutually Exclusive Grouping & Needs-Review Panel */}
          <aside className={styles.sidePanel} aria-label={t("groupsSectionTitle")}>
            <div className={styles.sectionHeading}>
              <h3 className={styles.sectionTitle}>{t("groupsSectionTitle")}</h3>
            </div>

            <SegmentedCapsule
              role="tablist"
              fullWidth
              ariaLabel={t("groupsSectionTitle")}
              value={activeSideTab}
              onChange={setActiveSideTab}
              items={[
                {
                  id: "overview",
                  label: t("tabOverview", { count: partition.overviewCount }),
                  dataAttrs: {
                    "data-side-tab": "overview",
                    "data-tab-count": partition.overviewCount,
                  },
                },
                {
                  id: "review",
                  label: t("tabNeedsReview", { count: partition.needsReviewCount }),
                  dataAttrs: {
                    "data-side-tab": "review",
                    "data-tab-count": partition.needsReviewCount,
                  },
                },
              ]}
            />

            <div className={styles.sideScroll} data-side-scroll="true">
              {activeSideTab === "overview" ? (
                <>
                  {/* Bucket 1: Same Research Question */}
                  <div className={styles.bucket} data-bucket="same-question">
                    <div className={styles.bucketHeader}>
                      <h4 className={styles.bucketTitle}>{t("bucketSameQuestion")}</h4>
                      <p className={styles.bucketDesc}>{t("bucketSameQuestionDesc")}</p>
                    </div>
                    {partition.sameQuestion.length === 0 ? (
                      <p className={styles.mutedNote}>{t("noSameQuestionGroups")}</p>
                    ) : (
                      partition.sameQuestion.map((group) => (
                        <div key={group.id} className={styles.groupCard} data-group-id={group.id}>
                          <div className={styles.groupCardHead}>
                            <span className={styles.groupName}>{group.question}</span>
                            <span className={`${styles.pill} ${styles.pillNeutral}`}>
                              {t("groupPaperCount", { count: group.paperIds.length })}
                            </span>
                          </div>
                          <ul className={styles.paperMiniList}>
                            {group.paperIds.map((pid) => {
                              const meta = paperMap.get(pid);
                              const deliveredOutcome = isDelivered
                                ? deliveredStatuses.byPaperId.get(pid)
                                : undefined;
                              const deliveredBadge = deliveredOutcome
                                ? deliveredBadgeMeta(deliveredOutcome, commitResult?.mode, t)
                                : null;
                              return (
                                <li
                                  key={pid}
                                  className={styles.paperMiniItem}
                                  data-overview-paper={pid}
                                  data-overview-status={
                                    deliveredOutcome ?? (draftPaperIds.has(pid) ? "in-draft" : undefined)
                                  }
                                >
                                  <div className={styles.paperMiniTop}>
                                    <span className={styles.paperMiniTitle}>
                                      {meta?.title ?? pid}
                                    </span>
                                    {deliveredBadge ? (
                                      <span
                                        className={`${styles.pill} ${deliveredBadge.tone}`}
                                        data-overview-badge={deliveredBadge.attr}
                                      >
                                        {deliveredBadge.label}
                                      </span>
                                    ) : (
                                      !isDelivered &&
                                      draftPaperIds.has(pid) && (
                                        <span
                                          className={`${styles.pill} ${styles.pillSuccess}`}
                                          data-overview-badge="in-draft"
                                        >
                                          {t("inDraftTag")}
                                        </span>
                                      )
                                    )}
                                  </div>
                                  {meta && (
                                    <div className={styles.paperMiniMeta}>
                                      <span>{readStatusLabel(meta.readStatus, t)}</span>
                                      {meta.doi && <span>· {meta.doi}</span>}
                                    </div>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Bucket 2: Related Topic (NOT same research question) */}
                  <div className={styles.bucket} data-bucket="related-topic">
                    <div className={`${styles.bucketHeader} ${styles.bucketHeaderRelated}`}>
                      <h4 className={styles.bucketTitle}>{t("bucketRelatedTopic")}</h4>
                      <p className={styles.bucketDesc}>{t("bucketRelatedTopicDesc")}</p>
                    </div>
                    {partition.relatedTopic.length === 0 ? (
                      <p className={styles.mutedNote}>{t("noRelatedTopicGroups")}</p>
                    ) : (
                      partition.relatedTopic.map((group) => (
                        <div
                          key={group.id}
                          className={`${styles.groupCard} ${styles.groupCardRelated}`}
                          data-group-id={group.id}
                          data-relation="related-topic"
                        >
                          <div className={styles.groupCardHead}>
                            <span className={styles.groupName}>{group.question}</span>
                            <span className={`${styles.pill} ${styles.pillIndigo}`}>
                              {relationLabel(group.relation, t)}
                            </span>
                            <span className={`${styles.pill} ${styles.pillNeutral}`}>
                              {t("groupPaperCount", { count: group.paperIds.length })}
                            </span>
                          </div>
                          <ul className={styles.paperMiniList}>
                            {group.paperIds.map((pid) => {
                              const meta = paperMap.get(pid);
                              return (
                                <li
                                  key={pid}
                                  className={styles.paperMiniItem}
                                  data-overview-paper={pid}
                                >
                                  <div className={styles.paperMiniTop}>
                                    <span className={styles.paperMiniTitle}>
                                      {meta?.title ?? pid}
                                    </span>
                                    <span className={`${styles.pill} ${styles.pillNeutral}`}>
                                      {t("notIncludedByDefault")}
                                    </span>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ))
                    )}
                  </div>
                </>
              ) : (
                /* Bucket 3: Needs Review — NEVER verified evidence, NEVER checked by default */
                <div className={styles.bucket} data-bucket="needs-review">
                  <div className={`${styles.bucketHeader} ${styles.bucketHeaderReview}`}>
                    <h4 className={styles.bucketTitle}>{t("bucketNeedsReview")}</h4>
                    <p className={styles.bucketDesc}>{t("bucketNeedsReviewDesc")}</p>
                  </div>

                  {partition.needsReviewEntries.length === 0 ? (
                    <p className={styles.mutedNote}>{t("noNeedsReviewItems")}</p>
                  ) : (
                    <div className={`${styles.groupCard} ${styles.groupCardReview}`}>
                      <ul className={styles.paperMiniList} data-needs-review-list="true">
                        {partition.needsReviewEntries.map(
                          ({ paperId, paper, reason, wasInvalidatedFromGroup }) => (
                            <li
                              key={paperId}
                              className={styles.paperMiniItem}
                              data-needs-review-paper={paperId}
                            >
                              <div className={styles.paperMiniTop}>
                                <span className={styles.paperMiniTitle}>
                                  {paper?.title ?? paperId}
                                </span>
                                <span
                                  className={`${styles.pill} ${
                                    wasInvalidatedFromGroup
                                      ? styles.pillDanger
                                      : styles.pillWarning
                                  }`}
                                >
                                  {wasInvalidatedFromGroup
                                    ? t("demotedToReviewTag")
                                    : t("notVerifiedTag")}
                                </span>
                              </div>
                              <div className={styles.paperMiniMeta}>
                                <span>{gapReasonLabel(reason, t)}</span>
                                <span>·</span>
                                <span>{t("notIncludedByDefault")}</span>
                              </div>
                            </li>
                          ),
                        )}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {feedbackMessage && (
        <div className={styles.feedbackStrip} role="status" data-action-feedback="true">
          <span>{feedbackMessage}</span>
        </div>
      )}

      {/* ── Explicit Confirmation Footer ── */}
      {draft && draft.rows.length > 0 && snapshot.state === "needs_you" && (
        <footer className={styles.footer} data-confirmation-footer="true">
          <div className={styles.footerSummary}>
            <span className={styles.footerImpact}>
              {!allowSubmitAction
                ? t("footerDisabledByCapability")
                : isUnknownSubmitOutcome
                  ? t("submitOutcomeUnknown")
                  : hasUnverifiedEligibility
                    ? t("footerNeedsRecheck")
                    : selecting
                      ? t("permitSyncing")
                      : selectedIds.length > 0 && !serverReadiness.permitMatchesSelection
                        ? t("permitRequiredHint")
                        : selectedIds.length > 0
                          ? t("confirmImpactSummary", {
                              create: selectedImpactCounts.create,
                              reuse: selectedImpactCounts.reuse,
                            })
                          : t("confirmZeroSelected")}
            </span>
            <span className={styles.footerFootnote}>{t("confirmFootnote")}</span>
          </div>

          <div className={styles.footerActions}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnDangerGhost}`}
              disabled={!canDiscard}
              onClick={handleDiscard}
              data-action="discard-plan"
            >
              {busyAction === "discard" ? (
                <LoaderCircle className={styles.spin} aria-hidden="true" />
              ) : null}
              <span>{busyAction === "discard" ? t("discarding") : t("discardButton")}</span>
            </button>

            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={!canConfirm}
              onClick={handleConfirm}
              data-action="confirm-plan"
            >
              {busyAction === "confirm" ? (
                <LoaderCircle className={styles.spin} aria-hidden="true" />
              ) : (
                <CheckCircle2 aria-hidden="true" />
              )}
              <span>
                {busyAction === "confirm"
                  ? t("confirming")
                  : submitIsSimulated
                    ? t("confirmButtonSimulated", { count: selectedIds.length })
                    : t("confirmButton", { count: selectedIds.length })}
              </span>
            </button>
          </div>
        </footer>
      )}
    </section>
  );
}
