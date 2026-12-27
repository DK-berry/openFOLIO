import { getWorkT } from "./messages";
import { documentLocale } from "@/i18n/core/locale";
import type {
  CellSourceV1,
  CreateWorkItemRequestV1,
  DecisionRequestV1,
  DigestDeltaV1,
  EvidenceCellV1,
  EvidenceRowV1,
  EvidenceTableArtifactV1,
  GateViewV1,
  WatchBindingViewV1,
  WorkColumnSpecV1,
  WorkEventItemV1,
  WorkItemSnapshotV1,
  WorkItemStateV1,
  WorkStepStateV1,
  WorkTemplateV1,
  WorkUsageSummaryV1,
} from "@/shared/work-items-v1";
import { decodeFault, formatFault, downloadLibraryFile, libraryFetch } from "../api";

export const MAX_EVIDENCE_PAPERS = 12;
export const MAX_EVIDENCE_COLUMNS = 3;

export const DEFAULT_WORK_BUDGET = {
  maxCalls: MAX_EVIDENCE_PAPERS,
  maxTokens: 32_000,
  allowExternalModel: false,
} as const;

export function workLabels(t: ReturnType<typeof getWorkT>) {
  const PRESET_EVIDENCE_COLUMNS: Array<WorkColumnSpecV1> = [
    { id: "core_method", label: t("method"), guidance: t("methodPrompt") },
    {
      id: "evidence_eval",
      label: t("evidence"),
      guidance: t("evidencePrompt"),
    },
    {
      id: "limitations",
      label: t("limitations"),
      guidance: t("limitationsPrompt"),
    },
    {
      id: "dataset_setting",
      label: t("dataset"),
      guidance: t("datasetPrompt"),
    },
    {
      id: "reproducibility",
      label: t("reproducibility"),
      guidance: t("reproducibilityPrompt"),
    },
  ];

  const WORK_TEMPLATE_LABELS: Record<WorkTemplateV1, string> = {
    evidence_table: t("table"),
    delta_digest: t("digest"),
  };

  const WORK_STATE_META: Record<
    WorkItemStateV1,
    { label: string; tone: "progress" | "warning" | "success" | "neutral" | "danger" }
  > = {
    queued: { label: t("queued"), tone: "neutral" },
    running: { label: t("running"), tone: "progress" },
    needs_you: { label: t("decisionNeeded"), tone: "warning" },
    partial: { label: t("partial"), tone: "warning" },
    delivered: { label: t("delivered"), tone: "success" },
    cancelled: { label: t("cancelled"), tone: "neutral" },
    failed: { label: t("executionFailed"), tone: "danger" },
  };

  const WORK_STEP_STATE_LABELS: Record<WorkStepStateV1, string> = {
    pending: t("pending"),
    running: t("active"),
    waiting_gate: t("waitingGate"),
    succeeded: t("complete"),
    skipped: t("skipped"),
    failed: t("failed"),
    unknown: t("unknownState"),
  };

  const CELL_STATUS_META: Record<
    EvidenceCellV1["status"],
    { label: string; tone: "verified" | "review" | "missing" | "edited" | "stale" }
  > = {
    verified: { label: t("verified"), tone: "verified" },
    needs_review: { label: t("needsReview"), tone: "review" },
    missing: { label: t("gap"), tone: "missing" },
    user_edited: { label: t("manual"), tone: "edited" },
    stale: { label: t("stale"), tone: "stale" },
  };

  const PDF_ROW_STATUS_LABELS: Record<EvidenceRowV1["pdfStatus"], string> = {
    parsed: t("parsed"),
    abstract_only: t("abstractOnly"),
    scan_no_text: t("scan"),
    missing_pdf: t("missingPdf"),
    removed: t("removedFromLibrary"),
  };

  const METERING_CONFIDENCE_LABELS: Record<
    WorkUsageSummaryV1["meteringConfidence"],
    string
  > = {
    exact: t("exact"),
    estimated: t("estimated"),
    unknown: t("unknownUsage"),
  };

  const CHANNEL_CLASS_LABELS: Record<WorkUsageSummaryV1["channelClass"], string> = {
    local_only: t("local"),
    configured_provider: t("configured"),
  };

  const WATCH_SOURCE_LABELS: Record<WatchBindingViewV1["sourceType"], string> = {
    library_view: t("libraryView"),
    direction: t("direction"),
    work_artifact: t("taskResult"),
  };

  const WATCH_SCHEDULE_LABELS: Record<WatchBindingViewV1["schedule"], string> = {
    daily: t("daily"),
    weekly: t("weekly"),
    on_change: t("onChange"),
  };

  const DELTA_CHANGE_LABELS: Record<
    DigestDeltaV1["items"][number]["changeType"],
    { label: string; tone: "added" | "ready" | "accepted" | "removed" | "gap" }
  > = {
    added: { label: t("added"), tone: "added" },
    pdf_ready: { label: t("pdfReady"), tone: "ready" },
    field_accepted: { label: t("accepted"), tone: "accepted" },
    removed: { label: t("removed"), tone: "removed" },
    gap: { label: t("gap"), tone: "gap" },
  };

  return { PRESET_EVIDENCE_COLUMNS, WORK_TEMPLATE_LABELS, WORK_STATE_META, WORK_STEP_STATE_LABELS, CELL_STATUS_META, PDF_ROW_STATUS_LABELS, METERING_CONFIDENCE_LABELS, CHANNEL_CLASS_LABELS, WATCH_SOURCE_LABELS, WATCH_SCHEDULE_LABELS, DELTA_CHANGE_LABELS };
}

export function createWorkRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function isActiveWorkState(state: WorkItemStateV1): boolean {
  return state === "queued" || state === "running" || state === "needs_you";
}

export function buildCreateWorkItemPayload(input: {
  template: WorkTemplateV1;
  title: string;
  intent: string;
  paperIds: string[];
  columns?: WorkColumnSpecV1[];
  maxCalls?: number;
  allowExternalModel?: boolean;
  allowDeliveryWithGaps?: boolean;
  requirePdfQuotePerPaper?: boolean;
  watchId?: string;
  requestId?: string;
}): CreateWorkItemRequestV1 {
  const t = getWorkT();
  const dedupedPapers = Array.from(new Set(input.paperIds.filter(Boolean))).slice(
    0,
    MAX_EVIDENCE_PAPERS,
  );
  const cleanColumns =
    input.template === "evidence_table"
      ? (input.columns ?? [])
          .filter((col) => col.label.trim().length > 0)
          .slice(0, MAX_EVIDENCE_COLUMNS)
          .map((col, idx) => ({
            id: col.id.trim() || `col_${idx + 1}`,
            label: col.label.trim().slice(0, 40),
            ...(col.guidance?.trim()
              ? { guidance: col.guidance.trim().slice(0, 140) }
              : {}),
          }))
      : undefined;

  const isTable = input.template === "evidence_table";
  const external = isTable && Boolean(input.allowExternalModel);
  return {
    requestId: input.requestId ?? createWorkRequestId(),
    template: input.template,
    title: input.title.trim().slice(0, 120) || t("untitled"),
    intent: input.intent.trim().slice(0, 600),
    paperIds: isTable ? dedupedPapers : [],
    ...(cleanColumns && cleanColumns.length > 0 ? { columns: cleanColumns } : {}),
    doneCriteria: {
      requirePdfQuotePerPaper: isTable && (input.requirePdfQuotePerPaper ?? false),
      allowDeliveryWithGaps: input.allowDeliveryWithGaps ?? true,
      requiredColumnIds: cleanColumns ? cleanColumns.map((c) => c.id) : [],
    },
    budget: {
      maxCalls: external
        ? Math.max(
            0,
            Math.min(
              MAX_EVIDENCE_PAPERS,
              Math.trunc(input.maxCalls ?? DEFAULT_WORK_BUDGET.maxCalls),
            ),
          )
        : 0,
      maxTokens: external ? DEFAULT_WORK_BUDGET.maxTokens : 0,
      allowExternalModel: external,
    },
    ...(!isTable && input.watchId ? { watchId: input.watchId } : {}),
  };
}

export { fetchWorkItems, type WorkItemsListResponse } from "./work-list";

export async function createWorkItem(
  payload: CreateWorkItemRequestV1,
): Promise<{ item: WorkItemSnapshotV1; deduplicated: boolean }> {
  const t = getWorkT();
  const res = await libraryFetch("/api/work-items", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as {
    item?: WorkItemSnapshotV1;
    deduplicated?: boolean;
    error?: string | { message?: string };
  };
  if (!res.ok || !json.item) {
    const fault = decodeFault(res.status, json, res.headers);
    const msg = fault.reason || fault.code ? formatFault(fault) : t("createFailed");
    throw new Error(msg);
  }
  return { item: json.item, deduplicated: Boolean(json.deduplicated) };
}

export async function fetchWorkItemDetail(
  id: string,
  signal?: AbortSignal,
): Promise<{ item: WorkItemSnapshotV1; artifact?: EvidenceTableArtifactV1 }> {
  const t = getWorkT();
  const res = await libraryFetch(`/api/work-items/${encodeURIComponent(id)}`, {
    signal,
  });
  if (!res.ok) throw new Error(t("detailFailed"));
  return (await res.json()) as {
    item: WorkItemSnapshotV1;
    artifact?: EvidenceTableArtifactV1;
  };
}

export async function fetchWorkItemEvents(
  id: string,
  after: number,
  signal?: AbortSignal,
): Promise<{
  events: WorkEventItemV1[];
  latestSeq: number;
  resetRequired?: boolean;
}> {
  const res = await libraryFetch(
    `/api/work-items/${encodeURIComponent(id)}/events?after=${Math.max(0, Math.trunc(after))}`,
    { signal },
  );
  if (!res.ok) {
    return { events: [], latestSeq: after };
  }
  const json = (await res.json()) as {
    events?: WorkEventItemV1[];
    latestSeq?: number;
    resetRequired?: boolean;
  };
  return {
    events: Array.isArray(json.events) ? json.events : [],
    latestSeq: typeof json.latestSeq === "number" ? json.latestSeq : after,
    resetRequired: Boolean(json.resetRequired),
  };
}

export type DecisionSubmitResult =
  | {
      conflict: false;
      item: WorkItemSnapshotV1;
      gate: GateViewV1;
      deduplicated: boolean;
    }
  | {
      conflict: true;
      error: string;
      currentRevision?: number;
      currentPlanRev?: number;
    };

/**
 * Submit a Needs-You decision. Explicitly surfaces HTTP 409 revision conflicts
 * so the UI refreshes the latest gate proposal without silent retries.
 */
export async function submitWorkDecision(
  itemId: string,
  payload: DecisionRequestV1,
): Promise<DecisionSubmitResult> {
  const t = getWorkT();
  const res = await libraryFetch(
    `/api/work-items/${encodeURIComponent(itemId)}/decision`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const json = (await res.json().catch(() => ({}))) as {
    item?: WorkItemSnapshotV1;
    gate?: GateViewV1;
    deduplicated?: boolean;
    error?: string | { message?: string };
    currentRevision?: number;
    currentPlanRev?: number;
  };

  if (res.status === 409) {
    const fault = decodeFault(res.status, json, res.headers);
    // Only preserve the v0.11 numbered revision notice in its own locale.
    // Other legacy payloads can contain raw server diagnostics.
    const detail = typeof json.error === "string" ? json.error : json.error?.message;
    const revision = detail?.match(/^[\p{Script=Han}]{1,24} #(\d{1,9})，[\p{Script=Han}]{1,24}。$/u);
    const errText = fault.reason || fault.code ? formatFault(fault)
      : documentLocale() === "zh-CN" && revision && Number(revision[1]) === json.currentRevision
        ? revision[0] : t("conflict");
    return {
      conflict: true,
      error: errText,
      currentRevision: json.currentRevision,
      currentPlanRev: json.currentPlanRev,
    };
  }

  if (!res.ok || !json.item || !json.gate) {
    const fault = decodeFault(res.status, json, res.headers);
    const msg = fault.reason || fault.code ? formatFault(fault) : t("decisionFailed");
    throw new Error(msg);
  }

  return {
    conflict: false,
    item: json.item,
    gate: json.gate,
    deduplicated: Boolean(json.deduplicated),
  };
}

export async function cancelWorkItem(itemId: string): Promise<WorkItemSnapshotV1> {
  const t = getWorkT();
  const res = await libraryFetch(`/api/work-items/${encodeURIComponent(itemId)}/cancel`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(t("cancelFailed"));
  const json = (await res.json()) as { item: WorkItemSnapshotV1 };
  return json.item;
}

export async function fetchWorkArtifact(
  artifactId: string,
  signal?: AbortSignal,
): Promise<EvidenceTableArtifactV1> {
  const t = getWorkT();
  const res = await libraryFetch(
    `/api/work-artifacts/${encodeURIComponent(artifactId)}`,
    { signal },
  );
  if (!res.ok) throw new Error(t("resultFailed"));
  const json = (await res.json()) as { artifact: EvidenceTableArtifactV1 };
  return json.artifact;
}

export async function fetchArtifactSource(
  artifactId: string,
  ordinal: number,
  signal?: AbortSignal,
): Promise<{ source: CellSourceV1; excerpt?: string }> {
  const t = getWorkT();
  const res = await libraryFetch(
    `/api/work-artifacts/${encodeURIComponent(artifactId)}/sources/${encodeURIComponent(String(ordinal))}`,
    { signal },
  );
  if (!res.ok) throw new Error(t("passageFailed"));
  return (await res.json()) as { source: CellSourceV1; excerpt?: string };
}

export function workArtifactExportUrl(
  artifactId: string,
  format: "markdown" | "csv",
): string {
  return `/api/work-artifacts/${encodeURIComponent(artifactId)}/export?format=${format}`;
}

export async function downloadWorkArtifact(
  artifactId: string,
  format: "markdown" | "csv",
) {
  return downloadLibraryFile(
    workArtifactExportUrl(artifactId, format),
    format === "csv" ? "evidence.csv" : "evidence.md",
  );
}

export async function fetchWatches(signal?: AbortSignal): Promise<WatchBindingViewV1[]> {
  const t = getWorkT();
  const res = await libraryFetch("/api/watches", { signal });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(t("watchListFailed"));
  const json = (await res.json()) as { watches?: WatchBindingViewV1[] };
  return Array.isArray(json.watches) ? json.watches : [];
}

export async function previewWatchScope(input: {
  sourceType: WatchBindingViewV1["sourceType"];
  sourceId: string;
  name?: string;
}): Promise<{ valid: boolean; matchedCount: number; reason?: string }> {
  const t = getWorkT();
  const res = await libraryFetch("/api/watches/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    return { valid: false, matchedCount: 0, reason: t("scopePreviewFailed") };
  }
  return (await res.json()) as {
    valid: boolean;
    matchedCount: number;
    reason?: string;
  };
}

export async function createWatchBinding(input: {
  name: string;
  sourceType: WatchBindingViewV1["sourceType"];
  sourceId: string;
  schedule: WatchBindingViewV1["schedule"];
}): Promise<WatchBindingViewV1> {
  const t = getWorkT();
  const res = await libraryFetch("/api/watches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(t("watchConfigFailed"));
  const json = (await res.json()) as { watch: WatchBindingViewV1 };
  return json.watch;
}

export async function patchWatchBinding(
  id: string,
  patch: {
    enabled?: boolean;
    schedule?: WatchBindingViewV1["schedule"];
  },
): Promise<WatchBindingViewV1> {
  const t = getWorkT();
  const res = await libraryFetch(`/api/watches/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(t("watchSettingsFailed"));
  const json = (await res.json()) as { watch: WatchBindingViewV1 };
  return json.watch;
}

export async function fetchWatchDelta(
  id: string,
  signal?: AbortSignal,
): Promise<DigestDeltaV1> {
  const t = getWorkT();
  const res = await libraryFetch(`/api/watches/${encodeURIComponent(id)}/delta`, {
    signal,
  });
  if (!res.ok) throw new Error(t("changesFailed"));
  const json = (await res.json()) as { delta: DigestDeltaV1 };
  return json.delta;
}
