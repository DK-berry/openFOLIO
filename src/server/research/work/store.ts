import type { OutputContext } from "@/i18n/core/locale";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { id } from "@/shared/domain";
import type {
  GateViewV1,
  WorkItemSnapshotV1,
  WorkStepViewV1,
  WorkItemStateV1,
  WorkUsageSummaryV1,
} from "@/shared/work-items-v1";
import type { Repository } from "../../db";
import { noteScope, ownsNoteScope } from "../../db/note-scope";
import { InvalidInput } from "../../http";
import { resolveAiConfig } from "../../ai/provider";

const field = id.refine((key) => !Object.hasOwn(Object.prototype, key) && key !== "prototype");
const unique = (keys: string[]) => new Set(keys).size === keys.length;
export const createRequest = z
  .strictObject({
    requestId: id,
    template: z.enum(["evidence_table", "delta_digest"]),
    title: id.max(200),
    intent: z.string().trim().max(1500),
    paperIds: z.array(id).max(12).refine(unique),
    columns: z
      .array(
        z.strictObject({
          id: field,
          label: id,
          guidance: z.string().trim().max(400).optional(),
        }),
      )
      .min(1)
      .max(3)
      .optional(),
    doneCriteria: z
      .strictObject({
        requirePdfQuotePerPaper: z.boolean().optional(),
        allowDeliveryWithGaps: z.boolean().optional(),
        requiredColumnIds: z.array(field).max(3).refine(unique).optional(),
      })
      .optional(),
    budget: z
      .strictObject({
        maxCalls: z.int().min(0).max(12).optional(),
        maxTokens: z.int().min(0).max(200000).optional(),
        allowExternalModel: z.boolean().optional(),
      })
      .optional(),
    watchId: id.optional(),
  })
  .transform((v, ctx) => {
    const digest = v.template === "delta_digest";
    const columns = v.columns ?? [{ id: "evidence", label: "原文证据" }];
    const keys = columns.map((c) => c.id);
    const required = v.doneCriteria?.requiredColumnIds ?? keys;
    if (
      !unique(keys) ||
      required.some((k) => !keys.includes(k)) ||
      (digest
        ? !v.watchId || v.columns || v.doneCriteria?.requirePdfQuotePerPaper
        : !v.paperIds.length || v.watchId)
    ) {
      ctx.addIssue({ code: "custom", message: "请核对文献、订阅和验收列" });
      return z.NEVER;
    }
    return {
      ...v,
      requestDigest: hash(v),
      defaultEvidenceColumn: v.columns === undefined,
      columns,
      doneCriteria: {
        requirePdfQuotePerPaper: v.doneCriteria?.requirePdfQuotePerPaper ?? false,
        allowDeliveryWithGaps: v.doneCriteria?.allowDeliveryWithGaps ?? false,
        requiredColumnIds: required,
      },
      budget: {
        maxCalls: v.budget?.maxCalls ?? 0,
        maxTokens: v.budget?.maxTokens ?? 0,
        allowExternalModel: v.budget?.allowExternalModel ?? false,
      },
    };
  });
export const decisionRequest = z.strictObject({
  gateId: id,
  revision: z.int().nonnegative(),
  planRev: z.int().nonnegative(),
  choice: id,
  selectedIds: z.array(id).max(0).optional(),
  requestId: id,
});
export type Spec = z.output<typeof createRequest> & { output?: OutputContext };
export type Item = {
  id: string;
  library_scope: string;
  state: WorkItemStateV1;
  plan_rev: number;
  spec_json: string;
  artifact_id: string | null;
  route_digest: string | null;
  error_summary: string | null;
  created_at: string;
  updated_at: string;
};
export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const now = () => new Date().toISOString();

export function modelRoute(spec: Spec) {
  const { maxCalls, maxTokens, allowExternalModel } = spec.budget;
  if (
    !allowExternalModel ||
    !maxCalls ||
    !maxTokens ||
    spec.template !== "evidence_table" ||
    process.env.FOLIO_DISABLE_LLM === "1"
  )
    return;
  try {
    const config = resolveAiConfig({ role: "reader" });
    if (!config.apiKey && !config.selection && config.provider !== "ollama") return;
    const { provider, model, baseUrl, selection, effort } = config;
    return { config, digest: hash([provider, model, baseUrl, selection?.mode, effort]) };
  } catch {
    return;
  }
}
export function itemById(repo: Repository, id: string) {
  return repo.client.prepare("SELECT * FROM work_items WHERE id=?").get(id) as Item | undefined;
}
export function hold(repo: Repository, item: Item) {
  const reason = repo.client
    .prepare("SELECT reason FROM work_holds WHERE kind='item' AND object_id=?")
    .pluck()
    .get(item.id) as string | undefined;
  if (reason) return reason;
  if (!ownsNoteScope(repo, item.library_scope)) return "文库已更换，请在当前文库新建工单";
  if (repo.client.prepare("SELECT 1 FROM workspace_state WHERE jobs_paused=1").get())
    return "文库后台任务已暂停";
}
export function record(repo: Repository, id: string, kind: string, summary: string) {
  repo.client
    .prepare("INSERT INTO work_events(item_id,kind,summary,created_at) VALUES(?,?,?,?)")
    .run(id, kind, summary, now());
}
export function usage(repo: Repository, item: Item, spec: Spec): WorkUsageSummaryV1 {
  const row = repo.client
    .prepare(
      `SELECT count(*) callsUsed,coalesce(sum(tokens),0) tokensUsed,
 max(state!='settled') uncertain FROM work_usage WHERE item_id=?`,
    )
    .get(item.id) as { callsUsed: number; tokensUsed: number; uncertain: number };
  const { maxCalls, maxTokens } = spec.budget;
  return {
    callsUsed: row.callsUsed,
    tokensUsed: row.tokensUsed,
    maxTokens,
    maxCalls,
    meteringConfidence: row.uncertain ? "unknown" : "exact",
    channelClass: item.route_digest || row.callsUsed ? "configured_provider" : "local_only",
  };
}
export function snapshot(repo: Repository, item: Item): WorkItemSnapshotV1 {
  const spec = JSON.parse(item.spec_json) as Spec;
  const steps = repo.client
    .prepare(
      `SELECT step_key stepKey,kind,label,state,attempt,summary,updated_at updatedAt FROM work_steps WHERE item_id=? ORDER BY position`,
    )
    .all(item.id) as WorkStepViewV1[];
  for (const step of steps) if (!step.summary) delete step.summary;
  const holdReason = hold(repo, item);
  const openGates: GateViewV1[] = holdReason
    ? []
    : repo.client
        .prepare("SELECT view_json FROM work_gates WHERE item_id=? AND state='open'")
        .pluck()
        .all(item.id)
        .map((v) => JSON.parse(String(v)));
  return {
    id: item.id,
    title: spec.title,
    template: spec.template,
    intent: spec.intent,
    doneCriteria: spec.doneCriteria,
    state: item.state,
    planRev: item.plan_rev,
    paperCount: spec.paperIds.length,
    completedSteps: steps.filter((s) => s.state === "succeeded" || s.state === "skipped")
      .length,
    totalSteps: steps.length,
    steps,
    usage: usage(repo, item, spec),
    openGates,
    latestArtifactId: item.artifact_id ?? undefined,
    holdReason,
    errorSummary: item.error_summary ?? undefined,
    createdAt: item.created_at,
    updatedAt: item.updated_at,
  };
}
export function enqueue(repo: Repository, spec: Spec) {
  const db = repo.client;
  return db
    .transaction(() => {
      const digest = spec.requestDigest;
      const prior = db
        .prepare("SELECT * FROM work_items WHERE request_id=?")
        .get(spec.requestId) as
        (Item & { request_hash: string; receipt_json: string }) | undefined;
      if (prior) {
        if (prior.request_hash !== digest || !ownsNoteScope(repo, prior.library_scope))
          throw new InvalidInput("请求编号已使用", undefined, 409);
        return {
          item: JSON.parse(prior.receipt_json) as WorkItemSnapshotV1,
          deduplicated: true,
        };
      }
      if (
        spec.watchId &&
        !db
          .prepare(
            "SELECT 1 FROM watch_bindings w WHERE w.id=? AND enabled=1 AND NOT EXISTS (SELECT 1 FROM work_holds WHERE kind='watch' AND object_id=w.id)",
          )
          .get(spec.watchId)
      )
        throw new InvalidInput("请指定当前文库中已启用的订阅");
      if (spec.paperIds.some((id) => !repo.getPaper(id)))
        throw new InvalidInput("文献已移除，请刷新后重试");
      const id = randomUUID(),
        date = now();
      db.prepare(
        `INSERT INTO work_items(id,request_id,request_hash,library_scope,spec_json,state,route_digest,created_at,updated_at) VALUES(?,?,?,?,?,'queued',?,?,?)`,
      ).run(
        id,
        spec.requestId,
        digest,
        noteScope(repo),
        JSON.stringify(spec),
        modelRoute(spec)?.digest ?? null,
        date,
        date,
      );
      const en = spec.output?.locale === "en-US";
      const steps: [WorkStepViewV1["kind"], string][] = [
        ["plan", en ? "Check acceptance criteria" : "核对验收要求"],
        ["retrieve", en ? "Find local sources" : "定位本地来源"],
      ];
      if (spec.template === "delta_digest") steps.push(["digest", en ? "Summarize unread changes" : "整理未读变化"]);
      else
        spec.paperIds.forEach((_, i) =>
          steps.push(["extract", en ? `Extract evidence from paper ${i + 1}` : "提取文献 " + (i + 1) + " 的证据"]),
        );
      steps.push(["verify", en ? "Verify sources" : "逐项核实来源"], ["assemble", en ? "Create deliverable" : "生成交付物"]);
      const insert = db.prepare(
        "INSERT INTO work_steps(item_id,step_key,position,kind,label,state,updated_at) VALUES(?,?,?,?,?,'pending',?)",
      );
      steps.forEach(([kind, label], i) =>
        insert.run(id, kind === "extract" ? "extract:" + (i - 2) : kind, i, kind, label, date),
      );
      record(repo, id, "queued", en ? "Task queued" : "已登记工单");
      const item = snapshot(repo, itemById(repo, id)!);
      db.prepare("UPDATE work_items SET receipt_json=? WHERE id=?").run(
        JSON.stringify(item),
        id,
      );
      return { item, deduplicated: false };
    })
    .immediate();
}
