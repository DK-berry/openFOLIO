"use client";

import { useLocale } from "@/i18n/client/provider";
import type { Locale } from "@/i18n/core/locale";
import { createT } from "@/i18n/core/translate";
import type { Translator } from "@/i18n/core/types";
import type { InterestFacet, InterestSignalKind } from "@/shared/interests";
import type { Spec } from "./spec";
import zh from "./zh-CN";
import en from "./en-US";

export type InterestsTranslator = Translator<Spec>;

const translators: Record<Locale, InterestsTranslator> = {
  "zh-CN": createT<Spec>("zh-CN", zh),
  "en-US": createT<Spec>("en-US", en),
};

export function useInterestsT(overrideLocale?: Locale): {
  locale: Locale;
  t: InterestsTranslator;
} {
  const ctx = useLocale();
  const locale = overrideLocale ?? ctx.locale;
  return { locale, t: translators[locale] };
}

export function getFacetLabel(facet: InterestFacet, t: InterestsTranslator): string {
  switch (facet) {
    case "problem":
      return t("facetProblem");
    case "model":
      return t("facetModel");
    case "data":
      return t("facetData");
    case "experiment":
      return t("facetExperiment");
    case "formula":
      return t("facetFormula");
    case "finding":
      return t("facetFinding");
  }
}

export function getSignalKindLabel(
  kind: InterestSignalKind,
  t: InterestsTranslator,
): string {
  switch (kind) {
    case "save_reason":
      return t("signalSaveReason");
    case "save_paper":
      return t("signalSavePaper");
    case "dismiss_paper":
      return t("signalDismissPaper");
    case "desk_collect":
      return t("signalDeskCollect");
    case "manual_boost":
      return t("signalManualBoost");
    case "manual_mute":
      return t("signalManualMute");
    case "figure_zoom":
      return t("signalFigureZoom");
    case "formula_revisit":
      return t("signalFormulaRevisit");
    case "passage_select":
      return t("signalPassageSelect");
    case "view_dwell":
      return t("signalViewDwell");
  }
}

export { zh as interestsZhCN, en as interestsEnUS };
