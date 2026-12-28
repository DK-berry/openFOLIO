"use client";
import { localizeStarterDirection } from "../onboarding/topic-direction";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";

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

import { automationItemSchema, type AutomationItem } from "./contracts";
import { useFormat } from "@/i18n/client/provider";
export {
  automationItemSchema,
  automationsListSchema,
  type AutomationItem,
} from "./contracts";
const runResponseSchema = z.object({
  ok: z.boolean(),
  summary: z.string(),
  jobId: z.string().optional(),
  artifactId: z.string().optional(),
});

const okSchema = z.object({ ok: z.boolean() });
export function WatchRules(props: React.ComponentProps<typeof WatchRulesBody>) {
  return (
    <LazyScope ns="tasks">
      <WatchRulesBody {...props} />
    </LazyScope>
  );
}

function WatchRulesBody({
  items,
  onMutate,
  onOpenArtifact,
}: {
  items: readonly AutomationItem[];
  onMutate: () => Promise<unknown>;
  onOpenArtifact?: (artifactId: string) => void;
}) {
  const t = useT("tasks");
  const format = useFormat();
  function status(item: AutomationItem) {
    if (item.running) return t("running");
    switch (item.lastStatus) {
      case "failed":
      case "error":
        return t("runFailed");
      case "interrupted":
        return t("interrupted");
      case "partial":
        return t("partial");
      case "succeeded":
        return t("executed");
      default:
        return null;
    }
  }
  function schedule(item: AutomationItem) {
    const day =
      item.weekday == null
        ? t("daily")
        : format.date(Date.UTC(2023, 0, 1 + item.weekday), { weekday: "long" });
    return t("schedule", { day, times: format.list(item.times) });
  }
  const BUILTIN_COPY: Record<string, { title: string; desc: string }> = {
    patrol: {
      title: t("scanTitle"),
      desc: t("scanDesc"),
    },
    release_watch: {
      title: t("releaseTitle"),
      desc: t("releaseDesc"),
    },
    weekly_digest: {
      title: t("digestTitle"),
      desc: t("digestDesc"),
    },
    news_schedule: {
      title: t("pulseTitle"),
      desc: t("pulseDesc"),
    },
  };

  function describeRule(
    item: AutomationItem,
    directionNameById: ReadonlyMap<string, string>,
  ): { title: string; desc: string } {
    const builtin = BUILTIN_COPY[item.id];
    if (builtin) return builtin;
    if (item.kind === "scholar_publication") {
      return {
        title: t("scholarTitle"),
        desc: t("scholarDesc"),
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
          ? t("scoreTitle", { direction: dirName, score: score })
          : t("scoreFallback", { score: score }),
        desc: t("scoreDesc"),
      };
    }
    return {
      title: t("customRule"),
      desc: t("customDesc"),
    };
  }

  function formatRunTime(iso: string | null): string {
    if (!iso) return t("never");
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return format.date(d, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  const { locale } = useLocale();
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
      toast(t("toggleFailed"), true);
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
        item.id === "news_schedule"
          ? { slots: nextTimes }
          : { times: nextTimes },
      );
      await onMutate();
      toast(t("timeSaved"));
    } catch {
      toast(t("timeFailed"), true);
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
      toast(res.summary || t("executed"));
      if (res.artifactId && onOpenArtifact) {
        onOpenArtifact(res.artifactId);
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : t("runFailed"), true);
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
      toast(t("removed"));
    } catch (error) {
      toast(error instanceof Error ? error.message : t("removeFailed"), true);
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateCustom() {
    if (busyId) return;
    if (templateKind === "direction_score" && !directionId) {
      toast(t("chooseFirst"), true);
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
      toast(t("created"));
    } catch (error) {
      toast(error instanceof Error ? error.message : t("createFailed"), true);
    } finally {
      setBusyId(null);
    }
  }

  const directionNameById = new Map(
    (directionsRes.data ?? []).map((dir) => [dir.id, localizeStarterDirection(dir, locale).name] as const),
  );

  return (
    <>
      {items.map((item) => {
        const copy = describeRule(item, directionNameById);
        const summary = status(item);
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
                aria-label={t("toggle", { title: copy.title })}
                aria-checked={item.enabled}
                disabled={busyId === item.id}
                data-automation-switch={item.id}
                onClick={() => void toggleRule(item)}
              />
            </div>

            <div className={styles.ruleMeta}>
              <span>
                {schedule(item)} · {formatRunTime(item.lastRunAt)}
                {summary && ` · ${summary}`}
              </span>
              <div className={styles.ruleFootActions}>
                {!isBuiltin && (
                  <button
                    type="button"
                    className={styles.iconMini}
                    title={t("deleteRule")}
                    aria-label={t("deleteWatch", { title: copy.title })}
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
                  title={t("editTime")}
                  aria-label={t("editWhen", { title: copy.title })}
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
                  {t("run")}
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
                        aria-label={t("remove", { title: slot })}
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
                  aria-label={t("addTime")}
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
                  {t("addSlot")}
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
          {t("newRule")}
        </button>
      ) : (
        <div
          className={styles.createRuleBox}
          data-automation-create-form="true"
        >
          <strong className="text-[12.5px]">{t("newTemplate")}</strong>
          <Select
            size="md"
            fullWidth
            aria-label={t("template")}
            value={templateKind}
            onChange={(event) =>
              setTemplateKind(
                event.target.value as "scholar_publication" | "direction_score",
              )
            }
          >
            <option value="scholar_publication">{t("scholarTemplate")}</option>
            <option value="direction_score">{t("scoreTemplate")}</option>
          </Select>

          {templateKind === "direction_score" && (
            <>
              <Select
                size="md"
                fullWidth
                aria-label={t("chooseArea")}
                value={directionId}
                onChange={(event) => setDirectionId(event.target.value)}
              >
                <option value="">{t("placeholderArea")}</option>
                {(directionsRes.data ?? []).map((dir) => (
                  <option key={dir.id} value={dir.id}>
                    {localizeStarterDirection(dir, locale).name}
                  </option>
                ))}
              </Select>
              <label className="flex items-center justify-between text-[12px] muted">
                <span>{t("threshold")}</span>
                <input
                  type="number"
                  min={50}
                  max={100}
                  className="patrol-time-input w-16"
                  value={minScore}
                  onChange={(event) =>
                    setMinScore(
                      Math.min(
                        100,
                        Math.max(50, Number(event.target.value) || 85),
                      ),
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
              {t("cancel")}
            </button>
            <button
              type="button"
              className={`primary ${styles.miniBtn}`}
              disabled={busyId === "create"}
              data-automation-create-submit="true"
              onClick={() => void handleCreateCustom()}
            >
              {t("create")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
