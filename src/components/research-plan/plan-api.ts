import type { z } from "zod";
import {
  LibraryChanged,
  decodeFault,
  libraryFetch,
  readResponseJson,
} from "@/components/api";
import {
  newPlan,
  planAction,
  planList,
  planView,
  type PlanAction,
  type PlanList,
  type PlanView,
} from "@/shared/plan-http-v2";
import type { readingPlanSpec } from "@/shared/research-assistant-v2";
import { researchFailure } from "@/shared/research-work-v2";
import { normalizeFailure } from "./logic";
import type {
  ReadingPlanFailureError,
  ReadingPlanGapReason,
  ReadingPlanPaperMeta,
  ReadingPlanRowDetail,
} from "./types";

export type ReadingPlanSpec = z.infer<typeof readingPlanSpec>;

export const DEFAULT_READING_PLAN_SPEC: ReadingPlanSpec = {
  limit: 30,
  order: "saved_desc",
  groupBy: "question",
  recommendCount: 5,
};

export type PlanApiFetcher = typeof libraryFetch;

export type PlanHttpEnvelope<T> = Readonly<{
  data: T;
  scope: string;
}>;

export class PlanHttpError extends Error {
  readonly status: number;
  readonly reason: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly failure: ReadingPlanFailureError;
  readonly isScopeChanged: boolean;
  readonly isNotFound: boolean;
  readonly isBusy: boolean;

  constructor(options: {
    status: number;
    reason?: string;
    retryAfterSeconds?: number;
    failure: ReadingPlanFailureError;
  }) {
    super(options.failure.code);
    this.name = "PlanHttpError";
    this.status = options.status;
    this.reason = options.reason;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.failure = options.failure;
    this.isScopeChanged = options.status === 412 || options.failure.code === "SCOPE_CHANGED";
    this.isNotFound = options.status === 404 || options.failure.code === "NOT_FOUND";
    this.isBusy = options.status === 503 || options.failure.code === "BUSY";
  }
}

export class PlanTransportError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "PlanTransportError";
    this.status = status;
  }
}

function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get("Retry-After");
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseStructuredFailure(
  status: number,
  body: { ok: true; value: unknown } | { ok: false },
  headers: Headers,
): PlanHttpError | null {
  if (!body.ok) return null;
  const parsed = researchFailure.safeParse(body.value);
  if (parsed.success) {
    const reason = headers.get("X-OpenFOLIO-Reason") ?? undefined;
    return new PlanHttpError({
      status,
      reason,
      retryAfterSeconds: parseRetryAfter(headers),
      failure: parsed.data.error,
    });
  }
  const fault = decodeFault(status, body.value, headers);
  if (fault.code || fault.reason) {
    return new PlanHttpError({
      status,
      reason: fault.reason,
      retryAfterSeconds: parseRetryAfter(headers),
      failure: normalizeFailure(fault.code ?? fault.reason),
    });
  }
  return null;
}

function buildScopeHeaders(scope: string | null | undefined, jsonBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (scope) headers["X-Plan-Scope"] = scope;
  if (jsonBody) headers["Content-Type"] = "application/json";
  return headers;
}

async function callPlanEndpoint<T>(options: {
  path: string;
  method: "GET" | "POST";
  scope?: string | null;
  body?: unknown;
  parse: (value: unknown) => T;
  fetcher?: PlanApiFetcher;
  signal?: AbortSignal;
}): Promise<PlanHttpEnvelope<T>> {
  const fetcher = options.fetcher ?? libraryFetch;
  let response: Response;
  try {
    response = await fetcher(options.path, {
      method: options.method,
      cache: "no-store",
      headers: buildScopeHeaders(options.scope, options.body !== undefined),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof LibraryChanged) {
      throw new PlanHttpError({
        status: 412,
        reason: "SCOPE_CHANGED",
        failure: { code: "SCOPE_CHANGED", messageKey: "work.scopeChanged", retryable: false },
      });
    }
    throw new PlanTransportError(err instanceof Error ? err.message : "Network error");
  }

  const json = await readResponseJson(response);
  if (!response.ok) {
    const structured = parseStructuredFailure(response.status, json, response.headers);
    if (structured) {
      throw structured;
    }
    if (response.status === 412) {
      throw new PlanHttpError({
        status: 412,
        reason: "SCOPE_CHANGED",
        failure: { code: "SCOPE_CHANGED", messageKey: "work.scopeChanged", retryable: false },
      });
    }
    if (response.status === 503) {
      throw new PlanHttpError({
        status: 503,
        reason: "BUSY",
        retryAfterSeconds: parseRetryAfter(response.headers),
        failure: { code: "BUSY", messageKey: "work.busy", retryable: true },
      });
    }
    if (response.status === 404) {
      throw new PlanHttpError({
        status: 404,
        reason: "NOT_FOUND",
        failure: { code: "NOT_FOUND", messageKey: "work.notFound", retryable: false },
      });
    }
    throw new PlanTransportError(`HTTP ${response.status}`, response.status);
  }

  if (!json.ok) {
    throw new PlanTransportError(`Invalid JSON response (${response.status})`, response.status);
  }

  const nextScope = response.headers.get("X-Plan-Scope") ?? options.scope ?? "";
  if (!nextScope) {
    throw new PlanTransportError("Missing X-Plan-Scope header", response.status);
  }

  return {
    data: options.parse(json.value),
    scope: nextScope,
  };
}

export async function listReadingPlans(options?: {
  scope?: string | null;
  fetcher?: PlanApiFetcher;
  signal?: AbortSignal;
}): Promise<PlanHttpEnvelope<PlanList>> {
  return callPlanEndpoint({
    path: "/api/reading-plans",
    method: "GET",
    scope: options?.scope,
    parse: (value) => planList.parse(value),
    fetcher: options?.fetcher,
    signal: options?.signal,
  });
}

export async function createReadingPlan(options: {
  scope: string;
  requestId: string;
  spec?: ReadingPlanSpec;
  fetcher?: PlanApiFetcher;
  signal?: AbortSignal;
}): Promise<PlanHttpEnvelope<PlanView>> {
  const payload = newPlan.parse({
    v: 2,
    template: "reading_plan",
    requestId: options.requestId,
    spec: options.spec ?? DEFAULT_READING_PLAN_SPEC,
  });
  return callPlanEndpoint({
    path: "/api/reading-plans",
    method: "POST",
    scope: options.scope,
    body: payload,
    parse: (value) => planView.parse(value),
    fetcher: options.fetcher,
    signal: options.signal,
  });
}

export async function getReadingPlan(options: {
  scope: string;
  planId: string;
  fetcher?: PlanApiFetcher;
  signal?: AbortSignal;
}): Promise<PlanHttpEnvelope<PlanView>> {
  return callPlanEndpoint({
    path: `/api/reading-plans/${encodeURIComponent(options.planId)}`,
    method: "GET",
    scope: options.scope,
    parse: (value) => planView.parse(value),
    fetcher: options.fetcher,
    signal: options.signal,
  });
}

export async function lookupReadingPlanByRequestId(options: {
  scope: string;
  requestId: string;
  fetcher?: PlanApiFetcher;
  signal?: AbortSignal;
}): Promise<PlanHttpEnvelope<PlanView>> {
  const qs = new URLSearchParams({ requestId: options.requestId });
  return callPlanEndpoint({
    path: `/api/reading-plans?${qs.toString()}`,
    method: "GET",
    scope: options.scope,
    parse: (value) => planView.parse(value),
    fetcher: options.fetcher,
    signal: options.signal,
  });
}

export async function postReadingPlanAction(options: {
  scope: string;
  planId: string;
  action: PlanAction;
  fetcher?: PlanApiFetcher;
  signal?: AbortSignal;
}): Promise<PlanHttpEnvelope<PlanView>> {
  const payload = planAction.parse(options.action);
  return callPlanEndpoint({
    path: `/api/reading-plans/${encodeURIComponent(options.planId)}`,
    method: "POST",
    scope: options.scope,
    body: payload,
    parse: (value) => planView.parse(value),
    fetcher: options.fetcher,
    signal: options.signal,
  });
}

const GAP_REASONS = new Set<ReadingPlanGapReason>([
  "no_original",
  "source_changed",
  "attachment_changed",
  "page_mismatch",
  "cache_mismatch",
  "index_unknown",
  "identity_conflict",
  "no_supported_objective",
  "unclear_objective",
  "no_peer",
  "reader_unavailable",
]);

function asGapReason(value: string | null | undefined): ReadingPlanGapReason | undefined {
  if (!value) return undefined;
  return GAP_REASONS.has(value as ReadingPlanGapReason)
    ? (value as ReadingPlanGapReason)
    : undefined;
}

export type MappedPlanViewProps = Readonly<{
  papers: readonly ReadingPlanPaperMeta[];
  rowDetails: Readonly<Record<string, ReadingPlanRowDetail>>;
  controlledSelectedIds: readonly string[];
  commitResult:
    | Readonly<{
        mode: "live";
        receiptId: string;
        created: number;
        reused: number;
        committedRowIds: readonly string[];
        canUndo: boolean;
        undone: boolean;
        undoneCount: number;
        preservedCount: number;
      }>
    | null;
}>;

/**
 * Projects a validated live V2 `PlanView` onto the controlled display inputs
 * expected by `ReadingPlanPreview` without fabricating any client-side facts.
 */
export function mapPlanViewToPreviewProps(view: PlanView): MappedPlanViewProps {
  const cardByPaperId = new Map(view.cards.map((c) => [c.paperId, c]));
  const eligByPaperId = new Map(view.eligibility.map((e) => [e.paperId, e]));
  const gapByPaperId = new Map(view.gaps.map((g) => [g.paperId, g]));

  const papers: ReadingPlanPaperMeta[] = view.papers.map((p) => {
    const gap = gapByPaperId.get(p.id);
    const elig = eligByPaperId.get(p.id);
    return {
      id: p.id,
      title: p.title,
      readStatus: p.readStatus,
      createdAt: p.createdAt,
      ineligibleReason: gap?.reason ?? asGapReason(elig?.reason),
    };
  });

  const rowDetails: Record<string, ReadingPlanRowDetail> = {};
  for (const row of view.snapshot.draft?.rows ?? []) {
    const card = cardByPaperId.get(row.source.paperId);
    const elig = eligByPaperId.get(row.source.paperId);
    const gap = gapByPaperId.get(row.source.paperId);
    const invalidated =
      view.previewState !== "delivered" &&
      view.previewState !== "cancelled" &&
      Boolean(gap || (elig && !elig.originalValid));
    rowDetails[row.rowId] = {
      reasons: [row.source.sourceKind === "pdf_quote" ? "pdf_verified" : "abstract_fallback"],
      context: card ? { before: card.context.before, after: card.context.after } : undefined,
      pdfVersion: card?.pdfVersion,
      sourceInvalidated: invalidated,
      invalidationReason: invalidated
        ? (gap?.reason ?? asGapReason(elig?.reason) ?? "source_changed")
        : undefined,
    };
  }

  const controlledSelectedIds = view.permit
    ? [...view.permit.selectedIds]
    : view.eligibility
        .filter((e) => e.selected && typeof e.rowId === "string")
        .map((e) => e.rowId!);

  const commitResult = view.commitResult
    ? {
        mode: "live" as const,
        receiptId: view.commitResult.receiptId,
        created: view.commitResult.created,
        reused: view.commitResult.reused,
        committedRowIds: view.commitResult.committedRowIds,
        canUndo: view.commitResult.canUndo,
        undone: view.commitResult.undone,
        undoneCount: view.commitResult.undoneCount,
        preservedCount: view.commitResult.preservedCount,
      }
    : null;

  return {
    papers,
    rowDetails,
    controlledSelectedIds,
    commitResult,
  };
}
