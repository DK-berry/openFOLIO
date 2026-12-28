"use client";

import { useLocale } from "@/i18n/client/provider";
import type { Locale } from "@/i18n/core/locale";
import { createT } from "@/i18n/core/translate";
import type { Translator } from "@/i18n/core/types";
import type { Spec } from "./spec";
import zh from "./zh-CN";
import en from "./en-US";

export type ReadingPlanSpec = Spec;
export type ReadingPlanTranslator = Translator<Spec>;

const translators: Record<Locale, ReadingPlanTranslator> = {
  "zh-CN": createT<Spec>("zh-CN", zh),
  "en-US": createT<Spec>("en-US", en),
};

export function getReadingPlanTranslator(locale: Locale): ReadingPlanTranslator {
  return translators[locale];
}

export function useReadingPlanT(overrideLocale?: Locale): {
  locale: Locale;
  t: ReadingPlanTranslator;
} {
  const ctx = useLocale();
  const locale = overrideLocale ?? ctx.locale;
  return { locale, t: translators[locale] };
}

export { zh as readingPlanZhCN, en as readingPlanEnUS };
