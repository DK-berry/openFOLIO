export type WorkTemplateV1 =
  | "evidence_table"     // 跨篇可回原页证据表（最多 12 篇 × 最多 3 列）
  | "delta_digest";      // 变更触发的专题增量跟进摘要

export type WorkItemStateV1 =
  | "queued"
  | "running"
  | "needs_you"
  | "partial"
  | "delivered"
  | "cancelled"
  | "failed";

export type WorkStepStateV1 =
  | "pending"
  | "running"
  | "waiting_gate"
  | "succeeded"
  | "skipped"
  | "failed"
  | "unknown";

export type WorkGateStateV1 =
  | "open"
  | "resolved"
  | "expired"
  | "cancelled";

export type EvidenceSourceKindV1 =
  | "pdf_quote"
  | "abstract"
  | "note"
  | "highlight"
  | "missing";

export interface WorkColumnSpecV1 {
  id: string;
  label: string;
  guidance?: string;
}

export interface WorkBudgetV1 {
  maxCalls: number;
  maxTokens: number;
  allowExternalModel: boolean;
}

export interface WorkUsageSummaryV1 {
  callsUsed: number;
  maxCalls: number;
  tokensUsed: number;
  maxTokens: number;
  meteringConfidence: "exact" | "estimated" | "unknown";
  channelClass: "local_only" | "configured_provider";
}

export interface WorkDoneCriteriaV1 {
  requirePdfQuotePerPaper: boolean;
  allowDeliveryWithGaps: boolean;
  requiredColumnIds: string[];
}

export interface CreateWorkItemRequestV1 {
  requestId: string;
  template: WorkTemplateV1;
  title: string;
  intent: string;
  paperIds: string[]; // evidence_table 最多 12 篇
  columns?: WorkColumnSpecV1[]; // evidence_table 最多 3 列
  doneCriteria?: Partial<WorkDoneCriteriaV1>;
  budget?: Partial<WorkBudgetV1>;
  watchId?: string;
}

export interface WorkStepViewV1 {
  stepKey: string;
  kind: "plan" | "retrieve" | "extract" | "verify" | "assemble" | "digest";
  label: string;
  state: WorkStepStateV1;
  attempt: number;
  summary?: string;
  updatedAt: string;
}

export interface GateOptionV1 {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
  destructive?: boolean;
}

export interface GateViewV1 {
  gateId: string;
  itemId: string;
  stepKey: string;
  revision: number;
  planRev: number;
  state: WorkGateStateV1;
  title: string;
  question: string;
  impactSummary: string;
  missingPaperCount?: number;
  options: GateOptionV1[];
  allowMultiSelect?: boolean;
  selectablePaperIds?: string[];
  expiresAt?: string;
  resolvedChoice?: string;
  resolvedAt?: string;
}

export interface DecisionRequestV1 {
  gateId: string;
  revision: number;
  planRev: number;
  choice: string;
  selectedIds?: string[];
  requestId: string;
}

export interface CellSourceV1 {
  ordinal: number;
  paperId: string;
  paperTitle: string;
  sourceKind: EvidenceSourceKindV1;
  page?: number;
  quote?: string;
  status: "verified" | "needs_review" | "stale" | "source_removed" | "missing";
  reason?: string;
  pdfAvailable: boolean;
}

export interface EvidenceCellV1 {
  columnId: string;
  value: string;
  sourceKind: EvidenceSourceKindV1;
  status: "verified" | "needs_review" | "missing" | "user_edited" | "stale";
  evidenceOrdinals: number[];
  gapReason?: string;
  userEdited?: boolean;
}

export interface EvidenceRowV1 {
  paperId: string;
  paperTitle: string;
  venue?: string;
  year?: number;
  pdfStatus: "parsed" | "abstract_only" | "scan_no_text" | "missing_pdf" | "removed";
  cells: Record<string, EvidenceCellV1>;
}

export interface EvidenceTableArtifactV1 {
  defaultEvidenceColumn?: boolean;
  artifactId: string;
  seriesId: string;
  edition: number;
  title: string;
  createdAt: string;
  columns: WorkColumnSpecV1[];
  rows: EvidenceRowV1[];
  sources: CellSourceV1[];
  gapCount: number;
  legacyMarkdownOnly?: boolean;
  markdown?: string;
}

export interface WorkItemSnapshotV1 {
  id: string;
  template: WorkTemplateV1;
  title: string;
  intent: string;
  state: WorkItemStateV1;
  planRev: number;
  paperCount: number;
  completedSteps: number;
  totalSteps: number;
  doneCriteria: WorkDoneCriteriaV1;
  usage: WorkUsageSummaryV1;
  steps: WorkStepViewV1[];
  openGates: GateViewV1[];
  latestArtifactId?: string;
  holdReason?: string;
  errorSummary?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkEventItemV1 {
  seq: number;
  itemId: string;
  kind: string;
  summary: string;
  createdAt: string;
}

export interface WatchBindingViewV1 {
  id: string;
  name: string;
  sourceType: "library_view" | "direction" | "work_artifact";
  sourceId: string;
  schedule: "daily" | "weekly" | "on_change";
  enabled: boolean;
  pausedReason?: string;
  lastCheckedAt?: string;
  pendingDeltaCount: number;
}

export interface DigestDeltaV1 {
  watchId: string;
  windowStart: string;
  windowEnd: string;
  addedCount: number;
  changedCount: number;
  removedCount: number;
  awaitingReviewCount: number;
  gaps: string[];
  partial: boolean;
  summaryLines: string[];
  items: Array<{
    paperId: string;
    target?: "triage" | "reader";
    title: string;
    changeType: "added" | "pdf_ready" | "field_accepted" | "removed" | "gap";
    reason: string;
  }>;
}
