"use client";

import { useState } from "react";
import { Pencil, SlidersHorizontal, Sparkles } from "lucide-react";
import { z } from "zod";
import {
  researchMemory,
  type MemorySuggestion,
  type ResearchMemory,
} from "@/shared/research-memory";
import { request } from "../api";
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

const decideResponse = z.object({
  ok: z.boolean(),
  memory: researchMemory.optional(),
});

export function MemorySuggestionBar({
  suggestions,
  onResolved,
}: {
  suggestions: readonly MemorySuggestion[];
  onResolved?: (
    suggestionId: string,
    decision: "accept" | "dismiss",
    memory?: ResearchMemory,
  ) => void;
}) {
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; content: string } | null>(
    null,
  );

  if (suggestions.length === 0) return null;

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
            ? "已记录该子主题降权偏好"
            : "已记住这项科研偏好"
          : "已保留现状并忽略该建议",
      );
      onResolved?.(suggestion.id, decision, result.memory);
    } catch {
      toast("处理记忆建议失败，请重试", true);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div
      className={styles.suggestionList}
      role="region"
      aria-label="待确认新记忆建议"
      data-memory-suggestions="true"
    >
      {suggestions.map((suggestion) => {
        const busy = busyId === suggestion.id;
        const isDislike = suggestion.category === "dislike";
        const isSubtopic = suggestion.scope === "subtopic";
        const isEditing = editing?.id === suggestion.id;

        const headingText = isDislike
          ? isSubtopic
            ? "建议降低子主题权重"
            : "建议减少此类推送"
          : `待确认新记忆 · ${MEMORY_CATEGORY_LABELS[suggestion.category]}`;

        const protectionNote = isDislike
          ? suggestion.parentDirection
            ? `仅降低此细分主题排序权重，不关闭主研究方向「${suggestion.parentDirection}」`
            : "仅降低此类细分主题权重，不关闭你的核心研究方向"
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
                  近期 {suggestion.sampleCount} 篇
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
                  aria-label="微调记忆建议内容"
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
                    取消
                  </button>
                  <button
                    type="submit"
                    className={`primary ${styles.miniBtn}`}
                    disabled={busy || !editing.content.trim()}
                    data-confirm-edited-suggestion={suggestion.id}
                  >
                    {isDislike ? "确认降权" : "确认记住"}
                  </button>
                </div>
              </form>
            ) : (
              <>
                <p className={styles.suggestionContent}>
                  {suggestion.content.includes("「")
                    ? suggestion.content
                    : `「${suggestion.content}」`}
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
                      {isDislike ? "降低权重" : "记住"}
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
                      微调
                    </button>
                    <button
                      type="button"
                      className={`secondary ${styles.miniBtn}`}
                      disabled={busy}
                      data-dismiss-suggestion={suggestion.id}
                      onClick={() => void decide(suggestion, "dismiss")}
                    >
                      {isDislike ? "保留不变" : "忽略"}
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
