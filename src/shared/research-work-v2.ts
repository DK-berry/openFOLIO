import { z } from "zod";
import { id } from "./domain";
import {
  fieldWatchSpec,
  fingerprint,
  readingDraft,
  scopePreview,
  timeZone,
} from "./research-assistant-v2";
import { researchGate } from "./research-decisions-v2";
import type { WorkItemSnapshotV1, WorkItemStateV1 } from "./work-items-v1";
import { patrolTime } from "./v4";

const state = z.enum([
  "queued",
  "running",
  "needs_you",
  "partial",
  "delivered",
  "cancelled",
  "failed",
] satisfies WorkItemStateV1[]);
const view = z.strictObject({
  v: z.literal(2),
  id,
  state,
  planRev: z.int().positive(),
  latestSeq: z.int().nonnegative(),
  openGates: z.array(researchGate).max(1),
});
const at = z.iso.datetime();
const calendar = z.strictObject({
  zone: timeZone,
  weekday: z.literal(5),
  localTime: patrolTime,
  startsAt: at,
  firstDay: z.iso.date(),
  firstSlot: at,
  lastSlot: at.nullable(),
  endsAtExclusive: at.nullable(),
});
const selection = z.strictObject({
  asOf: at,
  count: z.int().min(0).max(30),
  selectionDigest: fingerprint,
});

const impact = z
  .array(
    z.discriminatedUnion("action", [
      z.strictObject({ rowId: id, action: z.literal("create") }),
      z.strictObject({ rowId: id, action: z.literal("reuse"), taskId: id }),
    ]),
  )
  .max(5);

// Read projection only. A frozen selection, attachment material, receipts
// and library affinity are server state and must not be echoed by clients.
export const researchSnapshot = z
  .discriminatedUnion("template", [
    view.extend({
      template: z.literal("field_watch"),
      spec: fieldWatchSpec,
      calendar,
      scope: scopePreview,
    }),
    view.extend({
      template: z.literal("reading_plan"),
      selection,
      draft: readingDraft.optional(),
      impact: impact.optional(),
    }),
  ])
  .refine((s) => {
    const gate = s.openGates[0];
    if (
      gate &&
      (s.state !== "needs_you" ||
        gate.state !== "open" ||
        gate.itemId !== s.id ||
        gate.planRev !== s.planRev ||
        gate.template !== s.template)
    )
      return false;
    if (s.template === "field_watch") {
      const { spec, scope, calendar: c } = s;
      return (
        c.zone === spec.zone &&
        scope.zone === c.zone &&
        c.localTime === spec.localTime &&
        c.localTime === scope.localTime &&
        c.firstDay === scope.scheduledDay &&
        (spec.termMonths === null) === (c.endsAtExclusive === null) &&
        (c.endsAtExclusive === null) === (c.lastSlot === null)
      );
    }
    if (!s.draft) return !gate && !s.impact;
    const { rows, groups, draftRev, selectionDigest } = s.draft;
    if (
      (gate && !s.impact) ||
      (s.impact &&
        (s.impact.length !== rows.length || s.impact.some((e, i) => e.rowId !== rows[i].rowId))) ||
      s.planRev !== s.draft.planRev ||
      selectionDigest !== s.selection.selectionDigest ||
      groups.flatMap((g) => g.paperIds).length !== s.selection.count
    )
      return false;
    return (
      !gate ||
      (gate.draftRev === draftRev &&
        gate.selectableIds.length === rows.length &&
        rows.every((r, i) => r.rowId === gate.selectableIds[i]))
    );
  });
export type ResearchSnapshot = z.infer<typeof researchSnapshot>;
export type WorkSnapshot = WorkItemSnapshotV1 | ResearchSnapshot;

function problem<C extends string, K extends string>(code: C, key: K) {
  return z.strictObject({
    code: z.literal(code),
    messageKey: z.literal(key),
    retryable: z.literal(false),
    currentRevision: z.int().nonnegative().optional(),
  });
}
export const researchFailure = z.strictObject({
  error: z.discriminatedUnion("code", [
    problem("INVALID_INPUT", "work.invalidInput"),
    problem("UNSUPPORTED_WORK_VERSION", "work.unsupportedVersion"),
    problem("FORBIDDEN", "work.forbidden"),
    problem("NOT_FOUND", "work.notFound"),
    problem("CONFLICT", "work.conflict"),
    problem("SOURCE_CHANGED", "work.sourceChanged"),
    problem("SCOPE_CHANGED", "work.scopeChanged"),
    problem("SLOT_CHANGED", "work.slotChanged"),
    problem("SELECTION_CHANGED", "work.selectionChanged"),
    problem("INTERNAL_ERROR", "work.internalError"),
    problem("BUSY", "work.busy").extend({ retryable: z.literal(true) }),
  ]),
});
export type ResearchFailure = z.infer<typeof researchFailure>;
