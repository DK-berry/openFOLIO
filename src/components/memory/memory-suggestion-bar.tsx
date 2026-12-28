"use client";

import { useState } from "react";
import { Pencil, SlidersHorizontal, Sparkles } from "lucide-react";
import { z } from "zod";
import {
  researchMemory,
  type MemorySuggestion,
  type ResearchMemory,
} from "@/shared/research-memory";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useT } from "@/i18n/client/use-t";
import type { Translator } from "@/i18n/core/types";
import type { Spec as MemorySpec } from "@/i18n/messages/memory/spec";
import { ApiFault, LibraryChanged, request } from "../api";
import { notifySuggestionChange } from "./suggestion-updates";
import { useToast } from "../ui/feedback";
import styles from "./memory.module.css";

export const MEMORY_CATEGORY_LABELS: Record<ResearchMemory["category"], string> =
  {
    direction: "研究方向",
    method: "偏爱方法",
    dislike: "不感兴趣",
    venue: "常用刊会",
    reading_style: "精读风格",
  };

export function getMemoryCategoryLabel(
  category: ResearchMemory["category"],
  t: Translator<MemorySpec>,
): string {
  switch (category) {
    case "direction":
      return t("catDirection");
    case "method":
      return t("catMethod");
    case "dislike":
      return t("catDislike");
    case "venue":
      return t("catVenue");
    case "reading_style":
      return t("catReadingStyle");
  }
}

const decideResponse = z.object({
  ok: z.boolean(),
  memory: researchMemory.optional(),
});

export function useSuggestionDraft() {
  return useState<{ id: string; content: string } | null>(null);
}

export type MemorySuggestionBarProps = {
  suggestions: readonly MemorySuggestion[];
  draftState?: ReturnType<typeof useSuggestionDraft>;
  onResolved?: (
    suggestionId: string,
    decision: "accept" | "dismiss" | "unavailable",
    memory?: ResearchMemory,
  ) => void;
};

export function MemorySuggestionBar(props: MemorySuggestionBarProps) {
  if (props.suggestions.length === 0) return null;
  return (
    <LazyScope ns="memory">
      <MemorySuggestionBarBody {...props} />
    </LazyScope>
  );
}

function MemorySuggestionBarBody({
  suggestions,
  draftState,
  onResolved,
}: MemorySuggestionBarProps) {
  const t = useT("memory");
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [sessionChanged, setSessionChanged] = useState(false);
  const localDraft = useSuggestionDraft();
  const [editing, setEditing] = draftState ?? localDraft;

  if (suggestions.length === 0) return null;
  if (sessionChanged) return <p role="alert">{t("suggestionCheckLibrary")}</p>;

  async function decide(
    suggestion: MemorySuggestion,
    decision: "accept" | "dismiss",
    customContent?: string,
  ) {
    if (busyId) return;
    const trimmedCustom = customContent?.trim();
    if (decision === "accept" && customContent !== undefined && !trimmedCustom) {
      return;
    }
    setBusyId(suggestion.id);
    try {
      const payload: { decision: "accept" | "dismiss"; content?: string } = {
        decision,
      };
      if (
        decision === "accept" &&
        trimmedCustom &&
        trimmedCustom !== suggestion.content
      ) {
        payload.content = trimmedCustom;
      }
      const result = await request(
        `/api/memory/suggestions/${encodeURIComponent(suggestion.id)}`,
        decideResponse,
        "POST",
        payload,
      );
      setEditing((cur) => (cur?.id === suggestion.id ? null : cur));
      toast(
        decision === "accept"
          ? suggestion.category === "dislike"
            ? t("suggestionAcceptedDislikeToast")
            : t("suggestionAcceptedToast")
          : t("suggestionDismissedToast"),
      );
      notifySuggestionChange();
      onResolved?.(suggestion.id, decision, result.memory);
    } catch (err) {
      if (
        err instanceof LibraryChanged ||
        (err instanceof ApiFault && err.fault.reason === "LIBRARY_CHANGED")
      ) {
        setEditing(null);
        setSessionChanged(true);
        return;
      }
      if (
        err instanceof ApiFault &&
        err.fault.status === 404 &&
        err.fault.code === "NOT_FOUND"
      ) {
        setEditing((cur) => (cur?.id === suggestion.id ? null : cur));
        toast(t("suggestionUnavailableToast"));
        notifySuggestionChange();
        onResolved?.(suggestion.id, "unavailable");
        return;
      }
      toast(t("suggestionFailedToast"), true);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div
      className={styles.suggestionList}
      role="region"
      aria-label={t("suggestionsRegionAria")}
      data-memory-suggestions="true"
    >
      {suggestions.map((suggestion) => {
        const busy = busyId === suggestion.id;
        const isDislike = suggestion.category === "dislike";
        const isSubtopic = suggestion.scope === "subtopic";
        const isEditing = editing?.id === suggestion.id;

        const headingText = isDislike
          ? isSubtopic
            ? t("headingSubtopicDownrank")
            : t("headingReduceSimilar")
          : t("headingNewMemory", {
              category: getMemoryCategoryLabel(suggestion.category, t),
            });

        const protectionNote = isDislike
          ? suggestion.parentDirection
            ? t("protectionWithParent", { parent: suggestion.parentDirection })
            : t("protectionGeneric")
          : null;

        return (
          <div
            key={suggestion.id}
            className={
              isDislike
                ? `${styles.suggestionBar} ${styles.suggestionBarSubtopic}`
                : styles.suggestionBar
            }
            data-memory-suggestion={suggestion.id}
            data-suggestion-scope={suggestion.scope ?? "default"}
            data-suggestion-category={suggestion.category}
          >
            <div className={styles.suggestionTop}>
              {isDislike ? (
                <SlidersHorizontal aria-hidden="true" />
              ) : (
                <Sparkles aria-hidden="true" />
              )}
              <span>{headingText}</span>
              {suggestion.sampleCount && suggestion.sampleCount > 0 && (
                <span className={styles.suggestionSamplePill}>
                  {t("recentSamples", { count: suggestion.sampleCount })}
                </span>
              )}
            </div>

            {isEditing ? (
              <form
                className={styles.suggestionEditForm}
                onSubmit={(event) => {
                  event.preventDefault();
                  void decide(suggestion, "accept", editing.content);
                }}
              >
                <input
                  aria-label={t("tweakSuggestionAria")}
                  className={styles.suggestionEditInput}
                  maxLength={300}
                  value={editing.content}
                  disabled={busy}
                  onChange={(event) =>
                    setEditing({ id: suggestion.id, content: event.target.value })
                  }
                />
                <div className={styles.suggestionBtns}>
                  <button
                    type="button"
                    className={`secondary ${styles.miniBtn}`}
                    disabled={busy}
                    onClick={() => setEditing(null)}
                  >
                    {t("cancel")}
                  </button>
                  <button
                    type="submit"
                    className={`primary ${styles.miniBtn}`}
                    disabled={busy || !editing.content.trim()}
                    data-confirm-edited-suggestion={suggestion.id}
                  >
                    {isDislike ? t("confirmDownrank") : t("confirmRemember")}
                  </button>
                </div>
              </form>
            ) : (
              <>
                <p className={styles.suggestionContent}>
                  {suggestion.content.includes("「") ||
                  suggestion.content.startsWith("\"")
                    ? suggestion.content
                    : t("quotedContent", { content: suggestion.content })}
                </p>
                {protectionNote && (
                  <p
                    className={styles.suggestionScopeNote}
                    data-subtopic-protection-note="true"
                  >
                    {protectionNote}
                  </p>
                )}
                <div className={styles.suggestionFooter}>
                  <span className={styles.suggestionReason}>
                    {suggestion.reason}
                  </span>
                  <div className={styles.suggestionBtns}>
                    <button
                      type="button"
                      className={`primary ${styles.miniBtn}`}
                      disabled={busy}
                      data-accept-suggestion={suggestion.id}
                      onClick={() => void decide(suggestion, "accept")}
                    >
                      {isDislike ? t("actionDownrank") : t("actionRemember")}
                    </button>
                    <button
                      type="button"
                      className={`secondary ${styles.miniBtn}`}
                      disabled={busy}
                      data-tweak-suggestion={suggestion.id}
                      onClick={() =>
                        setEditing({
                          id: suggestion.id,
                          content: suggestion.content,
                        })
                      }
                    >
                      <Pencil size={11} aria-hidden="true" />
                      {t("actionTweak")}
                    </button>
                    <button
                      type="button"
                      className={`secondary ${styles.miniBtn}`}
                      disabled={busy}
                      data-dismiss-suggestion={suggestion.id}
                      onClick={() => void decide(suggestion, "dismiss")}
                    >
                      {isDislike ? t("actionKeep") : t("actionIgnore")}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
