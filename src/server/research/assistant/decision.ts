import { researchDecision, researchGate, type ResearchGate } from "@/shared/research-decisions-v2";
import type { FieldWatchSpec, ReadingDraft, RecentSelection } from "@/shared/research-assistant-v2";
import { watchCalendar } from "./calendar";
import { previewField, type ScopeInput } from "./scope";
import { taskImpact, type TaskProjection } from "./effects";
import { validateDraft } from "./draft";
import { fingerprintOf } from "./identity";
import type { recommend } from "./plan";

export function planPreview(
  snapshot: RecentSelection,
  choices: ReturnType<typeof recommend>,
  draft: ReadingDraft,
  current: TaskProjection,
) {
  const plan = validateDraft(snapshot, choices, draft);
  const impact = taskImpact(snapshot.libraryScope, plan, current);
  return {
    impact,
    binding: {
      planRev: plan.planRev,
      template: "reading_plan" as const,
      draftRev: plan.draftRev,
      selectableIds: plan.rows.map((r) => r.rowId),
      previewDigest: fingerprintOf([snapshot.libraryScope, plan, impact]),
    },
  };
}

export function watchPreview(spec: FieldWatchSpec, input: ScopeInput, startsAt: number) {
  const calendar = watchCalendar(spec, startsAt);
  if (input.scheduledDay !== calendar.firstDay) throw Error("SLOT_CHANGED");
  const scope = previewField(spec, input);
  return {
    calendar,
    scope,
    binding: {
      template: "field_watch" as const,
      draftRev: 0,
      selectableIds: [] as string[],
      previewDigest: fingerprintOf([input.libraryScope, calendar, scope.previewDigest]),
    },
  };
}

type Owner = { libraryScope: string };
type Current = Owner &
  Pick<
    ResearchGate,
    "itemId" | "planRev" | "draftRev" | "previewDigest" | "template" | "selectableIds"
  > & { now: number };
type Receipt = { requestId: string; digest: string };

// Only input is client data. The endpoint supplies the current library,
// refreshed preview, stored gate and any durable receipt under one writer lock.
// Persist gate consumption, business effects and the returned receipt together.
export function decide(
  stored: ResearchGate & Owner,
  current: Current,
  input: unknown,
  committed?: Receipt,
) {
  const { libraryScope, ...publicGate } = stored;
  const gate = researchGate.parse(publicGate);
  const d = researchDecision.parse(input);
  if (
    !libraryScope ||
    libraryScope !== current.libraryScope ||
    gate.itemId !== current.itemId ||
    gate.gateId !== d.gateId
  )
    throw Error("CONFLICT");
  const receipt = {
    requestId: d.requestId,
    digest: fingerprintOf([libraryScope, current.itemId, d]),
  };
  if (committed) {
    if (committed.requestId !== receipt.requestId || committed.digest !== receipt.digest)
      throw Error("CONFLICT");
    return { action: "none" as const, deduplicated: true, receipt, selectedIds: [] };
  }
  if (
    gate.state !== "open" ||
    !Number.isSafeInteger(current.now) ||
    current.now >= Date.parse(gate.expiresAt) ||
    gate.revision !== d.revision ||
    gate.planRev !== d.planRev ||
    current.planRev !== d.planRev ||
    gate.draftRev !== d.draftRev ||
    current.draftRev !== d.draftRev ||
    gate.previewDigest !== d.previewDigest ||
    current.previewDigest !== d.previewDigest ||
    gate.template !== current.template ||
    gate.selectableIds.length !== current.selectableIds.length ||
    gate.selectableIds.some((value, i) => value !== current.selectableIds[i])
  )
    throw Error("CONFLICT");
  if (d.choice === "activate_watch" && gate.template !== "field_watch")
    throw Error("INVALID_CHOICE");
  if (
    d.choice === "apply_selected" &&
    (gate.template !== "reading_plan" ||
      d.selectedIds.some((row) => !gate.selectableIds.includes(row)))
  )
    throw Error("INVALID_CHOICE");
  return {
    action: d.choice,
    deduplicated: false,
    receipt,
    selectedIds: d.choice === "apply_selected" ? d.selectedIds : [],
  };
}
