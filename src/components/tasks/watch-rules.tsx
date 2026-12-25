"use client";

import { useState } from "react";
import {
  LoaderCircle,
  Play,
  Plus,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { z } from "zod";
import { directionList } from "@/shared";
import { request, useResource } from "../api";
import { useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import styles from "./tasks-watch.module.css";

export const automationItemSchema = z.object({
  id: z.string(),
  kind: z.string(),
  enabled: z.boolean(),
  times: z.array(z.string()),
  weekday: z.number().optional(),
  condition: z.record(z.string(), z.unknown()).nullable().optional(),
  scheduleText: z.string(),
  lastRunAt: z.string().nullable(),
  lastSummary: z.string().nullable(),
  running: z.boolean(),
});

export const automationsListSchema = z.object({
  items: z.array(automationItemSchema),
});

export type AutomationItem = z.infer<typeof automationItemSchema>;

const runResponseSchema = z.object({
  ok: z.boolean(),
  summary: z.string(),
  jobId: z.string().optional(),
  artifactId: z.string().optional(),
});

const BUILTIN_COPY: Record<string, { title: string; desc: string }> = {
  patrol: {
    title: "追踪刊会新论文自动提纯",
    desc: "按定时槽自动巡检追踪刊会，生成中文看点推入待审阅。",
  },
  release_watch: {
    title: "顶会放榜自动联动",
    desc: "进入放榜窗口后自动探测公开录用名单，严筛高相关论文入队列。",
  },
  weekly_digest: {
    title: "每周高价值论文周报",
    desc: "每周汇总近期收藏与精读简报，生成可导出的研究周报产物。",
  },
  news_schedule: {
    title: "学术热点与破茧一文定时刷新",
    desc: "按每日时段自动刷新学术热点快报与跨学科破茧推荐。",
  },
};

const okSchema = z.object({ ok: z.boolean() });

function describeRule(
  item: AutomationItem,
  directionNameById: ReadonlyMap<string, string>,
): { title: string; desc: string } {
  const builtin = BUILTIN_COPY[item.id];
  if (builtin) return builtin;
  if (item.kind === "scholar_publication") {
    return {
      title: "关注学者新作自动加精读",
      desc: "当已关注的学者发表匹配新论文时，自动加入精读清单。",
    };
  }
  if (item.kind === "direction_score") {
    const score =
      typeof item.condition?.minScore === "number"
        ? item.condition.minScore
        : 85;
    const rawDirId =
      typeof item.condition?.directionId === "string"
        ? item.condition.directionId
        : "";
    const dirName = rawDirId ? directionNameById.get(rawDirId) : undefined;
    return {
      title: dirName
        ? `高分方向提醒：${dirName}（≥ ${score} 分）`
        : `高分方向自动提醒（≥ ${score} 分）`,
      desc: "当指定研究方向出现高相关新论文时，自动加入精读清单。",
    };
  }
  return {
    title: "自定义观察规则",
    desc: "按预设条件自动筛选新论文并生成待办。",
  };
}

function formatRunTime(iso: string | null): string {
  if (!iso) return "尚未运行";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function WatchRules({
  items,
  onMutate,
  onOpenArtifact,
}: {
  items: readonly AutomationItem[];
  onMutate: () => Promise<unknown>;
  onOpenArtifact?: (artifactId: string) => void;
}) {
  const toast = useToast();
  const directionsRes = useResource("/api/directions", directionList);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newSlot, setNewSlot] = useState("09:00");
  const [creating, setCreating] = useState(false);
  const [templateKind, setTemplateKind] = useState<
    "scholar_publication" | "direction_score"
  >("scholar_publication");
  const [directionId, setDirectionId] = useState("");
  const [minScore, setMinScore] = useState(85);

  async function toggleRule(item: AutomationItem) {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await request(
        `/api/automations/${encodeURIComponent(item.id)}`,
        automationItemSchema,
        "PUT",
        { enabled: !item.enabled },
      );
      await onMutate();
      window.dispatchEvent(new Event("folio:sync-completed"));
    } catch {
      toast("更新观察规则开关失败，请重试", true);
    } finally {
      setBusyId(null);
    }
  }

  async function updateTimes(item: AutomationItem, nextTimes: string[]) {
    if (busyId || nextTimes.length === 0) return;
    setBusyId(item.id);
    try {
      await request(
        `/api/automations/${encodeURIComponent(item.id)}`,
        automationItemSchema,
        "PUT",
        item.id === "news_schedule" ? { slots: nextTimes } : { times: nextTimes },
      );
      await onMutate();
      toast("已更新触发时间");
    } catch {
      toast("保存触发时间失败", true);
    } finally {
      setBusyId(null);
    }
  }

  async function runNow(item: AutomationItem) {
    if (runningId) return;
    setRunningId(item.id);
    try {
      const res = await request(
        `/api/automations/${encodeURIComponent(item.id)}/run`,
        runResponseSchema,
        "POST",
      );
      await onMutate();
      window.dispatchEvent(new Event("folio:tasks-updated"));
      toast(res.summary || "已执行观察规则");
      if (res.artifactId && onOpenArtifact) {
        onOpenArtifact(res.artifactId);
      }
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "立即运行失败，请稍后重试",
        true,
      );
    } finally {
      setRunningId(null);
    }
  }

  async function deleteCustomRule(item: AutomationItem) {
    if (busyId || BUILTIN_COPY[item.id]) return;
    setBusyId(item.id);
    try {
      await request(
        `/api/automations/${encodeURIComponent(item.id)}`,
        okSchema,
        "DELETE",
      );
      await onMutate();
      toast("已删除自定义观察规则");
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "删除观察规则失败",
        true,
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateCustom() {
    if (busyId) return;
    if (templateKind === "direction_score" && !directionId) {
      toast("请先选择一个研究方向", true);
      return;
    }
    setBusyId("create");
    try {
      await request("/api/automations", automationItemSchema, "POST", {
        condition:
          templateKind === "scholar_publication"
            ? { kind: "scholar_publication" }
            : { kind: "direction_score", directionId, minScore },
        enabled: true,
        schedule: { times: ["09:00"] },
      });
      setCreating(false);
      await onMutate();
      toast("已创建自定义观察规则");
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "创建观察规则失败",
        true,
      );
    } finally {
      setBusyId(null);
    }
  }

  const directionNameById = new Map(
    (directionsRes.data ?? []).map((dir) => [dir.id, dir.name] as const),
  );

  return (
    <>
      {items.map((item) => {
        const copy = describeRule(item, directionNameById);
        const isBuiltin = Boolean(BUILTIN_COPY[item.id]);
        const isRunning = runningId === item.id || item.running;
        const isEditing = editingId === item.id;
        return (
          <article
            key={item.id}
            className={styles.ruleCard}
            data-automation-rule={item.id}
          >
            <div className={styles.ruleTop}>
              <div className={styles.ruleTitleWrap}>
                <strong className={styles.ruleTitle}>{copy.title}</strong>
                <span className={styles.ruleDesc}>{copy.desc}</span>
              </div>
              <button
                type="button"
                role="switch"
                className="switch"
                aria-label={`开关观察规则：${copy.title}`}
                aria-checked={item.enabled}
                disabled={busyId === item.id}
                data-automation-switch={item.id}
                onClick={() => void toggleRule(item)}
              />
            </div>

            <div className={styles.ruleMeta}>
              <span>
                {item.scheduleText} · {formatRunTime(item.lastRunAt)}
                {item.lastSummary ? ` · ${item.lastSummary}` : ""}
              </span>
              <div className={styles.ruleFootActions}>
                {!isBuiltin && (
                  <button
                    type="button"
                    className={styles.iconMini}
                    title="删除自定义规则"
                    aria-label={`删除观察规则：${copy.title}`}
                    disabled={busyId === item.id}
                    data-automation-delete={item.id}
                    onClick={() => void deleteCustomRule(item)}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className={styles.iconMini}
                  title="调整时间"
                  aria-label={`调整 ${copy.title} 时间`}
                  onClick={() =>
                    setEditingId((prev) => (prev === item.id ? null : item.id))
                  }
                >
                  <SlidersHorizontal aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`secondary ${styles.miniBtn}`}
                  disabled={isRunning}
                  data-automation-run={item.id}
                  onClick={() => void runNow(item)}
                >
                  {isRunning ? (
                    <LoaderCircle size={12} className="animate-spin" />
                  ) : (
                    <Play size={12} aria-hidden="true" />
                  )}
                  立即运行
                </button>
              </div>
            </div>

            {isEditing && (
              <div className={styles.ruleScheduleBox}>
                {item.times.map((slot) => (
                  <span key={slot} className="patrol-time-chip">
                    <span>{slot}</span>
                    {item.times.length > 1 && (
                      <button
                        type="button"
                        className="patrol-time-remove"
                        aria-label={`移除 ${slot}`}
                        onClick={() =>
                          void updateTimes(
                            item,
                            item.times.filter((t) => t !== slot),
                          )
                        }
                      >
                        <X size={10} />
                      </button>
                    )}
                  </span>
                ))}
                <input
                  type="time"
                  aria-label="添加触发时间"
                  className="patrol-time-input"
                  value={newSlot}
                  onChange={(event) => setNewSlot(event.target.value)}
                />
                <button
                  type="button"
                  className="chip-toggle"
                  disabled={busyId === item.id || !newSlot}
                  onClick={() => {
                    if (!item.times.includes(newSlot)) {
                      void updateTimes(item, [...item.times, newSlot].sort());
                    }
                  }}
                >
                  添加时间
                </button>
              </div>
            )}
          </article>
        );
      })}

      {!creating ? (
        <button
          type="button"
          className="secondary"
          data-automation-create-toggle="true"
          onClick={() => setCreating(true)}
        >
          <Plus size={14} aria-hidden="true" />
          新建自定义观察规则
        </button>
      ) : (
        <div className={styles.createRuleBox} data-automation-create-form="true">
          <strong className="text-[12.5px]">新建观察规则模板</strong>
          <Select
            size="md"
            fullWidth
            aria-label="观察规则模板"
            value={templateKind}
            onChange={(event) =>
              setTemplateKind(
                event.target.value as "scholar_publication" | "direction_score",
              )
            }
          >
            <option value="scholar_publication">
              关注学者发表新作 → 自动加入精读清单
            </option>
            <option value="direction_score">
              研究方向出现高相关论文 → 自动加入精读清单
            </option>
          </Select>

          {templateKind === "direction_score" && (
            <>
              <Select
                size="md"
                fullWidth
                aria-label="选择研究方向"
                value={directionId}
                onChange={(event) => setDirectionId(event.target.value)}
              >
                <option value="">请选择一个研究方向…</option>
                {(directionsRes.data ?? []).map((dir) => (
                  <option key={dir.id} value={dir.id}>
                    {dir.name}
                  </option>
                ))}
              </Select>
              <label className="flex items-center justify-between text-[12px] muted">
                <span>最低相关性分数阈值</span>
                <input
                  type="number"
                  min={50}
                  max={100}
                  className="patrol-time-input w-16"
                  value={minScore}
                  onChange={(event) =>
                    setMinScore(
                      Math.min(100, Math.max(50, Number(event.target.value) || 85)),
                    )
                  }
                />
              </label>
            </>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              className={`secondary ${styles.miniBtn}`}
              onClick={() => setCreating(false)}
            >
              取消
            </button>
            <button
              type="button"
              className={`primary ${styles.miniBtn}`}
              disabled={busyId === "create"}
              data-automation-create-submit="true"
              onClick={() => void handleCreateCustom()}
            >
              创建规则
            </button>
          </div>
        </div>
      )}
    </>
  );
}
