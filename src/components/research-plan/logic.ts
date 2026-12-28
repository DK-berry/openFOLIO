import {
  draftCommand,
  type DraftCommand,
  type QuestionGroups,
  type ReadingDraft,
} from "@/shared/research-assistant-v2";
import { researchDecision, type ResearchDecision } from "@/shared/research-decisions-v2";
import { researchFailure } from "@/shared/research-work-v2";
import type {
  ActiveGateInfo,
  PlanCommitRow,
  PlanEligibilityDetail,
  PlanPermit,
  PlanPreviewState,
  ReadingPlanCapabilities,
  ReadingPlanCapabilityKey,
  ReadingPlanCapabilityMode,
  ReadingPlanFailureError,
  ReadingPlanGateBinding,
  ReadingPlanGroup,
  ReadingPlanPaperMeta,
  ReadingPlanPreviewProps,
  ReadingPlanRow,
  ReadingPlanRowDetail,
  ReadingPlanSnapshot,
  ReadingPlanSourceGap,
  ResolvedReadingPlanCapabilities,
} from "./types";

export const READING_PLAN_TARGET_COUNT = 5;

export function isGroupVerifiedQuestion(group: ReadingPlanGroup): boolean {
  return (
    group.id !== "review" &&
    (group.relation === "confirmed" ||
      (group.relation === "independent" && group.paperIds.length === 1))
  );
}

export function isGroupNeedsReview(group: ReadingPlanGroup): boolean {
  return group.id === "review" || group.relation === "needs_review";
}

export function isGroupRelatedTopic(group: ReadingPlanGroup): boolean {
  return (
    !isGroupNeedsReview(group) &&
    !isGroupVerifiedQuestion(group)
  );
}

export type ClassifiedGroups = Readonly<{
  sameQuestion: readonly ReadingPlanGroup[];
  relatedTopic: readonly ReadingPlanGroup[];
  needsReview: readonly ReadingPlanGroup[];
  needsReviewPaperIds: ReadonlySet<string>;
}>;

export function classifyGroups(groups: QuestionGroups | undefined): ClassifiedGroups {
  const sameQuestion: ReadingPlanGroup[] = [];
  const relatedTopic: ReadingPlanGroup[] = [];
  const needsReview: ReadingPlanGroup[] = [];
  const needsReviewPaperIds = new Set<string>();

  for (const group of groups ?? []) {
    if (isGroupNeedsReview(group)) {
      needsReview.push(group);
      for (const pid of group.paperIds) needsReviewPaperIds.add(pid);
    } else if (isGroupVerifiedQuestion(group)) {
      sameQuestion.push(group);
    } else {
      relatedTopic.push(group);
    }
  }

  return { sameQuestion, relatedTopic, needsReview, needsReviewPaperIds };
}

export type NeedsReviewEntry = Readonly<{
  paperId: string;
  paper?: ReadingPlanPaperMeta;
  reason: ReadingPlanSourceGap["reason"];
  /** True when the paper belonged to a question/topic group and was demoted due to a live gap. */
  wasInvalidatedFromGroup: boolean;
}>;

export type FrozenPaperPartition = Readonly<{
  sameQuestion: readonly ReadingPlanGroup[];
  relatedTopic: readonly ReadingPlanGroup[];
  needsReviewEntries: readonly NeedsReviewEntry[];
  sameQuestionPaperIds: ReadonlySet<string>;
  relatedTopicPaperIds: ReadonlySet<string>;
  needsReviewPaperIds: ReadonlySet<string>;
  overviewCount: number;
  needsReviewCount: number;
  totalPartitionedCount: number;
}>;

/**
 * Produces a strictly mutually exclusive partition by `paperId` across
 * `sameQuestion`, `relatedTopic`, and `needsReview`. Any paper present in
 * `gaps`, marked `sourceInvalidated` in `rowDetails`, or in the `review`
 * group belongs exclusively to `needsReview` so counts, visible lists,
 * replacement candidates, and confirmation eligibility never disagree.
 */
export function partitionFrozenPapers(
  draft: ReadingDraft | undefined,
  gaps: readonly ReadingPlanSourceGap[] | undefined,
  papers: readonly ReadingPlanPaperMeta[],
  rowDetails?: Readonly<Record<string, ReadingPlanRowDetail>>,
): FrozenPaperPartition {
  const paperMap = new Map(papers.map((p) => [p.id, p]));
  const gapMap = new Map<string, ReadingPlanSourceGap>();
  for (const g of gaps ?? []) {
    if (!gapMap.has(g.paperId)) gapMap.set(g.paperId, g);
  }

  const rowInvalidationMap = new Map<string, ReadingPlanSourceGap["reason"]>();
  for (const row of draft?.rows ?? []) {
    const detail = rowDetails?.[row.rowId];
    if (detail?.sourceInvalidated) {
      rowInvalidationMap.set(
        row.source.paperId,
        detail.invalidationReason ?? gapMap.get(row.source.paperId)?.reason ?? "source_changed",
      );
    }
  }

  const rawClassified = classifyGroups(draft?.groups);
  const nonReviewGroupPaperIds = new Set<string>();
  for (const g of [...rawClassified.sameQuestion, ...rawClassified.relatedTopic]) {
    for (const pid of g.paperIds) nonReviewGroupPaperIds.add(pid);
  }

  const needsReviewPaperIds = new Set<string>(rawClassified.needsReviewPaperIds);
  for (const pid of gapMap.keys()) needsReviewPaperIds.add(pid);
  for (const pid of rowInvalidationMap.keys()) needsReviewPaperIds.add(pid);

  const sameQuestion: ReadingPlanGroup[] = [];
  const sameQuestionPaperIds = new Set<string>();
  for (const group of rawClassified.sameQuestion) {
    const validIds = group.paperIds.filter((pid) => !needsReviewPaperIds.has(pid));
    if (validIds.length === 0) continue;
    sameQuestion.push({ ...group, paperIds: validIds });
    for (const pid of validIds) sameQuestionPaperIds.add(pid);
  }

  const relatedTopic: ReadingPlanGroup[] = [];
  const relatedTopicPaperIds = new Set<string>();
  for (const group of rawClassified.relatedTopic) {
    const validIds = group.paperIds.filter(
      (pid) => !needsReviewPaperIds.has(pid) && !sameQuestionPaperIds.has(pid),
    );
    if (validIds.length === 0) continue;
    relatedTopic.push({ ...group, paperIds: validIds });
    for (const pid of validIds) relatedTopicPaperIds.add(pid);
  }

  const needsReviewEntries: NeedsReviewEntry[] = [];
  const added = new Set<string>();
  const addReview = (
    paperId: string,
    reason: ReadingPlanSourceGap["reason"],
    wasInvalidatedFromGroup: boolean,
  ) => {
    if (added.has(paperId)) return;
    added.add(paperId);
    needsReviewEntries.push({
      paperId,
      paper: paperMap.get(paperId),
      reason,
      wasInvalidatedFromGroup,
    });
  };

  // Surface papers demoted from a confirmed/related group first so users immediately see what changed.
  for (const [paperId, reason] of rowInvalidationMap) {
    addReview(paperId, reason, nonReviewGroupPaperIds.has(paperId));
  }
  for (const [paperId, gap] of gapMap) {
    if (nonReviewGroupPaperIds.has(paperId)) {
      addReview(paperId, gap.reason, true);
    }
  }
  for (const [paperId, gap] of gapMap) {
    addReview(paperId, gap.reason, false);
  }
  for (const paperId of rawClassified.needsReviewPaperIds) {
    const meta = paperMap.get(paperId);
    addReview(paperId, meta?.ineligibleReason ?? "unclear_objective", false);
  }

  const overviewCount = sameQuestionPaperIds.size + relatedTopicPaperIds.size;
  const needsReviewCount = needsReviewEntries.length;

  return {
    sameQuestion,
    relatedTopic,
    needsReviewEntries,
    sameQuestionPaperIds,
    relatedTopicPaperIds,
    needsReviewPaperIds,
    overviewCount,
    needsReviewCount,
    totalPartitionedCount: overviewCount + needsReviewCount,
  };
}

export type DeliveredRowOutcome =
  | "included_new"
  | "included_reused"
  | "included_neutral"
  | "not_included"
  | "receipt_missing"
  | "undo_removed"
  | "undo_reused"
  | "undo_changed"
  | "undo_done"
  | "undo_missing";

export type DeliveredStatusMap = Readonly<{
  byRowId: ReadonlyMap<string, DeliveredRowOutcome>;
  byPaperId: ReadonlyMap<string, DeliveredRowOutcome>;
  hasPerRowImpactProof: boolean;
}>;

/**
 * Derives ONE consistent post-delivery status map keyed by both `rowId` and `paperId`
 * so left priority cards and right overview lists never disagree (and never show "In draft").
 *
 * When live `commitRows` from `PlanCommit` are supplied, uses those exact server per-row
 * facts (including all 5 post-undo outcomes: removed, reused, changed, done, missing).
 * Otherwise, only classifies `included_new` / `included_reused` when `snapshot.impact`
 * covers every committed row AND its counts match `commitResult.created` and `commitResult.reused`.
 */
export function resolveDeliveredStatuses(
  snapshot: ReadingPlanSnapshot,
  commitResult: ReadingPlanPreviewProps["commitResult"] | undefined,
  commitRows?: readonly PlanCommitRow[],
): DeliveredStatusMap {
  const byRowId = new Map<string, DeliveredRowOutcome>();
  const byPaperId = new Map<string, DeliveredRowOutcome>();
  const rows = snapshot.draft?.rows ?? [];

  if (snapshot.state !== "delivered") {
    return { byRowId, byPaperId, hasPerRowImpactProof: false };
  }

  if (!commitResult) {
    for (const row of rows) {
      byRowId.set(row.rowId, "receipt_missing");
      byPaperId.set(row.source.paperId, "receipt_missing");
    }
    return { byRowId, byPaperId, hasPerRowImpactProof: false };
  }

  if (commitRows && commitRows.length > 0) {
    const commitRowMap = new Map(commitRows.map((entry) => [entry.rowId, entry]));
    for (const row of rows) {
      const committed = commitRowMap.get(row.rowId);
      let status: DeliveredRowOutcome;
      if (!committed) {
        status = "not_included";
      } else if (commitResult.undone) {
        switch (committed.outcome) {
          case "removed":
            status = "undo_removed";
            break;
          case "reused":
            status = "undo_reused";
            break;
          case "changed":
            status = "undo_changed";
            break;
          case "done":
            status = "undo_done";
            break;
          case "missing":
            status = "undo_missing";
            break;
          default:
            status = committed.action === "reuse" ? "included_reused" : "included_new";
            break;
        }
      } else {
        status = committed.action === "reuse" ? "included_reused" : "included_new";
      }
      byRowId.set(row.rowId, status);
      byPaperId.set(row.source.paperId, status);
    }
    // Also populate any committed row even if draft rows were hidden/changed on reload.
    for (const entry of commitRows) {
      if (!byPaperId.has(entry.paperId)) {
        const status: DeliveredRowOutcome = commitResult.undone
          ? entry.outcome === "removed"
            ? "undo_removed"
            : entry.outcome === "reused"
              ? "undo_reused"
              : entry.outcome === "changed"
                ? "undo_changed"
                : entry.outcome === "done"
                  ? "undo_done"
                  : entry.outcome === "missing"
                    ? "undo_missing"
                    : "included_neutral"
          : entry.action === "reuse"
            ? "included_reused"
            : "included_new";
        byRowId.set(entry.rowId, status);
        byPaperId.set(entry.paperId, status);
      }
    }
    return { byRowId, byPaperId, hasPerRowImpactProof: true };
  }

  const committedSet = new Set(commitResult.committedRowIds);
  const impactMap = new Map((snapshot.impact ?? []).map((entry) => [entry.rowId, entry]));

  let matchedCommitted = 0;
  let impactCreateCount = 0;
  let impactReuseCount = 0;
  let allCommittedHaveImpact = true;

  for (const row of rows) {
    if (!committedSet.has(row.rowId)) continue;
    matchedCommitted++;
    const imp = impactMap.get(row.rowId);
    if (!imp) {
      allCommittedHaveImpact = false;
    } else if (imp.action === "reuse") {
      impactReuseCount++;
    } else {
      impactCreateCount++;
    }
  }

  const hasPerRowImpactProof =
    matchedCommitted === commitResult.committedRowIds.length &&
    allCommittedHaveImpact &&
    impactCreateCount === commitResult.created &&
    impactReuseCount === commitResult.reused;

  for (const row of rows) {
    let status: DeliveredRowOutcome;
    if (!committedSet.has(row.rowId)) {
      status = "not_included";
    } else if (hasPerRowImpactProof) {
      const imp = impactMap.get(row.rowId)!;
      status = imp.action === "reuse" ? "included_reused" : "included_new";
    } else {
      status = "included_neutral";
    }
    byRowId.set(row.rowId, status);
    byPaperId.set(row.source.paperId, status);
  }

  return { byRowId, byPaperId, hasPerRowImpactProof };
}

/**
 * Inspects the server-supplied open gate strictly against the provided clock.
 * Never extends expiry or fabricates a ticket client-side.
 */
export function getActiveGate(
  snapshot: ReadingPlanSnapshot,
  nowMs: number,
): ActiveGateInfo {
  const candidate = snapshot.openGates[0] ?? null;
  if (!candidate || candidate.state !== "open" || candidate.template !== "reading_plan") {
    return { gate: null, isExpired: false, remainingSeconds: null };
  }
  const expiresAtMs = Date.parse(candidate.expiresAt);
  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(nowMs)) {
    return { gate: candidate, isExpired: true, remainingSeconds: 0 };
  }
  const remainingMs = expiresAtMs - nowMs;
  if (remainingMs <= 0) {
    return { gate: candidate, isExpired: true, remainingSeconds: 0 };
  }
  return {
    gate: candidate,
    isExpired: false,
    remainingSeconds: Math.ceil(remainingMs / 1000),
  };
}

export function getGateBinding(gate: ActiveGateInfo["gate"]): ReadingPlanGateBinding | null {
  if (!gate) return null;
  return {
    gateId: gate.gateId,
    revision: gate.revision,
    planRev: gate.planRev,
    draftRev: gate.draftRev,
    previewDigest: gate.previewDigest,
  };
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function scopeKeyOf(snapshot: ReadingPlanSnapshot): string {
  const gate = snapshot.openGates[0];
  return [
    snapshot.id,
    snapshot.state,
    snapshot.planRev,
    snapshot.draft?.draftRev ?? 0,
    snapshot.selection.selectionDigest,
    gate?.gateId ?? "none",
    gate?.revision ?? 0,
    gate?.previewDigest ?? "none",
  ].join(":");
}

export function getInvalidatedRowIds(
  rows: readonly ReadingPlanRow[],
  rowDetails: Readonly<Record<string, ReadingPlanRowDetail>> | undefined,
  gaps: readonly ReadingPlanSourceGap[] | undefined,
  needsReviewPaperIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const gapPaperIds = new Set((gaps ?? []).map((g) => g.paperId));
  const invalidated = new Set<string>();
  for (const row of rows) {
    const detail = rowDetails?.[row.rowId];
    if (
      detail?.sourceInvalidated ||
      gapPaperIds.has(row.source.paperId) ||
      needsReviewPaperIds.has(row.source.paperId)
    ) {
      invalidated.add(row.rowId);
    }
  }
  return invalidated;
}

/**
 * Identifies surviving draft rows whose confirmed question group lost at least one
 * member to a live gap/invalidation. Because server `inspect()` drops an entire
 * confirmed group if any member fails verification, these sibling rows may also
 * lose eligibility and must not be assumed selectable before recheck.
 */
export function getGroupAffectedRowIds(
  draft: ReadingDraft | undefined,
  invalidatedRowIds: ReadonlySet<string>,
  gaps: readonly ReadingPlanSourceGap[] | undefined,
  rowDetails: Readonly<Record<string, ReadingPlanRowDetail>> | undefined,
): ReadonlySet<string> {
  const affected = new Set<string>();
  if (!draft) return affected;

  const invalidatedPaperIds = new Set<string>();
  for (const g of gaps ?? []) invalidatedPaperIds.add(g.paperId);
  for (const row of draft.rows) {
    if (invalidatedRowIds.has(row.rowId) || rowDetails?.[row.rowId]?.sourceInvalidated) {
      invalidatedPaperIds.add(row.source.paperId);
    }
  }
  if (invalidatedPaperIds.size === 0) return affected;

  for (const row of draft.rows) {
    if (invalidatedRowIds.has(row.rowId)) continue;
    const group = draft.groups.find((g) => g.paperIds.includes(row.source.paperId));
    if (!group || group.relation !== "confirmed") continue;
    if (group.paperIds.some((pid) => invalidatedPaperIds.has(pid))) {
      affected.add(row.rowId);
    }
  }
  return affected;
}

/**
 * Detects whether ANY approved paper (belonging to a `confirmed` or `independent`
 * group in `draft.groups`) appears in `gaps`, even when that paper is NOT one of the
 * 5 visible `draft.rows` (e.g., an approved 6th paper whose attachment changed).
 */
export function hasOffRowApprovedGap(
  draft: ReadingDraft | undefined,
  gaps: readonly ReadingPlanSourceGap[] | undefined,
): boolean {
  if (!draft || !gaps || gaps.length === 0) return false;
  const gapIds = new Set(gaps.map((g) => g.paperId));
  const rowPaperIds = new Set(draft.rows.map((r) => r.source.paperId));
  for (const group of draft.groups) {
    if (!isGroupVerifiedQuestion(group)) continue;
    for (const pid of group.paperIds) {
      if (!rowPaperIds.has(pid) && gapIds.has(pid)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Evaluates authoritative live V2 server preview/eligibility/permit constraints.
 * Prevents confirmation even if a host forgot to clear `openGates[0]`.
 */
export function evaluateServerSubmitReadiness(options: {
  previewState?: PlanPreviewState;
  eligibility?: readonly PlanEligibilityDetail[];
  serverPermit?: PlanPermit | null;
  selectedIds: readonly string[];
  selecting?: boolean;
  offRowApprovedGap: boolean;
}): Readonly<{
  serverBlocksPreview: boolean;
  hasSelectableEligibility: boolean;
  permitMatchesSelection: boolean;
}> {
  const {
    previewState,
    eligibility,
    serverPermit,
    selectedIds,
    selecting = false,
    offRowApprovedGap,
  } = options;

  const nonOpenState =
    previewState !== undefined &&
    previewState !== "open" &&
    previewState !== "delivered" &&
    previewState !== "cancelled";

  const hasSelectableEligibility =
    eligibility === undefined ? true : eligibility.some((entry) => entry.selectable);

  const serverBlocksPreview =
    nonOpenState ||
    offRowApprovedGap ||
    (eligibility !== undefined &&
      previewState !== "delivered" &&
      previewState !== "cancelled" &&
      !hasSelectableEligibility);

  const permitMatchesSelection =
    serverPermit === undefined
      ? !selecting
      : !selecting &&
        serverPermit !== null &&
        selectedIds.length > 0 &&
        makeSelectedIdsKey(serverPermit.selectedIds) === makeSelectedIdsKey(selectedIds);

  return {
    serverBlocksPreview,
    hasSelectableEligibility,
    permitMatchesSelection,
  };
}

/**
 * Computes selectable row IDs bounded strictly by server `gate.selectableIds` (when present),
 * active draft rows, and excluding invalidated or needs-review rows.
 */
export function getEligibleRowIds(
  draft: ReadingDraft | undefined,
  gate: ActiveGateInfo["gate"],
  invalidatedRowIds: ReadonlySet<string>,
): string[] {
  if (!draft) return [];
  const allowedByGate = gate ? new Set(gate.selectableIds) : null;
  return draft.rows
    .map((r) => r.rowId)
    .filter(
      (rowId) =>
        !invalidatedRowIds.has(rowId) &&
        (allowedByGate === null || allowedByGate.has(rowId)),
    );
}

export function reconcileSelectedRowIds(
  previous: readonly string[] | null,
  eligibleIds: readonly string[],
): string[] {
  const eligibleSet = new Set(eligibleIds);
  if (previous === null) {
    return [...eligibleIds];
  }
  return previous.filter((id) => eligibleSet.has(id));
}

export type ReplacementCandidate = Readonly<{
  paper: ReadingPlanPaperMeta;
  group: ReadingPlanGroup;
}>;

export type ReplacementPool = Readonly<{
  candidates: readonly ReplacementCandidate[];
  excludedUnverifiedCount: number;
}>;

/**
 * Only verified papers belonging to an eligible question group (`confirmed` / `independent`),
 * not already in the draft, and not flagged as a gap/needs_review can be offered as replacements.
 */
export function getReplacementPool(
  papers: readonly ReadingPlanPaperMeta[],
  draft: ReadingDraft | undefined,
  gaps: readonly ReadingPlanSourceGap[] | undefined,
  rowId: string,
): ReplacementPool {
  if (!draft) return { candidates: [], excludedUnverifiedCount: 0 };
  const inDraftPaperIds = new Set(draft.rows.map((r) => r.source.paperId));
  const currentRow = draft.rows.find((r) => r.rowId === rowId);
  if (!currentRow) return { candidates: [], excludedUnverifiedCount: 0 };

  const gapPaperIds = new Set((gaps ?? []).map((g) => g.paperId));
  const paperMap = new Map(papers.map((p) => [p.id, p]));
  const groupByPaper = new Map<string, ReadingPlanGroup>();
  for (const g of draft.groups) {
    for (const pid of g.paperIds) {
      groupByPaper.set(pid, g);
    }
  }

  const candidates: ReplacementCandidate[] = [];
  let excludedUnverifiedCount = 0;

  for (const [pid, group] of groupByPaper) {
    if (inDraftPaperIds.has(pid)) continue;
    const meta = paperMap.get(pid);
    if (!meta) continue;
    const isVerifiedGroup = isGroupVerifiedQuestion(group);
    const hasGap = gapPaperIds.has(pid) || Boolean(meta.ineligibleReason);
    if (!isVerifiedGroup || hasGap || meta.replacementEligible === false || !meta.verifiedSource) {
      excludedUnverifiedCount++;
      continue;
    }
    candidates.push({ paper: meta, group });
  }

  return { candidates, excludedUnverifiedCount };
}

export function buildMoveCommand(
  requestId: string,
  draft: ReadingDraft,
  rowId: string,
  toIndex: number,
): DraftCommand {
  return draftCommand.parse({
    requestId,
    planRev: draft.planRev,
    expectedDraftRev: draft.draftRev,
    ops: [{ op: "move", rowId, to: toIndex }],
  });
}

export function buildUpdateCommand(
  requestId: string,
  draft: ReadingDraft,
  rowId: string,
  patch: { note?: string; dueDate?: string | null },
): DraftCommand {
  return draftCommand.parse({
    requestId,
    planRev: draft.planRev,
    expectedDraftRev: draft.draftRev,
    ops: [
      {
        op: "update",
        rowId,
        ...(patch.note !== undefined ? { note: patch.note } : {}),
        ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
      },
    ],
  });
}

export function buildReplaceCommand(
  requestId: string,
  draft: ReadingDraft,
  rowId: string,
  nextPaperId: string,
): DraftCommand {
  return draftCommand.parse({
    requestId,
    planRev: draft.planRev,
    expectedDraftRev: draft.draftRev,
    ops: [{ op: "replace", rowId, paperId: nextPaperId }],
  });
}

export function buildApplyDecision(
  requestId: string,
  binding: ReadingPlanGateBinding,
  selectedIds: readonly string[],
): ResearchDecision {
  return researchDecision.parse({
    requestId,
    gateId: binding.gateId,
    revision: binding.revision,
    planRev: binding.planRev,
    draftRev: binding.draftRev,
    previewDigest: binding.previewDigest,
    choice: "apply_selected",
    selectedIds: [...selectedIds],
  });
}

export function buildDiscardDecision(
  requestId: string,
  binding: ReadingPlanGateBinding,
): ResearchDecision {
  return researchDecision.parse({
    requestId,
    gateId: binding.gateId,
    revision: binding.revision,
    planRev: binding.planRev,
    draftRev: binding.draftRev,
    previewDigest: binding.previewDigest,
    choice: "discard",
  });
}

export function defaultCreateRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `plan_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  }
  return `plan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const CAPABILITY_KEYS: readonly ReadingPlanCapabilityKey[] = [
  "inspectSource",
  "editDraft",
  "replacePaper",
  "undoDraft",
  "refreshPreview",
  "submitDecision",
  "undoCommit",
];

function resolveMode(
  explicit: ReadingPlanCapabilityMode | undefined,
  hasHandler: boolean,
): ReadingPlanCapabilityMode {
  // Never trust a claimed "live" or "simulated" mode when no callback handler is provided.
  if (!hasHandler) return "unavailable";
  if (explicit) return explicit;
  return "live";
}

export function resolveCapabilities(
  props: Pick<
    ReadingPlanPreviewProps,
    | "capabilities"
    | "onInspectSource"
    | "onEditDraft"
    | "onReplacePaper"
    | "onUndoDraft"
    | "onRefreshPreview"
    | "onSubmitDecision"
    | "onUndoCommit"
  >,
): ResolvedReadingPlanCapabilities {
  const c: ReadingPlanCapabilities = props.capabilities ?? {};
  return {
    inspectSource: resolveMode(c.inspectSource, Boolean(props.onInspectSource)),
    editDraft: resolveMode(c.editDraft, Boolean(props.onEditDraft)),
    replacePaper: resolveMode(c.replacePaper, Boolean(props.onReplacePaper)),
    undoDraft: resolveMode(c.undoDraft, Boolean(props.onUndoDraft)),
    refreshPreview: resolveMode(c.refreshPreview, Boolean(props.onRefreshPreview)),
    submitDecision: resolveMode(c.submitDecision, Boolean(props.onSubmitDecision)),
    undoCommit: resolveMode(c.undoCommit, Boolean(props.onUndoCommit)),
  };
}

export function listCapabilityGaps(
  resolved: ResolvedReadingPlanCapabilities,
): readonly Readonly<{ key: ReadingPlanCapabilityKey; mode: "simulated" | "unavailable" }>[] {
  const gaps: Array<{ key: ReadingPlanCapabilityKey; mode: "simulated" | "unavailable" }> = [];
  for (const key of CAPABILITY_KEYS) {
    const mode = resolved[key];
    if (mode !== "live") {
      gaps.push({ key, mode });
    }
  }
  return gaps;
}

const REQUIRED_LIVE_CORE_KEYS: readonly ReadingPlanCapabilityKey[] = [
  "inspectSource",
  "editDraft",
  "undoDraft",
  "refreshPreview",
];

const ALL_NON_SUBMIT_KEYS: readonly ReadingPlanCapabilityKey[] = [
  "inspectSource",
  "editDraft",
  "replacePaper",
  "undoDraft",
  "refreshPreview",
  "undoCommit",
];

export type CapabilitySafetyStatus =
  | "all_live"
  | "simulated_only"
  | "mixed_unsafe"
  | "submit_unavailable";

export type CapabilitySafetyAssessment = Readonly<{
  status: CapabilitySafetyStatus;
  allowSubmit: boolean;
  isSimulatedSubmit: boolean;
}>;

/**
 * Ensures UI messaging and dangerous write permissions strictly match actual action capabilities:
 * - `all_live`: submitDecision and all required core pre-commit actions are live, and NO action is
 *   simulated -> real writes allowed. (Optional actions such as `replacePaper` or `undoCommit` may
 *   be `unavailable` when the server routes replacement through explicit card review.)
 * - `simulated_only`: submitDecision is simulated and NO action is live -> clearly simulated.
 * - `submit_unavailable`: submitDecision is unavailable -> confirm & discard strictly disabled.
 * - `mixed_unsafe`: live submit paired with simulated or missing required pre-commit actions, or
 *   simulated submit mixed with any live action -> dangerous submit actions strictly disabled.
 */
export function assessCapabilitySafety(
  resolved: ResolvedReadingPlanCapabilities,
): CapabilitySafetyAssessment {
  const submit = resolved.submitDecision;

  if (submit === "unavailable") {
    return { status: "submit_unavailable", allowSubmit: false, isSimulatedSubmit: false };
  }
  if (submit === "live") {
    const allRequiredCoreLive = REQUIRED_LIVE_CORE_KEYS.every((k) => resolved[k] === "live");
    const anySimulated = ALL_NON_SUBMIT_KEYS.some((k) => resolved[k] === "simulated");
    return allRequiredCoreLive && !anySimulated
      ? { status: "all_live", allowSubmit: true, isSimulatedSubmit: false }
      : { status: "mixed_unsafe", allowSubmit: false, isSimulatedSubmit: false };
  }
  // submit === "simulated"
  const anyLive = ALL_NON_SUBMIT_KEYS.some((k) => resolved[k] === "live");
  return anyLive
    ? { status: "mixed_unsafe", allowSubmit: false, isSimulatedSubmit: true }
    : { status: "simulated_only", allowSubmit: true, isSimulatedSubmit: true };
}

export type RetryActionKind =
  | "move"
  | "update"
  | "replace"
  | "undoDraft"
  | "refresh"
  | "confirm"
  | "discard"
  | "undoCommit";

export type RetryBinding = Readonly<{
  scopeKey: string;
  action: RetryActionKind;
  selectedIdsKey: string;
  requestId: string;
}>;

export function makeSelectedIdsKey(selectedIds: readonly string[]): string {
  return JSON.stringify([...selectedIds].sort());
}

/**
 * Validates that a pending BUSY retry still matches the exact session/revision scope,
 * non-expired gate, and (for confirmation) exact checked row selection.
 */
export function isRetryBindingValid(
  binding: RetryBinding | null,
  currentScopeKey: string,
  currentSelectedIds: readonly string[],
  gateExpired: boolean,
): boolean {
  if (!binding) return false;
  if (binding.scopeKey !== currentScopeKey) return false;
  if (binding.action !== "refresh" && binding.action !== "undoCommit" && gateExpired) {
    return false;
  }
  if (binding.action === "confirm") {
    return binding.selectedIdsKey === makeSelectedIdsKey(currentSelectedIds);
  }
  return true;
}

const ERROR_CODE_MAP: Record<string, ReadingPlanFailureError> = {
  INVALID_INPUT: { code: "INVALID_INPUT", messageKey: "work.invalidInput", retryable: false },
  UNSUPPORTED_WORK_VERSION: {
    code: "UNSUPPORTED_WORK_VERSION",
    messageKey: "work.unsupportedVersion",
    retryable: false,
  },
  FORBIDDEN: { code: "FORBIDDEN", messageKey: "work.forbidden", retryable: false },
  NOT_FOUND: { code: "NOT_FOUND", messageKey: "work.notFound", retryable: false },
  CONFLICT: { code: "CONFLICT", messageKey: "work.conflict", retryable: false },
  PREVIEW_REQUIRED: { code: "CONFLICT", messageKey: "work.conflict", retryable: false },
  REVIEW_REQUIRED: { code: "CONFLICT", messageKey: "work.conflict", retryable: false },
  SOURCE_CHANGED: { code: "SOURCE_CHANGED", messageKey: "work.sourceChanged", retryable: false },
  LIBRARY_CHANGED: { code: "SCOPE_CHANGED", messageKey: "work.scopeChanged", retryable: false },
  SCOPE_CHANGED: { code: "SCOPE_CHANGED", messageKey: "work.scopeChanged", retryable: false },
  SLOT_CHANGED: { code: "SLOT_CHANGED", messageKey: "work.slotChanged", retryable: false },
  SELECTION_CHANGED: {
    code: "SELECTION_CHANGED",
    messageKey: "work.selectionChanged",
    retryable: false,
  },
  INTERNAL_ERROR: {
    code: "INTERNAL_ERROR",
    messageKey: "work.internalError",
    retryable: false,
  },
  BUSY: { code: "BUSY", messageKey: "work.busy", retryable: true },
};

/**
 * Converts a structured failure or thrown error into a closed-set ResearchFailure error.
 * Never forwards raw exception text, file paths, or paper passages to the UI.
 */
export function normalizeFailure(input: unknown): ReadingPlanFailureError {
  const parsed = researchFailure.safeParse({ error: input });
  if (parsed.success) return parsed.data.error;
  if (input && typeof input === "object" && "error" in input) {
    const wrapped = researchFailure.safeParse(input);
    if (wrapped.success) return wrapped.data.error;
  }
  if (input instanceof Error) {
    const mapped = ERROR_CODE_MAP[input.message];
    if (mapped) return mapped;
  }
  if (typeof input === "string" && ERROR_CODE_MAP[input]) {
    return ERROR_CODE_MAP[input];
  }
  return ERROR_CODE_MAP.CONFLICT;
}

export function isRefreshSuggestedError(error: ReadingPlanFailureError): boolean {
  return (
    error.code === "CONFLICT" ||
    error.code === "SOURCE_CHANGED" ||
    error.code === "SCOPE_CHANGED" ||
    error.code === "SLOT_CHANGED" ||
    error.code === "SELECTION_CHANGED"
  );
}
