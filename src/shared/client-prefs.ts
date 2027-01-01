import { z } from "zod";

export const THEME_COOKIE = "of_theme";
export const THEME_STORAGE_KEY = "folio-theme";
export const DEFAULT_THEME: ThemePref = "light";

export const THEME_INIT_SCRIPT = `(function(){try{var d=document.documentElement;var ok=function(v){return v==="light"||v==="dark"||v==="system";};var p=null;if(d.dataset.themeSource==="server"&&ok(d.dataset.themePref))p=d.dataset.themePref;if(!ok(p)){var m=document.cookie.match(/(?:^|;\\s*)${THEME_COOKIE}=(light|dark|system)(?:;|$)/);if(m)p=m[1];}if(!ok(p)&&ok(d.dataset.themePref)&&d.dataset.themePref!=="${DEFAULT_THEME}")p=d.dataset.themePref;if(!ok(p)){try{p=localStorage.getItem("${THEME_STORAGE_KEY}");}catch(e){}}if(!ok(p)&&ok(d.dataset.themePref))p=d.dataset.themePref;if(!ok(p))p="${DEFAULT_THEME}";var r=p==="system"?(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):p;d.dataset.theme=r;d.dataset.themePref=p;d.style.colorScheme=r;}catch(e){var d=document.documentElement;d.dataset.theme="${DEFAULT_THEME}";d.dataset.themePref="${DEFAULT_THEME}";d.style.colorScheme="${DEFAULT_THEME}";}})();`;

export const themePrefSchema = z.enum(["light", "dark", "system"]);
export const libraryViewModeSchema = z.enum(["compact", "cards", "gallery"]);
export const readerPaperToneSchema = z.enum(["soft", "original"]);
export const triageViewModeSchema = z.enum(["swipe", "list"]);
export const highlightColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const ignoredUpdateVersionSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?$/)
  .max(48)
  .nullable();
export const dismissedMigrationNoticeIdSchema = z.uuid().nullable();

// Strict low-sensitivity UI preference allowlist. Never store secrets,
// credentials, tokens, or private paper content in this object.
export const clientPrefsSchema = z.strictObject({
  theme: themePrefSchema.optional(),
  ignoredUpdateVersion: ignoredUpdateVersionSchema.optional(),
  libraryViewMode: libraryViewModeSchema.optional(),
  readerPaperTone: readerPaperToneSchema.optional(),
  lastHighlightColor: highlightColorSchema.optional(),
  echoEnabled: z.boolean().optional(),
  onboardingDismissed: z.boolean().optional(),
  triageViewMode: triageViewModeSchema.optional(),
  dismissedMigrationNoticeId: dismissedMigrationNoticeIdSchema.optional(),
});

export const clientPrefsPatchSchema = clientPrefsSchema.refine(
  (value) => Object.keys(value).length > 0,
  { message: "At least one preference field is required" },
);

export const clientPrefsEnvelopeSchema = z.strictObject({
  version: z.literal(1),
  prefs: clientPrefsSchema,
});

export type ThemePref = z.infer<typeof themePrefSchema>;
export type LibraryViewModePref = z.infer<typeof libraryViewModeSchema>;
export type ReaderPaperTonePref = z.infer<typeof readerPaperToneSchema>;
export type TriageViewModePref = z.infer<typeof triageViewModeSchema>;
export type ClientPrefs = z.infer<typeof clientPrefsSchema>;
export type ClientPrefsPatch = z.infer<typeof clientPrefsPatchSchema>;
export type ClientPrefKey = keyof ClientPrefs;
export type ClientPrefValue<K extends ClientPrefKey> = Exclude<
  ClientPrefs[K],
  undefined
>;

export function parseThemeCookieValue(raw: unknown): ThemePref | null {
  const parsed = themePrefSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function parseThemeCookieHeader(
  cookieHeader: string | null | undefined,
): ThemePref | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(THEME_COOKIE + "=")) continue;
    const value = trimmed.slice(THEME_COOKIE.length + 1);
    return parseThemeCookieValue(value);
  }
  return null;
}

export function formatThemeCookie(
  theme: ThemePref,
  options?: { secure?: boolean },
): string {
  return `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${
    options?.secure ? "; Secure" : ""
  }`;
}
