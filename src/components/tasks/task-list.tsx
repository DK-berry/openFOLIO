"use client";
import { useFormat } from "@/i18n/client/provider";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useT } from "@/i18n/client/use-t";

import { useState } from "react";
import {
  BookOpen,
  CalendarClock,
  Check,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { z } from "zod";
import { researchTask, type ResearchTask } from "@/shared/research-tasks";
import { request } from "../api";
import { useToast } from "../ui/feedback";
import styles from "./tasks-watch.module.css";

import type { DeadlineReminder } from "./contracts";
export {
  deadlineReminderSchema,
  tasksPayloadSchema,
  type DeadlineReminder,
} from "./contracts";

const okSchema = z.object({ ok: z.boolean() });
const deletedSchema = z.object({ deleted: z.number().int().nonnegative() });
const safeHttpUrl = z.httpUrl();

function daysUntil(dateIso: string): number {
  const ts = Date.parse(dateIso);
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, Math.ceil((ts - Date.now()) / 86_400_000));
}

export function TaskList(props: React.ComponentProps<typeof TaskListBody>) {
  return (
    <LazyScope ns="tasks">
      <TaskListBody {...props} />
    </LazyScope>
  );
}

function TaskListBody({
  tasks,
  upcomingDeadlines,
  onMutate,
  onNavigate,
  onAskSteward,
}: {
  tasks: readonly ResearchTask[];
  upcomingDeadlines: readonly DeadlineReminder[];
  onMutate: () => Promise<unknown>;
  onNavigate: (path: string) => void;
  onAskSteward: (prompt: string) => void;
}) {
  const t = useT("tasks");
  const format = useFormat();
  const date = (iso: string) =>
    format.date(iso.slice(0, 10), {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [syncReadStatus, setSyncReadStatus] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const readingTasks = tasks.filter((t) => t.kind === "reading");
  const customTasks = tasks.filter((t) => t.kind === "custom");
  const completedCount = tasks.filter((t) => t.status === "done").length;

  async function clearCompletedTasks() {
    if (busyId || completedCount === 0) return;
    setBusyId("clear-completed");
    try {
      const res = await request(
        "/api/tasks?completed=1",
        deletedSchema,
        "DELETE",
      );
      await onMutate();
      window.dispatchEvent(new Event("folio:tasks-updated"));
      toast(t("cleared", { total: res.deleted }));
    } catch {
      toast(t("clearFailed"), true);
    } finally {
      setBusyId(null);
    }
  }

  async function handleAddTask() {
    const trimmed = title.trim();
    if (!trimmed || adding) return;
    setAdding(true);
    try {
      await request("/api/tasks", researchTask, "POST", {
        kind: "custom",
        title: trimmed,
        ...(dueDate ? { dueDate } : {}),
      });
      setTitle("");
      setDueDate("");
      await onMutate();
      toast(t("added"));
    } catch {
      toast(t("addFailed"), true);
    } finally {
      setAdding(false);
    }
  }

  async function toggleTask(item: ResearchTask) {
    if (busyId) return;
    setBusyId(item.id);
    const nextDone = item.status !== "done";
    try {
      await request(
        `/api/tasks/${encodeURIComponent(item.id)}`,
        researchTask,
        "PATCH",
        {
          completed: nextDone,
          ...(item.kind === "reading" && nextDone ? { syncReadStatus } : {}),
        },
      );
      await onMutate();
    } catch {
      toast(t("stateFailed"), true);
    } finally {
      setBusyId(null);
    }
  }

  async function deleteTask(item: ResearchTask) {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await request(
        `/api/tasks/${encodeURIComponent(item.id)}`,
        okSchema,
        "DELETE",
      );
      await onMutate();
    } catch {
      toast(t("deleteFailed"), true);
    } finally {
      setBusyId(null);
    }
  }

  async function updateReminder(
    reminder: DeadlineReminder,
    action: "submitted" | "dismiss" | "reset",
  ) {
    if (busyId) return;
    setBusyId(reminder.id);
    try {
      await request(
        `/api/tasks/reminders/${encodeURIComponent(reminder.id)}`,
        okSchema,
        "PATCH",
        { action },
      );
      await onMutate();
      toast(
        action === "submitted"
          ? t("submitted")
          : action === "dismiss"
            ? t("hidden")
            : t("restored"),
      );
    } catch {
      toast(t("deadlineFailed"), true);
    } finally {
      setBusyId(null);
    }
  }

  const isEmpty =
    readingTasks.length === 0 &&
    upcomingDeadlines.length === 0 &&
    customTasks.length === 0;

  return (
    <>
      <form
        className={styles.addForm}
        data-task-add-form="true"
        onSubmit={(event) => {
          event.preventDefault();
          void handleAddTask();
        }}
      >
        <div className={styles.addTopRow}>
          <input
            aria-label={t("addResearch")}
            className={styles.addInput}
            maxLength={300}
            placeholder={t("placeholder")}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <button
            type="submit"
            className={`primary ${styles.miniBtn}`}
            disabled={!title.trim() || adding}
            data-task-add-submit="true"
          >
            <Plus size={13} aria-hidden="true" />
            {t("add")}
          </button>
        </div>
        <div className={styles.addBottomRow}>
          <label className="flex items-center gap-1.5 text-[11px] muted">
            <span>{t("optional")}</span>
            <input
              type="date"
              aria-label={t("dueDate")}
              className={styles.dateInput}
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
            />
          </label>
          {completedCount > 0 && (
            <button
              type="button"
              className="chip-toggle"
              disabled={busyId === "clear-completed"}
              data-tasks-clear-completed="true"
              onClick={() => void clearCompletedTasks()}
            >
              {t("clear", { total: completedCount })}
            </button>
          )}
        </div>
      </form>

      {isEmpty && <p className="muted py-5 text-center">{t("empty")}</p>}

      {readingTasks.length > 0 && (
        <section className={styles.group} aria-label={t("list")}>
          <div className={styles.groupHeader}>
            <span>{t("reading", { total: readingTasks.length })}</span>
            <label className={styles.syncReadToggle}>
              <input
                type="checkbox"
                checked={syncReadStatus}
                onChange={(event) => setSyncReadStatus(event.target.checked)}
              />
              <span>{t("markRead")}</span>
            </label>
          </div>
          {readingTasks.map((item) => {
            const done = item.status === "done";
            return (
              <div
                key={item.id}
                className={styles.taskCard}
                data-done={done ? "true" : "false"}
                data-task-item={item.id}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={done}
                  aria-label={t("complete", { title: item.title })}
                  className={styles.checkBtn}
                  disabled={busyId === item.id}
                  onClick={() => void toggleTask(item)}
                >
                  {done && <Check aria-hidden="true" />}
                </button>
                <div className={styles.taskMain}>
                  {item.paperId ? (
                    <button
                      type="button"
                      className={`${styles.taskTitle} ${styles.taskTitleLink}`}
                      onClick={() => onNavigate(`/reader/${item.paperId}`)}
                    >
                      {item.title}
                    </button>
                  ) : item.sourceUrl &&
                    safeHttpUrl.safeParse(item.sourceUrl).success ? (
                    <a
                      href={safeHttpUrl.parse(item.sourceUrl)}
                      target="_blank"
                      rel="noreferrer"
                      className={`${styles.taskTitle} ${styles.taskTitleLink}`}
                    >
                      {item.title}
                    </a>
                  ) : item.radarItemId ? (
                    <button
                      type="button"
                      className={`${styles.taskTitle} ${styles.taskTitleLink}`}
                      onClick={() => onNavigate("/triage")}
                    >
                      {item.title}
                    </button>
                  ) : (
                    <span className={styles.taskTitle}>{item.title}</span>
                  )}
                  <div className={styles.taskMetaRow}>
                    <span className="inline-flex items-center gap-1">
                      <BookOpen size={11} aria-hidden="true" />
                      {t("read")}
                    </span>
                    {item.dueDate && (
                      <span>
                        {t("due")} {date(item.dueDate)}
                      </span>
                    )}
                  </div>
                </div>
                <div className={styles.taskActions}>
                  <button
                    type="button"
                    className={styles.iconMini}
                    aria-label={t("remove", { title: item.title })}
                    disabled={busyId === item.id}
                    onClick={() => void deleteTask(item)}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {upcomingDeadlines.length > 0 && (
        <section className={styles.group} aria-label={t("upcoming")}>
          <div className={styles.groupHeader}>
            <span>{t("reminders", { total: upcomingDeadlines.length })}</span>
          </div>
          {upcomingDeadlines.map((rem) => {
            const days = daysUntil(rem.dateIso);
            return (
              <div
                key={rem.id}
                className={styles.taskCard}
                data-done={rem.submitted ? "true" : "false"}
                data-deadline-reminder={rem.id}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={rem.submitted}
                  aria-label={t("submit", { title: rem.title })}
                  className={styles.checkBtn}
                  disabled={busyId === rem.id}
                  onClick={() =>
                    void updateReminder(
                      rem,
                      rem.submitted ? "reset" : "submitted",
                    )
                  }
                >
                  {rem.submitted && <Check aria-hidden="true" />}
                </button>
                <div className={styles.taskMain}>
                  <button
                    type="button"
                    className={`${styles.taskTitle} ${styles.taskTitleLink}`}
                    onClick={() => onNavigate("/venues?tab=deadlines")}
                  >
                    {rem.title}
                  </button>
                  <div className={styles.taskMetaRow}>
                    <CalendarClock size={11} aria-hidden="true" />
                    <span>{date(rem.dateIso)}</span>
                    <span
                      className={
                        rem.submitted
                          ? `${styles.deadlinePill} ${styles.deadlinePillDone}`
                          : styles.deadlinePill
                      }
                    >
                      {rem.submitted
                        ? t("submittedLabel")
                        : days === 0
                          ? t("today")
                          : t("days", { days: days })}
                    </span>
                  </div>
                </div>
                <div className={styles.taskActions}>
                  <button
                    type="button"
                    className={styles.iconMini}
                    aria-label={t("dismiss", { title: rem.title })}
                    title={t("dismissLabel")}
                    disabled={busyId === rem.id}
                    onClick={() => void updateReminder(rem, "dismiss")}
                  >
                    <X aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {customTasks.length > 0 && (
        <section className={styles.group} aria-label={t("custom")}>
          <div className={styles.groupHeader}>
            <span>{t("customLabel", { total: customTasks.length })}</span>
          </div>
          {customTasks.map((item) => {
            const done = item.status === "done";
            return (
              <div
                key={item.id}
                className={styles.taskCard}
                data-done={done ? "true" : "false"}
                data-task-item={item.id}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={done}
                  aria-label={t("complete", { title: item.title })}
                  className={styles.checkBtn}
                  disabled={busyId === item.id}
                  onClick={() => void toggleTask(item)}
                >
                  {done && <Check aria-hidden="true" />}
                </button>
                <div className={styles.taskMain}>
                  <span className={styles.taskTitle}>{item.title}</span>
                  {item.dueDate && (
                    <div className={styles.taskMetaRow}>
                      <span>
                        {t("due")} {date(item.dueDate)}
                      </span>
                    </div>
                  )}
                </div>
                <div className={styles.taskActions}>
                  {!done && (
                    <button
                      type="button"
                      className={`${styles.iconMini} ${styles.iconMiniAccent}`}
                      title={t("delegate")}
                      aria-label={t("ask", { title: item.title })}
                      data-task-ask-steward={item.id}
                      onClick={() =>
                        onAskSteward(t("prompt", { title: item.title }))
                      }
                    >
                      <Sparkles aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.iconMini}
                    aria-label={t("deleteTask", { title: item.title })}
                    disabled={busyId === item.id}
                    onClick={() => void deleteTask(item)}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
