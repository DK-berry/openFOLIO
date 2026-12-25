"use client";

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

export const deadlineReminderSchema = z.object({
  id: z.string(),
  editionId: z.string(),
  nodeKind: z.string(),
  title: z.string(),
  dateIso: z.string(),
  submitted: z.boolean(),
});

export const tasksPayloadSchema = z.object({
  tasks: z.array(researchTask),
  upcomingDeadlines: z.array(deadlineReminderSchema),
});

export type DeadlineReminder = z.infer<typeof deadlineReminderSchema>;

const okSchema = z.object({ ok: z.boolean() });
const deletedSchema = z.object({ deleted: z.number().int().nonnegative() });
const safeHttpUrl = z.httpUrl();

function daysUntil(dateIso: string): number {
  const ts = Date.parse(dateIso);
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, Math.ceil((ts - Date.now()) / 86_400_000));
}

export function TaskList({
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
      const res = await request("/api/tasks?completed=1", deletedSchema, "DELETE");
      await onMutate();
      window.dispatchEvent(new Event("folio:tasks-updated"));
      toast(`已清理 ${res.deleted} 条已完成待办`);
    } catch {
      toast("清理已完成待办失败，请重试", true);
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
      toast("已添加科研待办");
    } catch {
      toast("添加待办失败，请重试", true);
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
      toast("更新待办状态失败", true);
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
      toast("删除待办失败", true);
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
          ? "已标记为已提交"
          : action === "dismiss"
            ? "已隐藏该截稿提醒"
            : "已恢复提醒",
      );
    } catch {
      toast("更新截稿提醒失败", true);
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
            aria-label="添加科研待办"
            className={styles.addInput}
            maxLength={300}
            placeholder="添加待办，例如：精读引言并整理方法对比笔记…"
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
            添加
          </button>
        </div>
          <div className={styles.addBottomRow}>
          <label className="flex items-center gap-1.5 text-[11px] muted">
            <span>截止日期（可选）</span>
            <input
              type="date"
              aria-label="待办截止日期"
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
              清理已完成 ({completedCount})
            </button>
          )}
        </div>
      </form>

      {isEmpty && (
        <p className="muted py-5 text-center">
          暂无待办事项。可在待审阅、我的文献或阅读器中一键将论文加入精读清单，或直接在此记录科研任务。
        </p>
      )}

      {readingTasks.length > 0 && (
        <section className={styles.group} aria-label="精读清单">
          <div className={styles.groupHeader}>
            <span>精读清单（{readingTasks.length}）</span>
            <label className={styles.syncReadToggle}>
              <input
                type="checkbox"
                checked={syncReadStatus}
                onChange={(event) => setSyncReadStatus(event.target.checked)}
              />
              <span>完成时同步标为已读</span>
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
                  aria-label={`标记完成：${item.title}`}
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
                  ) : item.sourceUrl && safeHttpUrl.safeParse(item.sourceUrl).success ? (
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
                      精读
                    </span>
                    {item.dueDate && <span>截止 {item.dueDate}</span>}
                  </div>
                </div>
                <div className={styles.taskActions}>
                  <button
                    type="button"
                    className={styles.iconMini}
                    aria-label={`移除 ${item.title}`}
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
        <section className={styles.group} aria-label="14 天内截稿提醒">
          <div className={styles.groupHeader}>
            <span>近期截稿提醒（{upcomingDeadlines.length}）</span>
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
                  aria-label={`标记已提交：${rem.title}`}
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
                    <span>{rem.dateIso.slice(0, 10)}</span>
                    <span
                      className={
                        rem.submitted
                          ? `${styles.deadlinePill} ${styles.deadlinePillDone}`
                          : styles.deadlinePill
                      }
                    >
                      {rem.submitted
                        ? "已提交"
                        : days === 0
                          ? "今日截止"
                          : `还有 ${days} 天`}
                    </span>
                  </div>
                </div>
                <div className={styles.taskActions}>
                  <button
                    type="button"
                    className={styles.iconMini}
                    aria-label={`忽略提醒：${rem.title}`}
                    title="忽略提醒"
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
        <section className={styles.group} aria-label="自定义科研待办">
          <div className={styles.groupHeader}>
            <span>自定义待办（{customTasks.length}）</span>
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
                  aria-label={`标记完成：${item.title}`}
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
                      <span>截止 {item.dueDate}</span>
                    </div>
                  )}
                </div>
                <div className={styles.taskActions}>
                  {!done && (
                    <button
                      type="button"
                      className={`${styles.iconMini} ${styles.iconMiniAccent}`}
                      title="让助手处理这项待办"
                      aria-label={`让助手处理：${item.title}`}
                      data-task-ask-steward={item.id}
                      onClick={() => onAskSteward(`帮我处理这项科研待办：${item.title}`)}
                    >
                      <Sparkles aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.iconMini}
                    aria-label={`删除 ${item.title}`}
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
