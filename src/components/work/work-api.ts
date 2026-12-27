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
import { libraryFetch } from "../api";

export const MAX_EVIDENCE_PAPERS = 12;
export const MAX_EVIDENCE_COLUMNS = 3;

export const DEFAULT_WORK_BUDGET = {
  maxCalls: MAX_EVIDENCE_PAPERS,
  maxTokens: 32_000,
  allowExternalModel: false,
} as const;

export const PRESET_EVIDENCE_COLUMNS: Array<WorkColumnSpecV1> = [
  { id: "core_method", label: "核心方法", guidance: "提炼研究设计与主要技术路径" },
  {
    id: "evidence_eval",
    label: "关键证据与结果",
    guidance: "记录核心实验、样本或实证结论",
  },
  {
    id: "limitations",
    label: "局限与适用边界",
    guidance: "标出作者陈述的限制条件与待补空白",
  },
  {
    id: "dataset_setting",
    label: "数据与实验设定",
    guidance: "记录数据集、基准或观测条件",
  },
  {
    id: "reproducibility",
    label: "开源与可复现线索",
    guidance: "代码、数据或材料可得性说明",
  },
];

export const WORK_TEMPLATE_LABELS: Record<WorkTemplateV1, string> = {
  evidence_table: "跨篇证据表",
  delta_digest: "增量跟进摘要",
};

export const WORK_STATE_META: Record<
  WorkItemStateV1,
  { label: string; tone: "progress" | "warning" | "success" | "neutral" | "danger" }
> = {
  queued: { label: "排队中", tone: "neutral" },
  running: { label: "进行中", tone: "progress" },
  needs_you: { label: "待你拍板", tone: "warning" },
  partial: { label: "部分完成", tone: "warning" },
  delivered: { label: "已交付", tone: "success" },
  cancelled: { label: "已取消", tone: "neutral" },
  failed: { label: "执行失败", tone: "danger" },
};

export const WORK_STEP_STATE_LABELS: Record<WorkStepStateV1, string> = {
  pending: "待开始",
  running: "执行中",
  waiting_gate: "等待拍板",
  succeeded: "已完成",
  skipped: "已跳过",
  failed: "失败",
  unknown: "状态待同步",
};

export const CELL_STATUS_META: Record<
  EvidenceCellV1["status"],
  { label: string; tone: "verified" | "review" | "missing" | "edited" | "stale" }
> = {
  verified: { label: "已核对原文", tone: "verified" },
  needs_review: { label: "待核对", tone: "review" },
  missing: { label: "缺口", tone: "missing" },
  user_edited: { label: "人工修订", tone: "edited" },
  stale: { label: "已过期", tone: "stale" },
};

export const PDF_ROW_STATUS_LABELS: Record<EvidenceRowV1["pdfStatus"], string> = {
  parsed: "全文已解析",
  abstract_only: "仅摘要",
  scan_no_text: "扫描版未提取",
  missing_pdf: "缺 PDF",
  removed: "已移出文库",
};

export const METERING_CONFIDENCE_LABELS: Record<
  WorkUsageSummaryV1["meteringConfidence"],
  string
> = {
  exact: "精确计量",
  estimated: "估算用量",
  unknown: "未计量",
};

export const CHANNEL_CLASS_LABELS: Record<WorkUsageSummaryV1["channelClass"], string> = {
  local_only: "仅本地整理",
  configured_provider: "已配置模型",
};

export const WATCH_SOURCE_LABELS: Record<WatchBindingViewV1["sourceType"], string> = {
  library_view: "文献视图",
  direction: "研究方向",
  work_artifact: "工单成果",
};

export const WATCH_SCHEDULE_LABELS: Record<WatchBindingViewV1["schedule"], string> = {
  daily: "每日检查",
  weekly: "每周检查",
  on_change: "变更时触发",
};

export const DELTA_CHANGE_LABELS: Record<
  DigestDeltaV1["items"][number]["changeType"],
  { label: string; tone: "added" | "ready" | "accepted" | "removed" | "gap" }
> = {
  added: { label: "新增", tone: "added" },
  pdf_ready: { label: "补齐原文", tone: "ready" },
  field_accepted: { label: "待核对已确认", tone: "accepted" },
  removed: { label: "已移出", tone: "removed" },
  gap: { label: "缺口", tone: "gap" },
};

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
    title: input.title.trim().slice(0, 120) || "未命名科研工单",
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

export type WorkItemsListResponse = {
  items: WorkItemSnapshotV1[];
  openGateCount: number;
};

export async function fetchWorkItems(
  signal?: AbortSignal,
): Promise<WorkItemsListResponse> {
  const res = await libraryFetch("/api/work-items", { signal });
  if (res.status === 404) {
    return { items: [], openGateCount: 0 };
  }
  if (!res.ok) throw new Error("无法加载科研工单列表");
  const json = (await res.json()) as Partial<WorkItemsListResponse>;
  const items = Array.isArray(json.items) ? json.items : [];
  const openGateCount =
    typeof json.openGateCount === "number"
      ? json.openGateCount
      : items.reduce((sum, item) => sum + item.openGates.length, 0);
  return { items, openGateCount };
}

export async function createWorkItem(
  payload: CreateWorkItemRequestV1,
): Promise<{ item: WorkItemSnapshotV1; deduplicated: boolean }> {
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
    const msg =
      typeof json.error === "string"
        ? json.error
        : (json.error?.message ?? "发起科研工单失败，请检查配置后重试");
    throw new Error(msg);
  }
  return { item: json.item, deduplicated: Boolean(json.deduplicated) };
}

export async function fetchWorkItemDetail(
  id: string,
  signal?: AbortSignal,
): Promise<{ item: WorkItemSnapshotV1; artifact?: EvidenceTableArtifactV1 }> {
  const res = await libraryFetch(`/api/work-items/${encodeURIComponent(id)}`, {
    signal,
  });
  if (!res.ok) throw new Error("无法载入工单详情");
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
    const errText =
      typeof json.error === "string"
        ? json.error
        : (json.error?.message ?? "决策提案已有更新，已为你刷新最新内容，请重新确认。");
    return {
      conflict: true,
      error: errText,
      currentRevision: json.currentRevision,
      currentPlanRev: json.currentPlanRev,
    };
  }

  if (!res.ok || !json.item || !json.gate) {
    const msg =
      typeof json.error === "string"
        ? json.error
        : (json.error?.message ?? "提交决策失败，请重试");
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
  const res = await libraryFetch(`/api/work-items/${encodeURIComponent(itemId)}/cancel`, {
    method: "POST",
  });
  if (!res.ok) throw new Error("取消工单失败，请重试");
  const json = (await res.json()) as { item: WorkItemSnapshotV1 };
  return json.item;
}

export async function fetchWorkArtifact(
  artifactId: string,
  signal?: AbortSignal,
): Promise<EvidenceTableArtifactV1> {
  const res = await libraryFetch(
    `/api/work-artifacts/${encodeURIComponent(artifactId)}`,
    { signal },
  );
  if (!res.ok) throw new Error("无法加载结构化成果");
  const json = (await res.json()) as { artifact: EvidenceTableArtifactV1 };
  return json.artifact;
}

export async function fetchArtifactSource(
  artifactId: string,
  ordinal: number,
  signal?: AbortSignal,
): Promise<{ source: CellSourceV1; excerpt?: string }> {
  const res = await libraryFetch(
    `/api/work-artifacts/${encodeURIComponent(artifactId)}/sources/${encodeURIComponent(String(ordinal))}`,
    { signal },
  );
  if (!res.ok) throw new Error("无法读取原文溯源片段");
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
  // Direct links cannot send the session header required by the export route.
  const response = await libraryFetch(workArtifactExportUrl(artifactId, format));
  if (!response.ok) throw new Error("导出失败，请刷新文库后重试");
  const link = document.createElement("a");
  const url = URL.createObjectURL(await response.blob());
  try {
    link.href = url;
    link.download = format === "csv" ? "evidence.csv" : "evidence.md";
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function fetchWatches(signal?: AbortSignal): Promise<WatchBindingViewV1[]> {
  const res = await libraryFetch("/api/watches", { signal });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error("无法加载订阅列表");
  const json = (await res.json()) as { watches?: WatchBindingViewV1[] };
  return Array.isArray(json.watches) ? json.watches : [];
}

export async function previewWatchScope(input: {
  sourceType: WatchBindingViewV1["sourceType"];
  sourceId: string;
  name?: string;
}): Promise<{ valid: boolean; matchedCount: number; reason?: string }> {
  const res = await libraryFetch("/api/watches/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    return { valid: false, matchedCount: 0, reason: "暂无法预览该范围，请稍后重试" };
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
  const res = await libraryFetch("/api/watches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("创建订阅失败，请检查配置");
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
  const res = await libraryFetch(`/api/watches/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error("更新订阅设置失败");
  const json = (await res.json()) as { watch: WatchBindingViewV1 };
  return json.watch;
}

export async function fetchWatchDelta(
  id: string,
  signal?: AbortSignal,
): Promise<DigestDeltaV1> {
  const res = await libraryFetch(`/api/watches/${encodeURIComponent(id)}/delta`, {
    signal,
  });
  if (!res.ok) throw new Error("无法读取最新变更差量");
  const json = (await res.json()) as { delta: DigestDeltaV1 };
  return json.delta;
}
