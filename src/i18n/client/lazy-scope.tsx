"use client";

import { use, useContext, Suspense, type ReactNode } from "react";
import type { Namespace, Pack } from "../registry";
import type { Locale } from "../core/locale";
import { load } from "../server/load";
import { MessagesContext, MessagesScope, useLocale } from "./provider";

// Use inside a deferred client module. The suspense resource is independent
// of any library, with at most two entries per namespace.
const resources = new Map<string, Promise<Pack<Namespace>>>();
function resource<N extends Namespace>(locale: Locale, ns: N) {
  const key = locale + ":" + ns;
  const cached = resources.get(key);
  if (cached) return cached as Promise<Pack<N>>;
  const promise = load(locale, ns).catch((error) => {
    resources.delete(key);
    throw error;
  });
  resources.set(key, promise);
  return promise;
}
function Ready<N extends Namespace>({
  ns,
  children,
}: {
  ns: N;
  children: ReactNode;
}) {
  const pack = use(resource(useLocale().locale, ns));
  return <MessagesScope pack={pack}>{children}</MessagesScope>;
}
export function LazyScope<N extends Namespace>({
  ns,
  children,
  fallback = null,
}: {
  ns: N;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const { locale } = useLocale();
  const existing = useContext(MessagesContext)[ns];
  if (existing && existing.locale === locale) {
    return <>{children}</>;
  }
  return (
    <Suspense fallback={fallback}>
      <Ready ns={ns}>{children}</Ready>
    </Suspense>
  );
}
