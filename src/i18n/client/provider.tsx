"use client";

import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { libraryFetch } from "@/components/api";
import { formatFor } from "../core/format";
import {
  isLocaleState,
  type LocaleState,
  type Preference,
  type RenderSeed,
} from "../core/locale";
import type { Namespace, Pack } from "../registry";

type ClientLocale = RenderSeed & {
  saving: boolean;
  savePreference: (next: Preference) => Promise<LocaleState>;
};
export const LocaleContext = createContext<ClientLocale>({
  preference: "system",
  locale: "zh-CN",
  nowMs: 0,
  saving: false,
  savePreference: async () => {
    throw Error("Missing LocaleProvider");
  },
});

export function useLocale() {
  return useContext(LocaleContext);
}
export function useFormat() {
  return formatFor(useLocale().locale);
}

async function readState(init?: RequestInit) {
  const response = await libraryFetch("/api/ui-locale", {
    cache: "no-store",
    ...init,
  });
  if (!response.ok) throw Error("LOCALE_SAVE_FAILED");
  const result: unknown = await response.json();
  if (!isLocaleState(result)) throw Error("LOCALE_SAVE_FAILED");
  return result;
}

export function LocaleProvider({
  seed,
  children,
}: {
  seed: RenderSeed;
  children: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [writing, setWriting] = useState(false);
  const inFlight = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    function reconcile() {
      void readState()
        .then((state) => {
          if (
            state.preference !== seed.preference ||
            state.locale !== seed.locale
          )
            router.refresh();
        })
        .catch(() => {});
    }
    function restored(event: PageTransitionEvent) {
      if (event.persisted) reconcile();
    }
    window.addEventListener("pageshow", restored);
    try {
      channel.current = new BroadcastChannel("openfolio:ui-locale");
      channel.current.onmessage = reconcile;
    } catch {
      /* Private browsing can disable channels. */
    }
    return () => {
      window.removeEventListener("pageshow", restored);
      channel.current?.close();
      channel.current = null;
    };
  }, [router, seed.locale, seed.preference]);

  const savePreference = useCallback(
    async (preference: Preference) => {
      if (inFlight.current) throw Error("LOCALE_SAVE_PENDING");
      inFlight.current = true;
      setWriting(true);
      try {
        await readState({
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ preference }),
        });
        // Verify a browser accepted the persistent cookie before refreshing RSC.
        const committed = await readState();
        if (committed.preference !== preference)
          throw Error("LOCALE_SAVE_FAILED");
        startTransition(() => router.refresh());
        channel.current?.postMessage("refresh");
        return committed;
      } finally {
        inFlight.current = false;
        setWriting(false);
      }
    },
    [router],
  );
  const value = useMemo(
    () => ({ ...seed, saving: writing || pending, savePreference }),
    [seed, writing, pending, savePreference],
  );
  return (
    <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
  );
}

type Packs = Partial<{ [N in Namespace]: Pack<N> }>;
export const MessagesContext = createContext<Packs>({});
export function MessagesScope<N extends Namespace>({
  pack,
  children,
}: {
  pack: Pack<N>;
  children: ReactNode;
}) {
  const parent = useContext(MessagesContext);
  const merged = useMemo(
    () => ({ ...parent, [pack.ns]: pack }),
    [parent, pack],
  );
  return (
    <MessagesContext.Provider value={merged}>
      {children}
    </MessagesContext.Provider>
  );
}
