"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  getClientPref,
  hydrateClientPrefs,
  seedClientPrefs,
  setClientPref,
  subscribeClientPref,
} from "@/lib/client-prefs";
import {
  formatThemeCookie,
  THEME_COOKIE,
  type ClientPrefs,
} from "@/shared/client-prefs";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "folio-theme";
export const DEFAULT_THEME: ThemePreference = "light";

export const THEME_INIT_SCRIPT = `(function(){try{var d=document.documentElement;var p=null;try{p=localStorage.getItem("${THEME_STORAGE_KEY}");}catch(e){}if(p!=="light"&&p!=="dark"&&p!=="system"){var m=document.cookie.match(/(?:^|;\\s*)${THEME_COOKIE}=(light|dark|system)(?:;|$)/);if(m)p=m[1];}if(p!=="light"&&p!=="dark"&&p!=="system"){var a=d.dataset.themePref;if(a==="light"||a==="dark"||a==="system")p=a;}if(p!=="light"&&p!=="dark"&&p!=="system")p="${DEFAULT_THEME}";var r=p==="system"?(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):p;d.dataset.theme=r;d.dataset.themePref=p;d.style.colorScheme=r;}catch(e){var d=document.documentElement;d.dataset.theme="${DEFAULT_THEME}";d.dataset.themePref="${DEFAULT_THEME}";d.style.colorScheme="${DEFAULT_THEME}";}})();`;

type ThemeContextValue = {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setTheme: (next: ThemePreference) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

const themeListeners = new Set<() => void>();

export function parseThemePreference(raw: unknown): ThemePreference | null {
  if (raw === "light" || raw === "dark" || raw === "system") return raw;
  return null;
}

function readStoredTheme(fallback: ThemePreference = DEFAULT_THEME): ThemePreference {
  if (typeof window === "undefined") return fallback;
  return getClientPref("theme", fallback);
}

function subscribeTheme(listener: () => void) {
  themeListeners.add(listener);
  const unsubClientPref = subscribeClientPref("theme", listener);
  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key === THEME_STORAGE_KEY) {
      listener();
    }
  }
  window.addEventListener("storage", onStorage);
  return () => {
    themeListeners.delete(listener);
    unsubClientPref();
    window.removeEventListener("storage", onStorage);
  };
}

function emitThemeChange() {
  for (const listener of themeListeners) listener();
}

function getSystemDarkSnapshot(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function subscribeSystemDark(listener: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", listener);
  return () => mq.removeEventListener("change", listener);
}

let switchingTimer: ReturnType<typeof setTimeout> | null = null;

function applyThemeToDocument(
  preference: ThemePreference,
  resolved: ResolvedTheme,
  animate: boolean,
) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (animate) {
    root.dataset.themeSwitching = "true";
    if (switchingTimer) clearTimeout(switchingTimer);
    switchingTimer = setTimeout(() => {
      delete root.dataset.themeSwitching;
      switchingTimer = null;
    }, 220);
  }
  root.dataset.theme = resolved;
  root.dataset.themePref = preference;
  root.style.colorScheme = resolved;
}

export function ThemeProvider({
  children,
  initialTheme = DEFAULT_THEME,
  initialPrefs,
}: {
  children: ReactNode;
  initialTheme?: ThemePreference;
  initialPrefs?: ClientPrefs;
}) {
  useEffect(() => {
    if (initialPrefs) {
      seedClientPrefs(initialPrefs);
    }
    void hydrateClientPrefs();
  }, [initialPrefs]);

  const theme = useSyncExternalStore(
    subscribeTheme,
    () => readStoredTheme(initialTheme),
    () => initialTheme,
  );
  const systemDark = useSyncExternalStore(
    subscribeSystemDark,
    getSystemDarkSnapshot,
    () => false,
  );

  const resolvedTheme: ResolvedTheme =
    theme === "system" ? (systemDark ? "dark" : "light") : theme;

  const setTheme = useCallback((next: ThemePreference) => {
    const valid = parseThemePreference(next);
    if (!valid) return;
    setClientPref("theme", valid);
    try {
      document.cookie = formatThemeCookie(valid, {
        secure:
          typeof window !== "undefined" &&
          window.location?.protocol === "https:",
      });
    } catch {
      // Ignore cookie write failures in restricted environments.
    }
    const nextResolved: ResolvedTheme =
      valid === "system" ? (getSystemDarkSnapshot() ? "dark" : "light") : valid;
    applyThemeToDocument(valid, nextResolved, true);
    emitThemeChange();
  }, []);

  useEffect(() => {
    applyThemeToDocument(theme, resolvedTheme, false);
  }, [theme, resolvedTheme]);

  // Listen for programmatic theme switching (e.g., Wave 2 Harness Assistant)
  useEffect(() => {
    function handleSetThemeEvent(event: Event) {
      const detail =
        event instanceof CustomEvent
          ? (event.detail as { theme?: unknown } | null)
          : null;
      const requested = parseThemePreference(detail?.theme);
      if (requested) {
        setTheme(requested);
      }
    }
    window.addEventListener("folio:set-theme", handleSetThemeEvent);
    return () =>
      window.removeEventListener("folio:set-theme", handleSetThemeEvent);
  }, [setTheme]);

  const contextValue = useMemo(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme],
  );

  return (
    <ThemeContext.Provider value={contextValue}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      theme: DEFAULT_THEME,
      resolvedTheme: "light",
      setTheme: () => {},
    };
  }
  return ctx;
}
