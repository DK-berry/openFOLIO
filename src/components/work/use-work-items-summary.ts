"use client";

import { useSyncExternalStore } from "react";
import useSWR from "swr";
import { fetchWorkItems } from "./work-list";

export const WORK_ITEMS_SWR_KEY = "/api/work-items";
const DEFAULT_REFRESH_MS = 20_000;
const DEDUPING_INTERVAL_MS = 5_000;

function subscribeVisibility(callback: () => void) {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", callback);
  return () => document.removeEventListener("visibilitychange", callback);
}

function getDocumentVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}

/**
 * Shared single-source SWR subscription for `/api/work-items`.
 * Consolidates workspace toolbar, Steward drawer, and WorkItemsView polling
 * with unified deduplication and automatic pause when the tab is hidden.
 */
export function useWorkItemsSummary(refreshMs = DEFAULT_REFRESH_MS) {
  const visible = useSyncExternalStore(
    subscribeVisibility,
    getDocumentVisible,
    () => true,
  );
  return useSWR(WORK_ITEMS_SWR_KEY, () => fetchWorkItems(), {
    shouldRetryOnError: false,
    dedupingInterval: DEDUPING_INTERVAL_MS,
    refreshInterval: visible ? refreshMs : 0,
    refreshWhenHidden: false,
    revalidateOnFocus: true,
  });
}
