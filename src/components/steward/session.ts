import { useEffect, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import type { z } from "zod";
import { LibraryChanged, libraryFetch, request } from "../api";
import { useDesk } from "../desk/provider";

// A grant, its stream and its receipt all belong to the page that started
// the conversation. A failed check ends that lifetime, even for late retries.
export function createStewardClient(session: string, onExpired: () => void) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  function expire() {
    if (signal.aborted) return;
    lifetime.abort(new LibraryChanged());
    onExpired();
  }
  async function fetcher(path: string, init: RequestInit = {}) {
    signal.throwIfAborted();
    const headers = new Headers(init.headers);
    headers.set("X-Library-Session", session);
    try {
      const response = await libraryFetch(path, {
        ...init,
        headers,
        cache: "no-store",
        signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
      });
      signal.throwIfAborted();
      if (
        response.status === 403 ||
        document.documentElement.dataset.librarySession !== session
      )
        throw new LibraryChanged();
      return response;
    } catch (error) {
      if (error instanceof LibraryChanged) expire();
      throw error;
    }
  }
  return {
    session,
    signal,
    expire,
    fetch: fetcher,
    async request<T>(path: string, schema: z.ZodType<T>, method?: string, data?: unknown) {
      const result = await request(path, schema, method, data, { fetcher });
      signal.throwIfAborted();
      return result;
    },
  };
}

export type StewardClient = ReturnType<typeof createStewardClient>;

// Keep the binding in the host page so closing the drawer cannot reset it.
export function useStewardClient(onExpired?: () => void) {
  const { session } = useDesk();
  const { mutate } = useSWRConfig();
  const [expired, setExpired] = useState(false);
  const [client] = useState(() =>
    createStewardClient(session, () => {
      setExpired(true);
      onExpired?.();
      void mutate(
        (key) => Array.isArray(key) && key[0] === "steward" && key[1] === session,
        undefined,
        { revalidate: false },
      );
    }),
  );
  useEffect(() => {
    if (client.session !== session) client.expire();
  }, [client, session]);
  return expired || client.session !== session ? null : client;
}

export function useStewardResource<T>(
  client: StewardClient,
  path: string | null,
  schema: z.ZodType<T>,
) {
  return useSWR(
    path ? ["steward", client.session, path] : null,
    ([, , url]) => client.request(url, schema),
    {
      // A reconnect can happen immediately after loading the old history.
      dedupingInterval: 0,
      focusThrottleInterval: 0,
      shouldRetryOnError: false,
      keepPreviousData: false,
    },
  );
}
