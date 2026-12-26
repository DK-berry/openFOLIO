"use client";

import { useMemo, useState } from "react";
import { ArrowLeft, Pin, Search, Trash2 } from "lucide-react";
import { z } from "zod";
import { researchArtifactSchema, type ResearchArtifact } from "@/shared/steward-v7";
import type { StewardClient } from "./session";
import { useToast } from "../ui/feedback";
import { ARTIFACT_KIND_META } from "./artifact-card";
import styles from "./steward-v7.module.css";

const okSchema = z.object({ ok: z.boolean() });

export function ArtifactHistory({
  client,
  artifacts,
  loading,
  onBack,
  onOpen,
  onRefresh,
}: {
  client: StewardClient;
  artifacts: readonly ResearchArtifact[];
  loading: boolean;
  onBack: () => void;
  onOpen: (artifact: ResearchArtifact) => void;
  onRefresh: () => Promise<unknown>;
}) {
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return artifacts;
    return artifacts.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q),
    );
  }, [artifacts, query]);

  async function togglePin(item: ResearchArtifact) {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await client.request(
        `/api/steward/artifacts/${encodeURIComponent(item.id)}`,
        researchArtifactSchema,
        "PATCH",
        { pinned: !item.pinned },
      );
      await onRefresh();
    } catch {
      if (!client.signal.aborted) toast("更新置顶失败", true);
    } finally {
      setBusyId(null);
    }
  }

  async function remove(item: ResearchArtifact) {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await client.request(
        `/api/steward/artifacts/${encodeURIComponent(item.id)}`,
        okSchema,
        "DELETE",
      );
      await onRefresh();
      toast("已删除研究产物");
    } catch {
      if (!client.signal.aborted) toast("删除产物失败，请重试", true);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className={styles.subviewRoot} data-steward-artifacts-view="true">
      <div className={styles.subviewBar}>
        <button
          type="button"
          className="icon"
          aria-label="返回助手对话"
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" />
        </button>
        <span className={styles.subviewTitle}>
          研究产物历史（{artifacts.length}）
        </span>
      </div>

      <div className="px-3.5 pt-2.5">
        <label className="search">
          <Search aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索研究产物"
            placeholder="搜索历史对比矩阵、综述或周报…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>

      <div className={styles.subviewScroll}>
        {loading && artifacts.length === 0 ? (
          <p className="muted text-center py-6">正在加载研究产物…</p>
        ) : filtered.length === 0 ? (
          <p className="muted text-center py-6">
            {query.trim()
              ? "没有匹配的研究产物。"
              : "还没有生成研究产物。让助手对比多篇论文或生成研究综述后，产物会自动保存在这里。"}
          </p>
        ) : (
          filtered.map((item) => {
            const meta = ARTIFACT_KIND_META[item.kind];
            const Icon = meta.icon;
            return (
              <article
                key={item.id}
                className={styles.historyItem}
                data-history-artifact={item.id}
              >
                <div className={styles.artifactCardTop}>
                  <span className={styles.artifactKindBadge}>
                    <Icon aria-hidden="true" />
                    {meta.label}
                  </span>
                  <span className={styles.artifactCardMeta}>
                    {item.createdAt.slice(0, 10)}
                  </span>
                </div>
                <strong className={styles.artifactCardTitle}>
                  {item.title}
                </strong>
                {item.summary && (
                  <p className={styles.artifactCardSummary}>{item.summary}</p>
                )}
                <div className={styles.historyActions}>
                  <button
                    type="button"
                    className={`secondary ${styles.artifactOpenBtn}`}
                    onClick={() => onOpen(item)}
                  >
                    打开画布
                  </button>
                  <div className={styles.historyActionBtns}>
                    <button
                      type="button"
                      className="icon"
                      aria-label={item.pinned ? "取消置顶" : "置顶"}
                      disabled={busyId === item.id}
                      onClick={() => void togglePin(item)}
                    >
                      <Pin
                        size={13}
                        className={item.pinned ? "accent" : undefined}
                      />
                    </button>
                    <button
                      type="button"
                      className="icon"
                      aria-label={`删除 ${item.title}`}
                      disabled={busyId === item.id}
                      onClick={() => void remove(item)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
