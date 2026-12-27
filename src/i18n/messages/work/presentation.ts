import type { Translator } from "@/i18n/core/types";
import type { GateViewV1, WorkStepViewV1 } from "@/shared/work-items-v1";
import type { Spec } from "./spec";

export function stepLabel(step: WorkStepViewV1, t: Translator<Spec>) {
  switch (step.kind) {
    case "plan": return t("planStep");
    case "retrieve": return t("retrieveStep");
    case "digest": return t("digestStep");
    case "verify": return t("verifyStep");
    case "assemble": return t("assembleStep");
    case "extract": {
      const match = /^extract:(\d+)$/.exec(step.stepKey);
      return match ? t("extractStep", { index: Number(match[1]) + 1 }) : step.label;
    }
  }
}

// The persisted decision still contains its original human-readable receipt.
// Only project the active controls into the current locale, keeping option IDs.
export function gapDecision(t: Translator<Spec>, misses: number) {
  return {
    title: t("acceptTitle"),
    question: t("acceptPrompt"),
    impactSummary: t("acceptImpact", { count: misses }),
    options: [
      { id: "deliver_with_gaps", label: t("acceptGaps"), description: t("acceptHint") },
      { id: "retry", label: t("retryGate"), description: t("retryGateHint"), recommended: true },
      { id: "cancel", label: t("cancelGate"), destructive: true },
    ],
  } satisfies Pick<GateViewV1, "title" | "question" | "impactSummary" | "options">;
}

export function presentGate(gate: GateViewV1, t: Translator<Spec>): GateViewV1 {
  if (gate.stepKey !== "assemble" || !gate.options.some(o => o.id === "deliver_with_gaps"))
    return gate;
  const copy = gapDecision(t, gate.missingPaperCount ?? 0);
  return {
    ...gate,
    title: copy.title,
    question: copy.question,
    impactSummary: gate.missingPaperCount === undefined ? gate.impactSummary : copy.impactSummary,
    options: gate.options.map(option => {
      const match = copy.options.find(item => item.id === option.id);
      return match ? { ...option, label: match.label, description: match.description } : option;
    }),
  };
}
