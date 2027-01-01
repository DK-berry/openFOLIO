"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { libraryFetch } from "@/components/api";
import {
  clientPrefsEnvelopeSchema,
  clientPrefsSchema,
  formatThemeCookie,
  parseThemeCookieHeader,
  type ClientPrefKey,
  type ClientPrefs,
  type ClientPrefValue,
} from "@/shared/client-prefs";

export const CLIENT_PREF_STORAGE_KEYS: Readonly<Record<ClientPrefKey, string>> = {
  theme: "folio-theme",
  ignoredUpdateVersion: "openfolio:ignored-update-version",
  libraryViewMode: "folio-library-view",
  readerPaperTone: "folio:reader-paper-tone",
  lastHighlightColor: "folio:reader-highlight-color",
  echoEnabled: "folio:discover:hide-echo",
  onboardingDismissed: "openfolio:onboarding-dismissed",
  triageViewMode: "folio:triage-view-mode",
  dismissedMigrationNoticeId: "openfolio:dismissed-migration-notice",
};

const SAVE_DEBOUNCE_MS = 220;

let store: ClientPrefs = {};
const dirtyKeys = new Set<ClientPrefKey>();
let pendingPatch: Partial<ClientPrefs> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let hydratePromise: Promise<ClientPrefs> | null = null;
let hydratedOnce = false;
let pagehideInstalled = false;
let storageBridgeInstalled = false;

const listenersByKey = new Map<ClientPrefKey, Set<() => void>>();
const anyListeners = new Set<() => void>();

function notifyKey(key: ClientPrefKey) {
  const set = listenersByKey.get(key);
  if (set) {
    for (const listener of set) listener();
  }
  for (const listener of anyListeners) listener();
}

function notifyAll() {
  for (const set of listenersByKey.values()) {
    for (const listener of set) listener();
  }
  for (const listener of anyListeners) listener();
}

function readLocalValue<K extends ClientPrefKey>(
  key: K,
): ClientPrefValue<K> | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(CLIENT_PREF_STORAGE_KEYS[key]);
    if (raw === null) {
      if (key === "theme" && typeof document !== "undefined") {
        const cookieTheme = parseThemeCookieHeader(document.cookie);
        if (cookieTheme) return cookieTheme as ClientPrefValue<K>;
        const attrTheme = document.documentElement?.dataset?.themePref;
        const parsedAttr = clientPrefsSchema.shape.theme.safeParse(attrTheme);
        if (parsedAttr.success && parsedAttr.data) {
          return parsedAttr.data as ClientPrefValue<K>;
        }
      }
      return undefined;
    }
    switch (key) {
      case "echoEnabled":
        return (raw !== "1") as ClientPrefValue<K>;
      case "onboardingDismissed":
        return (raw === "1") as ClientPrefValue<K>;
      case "ignoredUpdateVersion":
      case "dismissedMigrationNoticeId": {
        if (!raw) return null as ClientPrefValue<K>;
        const parsed = clientPrefsSchema.shape[key].safeParse(raw);
        return parsed.success ? (parsed.data as ClientPrefValue<K>) : undefined;
      }
      default: {
        const parsed = clientPrefsSchema.shape[key].safeParse(raw);
        return parsed.success ? (parsed.data as ClientPrefValue<K>) : undefined;
      }
    }
  } catch {
    return undefined;
  }
}

function writeLocalValue<K extends ClientPrefKey>(
  key: K,
  value: ClientPrefValue<K>,
) {
  if (typeof window === "undefined") return;
  const storageKey = CLIENT_PREF_STORAGE_KEYS[key];
  try {
    if (key === "echoEnabled") {
      window.localStorage.setItem(storageKey, value ? "0" : "1");
    } else if (key === "onboardingDismissed") {
      if (value) window.localStorage.setItem(storageKey, "1");
      else window.localStorage.removeItem(storageKey);
    } else if (value === null) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, String(value));
    }
  } catch {
    // Same-session localStorage is best-effort only.
  }

  if (key === "theme" && typeof document !== "undefined") {
    try {
      const secure = window.location?.protocol === "https:";
      document.cookie = formatThemeCookie(value as ClientPrefValue<"theme">, {
        secure,
      });
    } catch {
      // Ignore cookie write failures in restricted environments.
    }
  }
}

function ensureBrowserBridges() {
  if (typeof window === "undefined") return;
  if (!pagehideInstalled) {
    pagehideInstalled = true;
    window.addEventListener("pagehide", () => {
      if (Object.keys(pendingPatch).length > 0) {
        void flushClientPrefs({ keepalive: true });
      }
    });
  }
  if (!storageBridgeInstalled) {
    storageBridgeInstalled = true;
    window.addEventListener("storage", (event) => {
      if (event.key === null) {
        for (const key of Object.keys(CLIENT_PREF_STORAGE_KEYS) as ClientPrefKey[]) {
          const next = readLocalValue(key);
          if (next !== undefined) {
            (store as Record<string, unknown>)[key] = next;
          }
        }
        notifyAll();
        return;
      }
      for (const [prefKey, storageKey] of Object.entries(
        CLIENT_PREF_STORAGE_KEYS,
      ) as [ClientPrefKey, string][]) {
        if (event.key === storageKey) {
          const next = readLocalValue(prefKey);
          if (next !== undefined) {
            (store as Record<string, unknown>)[prefKey] = next;
          } else {
            delete store[prefKey];
          }
          notifyKey(prefKey);
          break;
        }
      }
    });
  }
}

export function seedClientPrefs(initial: ClientPrefs | null | undefined) {
  if (typeof window === "undefined" || !initial) return;
  const parsed = clientPrefsSchema.safeParse(initial);
  if (!parsed.success) return;
  ensureBrowserBridges();
  let changed = false;
  for (const [k, v] of Object.entries(parsed.data) as [
    ClientPrefKey,
    ClientPrefs[ClientPrefKey],
  ][]) {
    if (v === undefined || dirtyKeys.has(k)) continue;
    let hasExplicitStorage = false;
    try {
      hasExplicitStorage =
        window.localStorage.getItem(CLIENT_PREF_STORAGE_KEYS[k]) !== null;
    } catch {
      hasExplicitStorage = false;
    }
    if (store[k] === undefined && !hasExplicitStorage) {
      (store as Record<string, unknown>)[k] = v;
      writeLocalValue(k, v as ClientPrefValue<typeof k>);
      changed = true;
    } else if (store[k] === undefined) {
      const local = readLocalValue(k);
      if (local !== undefined) {
        (store as Record<string, unknown>)[k] = local;
      }
    }
  }
  if (changed) notifyAll();
}

export async function flushClientPrefs(options?: { keepalive?: boolean }) {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const patch = pendingPatch;
  if (Object.keys(patch).length === 0) return;
  pendingPatch = {};
  if (typeof document === "undefined" || !document.documentElement?.dataset?.librarySession) {
    return;
  }
  try {
    await libraryFetch("/api/ui-preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
      keepalive: options?.keepalive,
      skipLibraryProbe: options?.keepalive,
    });
  } catch {
    // Keep in-memory & localStorage values intact when offline or switching libraries.
  }
}

export function hydrateClientPrefs(options?: { force?: boolean }): Promise<ClientPrefs> {
  if (typeof window === "undefined") return Promise.resolve({ ...store });
  ensureBrowserBridges();
  if (!options?.force && hydratedOnce) {
    return Promise.resolve({ ...store });
  }
  if (!options?.force && hydratePromise) {
    return hydratePromise;
  }
  if (
    typeof document === "undefined" ||
    !document.documentElement?.dataset?.librarySession
  ) {
    return Promise.resolve({ ...store });
  }

  const run: Promise<ClientPrefs> = (async (): Promise<ClientPrefs> => {
    try {
      const res = await libraryFetch("/api/ui-preferences", {
        cache: "no-store",
      });
      if (!res.ok) return { ...store };
      const raw: unknown = await res.json().catch(() => null);
      const parsed = clientPrefsEnvelopeSchema.safeParse(raw);
      if (!parsed.success) return { ...store };
      hydratedOnce = true;
      const changed: ClientPrefKey[] = [];
      for (const [k, v] of Object.entries(parsed.data.prefs) as [
        ClientPrefKey,
        ClientPrefs[ClientPrefKey],
      ][]) {
        if (v === undefined || dirtyKeys.has(k)) continue;
        if (store[k] !== v) {
          (store as Record<string, unknown>)[k] = v;
          changed.push(k);
        }
        writeLocalValue(k, v as ClientPrefValue<typeof k>);
      }
      for (const k of changed) notifyKey(k);
      return { ...store };
    } catch {
      return { ...store };
    }
  })().finally(() => {
    if (hydratePromise === run) hydratePromise = null;
  });
  hydratePromise = run;
  return run;
}

export function getClientPref<K extends ClientPrefKey>(
  key: K,
  fallback: ClientPrefValue<K>,
): ClientPrefValue<K> {
  if (store[key] !== undefined) {
    return store[key] as ClientPrefValue<K>;
  }
  const fromLocal = readLocalValue(key);
  if (fromLocal !== undefined) {
    return fromLocal;
  }
  return fallback;
}

export function setClientPref<K extends ClientPrefKey>(
  key: K,
  value: ClientPrefValue<K>,
): void {
  const checked = clientPrefsSchema.shape[key].safeParse(value);
  if (!checked.success) return;
  const valid = checked.data as ClientPrefValue<K>;
  ensureBrowserBridges();
  dirtyKeys.add(key);
  (store as Record<string, unknown>)[key] = valid;
  writeLocalValue(key, valid);
  notifyKey(key);

  (pendingPatch as Record<string, unknown>)[key] = valid;
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    void flushClientPrefs();
  }, SAVE_DEBOUNCE_MS);
}

export function subscribeClientPref(
  key: ClientPrefKey,
  listener: () => void,
): () => void {
  ensureBrowserBridges();
  let set = listenersByKey.get(key);
  if (!set) {
    set = new Set();
    listenersByKey.set(key, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

export function useClientPref<K extends ClientPrefKey>(
  key: K,
  fallback: ClientPrefValue<K>,
): readonly [ClientPrefValue<K>, (next: ClientPrefValue<K>) => void] {
  useEffect(() => {
    void hydrateClientPrefs();
  }, []);

  const value = useSyncExternalStore(
    useCallback((listener) => subscribeClientPref(key, listener), [key]),
    () => getClientPref(key, fallback),
    () => (store[key] !== undefined ? (store[key] as ClientPrefValue<K>) : fallback),
  );

  const update = useCallback(
    (next: ClientPrefValue<K>) => {
      setClientPref(key, next);
    },
    [key],
  );

  return [value, update] as const;
}

export function resetClientPrefsForTests() {
  store = {};
  dirtyKeys.clear();
  pendingPatch = {};
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  hydratePromise = null;
  hydratedOnce = false;
  listenersByKey.clear();
  anyListeners.clear();
}
