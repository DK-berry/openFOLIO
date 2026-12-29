"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Minus, Plus, LocateFixed } from "lucide-react";
import type { PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
import type { DiscoverSource } from "@/shared/discover";
import { pageText } from "@/shared/reader-source";
import { useDesk } from "../desk/provider";
import { rectStyle, type PageRect } from "../reader/types";
import { readPageText, citationRects, type PageText } from "../reader/pdf-content";
import { check, regionFor } from "./api";
import { useCopy } from "./copy";
import styles from "./discover.module.css";

export type Original = DiscoverSource & { page: number; attachment: string };

export function located(source?: DiscoverSource): source is Original {
  return !!source?.page && !!source.attachment;
}

// Superscripts and multi-column text can differ between the local index
// and PDF.js. Only mark an independently unique literal span on this page,
// and identify it explicitly as context, never as a verified equation.
function locate(layer: PageText, source: Original) {
  const text = pageText(source.text ?? "").trim();
  const find = (quote: string) =>
    citationRects(layer, {
      page: source.page,
      quote,
      context: { before: "", after: "" },
    });
  const exact = find(text);
  if (exact.length || source.kind === "selection" || source.clipId) return { rects: exact, nearby: false };
  const words = text.split(/\s+/);
  for (const length of [10, 7, 5, 4]) {
    for (let i = 0; i + length <= words.length && i < 24; i++) {
      const quote = words.slice(i, i + length).join(" ");
      if (quote.length < 22 || !/\p{L}{4,}/u.test(quote)) continue;
      const rects = find(quote);
      if (rects.length) return { rects, nearby: true };
    }
  }
  return { rects: [], nearby: false };
}

// Keep the real reader mounted and stationary underneath. No position
// observer, autosave, annotations, comparison model or dwell tracker here.
export function OriginalPage({
  source,
  thumbnail = false,
  shown = true,
  explore,
}: {
  source: Original;
  thumbnail?: boolean;
  shown?: boolean;
  explore?: (s: DiscoverSource) => void;
}) {
  const t = useCopy();
  const { session } = useDesk();
  const [page, setPage] = useState(source.page);
  const [zoom, setZoom] = useState(1);
  const [info, setInfo] = useState<{
    title: string;
    pages: number;
    rects: PageRect[];
    page: number;
    nearby: boolean;
    caption: boolean;
  }>();
  const [failed, setFailed] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!thumbnail);
  const active = info?.page === page ? info : undefined;
  useEffect(() => {
    const node = container.current;
    if (!node || !thumbnail) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(node);
    return () => observer.disconnect();
  }, [thumbnail]);

  useEffect(() => {
    if (!visible) return;
    const target = canvas.current;
    if (!target) return;
    let job: PDFDocumentLoadingTask | undefined, render: RenderTask | undefined;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const { pages, digest, title } = await check(source, signal);
      const { loadPdfJs } = await import("../reader/pdf-viewer");
      const pdf = await loadPdfJs();
      signal.throwIfAborted();
      job = pdf.getDocument({
        url: "/api/papers/" + encodeURIComponent(source.paperId) + "/pdf?v=" + digest,
        httpHeaders: { "X-Library-Session": session },
        disableAutoFetch: true,
        disableStream: true,
        verbosity: pdf.VerbosityLevel.ERRORS,
      });
      const doc = await job.promise;
      if (doc.numPages !== pages) throw Error();
      const current = await doc.getPage(page);
      const base = current.getViewport({ scale: 1 });
      const viewport = current.getViewport({
        scale: Math.min((thumbnail ? 320 : 1800) / base.width, (thumbnail ? 450 : 2700) / base.height),
      });
      let nearby = false,
        caption = false;
      const rects: PageRect[] = [];
      if (page === source.page) {
        if (source.rect) rects.push(source.rect);
        else {
          const region = !thumbnail && (await regionFor(source, signal));
          if (region) rects.push(region.rect);
          else if (source.text) {
            const layer = await readPageText(current);
            const located = locate(layer, source);
            rects.push(...located.rects);
            nearby = located.nearby;
            caption = source.kind === "figure";
          }
        }
      }
      signal.throwIfAborted();
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      render = current.render({ canvas: target, viewport });
      await render.promise;
      await check(source, signal);
      signal.throwIfAborted();
      setInfo({ title, pages, rects, page, nearby, caption });
      setFailed(false);
      current.cleanup();
    })()
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      })
      .finally(() => {
        void job?.destroy().catch(() => {});
      });
    return () => {
      controller.abort();
      render?.cancel();
      void job?.destroy().catch(() => {});
      target.width = target.height = 0;
    };
  }, [source, visible, page, session, thumbnail]);

  // Keep the hidden pane's scroll position, but revalidate before displaying
  // any cached pixels after a nested exploration or a switch between windows.
  const wasHidden = useRef(false);
  useLayoutEffect(() => {
    if (thumbnail) return;
    if (!shown) {
      wasHidden.current = true;
      return;
    }
    const surface = canvas.current!;
    let pending: AbortController | undefined;
    function recheck() {
      pending?.abort();
      const { signal } = (pending = new AbortController());
      surface.style.visibility = "hidden";
      void check(source, signal)
        .then(() => {
          if (!signal.aborted) surface.style.visibility = "";
        })
        .catch(() => {
          if (!signal.aborted) setFailed(true);
        });
    }
    if (wasHidden.current) recheck();
    wasHidden.current = false;
    window.addEventListener("focus", recheck);
    return () => {
      pending?.abort();
      window.removeEventListener("focus", recheck);
    };
  }, [shown, source, thumbnail]);

  function center() {
    const node = view.current;
    const surface = canvas.current;
    if (!node || !surface) return;
    const first = active?.rects[0];
    node.scrollTop = first
      ? surface.clientHeight * first.y - node.clientHeight * (active?.caption ? 0.85 : 0.32)
      : 0;
    node.scrollLeft = first ? surface.clientWidth * first.x - node.clientWidth * 0.2 : 0;
  }
  useEffect(center, [active, zoom]);
  const status = failed
    ? t.changed
    : !active
      ? t.loading
      : page !== source.page
        ? t.original
        : active.nearby
          ? t.context
          : active.rects.length
            ? t.exact
            : t.pageOnly;
  return (
    <div
      ref={container}
      className={thumbnail ? styles.mini : styles.pane}
      data-discover-page={page}
      data-located={!!active?.rects.length && !failed}
    >
      {!thumbnail && (
        <div className={styles.pageHead}>
          <strong>{info?.title ?? t.original}</strong>
          <div className={styles.tools}>
            <button
              type="button"
              aria-label={t.previous}
              disabled={page <= 1 || !active}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft />
            </button>
            <span>
              {t.p}
              {page} / {info?.pages ?? "…"}
            </span>
            <button
              type="button"
              aria-label={t.next}
              disabled={!active || page >= active.pages}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight />
            </button>
            <button
              type="button"
              aria-label={t.smaller}
              disabled={zoom <= 1}
              onClick={() => setZoom(zoom - 0.5)}
            >
              <Minus />
            </button>
            <button
              type="button"
              aria-label={t.larger}
              disabled={zoom >= 3}
              onClick={() => setZoom(zoom + 0.5)}
            >
              <Plus />
            </button>
            <button
              type="button"
              aria-label={t.reset}
              title={t.reset}
              onClick={() => {
                setPage(source.page);
                center();
              }}
            >
              <LocateFixed />
            </button>
            {explore && (
              <button
                type="button"
                disabled={!active || page !== source.page || failed}
                onClick={() => explore(source)}
              >
                {t.explore}
              </button>
            )}
          </div>
          <small role="status">{status}</small>
        </div>
      )}
      <div ref={view} className={styles.paper}>
        {failed && <span>{t.changed}</span>}
        <div
          style={{ width: zoom * 100 + "%", visibility: active && !failed && visible ? "visible" : "hidden" }}
        >
          <canvas ref={canvas} aria-label={t.original + " · " + t.p + page} />
          {active?.rects.map((r, i) => (
            <i key={i} style={rectStyle(r)} />
          ))}
        </div>
      </div>
    </div>
  );
}
