import type { Locale } from "@/i18n/core/locale";
import type {
  DraftCommand,
  EvidenceRef,
  QuestionGroups,
  ReadingDraft,
  RecentSelection,
} from "@/shared/research-assistant-v2";
import type { ResearchDecision, ResearchGate } from "@/shared/research-decisions-v2";
import type { ResearchFailure, ResearchSnapshot } from "@/shared/research-work-v2";
import type { PlanCommit, PlanView } from "@/shared/plan-http-v2";

export type ReadingPlanSnapshot = Extract<ResearchSnapshot, { template: "reading_plan" }>;
export type PlanPreviewState = PlanView["previewState"];
export type PlanEligibilityDetail = PlanView["eligibility"][number];
export type PlanPermit = NonNullable<PlanView["permit"]>;
export type PlanCommitRow = PlanCommit["rows"][number];
export type ReadingPlanRow = ReadingDraft["rows"][number];
export type ReadingPlanGroup = QuestionGroups[number];
export type ReadingPlanImpact = NonNullable<ReadingPlanSnapshot["impact"]>[number];
export type ReadingPlanFailureError = ResearchFailure["error"];
export type ReadingPlanPaperReadStatus = RecentSelection["papers"][number]["readStatus"];

export type ReadingPlanReasonTag =
  | "pdf_verified"
  | "new_question"
  | "unread_priority"
  | "reading_priority"
  | "saved_order"
  | "abstract_fallback";

export type ReadingPlanGapReason =
  | "no_original"
  | "source_changed"
  | "attachment_changed"
  | "page_mismatch"
  | "cache_mismatch"
  | "index_unknown"
  | "identity_conflict"
  | "no_supported_objective"
  | "unclear_objective"
  | "no_peer"
  | "reader_unavailable";

export type ReadingPlanPaperMeta = Readonly<{
  id: string;
  title: string;
  readStatus: ReadingPlanPaperReadStatus;
  createdAt: string;
  authors?: readonly string[];
  venue?: string;
  year?: number;
  doi?: string;
  arxivId?: string;
  /** True only when the server verified a local PDF quote or approved source for replacement. */
  replacementEligible?: boolean;
  /** Optional preview of the server-verified source for replacement candidates. */
  verifiedSource?: EvidenceRef;
  /** Optional reason explaining why the paper cannot enter the draft directly. */
  ineligibleReason?: ReadingPlanGapReason;
}>;

export type ReadingPlanRowDetail = Readonly<{
  reasons?: readonly ReadingPlanReasonTag[];
  reasonSummary?: string;
  context?: Readonly<{
    before?: string;
    after?: string;
  }>;
  sourceInvalidated?: boolean;
  invalidationReason?: ReadingPlanGapReason;
  pdfVersion?: number;
}>;

export type ReadingPlanSourceGap = Readonly<{
  paperId: string;
  title?: string;
  reason: ReadingPlanGapReason;
}>;

/**
 * Server-supplied gate binding metadata.
 * The UI must only forward these values back to the server and never invent or extend them.
 */
export type ReadingPlanGateBinding = Readonly<{
  gateId: string;
  revision: number;
  planRev: number;
  draftRev: number;
  previewDigest: string;
}>;

export type ReadingPlanCapabilityMode = "live" | "simulated" | "unavailable";

export type ReadingPlanCapabilities = Readonly<{
  inspectSource?: ReadingPlanCapabilityMode;
  editDraft?: ReadingPlanCapabilityMode;
  replacePaper?: ReadingPlanCapabilityMode;
  undoDraft?: ReadingPlanCapabilityMode;
  refreshPreview?: ReadingPlanCapabilityMode;
  submitDecision?: ReadingPlanCapabilityMode;
  undoCommit?: ReadingPlanCapabilityMode;
}>;

export type ResolvedReadingPlanCapabilities = Readonly<{
  inspectSource: ReadingPlanCapabilityMode;
  editDraft: ReadingPlanCapabilityMode;
  replacePaper: ReadingPlanCapabilityMode;
  undoDraft: ReadingPlanCapabilityMode;
  refreshPreview: ReadingPlanCapabilityMode;
  submitDecision: ReadingPlanCapabilityMode;
  undoCommit: ReadingPlanCapabilityMode;
}>;

export type ReadingPlanCapabilityKey = keyof ResolvedReadingPlanCapabilities;

export type ReadingPlanActionOutcome<T = void> =
  | Readonly<{ ok: true; data?: T }>
  | Readonly<{ ok: false; error: ReadingPlanFailureError }>;

export type InspectSourceEvent = Readonly<{
  paperId: string;
  rowId?: string;
  source: EvidenceRef;
}>;

export type EditDraftEvent = Readonly<{
  command: DraftCommand;
  gateBinding: ReadingPlanGateBinding;
}>;

export type ReplacePaperEvent = Readonly<{
  rowId: string;
  currentPaperId: string;
  nextPaperId: string;
  command: DraftCommand;
  gateBinding: ReadingPlanGateBinding;
  /** Replacement rebinds evidence/goal, clears the note, and requires a fresh server preview. */
  requiresNewPreview: true;
}>;

export type UndoDraftEvent = Readonly<{
  requestId: string;
  gateBinding: ReadingPlanGateBinding;
}>;

export type RefreshPreviewEvent = Readonly<{
  reason: "manual" | "expired" | "conflict" | "source_changed";
  itemId: string;
  planRev: number;
  draftRev?: number;
  gateId?: string;
}>;

export type SubmitDecisionEvent = Readonly<{
  decision: ResearchDecision;
}>;

export type UndoCommitEvent = Readonly<{
  requestId: string;
  receiptId: string;
  itemId: string;
}>;

export type SelectionChangeEvent = Readonly<{
  selectedIds: readonly string[];
  gateBinding: ReadingPlanGateBinding;
}>;

export type CheckSubmissionStatusEvent = Readonly<{
  requestId: string;
  itemId: string;
}>;

export type ReadingPlanCommitResult = Readonly<{
  mode: "live" | "simulated";
  receiptId?: string;
  created: number;
  reused: number;
  committedRowIds: readonly string[];
  canUndo?: boolean;
  undone?: boolean;
  undoneCount?: number;
  preservedCount?: number;
}>;

export type ReadingPlanPreviewProps = Readonly<{
  /** Controlled V2 reading-plan snapshot from server projection. */
  snapshot: ReadingPlanSnapshot;
  /** Display metadata for the frozen saved selection (up to 30 papers). */
  papers: readonly ReadingPlanPaperMeta[];
  /** Optional per-row reason tags, verified quote context, and invalidation status. */
  rowDetails?: Readonly<Record<string, ReadingPlanRowDetail>>;
  /** Optional unverified or invalidated source gaps from server inspection. */
  gaps?: readonly ReadingPlanSourceGap[];
  /** Optional inspection card expiry ISO timestamp (independent of gate expiry). */
  cardExpiresAt?: string;
  /** Optional controlled locale override; falls back to openFOLIO LocaleContext. */
  locale?: Locale;
  /** Optional controlled current timestamp (ms) for deterministic testing. */
  nowMs?: number;
  /** Optional server-provided indicator that a draft undo receipt is active. */
  canUndoDraft?: boolean;
  /** Optional server-provided structured error. */
  failure?: ReadingPlanFailureError | null;
  /** Optional commit result after explicit confirmation (live or explicitly simulated). */
  commitResult?: ReadingPlanCommitResult | null;
  /** Optional authoritative per-row commit/undo outcomes from live V2 PlanCommit. */
  commitRows?: readonly PlanCommitRow[];
  /** Optional authoritative server previewState from live V2 PlanView. */
  previewState?: PlanPreviewState;
  /** Optional authoritative per-paper eligibility rows from live V2 PlanView. */
  eligibility?: readonly PlanEligibilityDetail[];
  /** Optional controlled selection synchronized with live V2 POST select. */
  controlledSelectedIds?: readonly string[];
  /** Optional live V2 server permit bound to the current selection. */
  serverPermit?: PlanPermit | null;
  /** True while a serialized live V2 select request is in flight. */
  selecting?: boolean;
  /** Optional capability declaration so simulated/unwired server actions are transparently marked. */
  capabilities?: ReadingPlanCapabilities;
  /** Optional controlled request ID generator for deterministic replays/tests. */
  createRequestId?: () => string;
  /** Emitted when the user requests to inspect the verified source page or paper. */
  onInspectSource?: (
    event: InspectSourceEvent,
  ) => Promise<ReadingPlanActionOutcome | void> | ReadingPlanActionOutcome | void;
  /** Emitted when the user toggles row selection in server-controlled permit mode. */
  onSelectionChange?: (
    event: SelectionChangeEvent,
  ) => Promise<ReadingPlanActionOutcome | void> | ReadingPlanActionOutcome | void;
  /** Emitted when the user reorders a row or updates its note / due date. */
  onEditDraft?: (
    event: EditDraftEvent,
  ) => Promise<ReadingPlanActionOutcome | void> | ReadingPlanActionOutcome | void;
  /** Emitted when the user replaces a row with another verified paper from the frozen selection. */
  onReplacePaper?: (
    event: ReplacePaperEvent,
  ) => Promise<ReadingPlanActionOutcome | void> | ReadingPlanActionOutcome | void;
  /** Emitted when the user undoes the latest draft edit using the server-held receipt. */
  onUndoDraft?: (
    event: UndoDraftEvent,
  ) => Promise<ReadingPlanActionOutcome | void> | ReadingPlanActionOutcome | void;
  /** Emitted when the user requests to recheck sources or refresh an expired/conflicted gate. */
  onRefreshPreview?: (
    event: RefreshPreviewEvent,
  ) => Promise<ReadingPlanActionOutcome | void> | ReadingPlanActionOutcome | void;
  /** Emitted ONLY on explicit user confirmation (apply_selected) or discard. */
  onSubmitDecision?: (
    event: SubmitDecisionEvent,
  ) => Promise<ReadingPlanActionOutcome | void> | ReadingPlanActionOutcome | void;
  /** Emitted when submit outcome was unknown and user explicitly checks submission status by requestId. */
  onCheckSubmissionStatus?: (
    event: CheckSubmissionStatusEvent,
  ) => Promise<ReadingPlanActionOutcome | void> | ReadingPlanActionOutcome | void;
  /** Emitted when the user requests post-commit task undo using a server receipt. */
  onUndoCommit?: (
    event: UndoCommitEvent,
  ) => Promise<ReadingPlanActionOutcome | void> | ReadingPlanActionOutcome | void;
  /** Optional host callback to open/return to the explicit card review & grouping flow. */
  onOpenCardReview?: () => void;
}>;

export type ActiveGateInfo = Readonly<{
  gate: ResearchGate | null;
  isExpired: boolean;
  remainingSeconds: number | null;
}>;
