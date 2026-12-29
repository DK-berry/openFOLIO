import { useCallback, useLayoutEffect, useRef } from "react";
import useSWRInfinite from "swr/infinite";
import { useT } from "@/i18n/client/use-t";
import { TaggedRadarListSchema } from "@/server/deadlines/schemas";
import { RADAR_PAGE_SIZE, radarPageMeta } from "@/shared/radar-feed-contract";
import type { z } from "zod";
import { useDesk } from "../desk/provider";
import { privateLookup } from "../library/library-session";
import { formatHttpErrorMessage, libraryFetch } from "../api";

export type TaggedRadarFeedItem = z.infer<typeof TaggedRadarListSchema>[number];

type Page = {
  items: TaggedRadarFeedItem[];
  meta: z.infer<typeof radarPageMeta>;
};

export function parseRadarFeedMetaHeader(
  rawHeader: string | null,
  itemCount: number,
): z.infer<typeof radarPageMeta> {
  const fallback: z.infer<typeof radarPageMeta> = {
    total: itemCount,
    lowCount: 0,
    pageSize: Math.max(RADAR_PAGE_SIZE, itemCount),
    hasMore: false,
    nextCursor: null,
  };
  if (!rawHeader || !rawHeader.trim()) return fallback;
  try {
    const parsed = radarPageMeta.safeParse(JSON.parse(rawHeader));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

async function fetchPage(
  url: string,
  session: string,
  invalidResponseMessage: (status: number) => string,
  signal?: AbortSignal,
): Promise<Page> {
  const { path, headers } = await privateLookup(session, url);
  const response = await libraryFetch(path, {
    headers,
    cache: "no-store",
    signal,
  });
  let json: unknown;
  let hasJson = false;
  try {
    const raw = await response.text();
    if (raw.trim()) {
      json = JSON.parse(raw) as unknown;
      hasJson = true;
    }
  } catch {
    hasJson = false;
  }
  if (!response.ok) {
    throw new Error(
      formatHttpErrorMessage(response.status, hasJson ? json : undefined),
    );
  }
  if (!hasJson) {
    throw new Error(invalidResponseMessage(response.status));
  }
  const items = TaggedRadarListSchema.parse(json);
  return {
    items,
    meta: parseRadarFeedMetaHeader(
      response.headers.get("X-Folio-Feed-Meta"),
      items.length,
    ),
  };
}

export function useRadarPages(url: string | null, refreshFirstPage = false) {
  const t = useT("triage");
  const { session } = useDesk();
  const inflightRef = useRef<Map<string, AbortController>>(new Map());
  const scopeRef = useRef<{ url: string | null; session: string }>({
    url,
    session,
  });
  // SWR starts the next filter's request in a layout effect. Dispose of the
  // previous filter when url/session actually changes (before SWR fetches the
  // new scope), without aborting the initial mount under React Strict Mode.
  useLayoutEffect(() => {
    if (scopeRef.current.url !== url || scopeRef.current.session !== session) {
      for (const ctrl of inflightRef.current.values()) ctrl.abort();
      inflightRef.current.clear();
      scopeRef.current = { url, session };
    }
  }, [url, session]);
  const key = useCallback(
    (index: number, previous: Page | null) => {
      if (!url || index === 0) return url;
      if (!previous?.meta.nextCursor) return null;
      return `${url}&cursor=${encodeURIComponent(previous.meta.nextCursor)}`;
    },
    [url],
  );

  return useSWRInfinite(
    key,
    async (path: string) => {
      inflightRef.current.get(path)?.abort();
      const controller = new AbortController();
      inflightRef.current.set(path, controller);
      try {
        return await fetchPage(
          path,
          session,
          (status) => t("invalidServerResponse", { status }),
          controller.signal,
        );
      } finally {
        if (inflightRef.current.get(path) === controller) {
          inflightRef.current.delete(path);
        }
      }
    },
    {
      revalidateFirstPage: refreshFirstPage,
      revalidateOnFocus: false,
      shouldRetryOnError: false,
    },
  );
}
