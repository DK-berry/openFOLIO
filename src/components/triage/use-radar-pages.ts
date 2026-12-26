import { useCallback } from "react";
import useSWRInfinite from "swr/infinite";
import { TaggedRadarListSchema } from "@/server/deadlines/schemas";
import { RADAR_PAGE_SIZE, radarPageMeta } from "@/shared/radar-feed-contract";
import type { z } from "zod";
import { useDesk } from "../desk/provider";
import { privateLookup } from "../library/library-session";
import { formatHttpErrorMessage } from "../api";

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

async function fetchPage(url: string, session: string): Promise<Page> {
  const { path, headers } = await privateLookup(session, url);
  const response = await fetch(path, { headers, cache: "no-store" });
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
    throw new Error(
      `服务端返回了无效响应（HTTP ${response.status}），请稍后重试`,
    );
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
  const { session } = useDesk();
  const key = useCallback(
    (index: number, previous: Page | null) => {
      if (!url || index === 0) return url;
      if (!previous?.meta.nextCursor) return null;
      return `${url}&cursor=${encodeURIComponent(previous.meta.nextCursor)}`;
    },
    [url],
  );

  return useSWRInfinite(key, (path: string) => fetchPage(path, session), {
    revalidateFirstPage: refreshFirstPage,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
}
