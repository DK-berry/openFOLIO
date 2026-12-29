"use client";

import { createElement, Fragment, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import type { RadarFeedItem } from "@/shared";
import type { FeedPerspective } from "../feed-i18n";

/**
 * Unified Line D (`D.md`) integration adapter.
 *
 * Cross-module exit uses ONLY `folio:interest-signal` (never a second event).
 * Business mutations (`save`, `dismiss`, `snooze`, `restore`, `undo`, `desk`)
 * are recorded once on the backend by D after business success — A NEVER emits
 * `save_paper`, `dismiss_paper`, or `desk_collect` here to avoid double counting.
 *
 * A emits ONLY genuine fine-grained feed interactions:
 * - `figure_zoom`: explicit zoom on a figure/table (never mere horizontal swipe)
 * - `formula_revisit`: 2nd+ deliberate revisit of a formula item (`revisitCount >= 2`)
 * - `view_dwell`: real >= 4000ms visible dwell on a non-overview perspective
 */
export type InterestSignalKind =
  | "figure_zoom"
  | "formula_revisit"
  | "view_dwell";

export type InterestTargetKind =
  | "figure"
  | "table"
  | "formula"
  | "text"
  | "experiment"
  | "module"
  | "model"
  | "selection"
  | "area"
  | "paper";

export type InterestSignalDetail = {
  signalKind: InterestSignalKind;
  paperId?: string;
  radarItemId?: string;
  page?: number;
  kind?: InterestTargetKind;
  view?: FeedPerspective;
  concepts?: string[];
  hintText?: string;
  attachment?: string;
  anchorId?: string;
  rect?: { x: number; y: number; width: number; height: number };
  revisitCount?: number;
  dwellMs?: number;
  sourceSurface: "triage" | "feed_card" | "library";
  temporarySessionId?: string;
  occurredAt: number;
};

export const MIN_VIEW_DWELL_MS = 4000;

function trimHintText(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  return clean.length <= 160 ? clean : clean.slice(0, 159).trimEnd() + "…";
}

function sanitizeConcepts(concepts?: readonly string[]): string[] | undefined {
  if (!concepts?.length) return undefined;
  const out = [...new Set(concepts.map((c) => c.trim().slice(0, 80)).filter(Boolean))].slice(0, 6);
  return out.length ? out : undefined;
}

/**
 * Validates and dispatches a single `folio:interest-signal` CustomEvent
 * strictly matching D.md's contract. Returns null if rejected by guardrails.
 */
export function emitFeedInterestSignal(
  input: Omit<InterestSignalDetail, "occurredAt"> & { occurredAt?: number },
): InterestSignalDetail | null {
  if (!input.paperId && !input.radarItemId) return null;

  if (input.signalKind === "view_dwell") {
    if (!input.view || input.view === "overview") return null;
    if (typeof input.dwellMs !== "number" || input.dwellMs < MIN_VIEW_DWELL_MS) {
      return null;
    }
  }

  if (input.signalKind === "formula_revisit") {
    if (typeof input.revisitCount !== "number" || input.revisitCount < 2) {
      return null;
    }
  }

  const hasVerifiedPage =
    Boolean(input.attachment?.trim()) &&
    typeof input.page === "number" &&
    Number.isSafeInteger(input.page) &&
    input.page >= 1;

  const detail: InterestSignalDetail = {
    signalKind: input.signalKind,
    ...(input.paperId ? { paperId: input.paperId } : {}),
    ...(input.radarItemId ? { radarItemId: input.radarItemId } : {}),
    ...(hasVerifiedPage
      ? {
          page: input.page,
          attachment: input.attachment!.trim(),
          ...(input.rect ? { rect: input.rect } : {}),
        }
      : {}),
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.view ? { view: input.view } : {}),
    ...(sanitizeConcepts(input.concepts)
      ? { concepts: sanitizeConcepts(input.concepts) }
      : {}),
    ...(trimHintText(input.hintText)
      ? { hintText: trimHintText(input.hintText) }
      : {}),
    ...(input.anchorId ? { anchorId: input.anchorId } : {}),
    ...(typeof input.revisitCount === "number"
      ? { revisitCount: input.revisitCount }
      : {}),
    ...(typeof input.dwellMs === "number"
      ? { dwellMs: Math.round(input.dwellMs) }
      : {}),
    sourceSurface: input.sourceSurface,
    ...(input.temporarySessionId
      ? { temporarySessionId: input.temporarySessionId }
      : {}),
    occurredAt: input.occurredAt ?? Date.now(),
  };

  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<InterestSignalDetail>("folio:interest-signal", {
        detail,
      }),
    );
  }
  return detail;
}

// ---------------------------------------------------------------------------
// Single Integration Slots for Line D Embeddable Components (Zero Extra Listeners)
// ---------------------------------------------------------------------------

export type RecommendationExplainProps = {
  radarItemId?: string;
  paperId?: string;
  item: Pick<
    RadarFeedItem,
    "id" | "title" | "matchedDirectionIds" | "recommendReason" | "aiScore"
  >;
  directionNames: string[];
  perspective: FeedPerspective;
  compact?: boolean;
};

export type SaveReasonPickerSlotProps = {
  paperId?: string;
  radarItemId?: string;
  compact?: boolean;
};

type InterestHostComponent = ComponentType<Record<string, never>>;
type RecommendationExplainerComponent = ComponentType<RecommendationExplainProps>;
type SaveReasonPickerComponent = ComponentType<SaveReasonPickerSlotProps>;

let registeredInterestHost: InterestHostComponent | null = null;
let registeredExplainer: RecommendationExplainerComponent | null = null;
let registeredReasonPicker: SaveReasonPickerComponent | null = null;

const slotListeners = new Set<() => void>();
function notifySlots() {
  for (const l of slotListeners) l();
}
function subscribeSlots(listener: () => void) {
  slotListeners.add(listener);
  return () => {
    slotListeners.delete(listener);
  };
}

/** Merge hook: wire D's `<InterestSignalHost />` / `<TriageInterestBar />` once. */
export function registerFeedInterestHost(component: InterestHostComponent | null) {
  registeredInterestHost = component;
  notifySlots();
}

/** Merge hook: wire D's `<InterestExplanationBadge />`. */
export function registerRecommendationExplainer(
  component: RecommendationExplainerComponent | null,
) {
  registeredExplainer = component;
  notifySlots();
}

/** Merge hook: wire D's `<InterestReasonPicker />`. */
export function registerSaveReasonPicker(
  component: SaveReasonPickerComponent | null,
) {
  registeredReasonPicker = component;
  notifySlots();
}

export function FeedInterestHostSlot() {
  const Host = useSyncExternalStore(
    subscribeSlots,
    () => registeredInterestHost,
    () => null,
  );
  if (!Host) return null;
  return createElement(Host);
}

export function RecommendationExplainSlot({
  fallback,
  ...props
}: RecommendationExplainProps & { fallback?: ReactNode }) {
  const Explainer = useSyncExternalStore(
    subscribeSlots,
    () => registeredExplainer,
    () => null,
  );
  if (Explainer) return createElement(Explainer, props);
  return createElement(Fragment, null, fallback ?? null);
}

export function SaveReasonSlot(props: SaveReasonPickerSlotProps) {
  const Picker = useSyncExternalStore(
    subscribeSlots,
    () => registeredReasonPicker,
    () => null,
  );
  if (!Picker) return null;
  return createElement(Picker, props);
}
