"use client";
import { useT } from "@/i18n/client/use-t";

import { LibraryClipImage } from "../clip-image";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize, Minimize, X } from "lucide-react";
import { deskEntry, type DeskEntry } from "@/shared/desk";
import type { DeskBoardNodeV1 } from "@/shared/desk-board-v1";
import { libraryFetch, probeLibrarySession } from "../api";
import { useLocale } from "@/i18n/client/provider";
import { deskCaption, resolveDeskClipAttachment } from "./desk-clip-meta";
import {
  readTicket,
  saveTicket,
  leavePresentation,
  type AudienceTicket,
} from "./audience-session";
import { SourcePage } from "./source-page";
import styles from "./desk.module.css";

export type AudienceSlide =
  | {
      kind: "desk_item";
      id: string;
      item: DeskEntry;
      groupTitle?: string;
    }
  | {
      kind: "synthesis_card";
      id: string;
      node: Pick<
        DeskBoardNodeV1,
        "id" | "kind" | "title" | "markdown" | "citations"
      >;
      groupTitle?: string;
    };

type View = { slide: AudienceSlide; index: number; count: number };
type Screen = View | "paused" | "loading" | "unavailable" | "closed";

export function isSynthesisSlideId(id: string): boolean {
  return id.startsWith("syn_");
}

export function renderSynthesisLines(markdown: string): string[] {
  return markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      line
        .replace(/^#+\s+/, "")
        .replace(/^[-*]\s+/, "• ")
        .replace(/\*\*([^*]+)\*\*/g, "$1"),
    );
}

export function AudienceSlideContent({
  slide,
  onUnavailable,
}: {
  slide: AudienceSlide;
  onUnavailable?: () => void;
}) {
  const t = useT("audience");
  const { locale } = useLocale();
  if (slide.kind === "synthesis_card") {
    const lines = renderSynthesisLines(slide.node.markdown ?? "");
    return (
      <article
        key={slide.id}
        className={styles.slide}
        data-present-id={slide.id}
        data-present-kind="synthesis_card"
      >
        {slide.groupTitle && (
          <span className={styles.slideKicker}>{slide.groupTitle}</span>
        )}
        <h2>{slide.node.title || t("outline")}</h2>
        {lines.length > 0 && (
          <div className={styles.slideSynthesisBody}>
            {lines.map((line, idx) => (
              <p key={idx}>{line}</p>
            ))}
          </div>
        )}
        {slide.node.citations && slide.node.citations.length > 0 && (
          <div className={styles.slideCitations}>
            {slide.node.citations.map((cite, idx) => (
              <span
                key={`${cite.paperId}-${idx}`}
                className={styles.slideCitationPill}
              >
                {cite.paperTitle}
                {cite.page ? " " + t("pageSuffix", { page: cite.page }) : ""}
              </span>
            ))}
          </div>
        )}
      </article>
    );
  }

  const { item, groupTitle } = slide;
  const clip = resolveDeskClipAttachment(item);
  return (
    <article
      key={item.id}
      className={styles.slide}
      data-present-id={item.id}
      data-present-kind={clip ? "figure_clip" : "desk_item"}
    >
      {groupTitle && <span className={styles.slideKicker}>{groupTitle}</span>}
      {clip && !item.anchor?.selection ? (
        <div className={styles.slideClipWrap}>
          <LibraryClipImage
            src={clip.imageUrl}
            onUnavailable={onUnavailable}
            alt={
              deskCaption(clip, locale) ||
              t("pageTitle", { title: clip.paperShortTitle, page: clip.page })
            }
            className={styles.slideClipImg}
          />
          {deskCaption(clip, locale) && (
            <p className={styles.slideClipCaption}>
              {deskCaption(clip, locale)}
            </p>
          )}
        </div>
      ) : (
        <>
          {item.anchor?.selection && (
            <blockquote>{item.anchor.selection.text}</blockquote>
          )}
          {item.anchor && item.paperId && !item.anchor.selection && (
            <SourcePage
              paperId={item.paperId}
              anchor={item.anchor}
              projecting
              onUnavailable={onUnavailable}
            />
          )}
        </>
      )}
      <h2>{item.title}</h2>
      <span className={styles.label}>
        {locale === "en-US"
          ? (item.citationEn ?? item.citation)
          : item.citation}
        {(clip?.page || item.anchor?.page) &&
          " " +
            t("pageSuffix", { page: clip?.page ?? item.anchor?.page ?? "" })}
        {item.status &&
          ` · ${locale === "en-US" ? (item.statusEn ?? item.status) : item.status}`}
      </span>
    </article>
  );
}

export function Audience({ session }: { session: string }) {
  const t = useT("audience");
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
  const currentSlide = typeof screen === "object" ? screen.slide : null;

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
        const response = await libraryFetch("/api/desk", {
          cache: "no-store",
          signal: controller.signal,
          headers: {
            "X-Library-Session": session,
            "X-Folio-Audience": id,
            ...(ticket.fromBoard ? { "X-Folio-Board": "1" } : {}),
          },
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
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (data.id !== id || data.changed) {
          pause("unavailable");
          return;
        }
        const groupTitle =
          typeof data.groupTitle === "string" ? data.groupTitle : undefined;
        let slide: AudienceSlide;
        if (isSynthesisSlideId(id)) {
          if (!ticket.fromBoard || data.kind !== "synthesis_card") {
            pause("unavailable");
            return;
          }
          slide = { kind: "synthesis_card", id, node: data, groupTitle };
        } else {
          slide = {
            kind: "desk_item",
            id,
            item: deskEntry.parse(data),
            groupTitle,
          };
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
        setScreen({ slide, index, count: ticket.order.length });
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
        PerformanceNavigationTiming | undefined;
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
    if (!currentSlide) return;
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
  }, [currentSlide, load]);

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
      const probe = await probeLibrarySession({ timeoutMs: 2500 });
      if (probe.ok && probe.session === session)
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
      aria-label={t("presentation")}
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
        {(currentSlide || screen === "loading") && (
          <button
            className={styles.exit}
            ref={exitButton}
            aria-label={t("exit")}
            onClick={() => void exit()}
          >
            <X />
          </button>
        )}
        {canExpand && (
          <button
            className={styles.full}
            aria-label={full ? t("leaveFull") : t("full")}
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
        {currentSlide ? (
          <AudienceSlideContent
            slide={currentSlide}
            onUnavailable={unavailable}
          />
        ) : (
          <div className={styles.cover}>
            <p>
              {screen === "loading"
                ? t("checking")
                : screen === "paused"
                  ? t("paused")
                  : screen === "closed"
                    ? t("ended")
                    : t("changed")}
            </p>
            {screen === "paused" && (
              <button
                ref={resumeButton}
                onClick={() => void load(readTicket())}
              >
                {t("resume")}
              </button>
            )}
            {screen !== "loading" && (
              <button
                ref={exitButton}
                className={styles.leave}
                onClick={() => void exit()}
              >
                {t("exit")}
              </button>
            )}
          </div>
        )}
        {typeof screen === "object" && (
          <footer>
            <button
              aria-label={t("previous")}
              disabled={!screen.index}
              onClick={() => step(-1)}
            >
              <ChevronLeft />
            </button>
            <span>
              {screen.index + 1} / {screen.count}
            </span>
            <button
              aria-label={t("next")}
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
