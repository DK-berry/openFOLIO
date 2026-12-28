import { z } from "zod";
import { id } from "./domain";
import {
  draftCommand,
  fingerprint,
  readingPlanSpec,
  recentSelection,
} from "./research-assistant-v2";
import { researchDecision } from "./research-decisions-v2";
import { researchSnapshot } from "./research-work-v2";

export const newPlan = z.strictObject({
  v: z.literal(2),
  template: z.literal("reading_plan"),
  requestId: id,
  spec: readingPlanSpec,
});
const member = z
  .strictObject({
    id: z.uuid(),
    role: z.enum(["author_goal", "author_result"]),
    direction: z.enum(["question", "positive", "negative", "mixed"]),
  })
  .refine((m) => (m.role === "author_goal") === (m.direction === "question"));
export const reviewGroups = z
  .array(
    z
      .strictObject({
        relation: z.enum(["independent", "confirmed"]),
        question: z.string().trim().min(1).max(300),
        members: z.array(member).min(1).max(30),
      })
      .refine((g) =>
        g.relation === "independent" ? g.members.length === 1 : g.members.length >= 2,
      ),
  )
  .min(1)
  .max(30)
  .refine((gs) => {
    const ids = gs.flatMap((g) => g.members.map((m) => m.id));
    return ids.length <= 30 && ids.length === new Set(ids).size;
  });

const positive = z.int().positive();
const uniqueRows = z
  .array(id)
  .max(5)
  .refine((a) => a.length === new Set(a).size);
export const planBinding = z.strictObject({
  gateId: z.uuid(),
  revision: positive,
  planRev: positive,
  draftRev: positive,
  previewDigest: fingerprint,
});
const request = z.strictObject({ v: z.literal(2), expectedSeq: positive });
const mutation = request.extend({ requestId: id });
export const planAction = z.discriminatedUnion("kind", [
  mutation.extend({ kind: z.literal("refresh") }),
  mutation.extend({
    kind: z.literal("preview"),
    groups: reviewGroups,
    supersede: planBinding.optional(),
  }),
  request.extend({ kind: z.literal("edit"), command: draftCommand, binding: planBinding }),
  mutation.extend({ kind: z.literal("undo_draft"), binding: planBinding }),
  mutation.extend({ kind: z.literal("select"), binding: planBinding, selectedIds: uniqueRows }),
  request.extend({
    kind: z.literal("submit"),
    permitId: z.uuid(),
    decision: researchDecision.options[0],
  }),
  mutation.extend({ kind: z.literal("discard") }),
  mutation.extend({ kind: z.literal("undo_commit"), receiptId: z.uuid() }),
]);
export type PlanAction = z.infer<typeof planAction>;
export const planPermit = z.strictObject({
  permitId: z.uuid(),
  selectedIds: uniqueRows.min(1),
  submitRequestId: z.uuid(),
});
export const planCommit = z
  .strictObject({
    mode: z.literal("live"),
    receiptId: z.uuid(),
    requestId: id,
    committedRowIds: uniqueRows.min(1),
    created: z.int().nonnegative(),
    reused: z.int().nonnegative(),
    canUndo: z.boolean(),
    undone: z.boolean(),
    undoneCount: z.int().nonnegative(),
    preservedCount: z.int().nonnegative(),
    rows: z
      .array(
        z.strictObject({
          rowId: id,
          paperId: id,
          taskId: id,
          action: z.enum(["create", "reuse"]),
          outcome: z.enum(["pending", "removed", "changed", "done", "missing", "reused"]),
        }),
      )
      .min(1)
      .max(5),
  })
  .refine((r) => {
    const removed = r.rows.filter((s) => s.outcome === "removed").length;
    return (
      r.rows.length === r.committedRowIds.length &&
      new Set(r.rows.map((s) => s.taskId)).size === r.rows.length &&
      r.rows.every(
        (s, i) =>
          s.rowId === r.committedRowIds[i] &&
          (r.undone
            ? s.action === "reuse"
              ? s.outcome === "reused"
              : !["reused", "pending"].includes(s.outcome)
            : s.outcome === "pending"),
      ) &&
      r.created === r.rows.filter((s) => s.action === "create").length &&
      r.created + r.reused === r.rows.length &&
      r.canUndo === (!r.undone && r.created > 0) &&
      r.undoneCount === removed &&
      r.preservedCount === (r.undone ? r.rows.length - removed : 0)
    );
  });
export type PlanCommit = z.infer<typeof planCommit>;
export const gapReason = z.enum([
  "no_original",
  "source_changed",
  "attachment_changed",
  "index_unknown",
  "cache_mismatch",
  "identity_conflict",
  "page_mismatch",
  "no_supported_objective",
  "reader_unavailable",
]);
const detail = z.strictObject({
  paperId: id,
  rowId: id.optional(),
  originalValid: z.boolean(),
  groupSupported: z.boolean(),
  selectable: z.boolean(),
  selected: z.boolean(),
  reason: z
    .union([
      gapReason,
      z.enum(["group_changed", "not_approved", "not_recommended", "preview_required", "terminal"]),
    ])
    .nullable(),
});
export const planView = z
  .strictObject({
    snapshot: researchSnapshot.refine((s) => s.template === "reading_plan"),
    nowMs: z.int().nonnegative(),
    cardExpiresAt: z.iso.datetime(),
    cardsValid: z.boolean(),
    previewState: z.enum([
      "absent",
      "open",
      "expired",
      "source_changed",
      "impact_changed",
      "delivered",
      "cancelled",
    ]),
    papers: z
      .array(
        recentSelection
          .unwrap()
          .shape.papers.unwrap()
          .element.unwrap()
          .pick({ id: true, title: true, readStatus: true, createdAt: true }),
      )
      .max(30),
    cards: z
      .array(
        z.strictObject({
          id: z.uuid(),
          paperId: id,
          title: z.string(),
          page: positive,
          pdfSha256: fingerprint,
          pdfVersion: positive,
          quote: z.string(),
          offset: z.int().nonnegative(),
          context: z.strictObject({ before: z.string(), after: z.string() }),
        }),
      )
      .max(30),
    gaps: z.array(z.strictObject({ paperId: id, reason: gapReason })).max(30),
    eligibility: z.array(detail).max(30),
    includedPaperIds: z.array(id).max(5),
    count: z.int().min(0).max(5),
    shortfall: z.int().min(0).max(5),
    canUndoDraft: z.boolean(),
    permit: planPermit.nullable(),
    commitResult: planCommit.nullable(),
  })
  .refine(
    (v) =>
      v.count === v.includedPaperIds.length &&
      v.shortfall + v.count === 5 &&
      v.papers.length === v.eligibility.length &&
      (v.previewState === "open") === (v.snapshot.openGates.length === 1) &&
      (v.previewState === "delivered") === (v.commitResult !== null) &&
      (v.previewState === "open" ||
        (!v.permit && !v.canUndoDraft && !v.eligibility.some((e) => e.selectable || e.selected))),
  );
export const planSummary = z.strictObject({
  id: z.uuid(),
  seq: positive,
  phase: z.enum(["open", "delivered", "cancelled"]),
});
export type PlanSummary = z.infer<typeof planSummary>;
export const planList = z.strictObject({
  v: z.literal(2),
  items: z.array(planSummary).max(100),
});
export type PlanList = z.infer<typeof planList>;
export type PlanView = z.infer<typeof planView>;
