"use client";

import { createElement, type ComponentType } from "react";

/**
 * Contract aligned with C.md (`folio:explore`).
 * Temporary exploration sessions stay strictly in memory and never write
 * long-term user preferences.
 */
export type FeedExploreKind =
  | "figure"
  | "table"
  | "formula"
  | "text"
  | "experiment"
  | "module"
  | "model"
  | "selection"
  | "area";

export type FeedExploreRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type FeedExploreDetail = {
  paperId: string;
  page?: number;
  attachment?: string;
  kind: FeedExploreKind;
  text?: string;
  caption?: string;
  rect?: FeedExploreRect;
  temporarySessionId?: string;
};

const MAX_EXPLORE_CUE_CHARS = 240;

let sessionCounter = 0;

export function createTemporaryExploreSessionId(): string {
  sessionCounter += 1;
  return `feed-explore-${Date.now().toString(36)}-${sessionCounter}`;
}

/**
 * Sanitize local explore cue so full abstracts or full-page concatenations
 * are never dispatched (per C.md contract).
 */
export function sanitizeExploreCue(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return undefined;
  if (compact.length <= MAX_EXPLORE_CUE_CHARS) return compact;
  // Take at most the first concise sentence / clause within limit
  const firstSentence = compact.match(/^.{12,220}?[.!?。！？](?:\s|$)/)?.[0]?.trim();
  if (firstSentence && firstSentence.length <= MAX_EXPLORE_CUE_CHARS) {
    return firstSentence;
  }
  return compact.slice(0, MAX_EXPLORE_CUE_CHARS - 1).trimEnd() + "…";
}

export function buildFeedExploreDetail(input: {
  paperId: string;
  kind: FeedExploreKind;
  page?: number;
  attachment?: string;
  text?: string | null;
  caption?: string | null;
  rect?: FeedExploreRect;
  temporarySessionId?: string;
}): FeedExploreDetail {
  const hasVerifiedSource =
    Boolean(input.attachment?.trim()) &&
    typeof input.page === "number" &&
    Number.isSafeInteger(input.page) &&
    input.page >= 1;

  const text = sanitizeExploreCue(input.text);
  const caption = sanitizeExploreCue(input.caption);
  const detail: FeedExploreDetail = {
    paperId: input.paperId,
    kind: input.kind,
    temporarySessionId:
      input.temporarySessionId ?? createTemporaryExploreSessionId(),
  };

  if (hasVerifiedSource) {
    detail.page = input.page;
    detail.attachment = input.attachment!.trim();
    if (input.rect) detail.rect = input.rect;
  }
  if (text) detail.text = text;
  if (caption) detail.caption = caption;
  return detail;
}

let Host: ComponentType<Record<string, never>>;

export function registerFeedExploreHost(host: typeof Host) {
  Host = host;
}

/**
 * Dispatches C.md's `folio:explore` CustomEvent on window.
 * Returns the normalized detail payload so callers and tests can inspect it.
 */
export function dispatchFeedExplore(
  input: Parameters<typeof buildFeedExploreDetail>[0],
): FeedExploreDetail {
  const detail = buildFeedExploreDetail(input);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<FeedExploreDetail>("folio:explore", {
        detail,
        cancelable: true,
      }),
    );
  }
  return detail;
}

export function FeedExploreHostSlot() {
  return createElement(Host);
}
