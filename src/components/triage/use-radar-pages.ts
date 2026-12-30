import { useCallback, useLayoutEffect, useRef } from "react";
import { useSWRConfig, type Cache, type ScopedMutator } from "swr";
import useSWRInfinite, { unstable_serialize } from "swr/infinite";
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

const writeRevision = new WeakMap<Cache, number>();

// SWR Infinite keeps both the individual cursor pages and a separate array
// for each filter. Its key-filter mutator skips the arrays. Update matching
// rows in both copies without rebuilding ranks, totals or cursor boundaries.
export function commitRadarTriage(
  cache: Cache,
  mutate: ScopedMutator,
  id: string,
  previous: TaggedRadarFeedItem["triageStatus"],
  change: Pick<TaggedRadarFeedItem, "triageStatus" | "savedPaper">,
) {
  writeRevision.set(cache, (writeRevision.get(cache) ?? 0) + 1);
  function patch(page: Page) {
    if (!page.items.some((row) => row.id === id)) return page;
    return { ...page, items: page.items.map((row) => row.id === id ? { ...row, ...change } : row) };
  }
  for (const key of cache.keys()) {
    if (!key.startsWith("/api/radar?") || !key.includes("&arrivalTag=1")) continue;
    const page: Page | undefined = cache.get(key)?.data;
    if (page) {
      const next = patch(page);
      if (next !== page) void mutate(key, next, false);
    }
    if (key.includes("&cursor=")) continue;
    const pagesKey = unstable_serialize(() => key);
    const pages: Page[] | undefined = cache.get(pagesKey)?.data;
    if (!pages) continue;
    const updated = pages.map(patch);
    if (updated.some((next, i) => next !== pages[i])) {
      void mutate(pagesKey, updated, false);
    } else if (key.includes("&status=new&") &&
      (change.triageStatus === "new" || (previous === "new" && pages.at(-1)?.meta.hasMore))) {
      // A restored row may be absent from a newer snapshot, or a removal
      // beyond its last loaded cursor. Only the server knows whether this
      // filter includes it. Refresh that snapshot when next used.
      void mutate(key, undefined, false);
      void mutate(pagesKey, undefined, true);
    }
  }
}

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
  const { cache } = useSWRConfig();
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
        // A response started before a write can repopulate the page cache
        // even when SWR discards the aggregate. Retry only overlapping reads.
        for (;;) {
          const revision = writeRevision.get(cache);
          const page = await fetchPage(
            path,
            session,
            (status) => t("invalidServerResponse", { status }),
            controller.signal,
          );
          controller.signal.throwIfAborted();
          if (revision === writeRevision.get(cache)) return page;
        }
      } finally {
        if (inflightRef.current.get(path) === controller) {
          inflightRef.current.delete(path);
        }
      }
    },
    {
      revalidateFirstPage: refreshFirstPage,
      // A saved paper can leave this queue in another tab while its reader
      // is open, even inside SWR's default two-second deduplication window.
      ...(refreshFirstPage ? { dedupingInterval: 0 } : {}),
      revalidateOnFocus: false,
      shouldRetryOnError: false,
    },
  );
}
