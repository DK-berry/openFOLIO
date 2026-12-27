export const locales = ["zh-CN", "en-US"] as const;
export type Locale = (typeof locales)[number];
export type Preference = Locale | "system";
export type LocaleState = Readonly<{ preference: Preference; locale: Locale }>;
export type RenderSeed = LocaleState & Readonly<{ nowMs: number }>;
export type OutputContext = Readonly<{ locale: Locale; promptVersion: 1 }>;
export const htmlLang = { "zh-CN": "zh-CN", "en-US": "en" } as const;
export const localeCookie = "of_locale";
export const isLocale = (value: unknown): value is Locale =>
  value === "zh-CN" || value === "en-US";

export function isLocaleState(value: unknown): value is LocaleState {
  if (!value || typeof value !== "object") return false;
  const { preference, locale } = value as Partial<LocaleState>;
  return isLocale(locale) && (preference === "system" || preference === locale);
}

// Preserve preference order at equal weights. Only explicit supported language
// ranges participate, a wildcard never forces an English UI.
export function negotiate(header?: string | null): Locale {
  let best: Locale = "zh-CN",
    quality = 0;
  for (const item of header?.split(",") ?? []) {
    const range =
      /^\s*(zh|en)(?:-[a-z0-9]{1,8})*\s*(?:;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(
        item,
      );
    if (!range) continue;
    const q = Number(range[2] ?? 1);
    if (q > quality) {
      quality = q;
      best = range[1].toLowerCase() === "en" ? "en-US" : "zh-CN";
    }
  }
  return best;
}
export function resolveLocale(
  raw?: string | null,
  header?: string | null,
): LocaleState {
  return isLocale(raw)
    ? { preference: raw, locale: raw }
    : { preference: "system", locale: negotiate(header) };
}
export function documentLocale(): Locale {
  return typeof document !== "undefined" &&
    document.documentElement?.dataset?.locale === "en-US"
    ? "en-US"
    : "zh-CN";
}
