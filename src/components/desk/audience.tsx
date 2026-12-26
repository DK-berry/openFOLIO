"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize, Minimize, X } from "lucide-react";
import { deskEntry, type DeskEntry } from "@/shared/desk";
import {
  readTicket,
  saveTicket,
  leavePresentation,
  type AudienceTicket,
} from "./audience-session";
import { SourcePage } from "./source-page";
import styles from "./desk.module.css";

type View = { item: DeskEntry; index: number; count: number };
type Screen = View | "paused" | "loading" | "unavailable" | "closed";

export function Audience({ session }: { session: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const resumeButton = useRef<HTMLButtonElement>(null);
  const exitButton = useRef<HTMLButtonElement>(null);
  const start = useRef<number | null>(null);
  const request = useRef<AbortController | null>(null);
  const [screen, setScreen] = useState<Screen>("loading");
  const [canExpand, setCanExpand] = useState(false);
  const [full, setFull] = useState(false);
  const leaving = useRef(false);
  const armed = useRef(false);
  const active = useRef(false);
  const returnSession = useRef<string | null>(null);
  const item = typeof screen === "object" ? screen.item : null;

  const pause = useCallback(
    (reason: "paused" | "closed" | "unavailable" = "paused") => {
      active.current = false;
      request.current?.abort();
      request.current = null;
      if (dialog.current) dialog.current.dataset.covered = "true";
      setScreen((previous) =>
        reason === "paused" &&
        (previous === "unavailable" || previous === "closed")
          ? previous
          : reason,
      );
    },
    [],
  );
  const unavailable = useCallback(() => pause("unavailable"), [pause]);

  const load = useCallback(
    async (ticket: AudienceTicket | null, offset = 0, check = false) => {
      if (leaving.current) return;
      if (!ticket || ticket.session !== session) {
        pause("closed");
        return;
      }
      const index = ticket.order.indexOf(ticket.current) + offset;
      const id = ticket.order[index];
      if (!id) {
        pause("unavailable");
        return;
      }
      if (check && (!active.current || request.current)) return;
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      if (!check) setScreen("loading");
      const timer = setTimeout(() => {
        if (request.current === controller) pause("paused");
      }, 5000);
      try {
        const response = await fetch("/api/desk", {
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
          headers: { "X-Library-Session": session, "X-Folio-Audience": id },
        });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          pause(
            response.status === 403
              ? "closed"
              : response.status === 404
                ? "unavailable"
                : "paused",
          );
          return;
        }
        const entry = deskEntry.parse(await response.json());
        if (controller.signal.aborted) return;
        if (entry.id !== id || entry.changed) {
          pause("unavailable");
          return;
        }
        if (!check) {
          saveTicket({ ...ticket, current: id, pending: false });
          if (!armed.current) {
            history.pushState({ folioAudience: true }, "", "/present");
            armed.current = true;
          }
        }
        active.current = true;
        if (dialog.current) delete dialog.current.dataset.covered;
        setScreen({ item: entry, index, count: ticket.order.length });
      } catch {
        if (!controller.signal.aborted) pause();
      } finally {
        clearTimeout(timer);
        if (request.current === controller) request.current = null;
      }
    },
    [pause, session],
  );

  useEffect(() => {
    const host = dialog.current!;
    host.showModal();
    const stop = () => pause();
    const visibility = () => {
      if (document.hidden) pause();
    };
    const show = (e: PageTransitionEvent) => {
      if (e.persisted) pause();
    };
    const change = () => setFull(Boolean(document.fullscreenElement));
    const back = () => {
      armed.current = Boolean(history.state?.folioAudience);
      if (leaving.current) leavePresentation(returnSession.current);
      else pause();
    };
    const frame = requestAnimationFrame(() => {
      setCanExpand(Boolean(document.fullscreenEnabled));
      change();
      armed.current = Boolean(history.state?.folioAudience);
      const ticket = readTicket();
      if (!ticket || ticket.session !== session) {
        pause("closed");
        return;
      }
      const navigation = performance.getEntriesByType("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      try {
        saveTicket({ ...ticket, pending: false });
      } catch {
        pause("closed");
        return;
      }
      if (ticket.pending && navigation?.type === "navigate" && !document.hidden)
        void load(ticket);
      else pause();
    });
    window.addEventListener("popstate", back);
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", show);
    window.addEventListener("offline", stop);
    window.addEventListener("online", stop);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("fullscreenchange", change);
    return () => {
      cancelAnimationFrame(frame);
      request.current?.abort();
      host.close();
      window.removeEventListener("popstate", back);
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", show);
      window.removeEventListener("offline", stop);
      window.removeEventListener("online", stop);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("fullscreenchange", change);
    };
  }, [load, pause, session]);

  useEffect(() => {
    if (!item) return;
    const check = () => void load(readTicket(), 0, true);
    const timer = setInterval(check, 2500);
    const channel =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("folio-desk")
        : null;
    if (channel) channel.onmessage = check;
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      channel?.close();
      window.removeEventListener("focus", check);
    };
  }, [item, load]);

  useEffect(() => {
    if (!dialog.current?.contains(document.activeElement))
      (resumeButton.current ?? exitButton.current)?.focus({
        preventScroll: true,
      });
  }, [screen]);

  async function exit() {
    if (leaving.current) return;
    leaving.current = true;
    pause();
    if (document.fullscreenElement)
      await document.exitFullscreen().catch(() => {});
    // A restarted engine can have the same port and the same paper id.
    // Only restore the private route after a fresh same-session check.
    try {
      const probe = await fetch("/api/collections", {
        method: "HEAD",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(2500),
      });
      if (probe.ok && probe.headers.get("X-Library-Session") === session)
        returnSession.current = session;
    } catch {
      // The default exit does not replay private references.
    }
    if (armed.current) {
      history.back();
    } else leavePresentation(returnSession.current);
  }
  function step(by: number) {
    if (
      typeof screen === "string" ||
      screen.index + by < 0 ||
      screen.index + by >= screen.count
    )
      return;
    void load(readTicket(), by);
  }
  return (
    <dialog
      ref={dialog}
      className={styles.sheet}
      data-presenting="true"
      aria-label="演示"
      onCancel={(e) => {
        e.preventDefault();
        pause();
      }}
    >
      <section
        className={styles.stage}
        onTouchStart={(e) => {
          start.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          const x = start.current;
          if (x !== null && Math.abs(e.changedTouches[0].clientX - x) > 64)
            step(x > e.changedTouches[0].clientX ? 1 : -1);
          start.current = null;
        }}
      >
        {(item || screen === "loading") && (
          <button
            className={styles.exit}
            ref={exitButton}
            aria-label="退出演示"
            onClick={() => void exit()}
          >
            <X />
          </button>
        )}
        {canExpand && (
          <button
            className={styles.full}
            aria-label={full ? "退出全屏" : "全屏"}
            onClick={() => {
              const operation = document.fullscreenElement
                ? document.exitFullscreen()
                : document.documentElement.requestFullscreen();
              void operation.catch(() => setCanExpand(false));
            }}
          >
            {full ? <Minimize /> : <Maximize />}
          </button>
        )}
        {item ? (
          <article key={item.id} className={styles.slide}>
            {item.anchor?.selection && (
              <blockquote>{item.anchor.selection.text}</blockquote>
            )}
            {item.anchor && item.paperId && !item.anchor.selection && (
              <SourcePage
                paperId={item.paperId}
                anchor={item.anchor}
                projecting
                onUnavailable={unavailable}
              />
            )}
            <h2>{item.title}</h2>
            <span className={styles.label}>
              {item.citation}
              {item.anchor && ` · 第 ${item.anchor.page} 页`}
              {item.status && ` · ${item.status}`}
            </span>
          </article>
        ) : (
          <div className={styles.cover}>
            <p>
              {screen === "loading"
                ? "正在核对来源…"
                : screen === "paused"
                  ? "演示已暂停"
                  : screen === "closed"
                    ? "演示已结束"
                    : "原文已更改或不可用"}
            </p>
            {screen === "paused" && (
              <button
                ref={resumeButton}
                onClick={() => void load(readTicket())}
              >
                继续演示
              </button>
            )}
            {screen !== "loading" && (
              <button
                ref={exitButton}
                className={styles.leave}
                onClick={() => void exit()}
              >
                退出演示
              </button>
            )}
          </div>
        )}
        {typeof screen === "object" && (
          <footer>
            <button
              aria-label="上一份"
              disabled={!screen.index}
              onClick={() => step(-1)}
            >
              <ChevronLeft />
            </button>
            <span>
              {screen.index + 1} / {screen.count}
            </span>
            <button
              aria-label="下一份"
              disabled={screen.index === screen.count - 1}
              onClick={() => step(1)}
            >
              <ChevronRight />
            </button>
          </footer>
        )}
      </section>
    </dialog>
  );
}
