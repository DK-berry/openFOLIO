import { z } from "zod";
import { id } from "./domain";
import { fingerprint } from "./research-assistant-v2";

const version = z.int().positive();
const uniqueIds = z
  .array(id)
  .max(5)
  .refine((ids) => new Set(ids).size === ids.length);
const binding = {
  gateId: id,
  revision: version,
  planRev: version,
  draftRev: z.int().nonnegative(),
  previewDigest: fingerprint,
};

export const researchGate = z
  .strictObject({
    ...binding,
    itemId: id,
    state: z.enum(["open", "resolved", "expired", "cancelled"]),
    expiresAt: z.iso.datetime(),
    template: z.enum(["field_watch", "reading_plan"]),
    selectableIds: uniqueIds,
  })
  .refine((g) =>
    g.template === "reading_plan" ? g.draftRev > 0 : g.draftRev === 0 && !g.selectableIds.length,
  );

const decision = z.strictObject({ ...binding, requestId: id });
export const researchDecision = z.discriminatedUnion("choice", [
  decision.extend({ choice: z.literal("apply_selected"), selectedIds: uniqueIds.min(1) }),
  decision.extend({ choice: z.literal("activate_watch") }),
  decision.extend({ choice: z.literal("discard") }),
]);
export type ResearchGate = z.infer<typeof researchGate>;
export type ResearchDecision = z.infer<typeof researchDecision>;

// Closed projection for polling clients. Never stream a raw tool payload.
const opaque = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const event = z.strictObject({
  v: z.literal(2),
  seq: version,
  itemId: opaque,
  planRev: version,
  draftRev: version.optional(),
  at: z.iso.datetime(),
  refs: z
    .strictObject({
      artifactId: opaque.optional(),
      gateId: opaque.optional(),
      receiptId: opaque.optional(),
    })
    .optional(),
});
function progress<K extends string, M extends string>(kind: K, key: M) {
  return event.extend({
    kind: z.literal(kind),
    messageKey: z.literal(key),
    params: z.strictObject({}),
  });
}
const count = z.int().nonnegative();
export const researchEvent = z.discriminatedUnion("kind", [
  progress("queued", "work.queued"),
  progress("selection_frozen", "work.selectionFrozen").extend({
    params: z.strictObject({ selected: count.max(30) }),
  }),
  progress("step_completed", "work.stepCompleted"),
  progress("evidence_gap", "work.evidenceGap").extend({
    params: z.strictObject({ missing: version }),
  }),
  progress("draft_ready", "work.planReady").extend({
    draftRev: version,
    params: z
      .strictObject({ selected: count.max(30), recommended: count.max(5), missing: count.max(5) })
      .refine((p) => p.recommended <= p.selected && p.recommended + p.missing === 5),
  }),
  progress("needs_you", "work.needsYou"),
  progress("rule_activated", "work.ruleActivated"),
  progress("slot_missed", "work.slotMissed").extend({
    params: z.strictObject({ coalesced: version }),
  }),
  progress("recovered", "work.recovered"),
  progress("degraded", "work.degraded"),
  progress("partial", "work.partial"),
  progress("delivered", "work.delivered"),
  progress("effect_applied", "work.effectApplied"),
  progress("effect_undone", "work.effectUndone"),
  progress("cancelled", "work.cancelled"),
  progress("failed", "work.failed"),
]);
export type ResearchEvent = z.infer<typeof researchEvent>;
