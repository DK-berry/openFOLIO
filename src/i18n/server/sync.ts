import { createT } from "../core/translate";
import type { Locale } from "../core/locale";
import type { Spec } from "../messages/sync/spec";
import zh from "../messages/sync/zh-CN";
import en from "../messages/sync/en-US";

// Sync summaries are used by synchronous repository transactions. Only the
// server imports these catalogs. The workspace streams progress as numbers.
const summaries = {
  "zh-CN": createT<Spec>("zh-CN", zh),
  "en-US": createT<Spec>("en-US", en),
};
export function syncText(locale: Locale) {
  return summaries[locale];
}
