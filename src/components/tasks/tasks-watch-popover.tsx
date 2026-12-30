"use client";
import { useT } from "@/i18n/client/use-t";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ListChecks, X } from "lucide-react";
import { useResource } from "../api";
import dynamic from "next/dynamic";
import { tasksPayloadSchema, automationsListSchema } from "./contracts";
import styles from "./tasks-watch.module.css";

const TaskList = dynamic(() => import("./task-list").then((m) => m.TaskList));
const WatchRules = dynamic(() =>
  import("./watch-rules").then((m) => m.WatchRules),
);

export function TasksWatchPopover({
  onNavigate,
  onAskSteward,
  onOpenArtifact,
}: {
  onNavigate: (path: string) => void;
  onAskSteward: (prompt: string) => void;
  onOpenArtifact?: (artifactId: string) => void;
}) {
  const t = useT("shell");
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"tasks" | "watch">("tasks");
  const [nowMs, setNowMs] = useState<number>(0);
  const [popoverPos, setPopoverPos] = useState<{
    top: number;
    right: number;
  } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setNowMs(Date.now()));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function updatePosition() {
      const rect = wrapRef.current?.getBoundingClientRect();
      if (!rect) return;
      const bar = wrapRef.current?.closest(".toolbar")?.getBoundingClientRect();
      const top = Math.max(48, Math.round((bar ?? rect).bottom + 8));
      // Leave the phone gutter intact when other actions follow the trigger.
      const width = panelRef.current?.offsetWidth ?? 0;
      const right = Math.max(
        12,
        Math.min(
          Math.round(window.innerWidth - rect.right),
          window.innerWidth - width - 12,
        ),
      );
      setPopoverPos({ top, right });
    }
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open]);

  const tasksRes = useResource("/api/tasks", tasksPayloadSchema);
  const automationsRes = useResource(
    open ? "/api/automations" : null,
    automationsListSchema,
  );

  useEffect(() => {
    function refreshTasks() {
      void tasksRes.mutate();
    }
    window.addEventListener("folio:tasks-updated", refreshTasks);
    return () =>
      window.removeEventListener("folio:tasks-updated", refreshTasks);
  }, [tasksRes]);

  useEffect(() => {
    if (!open) return;
    if (triggerRef.current?.matches(":focus-visible"))
      panelRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    function onPointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !wrapRef.current?.contains(event.target) &&
        !panelRef.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const tasks = tasksRes.data?.tasks ?? [];
  const upcomingDeadlines = tasksRes.data?.upcomingDeadlines ?? [];
  const openTasksCount = tasks.filter((t) => t.status === "open").length;
  const urgentDeadline =
    nowMs > 0 &&
    upcomingDeadlines.some(
      (d) => !d.submitted && Date.parse(d.dateIso) - nowMs <= 3 * 86_400_000,
    );
  const showDot = openTasksCount > 0 || urgentDeadline;

  return (
    <div ref={wrapRef} className={styles.wrap}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t("tasksTitle")}
        title={t("tasksHint")}
        data-tasks-watch-btn="true"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) {
            void tasksRes.mutate();
            void automationsRes.mutate();
          }
        }}
      >
        <ListChecks aria-hidden="true" />
        <span className={styles.triggerLabel}>{t("list")}</span>
        {showDot && (
          <span
            className={styles.triggerDot}
            data-urgent={urgentDeadline ? "true" : "false"}
            aria-hidden="true"
          />
        )}
      </button>

      {/* The toolbar's backdrop filter creates a containing block. The
          viewport-positioned panel must also sit above settings controls. */}
      {open && createPortal(
        <div
          ref={panelRef}
          className={styles.popover}
          style={
            popoverPos
              ? {
                  top: `${popoverPos.top}px`,
                  right: `${popoverPos.right}px`,
                  maxHeight: `min(500px, calc(100dvh - ${popoverPos.top + 16}px))`,
                }
              : undefined
          }
          role="dialog"
          aria-label={t("tasksTitle")}
          data-tasks-watch-popover="true"
        >
          <div className={styles.popoverHead}>
            <div className="tabs" role="group" aria-label={t("tabs")}>
              <button
                type="button"
                aria-pressed={tab === "tasks"}
                data-tasks-tab="tasks"
                onClick={() => setTab("tasks")}
              >
                {t("readingTasks")}
                {openTasksCount > 0 ? ` (${openTasksCount})` : ""}
              </button>
              <button
                type="button"
                aria-pressed={tab === "watch"}
                data-tasks-tab="watch"
                onClick={() => setTab("watch")}
              >
                {t("watch")}
              </button>
            </div>
            <button
              type="button"
              className="icon"
              aria-label={t("closeTasks")}
              onClick={() => setOpen(false)}
            >
              <X aria-hidden="true" />
            </button>
          </div>

          <div className={styles.popoverBody}>
            {tab === "tasks" ? (
              <TaskList
                tasks={tasks}
                upcomingDeadlines={upcomingDeadlines}
                onMutate={() => tasksRes.mutate()}
                onNavigate={(path) => {
                  setOpen(false);
                  onNavigate(path);
                }}
                onAskSteward={(prompt) => {
                  setOpen(false);
                  onAskSteward(prompt);
                }}
              />
            ) : (
              <WatchRules
                items={automationsRes.data?.items ?? []}
                onMutate={() => automationsRes.mutate()}
                onOpenArtifact={(artifactId) => {
                  setOpen(false);
                  onOpenArtifact?.(artifactId);
                }}
              />
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
