"use client";

import { useState } from "react";
import { Sparkles } from "lucide-react";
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

  if (suggestions.length === 0) return null;

  async function decide(
    suggestion: MemorySuggestion,
    decision: "accept" | "dismiss",
  ) {
    if (busyId) return;
    setBusyId(suggestion.id);
    try {
      const result = await request(
        `/api/memory/suggestions/${encodeURIComponent(suggestion.id)}`,
        decideResponse,
        "POST",
        { decision },
      );
      toast(decision === "accept" ? "已记住这项科研偏好" : "已忽略该建议");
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
        return (
          <div
            key={suggestion.id}
            className={styles.suggestionBar}
            data-memory-suggestion={suggestion.id}
          >
            <div className={styles.suggestionTop}>
              <Sparkles aria-hidden="true" />
              <span>
                待确认新记忆 · {MEMORY_CATEGORY_LABELS[suggestion.category]}
              </span>
            </div>
            <p className={styles.suggestionContent}>「{suggestion.content}」</p>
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
                  记住
                </button>
                <button
                  type="button"
                  className={`secondary ${styles.miniBtn}`}
                  disabled={busy}
                  data-dismiss-suggestion={suggestion.id}
                  onClick={() => void decide(suggestion, "dismiss")}
                >
                  忽略
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
