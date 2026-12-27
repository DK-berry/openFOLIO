"use client";

import { useLocale } from "@/i18n/client/provider";
import { createT } from "@/i18n/core/translate";
import { documentLocale } from "@/i18n/core/locale";
import type { Spec } from "@/i18n/messages/work/spec";
import zh from "@/i18n/messages/work/zh-CN";
import en from "@/i18n/messages/work/en-US";

const translators = {
  "zh-CN": createT<Spec>("zh-CN", zh),
  "en-US": createT<Spec>("en-US", en),
};

export function useWorkT() {
  return translators[useLocale().locale];
}

// Imperative browser actions outside React retain the locale of this document.
export function getWorkT() {
  return translators[documentLocale()];
}
