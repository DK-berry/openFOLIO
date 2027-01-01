"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { ReaderActions } from "./regions/actions";
import { Lightbulb, NotebookPen, Sparkles } from "lucide-react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer } from "pdfjs-dist";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { PutAside } from "../desk/controls";
import { pdfDigest } from "@/shared/desk";
import type { Highlight, Paper } from "@/shared";
import type { QuickExplainResponseV1 } from "@/shared/reader-companion-v1";
import { useToast } from "../ui/feedback";
import { HIGHLIGHT_COLORS } from "./annotation-format";
import { extractCitationHintFromText } from "./companion-api";
import { areaText, readPageText } from "./pdf-content";
import { QuickExplainPopover } from "./quick-explain-popover";
import {
  computeSelectionPopoverPlacement,
  selectionBounds,
  type PopoverPlacement,
} from "./selection-popover";
import {
  highlightRects,
  rectStyle,
  type AnnotationResult,
  type ClipAction,
  type ClipDraft,
  type InteractionMode,
  type PageRect,
  type SelectionContext,
} from "./types";
import craftTactile from "../ui-craft/craft-tactile.module.css";
import {
  getClientPref,
  hydrateClientPrefs,
  setClientPref,
  subscribeClientPref,
} from "@/lib/client-prefs";
import styles from "./reader.module.css";

// PDF.js emits separate spans for font changes and explicit breaks between
// lines. Limit the lookup to adjacent fragments on the same visual line.
function adjacentCitationText(span: HTMLElement, before: boolean) {
  let edge: Element = span;
  let text = "";
  for (let i = 0; i < 4 && text.length < 200; i++) {
    const neighbor = before ? edge.previousElementSibling : edge.nextElementSibling;
    if (!neighbor || neighbor.tagName !== "SPAN") break;
    const a = edge.getBoundingClientRect();
    const b = neighbor.getBoundingClientRect();
    const gap = before ? a.left - b.right : b.left - a.right;
    const height = Math.max(a.height, b.height);
    if (gap < -height / 2 || gap > height || b.bottom <= a.top || b.top >= a.bottom) break;
    const space = gap > height * 0.16 ? " " : "";
    const fragment = neighbor.textContent ?? "";
    text = before ? fragment + space + text : text + space + fragment;
    edge = neighbor;
  }
  return before ? text.slice(-200) : text.slice(0, 200);
}

function readLastColor(): string {
  const saved = getClientPref("lastHighlightColor", HIGHLIGHT_COLORS[0].hex);
  if (HIGHLIGHT_COLORS.some((c) => c.hex === saved)) return saved;
  return HIGHLIGHT_COLORS[0].hex;
}

function writeLastColor(hex: string) {
  if (HIGHLIGHT_COLORS.some((c) => c.hex === hex)) {
    setClientPref("lastHighlightColor", hex);
  }
}

function passageRect(rects: PageRect[]): PageRect {
  return box(
    Math.min(...rects.map((r) => r.x)),
    Math.min(...rects.map((r) => r.y)),
    Math.max(...rects.map((r) => r.x + r.width)),
    Math.max(...rects.map((r) => r.y + r.height)),
  );
}

function box(x1: number, y1: number, x2: number, y2: number): PageRect {
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const x = clamp(Math.min(x1, x2));
  const y = clamp(Math.min(y1, y2));
  return {
    x,
    y,
    width: clamp(Math.max(x1, x2)) - x,
    height: clamp(Math.max(y1, y2)) - y,
  };
}

function cropCanvas(source: HTMLCanvasElement, rect: PageRect) {
  const x = Math.round(rect.x * source.width);
  const y = Math.round(rect.y * source.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round((rect.x + rect.width) * source.width) - x;
  canvas.height = Math.round((rect.y + rect.height) * source.height) - y;
  canvas
    .getContext("2d")
    ?.drawImage(
      source,
      x,
      y,
      canvas.width,
      canvas.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
  return new Promise<Blob | null>((resolve) =>
    canvas.toBlob((blob) => {
      canvas.width = 0;
      canvas.height = 0;
      resolve(blob);
    }, "image/png"),
  );
}

type Popup =
  | {
      mode: "text";
      selection: SelectionContext;
    }
  | {
      mode: "explain";
      selection: SelectionContext;
      placement: PopoverPlacement;
    }
  | {
      mode: "crop";
      attachment: string | undefined;
      rect: PageRect;
      image: Blob;
    };

function measurePopover(
  page: HTMLElement,
  rects: readonly PageRect[],
  toolbar?: HTMLElement,
): PopoverPlacement {
  const pageRect = page.getBoundingClientRect();
  const pane = page.closest("[data-pdf-pane]")?.getBoundingClientRect();
  if (toolbar) {
    const { maxWidth } = selectionBounds(pageRect, pane);
    toolbar.style.maxWidth = `${maxWidth}px`;
  }
  return computeSelectionPopoverPlacement({
    rects,
    expanded: !toolbar,
    pageWidth: pageRect.width,
    pageHeight: pageRect.height,
    pageRectInViewport: pageRect,
    paneRectInViewport: pane,
    // Layout width excludes the transient scale of the entrance animation.
    halfWidth: toolbar ? parseFloat(getComputedStyle(toolbar).width) / 2 : undefined,
    toolbarHeight: toolbar?.offsetHeight,
  });
}

export const PdfPage = memo(function PdfPage({
  paper,
  attachment,
  pdfjs,
  doc,
  page,
  scale,
  width,
  height,
  mode,
  highlights,
  searchRects,
  pulse,
  onCreateHighlight,
  onAskSelection,
  onSelectHighlight,
  onSaveClip,
  onSaveQuickExplain,
  onGlanceCitation,
  regions,
}: {
  pdfjs: typeof import("pdfjs-dist");
  doc: PDFDocumentProxy;
  paper: Paper;
  attachment: string | undefined;
  page: number;
  scale: number;
  width: number;
  height: number;
  mode: InteractionMode;
  highlights: Highlight[];
  searchRects: PageRect[];
  pulse?: { nonce: number; rects?: PageRect[]; preview?: boolean };
  onCreateHighlight: (
    selection: SelectionContext,
    color: string,
    quote: boolean,
  ) => Promise<AnnotationResult>;
  onAskSelection: (selection: SelectionContext, explanation?: QuickExplainResponseV1) => void;
  onSelectHighlight: (highlight: Highlight) => void;
  onSaveClip: (draft: ClipDraft, action: ClipAction) => Promise<AnnotationResult>;
  onSaveQuickExplain?: (
    selection: SelectionContext,
    result: QuickExplainResponseV1,
  ) => Promise<void> | void;
  regions?: React.RefObject<ReaderActions | null>;
  onGlanceCitation?: (hint: { citationText: string; doi?: string }) => void;
}) {
  const t = useT("reader");
  const { locale } = useLocale();
  const card = useRef<HTMLDivElement>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(clickTimer.current), [doc, page, attachment]);
  const toolbar = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const currentScale = useRef(scale);
  const readyText = useRef<{
    doc: PDFDocumentProxy;
    page: number;
    userUnit: number;
  } | null>(null);
  const readyCanvas = useRef<HTMLCanvasElement | null>(null);
  const dragging = useRef<{ x: number; y: number } | null>(null);
  const toast = useToast();
  const [popup, setPopup] = useState<Popup | null>(null);
  const [marquee, setMarquee] = useState<PageRect | null>(null);
  const [activeColor, setActiveColor] = useState<string>(() =>
    typeof window === "undefined" ? HIGHLIGHT_COLORS[0].hex : readLastColor(),
  );
  useEffect(() => {
    void hydrateClientPrefs();
    const syncColor = () => setActiveColor(readLastColor());
    syncColor();
    return subscribeClientPref("lastHighlightColor", syncColor);
  }, []);
  const [busy, setBusy] = useState(false);
  const [failedScale, setFailedScale] = useState<number | null>(null);
  const [previousMode, setPreviousMode] = useState(mode);
  if (previousMode !== mode) {
    setPreviousMode(mode);
    setPopup(null);
    setMarquee(null);
  }

  // PDF.js positions spans in page-relative coordinates. Keep their DOM ranges
  // intact across zooms and resize them with the canvas before the next paint.
  useLayoutEffect(() => {
    currentScale.current = scale;
    const layer = readyText.current;
    const box = text.current;
    if (!layer || !box) return;
    if (layer.doc !== doc || layer.page !== page) {
      box.replaceChildren();
      readyText.current = null;
      return;
    }
    box.style.setProperty("--total-scale-factor", String(scale * layer.userUnit));
  }, [doc, page, scale]);

  useEffect(() => {
    const surface = canvas.current;
    const textBox = text.current;
    if (!surface || !textBox) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    let textLayer: TextLayer | undefined;
    let renderedPage: PDFPageProxy | undefined;

    async function render() {
      let buffer: HTMLCanvasElement | undefined;
      try {
        const pdfPage = await doc.getPage(page);
        renderedPage = pdfPage;
        if (cancelled || !surface || !textBox) return;
        const viewport = pdfPage.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const targetW = Math.max(1, Math.round(viewport.width * dpr));
        const targetH = Math.max(1, Math.round(viewport.height * dpr));

        // Render onto an offscreen buffer first so zooming never flashes blank white
        buffer = document.createElement("canvas");
        buffer.width = targetW;
        buffer.height = targetH;
        task = pdfPage.render({
          canvas: buffer,
          viewport,
          transform: [
            buffer.width / viewport.width,
            0,
            0,
            buffer.height / viewport.height,
            0,
            0,
          ],
        });
        await task.promise;
        if (cancelled) return;

        surface.width = targetW;
        surface.height = targetH;
        const ctx = surface.getContext("2d");
        ctx?.drawImage(buffer, 0, 0);
        readyCanvas.current = surface;

        if (readyText.current?.doc === doc && readyText.current.page === page) return;
        // PDF.js alternates measuring glyphs with appending spans. Stage the
        // layer off-document so those reads don't force layout after every write.
        const staged = document.createElement("div");
        staged.style.setProperty(
          "--total-scale-factor",
          String(viewport.scale * viewport.userUnit),
        );
        textLayer = new pdfjs.TextLayer({
          textContentSource: pdfPage.streamTextContent(),
          container: staged,
          viewport,
        });
        await textLayer.render();
        if (cancelled) return;
        // Fit-to-width may have committed while the first text layer was staged.
        // Publish it at the current scale, just like the resize path above.
        staged.style.setProperty(
          "--total-scale-factor",
          String(currentScale.current * viewport.userUnit),
        );
        textBox.style.cssText = staged.style.cssText;
        textBox.dataset.mainRotation = String(viewport.rotation);
        const content = document.createRange();
        content.selectNodeContents(staged);
        textBox.replaceChildren(content.extractContents());
        readyText.current = { doc, page, userUnit: viewport.userUnit };
      } catch {
        if (!cancelled) setFailedScale(scale);
      } finally {
        if (buffer) {
          buffer.width = 0;
          buffer.height = 0;
        }
        renderedPage?.cleanup();
      }
    }
    void render();
    return () => {
      cancelled = true;
      task?.cancel();
      textLayer?.cancel();
      renderedPage?.cleanup();
    };
  }, [doc, page, pdfjs, scale]);

  // Explicitly release WebKit/GPU IOSurface backing store when a page unmounts.
  useEffect(() => {
    const surface = canvas.current;
    return () => {
      readyCanvas.current = null;
      if (surface) {
        surface.width = 0;
        surface.height = 0;
      }
    };
  }, []);

  // 4-way clean dismissal: outside pointerdown, Escape, collapsed selection, or scroll > 24px
  useEffect(() => {
    if (!popup) return;
    const pane = card.current?.closest<HTMLElement>("[data-pdf-pane]");
    const startScrollTop = pane?.scrollTop ?? 0;
    const startScrollLeft = pane?.scrollLeft ?? 0;

    let interactingInsidePopover = false;

    function handlePointerDown(event: globalThis.PointerEvent) {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-selection-popover]")
      ) {
        interactingInsidePopover = true;
        return;
      }
      interactingInsidePopover = false;
      setPopup(null);
    }

    function handlePointerUp() {
      interactingInsidePopover = false;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setPopup(null);
        window.getSelection()?.removeAllRanges();
      }
    }

    function handleSelectionChange() {
      if (popup?.mode !== "text" || interactingInsidePopover) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        setPopup(null);
      }
    }

    function handlePaneScroll() {
      if (!pane) return;
      if (
        Math.abs(pane.scrollTop - startScrollTop) > 24 ||
        Math.abs(pane.scrollLeft - startScrollLeft) > 24
      ) {
        setPopup(null);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("selectionchange", handleSelectionChange);
    pane?.addEventListener("scroll", handlePaneScroll, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("selectionchange", handleSelectionChange);
      pane?.removeEventListener("scroll", handlePaneScroll);
    };
  }, [popup]);

  const version = pdfDigest.safeParse(paper.metadata.pdfSha256).data;

  function handleMouseUp(event?: MouseEvent<HTMLDivElement>) {
    if (mode !== "text" || !card.current) return;
    clearTimeout(clickTimer.current);
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) {
      if (
        event?.button === 0 &&
        onGlanceCitation &&
        event.target instanceof HTMLElement &&
        text.current?.contains(event.target)
      ) {
        const token = event.target.firstChild;
        if (token instanceof Text) {
          const target = event.target;
          const hint = extractCitationHintFromText(
            token.data,
            (start, end) => {
              const range = document.createRange();
              range.setStart(token, start);
              range.setEnd(token, end);
              return Array.from(range.getClientRects()).some(
                (rect) =>
                  event.clientX >= rect.left &&
                  event.clientX <= rect.right &&
                  event.clientY >= rect.top &&
                  event.clientY <= rect.bottom,
              );
            },
            {
              before: adjacentCitationText(target, true),
              after: adjacentCitationText(target, false),
            },
          );
          if (hint) {
            setPopup(null);
            onGlanceCitation(hint);
            return;
          }
        }
      }
      if (
        regions &&
        attachment &&
        event?.button === 0 &&
        event.target instanceof HTMLElement &&
        !event.target.closest("button") &&
        (event.target.tagName !== "SPAN" ||
          (event.target.textContent?.length ?? 0) < 55 ||
          /^(Fig|Table|表|图)/i.test(event.target.textContent ?? ""))
      ) {
        const bounds = card.current.getBoundingClientRect();
        const point: [number, number] = [
          (event.clientX - bounds.left) / bounds.width,
          (event.clientY - bounds.top) / bounds.height,
        ];
        clickTimer.current = setTimeout(() => {
          if (window.getSelection()?.isCollapsed) regions.current?.inspect({ page, attachment, point });
        }, 210);
      }
      return;
    }
    const range = selection.getRangeAt(0);
    if (!text.current?.contains(range.commonAncestorContainer)) return;
    const value = selection.toString().trim();
    if (!value) return;
    const bounds = card.current.getBoundingClientRect();
    const rects = Array.from(range.getClientRects())
      .flatMap((r) => {
        if (r.width < 1 || r.height < 1) return [];
        const rect = box(
          (r.left - bounds.left) / bounds.width,
          (r.top - bounds.top) / bounds.height,
          (r.right - bounds.left) / bounds.width,
          (r.bottom - bounds.top) / bounds.height,
        );
        return rect.width && rect.height ? [rect] : [];
      })
      .slice(0, 48);
    if (rects.length) {
      if (event?.isTrusted)
        regions?.current?.selection({ page, attachment, rect: passageRect(rects) }, value);
      setPopup({
        mode: "text",
        selection: { attachment, page, text: value, rects },
      });
    }
  }

  function point(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) / bounds.width,
      y: (event.clientY - bounds.top) / bounds.height,
    };
  }

  function startCrop(event: PointerEvent<HTMLDivElement>) {
    if (mode !== "crop" || !readyCanvas.current || busy || event.button !== 0)
      return;
    if (event.target instanceof Element && event.target.closest("button"))
      return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = point(event);
    const { x, y } = dragging.current;
    setMarquee(box(x, y, x, y));
  }

  function moveCrop(event: PointerEvent<HTMLDivElement>) {
    if (
      mode !== "crop" ||
      !event.currentTarget.hasPointerCapture(event.pointerId) ||
      !dragging.current
    )
      return;
    const { x, y } = point(event);
    setMarquee(box(dragging.current.x, dragging.current.y, x, y));
  }

  async function finishCrop(event: PointerEvent<HTMLDivElement>) {
    const start = dragging.current;
    dragging.current = null;
    setMarquee(null);
    if (
      mode !== "crop" ||
      !start ||
      !event.currentTarget.hasPointerCapture(event.pointerId) ||
      !readyCanvas.current
    )
      return;
    const { x, y } = point(event);
    const rect = box(start.x, start.y, x, y);
    if (rect.width * width < 16 || rect.height * height < 16) return;
    if (event.isTrusted) regions?.current?.selection({ page, attachment, rect });
    try {
      const image = await cropCanvas(readyCanvas.current, rect);
      if (!image) throw new Error("No crop image");
      setPopup({
        mode: "crop",
        attachment,
        rect,
        image,
      });
    } catch {
      toast(t("cropFailedToast"), true);
    }
  }

  async function saveClip(
    draft: Extract<Popup, { mode: "crop" }>,
    action: ClipAction,
  ) {
    setBusy(true);
    try {
      const pageText =
        action === "ai"
          ? await doc
              .getPage(page)
              .then(readPageText)
              .then(
                (pageContent) => areaText(pageContent, draft.rect),
                () => "",
              )
          : "";
      const result = await onSaveClip(
        { attachment: draft.attachment, page, rect: draft.rect, image: draft.image, pageText },
        action,
      );
      if (result !== "failed") setPopup(null);
    } finally {
      setBusy(false);
    }
  }

  async function saveText(
    selection: SelectionContext,
    quote: boolean,
    colorHex: string = activeColor,
  ) {
    setBusy(true);
    setActiveColor(colorHex);
    writeLastColor(colorHex);
    try {
      if ((await onCreateHighlight(selection, colorHex, quote)) !== "failed") {
        setPopup(null);
        window.getSelection()?.removeAllRanges();
      }
    } finally {
      setBusy(false);
    }
  }

  const visiblePopup =
    popup && (popup.mode === mode || (mode === "text" && popup.mode === "explain"))
      ? popup
      : null;

  useLayoutEffect(() => {
    const plate = toolbar.current;
    const page = card.current;
    if (!plate || !page || !visiblePopup || visiblePopup.mode === "explain") return;
    const rects = visiblePopup.mode === "crop" ? [visiblePopup.rect] : visiblePopup.selection.rects;
    const pane = page.closest("[data-pdf-pane]");
    const position = () => {
      const placement = measurePopover(page, rects, plate);
      plate.dataset.popoverAbove = String(placement.above);
      plate.style.left = `${placement.leftPx}px`;
      plate.style.top = `${placement.topPx}px`;
      plate.style.setProperty("--selection-caret", `${placement.caretOffsetPx}px`);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(plate);
    observer.observe(page);
    if (pane) observer.observe(pane);
    pane?.addEventListener("scroll", position, { passive: true });
    return () => {
      observer.disconnect();
      pane?.removeEventListener("scroll", position);
    };
  }, [visiblePopup]);

  const draftRect =
    marquee ?? (visiblePopup?.mode === "crop" ? visiblePopup.rect : null);

  return (
    <>
      <div
        ref={card}
        className={`${styles.pageCard} ${mode === "crop" ? styles.cropMode : ""}`}
        onMouseUp={(event) => handleMouseUp(event)}
        onTouchEnd={() => requestAnimationFrame(() => handleMouseUp())}
        onPointerDown={startCrop}
        onPointerMove={moveCrop}
        onPointerUp={(event) => void finishCrop(event)}
        onLostPointerCapture={() => {
          dragging.current = null;
          setMarquee(null);
        }}
      >
        <canvas ref={canvas} className={styles.pageCanvas} />
        <div className={styles.highlightLayer}>
          {highlights.flatMap((h) =>
            highlightRects(h).map((rect, index) => (
              <button
                key={`${h.id}-${index}`}
                type="button"
                className={
                  h.kind === "area" ? styles.areaOutline : styles.highlightRect
                }
                aria-label={
                  h.kind === "area"
                    ? t("viewClipAria", { page })
                    : t("viewHighlightAria", { text: h.text.slice(0, 30) })
                }
                style={{
                  ...rectStyle(rect),
                  ...(h.kind === "text" && { backgroundColor: h.color }),
                }}
                onClick={() => onSelectHighlight(h)}
                tabIndex={mode === "crop" ? -1 : 0}
              />
            )),
          )}
          {searchRects.map((rect, index) => (
            <span
              key={index}
              className={styles.searchRect}
              style={rectStyle(rect)}
            />
          ))}
        </div>
        <div ref={text} className={styles.textLayer} />
        {draftRect && (
          <div className={styles.marquee} style={rectStyle(draftRect)} />
        )}
        {pulse &&
          (pulse.rects?.length
            ? pulse.rects
            : [
                {
                  x: 0.015,
                  y: 0.01,
                  width: 0.97,
                  height: Math.min(0.04, 25 / height),
                },
              ]
          ).map((rect, index) => (
            <span
              key={`${pulse.nonce}-${index}`}
              className={styles.pulseRect}
              data-rect-pulse={pulse.rects?.length ? "exact" : "page"}
              data-source-hit={
                pulse.preview && pulse.rects?.length ? true : undefined
              }
              style={rectStyle(rect)}
            />
          ))}
        {failedScale === scale && (
          <p className={styles.pageRenderError}>{t("pageRenderFailed")}</p>
        )}
      </div>

      {visiblePopup && visiblePopup.mode === "explain" && (
        <QuickExplainPopover
          paperId={paper.id}
          page={page}
          selectedText={visiblePopup.selection.text}
          placement={visiblePopup.placement}
          onSaveToNote={async (result) => {
            await onSaveQuickExplain?.(visiblePopup.selection, result);
            setPopup(null);
            window.getSelection()?.removeAllRanges();
          }}
          onAskSteward={(result) => {
            onAskSelection(visiblePopup.selection, result);
            setPopup(null);
            window.getSelection()?.removeAllRanges();
          }}
          onClose={() => {
            setPopup(null);
            window.getSelection()?.removeAllRanges();
          }}
        />
      )}

      {visiblePopup && visiblePopup.mode !== "explain" && (
        <div
          data-selection-popover="true"
          data-popover-mode={visiblePopup.mode}
          ref={toolbar}
          role="toolbar"
          aria-label={
            visiblePopup.mode === "text"
              ? t("selectionToolbarAria")
              : t("cropToolbarAria")
          }
          className={`${styles.selectionPopover} ${craftTactile.selectionPlate}`}
          onMouseDown={(event) => {
            // Preserve native text selection highlight while clicking action buttons
            event.preventDefault();
          }}
          onPointerDown={(event) => {
            event.preventDefault();
          }}
        >
          <span className={styles.popoverCaret} aria-hidden="true" />

          {visiblePopup.mode === "text" ? (
            <div
              className={`${styles.popoverCapsuleRow} ${craftTactile.selectionInnerItems}`}
              data-selection-items="true"
            >
              <div
                className={styles.colorBeads}
                role="group"
                aria-label={t("colorBeadsAria")}
              >
                {HIGHLIGHT_COLORS.map((choice) => {
                  const choiceLabel =
                    locale === "en-US" ? choice.labelEn : choice.label;
                  return (
                    <button
                      key={choice.hex}
                      type="button"
                      className={`${styles.colorBeadBtn} ${craftTactile.tactilePress}`}
                      data-highlight-bead={choice.hex}
                      data-active={
                        activeColor === choice.hex ? "true" : undefined
                      }
                      aria-label={t("highlightColorAria", {
                        label: choiceLabel,
                      })}
                      title={t("highlightColorTitle", { label: choiceLabel })}
                      disabled={busy}
                      onClick={() =>
                        void saveText(visiblePopup.selection, false, choice.hex)
                      }
                    >
                      <span
                        className={styles.colorBead}
                        style={{ backgroundColor: choice.hex }}
                      />
                    </button>
                  );
                })}
              </div>

              <span className={styles.popoverDivider} aria-hidden="true" />

              <button
                type="button"
                className={`${styles.popoverActionBtn} ${craftTactile.tactilePress}`}
                data-selection-quick-explain="true"
                disabled={busy}
                onClick={() => {
                  if (!card.current) return;
                  setPopup({
                    mode: "explain",
                    selection: visiblePopup.selection,
                    placement: measurePopover(card.current, visiblePopup.selection.rects),
                  });
                }}
              >
                <Lightbulb size={13} aria-hidden="true" />
                <span>{t("quickExplainShort")}</span>
              </button>

              <span className={styles.popoverDivider} aria-hidden="true" />

              <button
                type="button"
                className={`${styles.popoverActionBtn} ${styles.popoverActionAi} ${craftTactile.tactilePress}`}
                data-selection-ask-ai="true"
                disabled={busy}
                onClick={() => {
                  onAskSelection(visiblePopup.selection);
                  window.getSelection()?.removeAllRanges();
                  setPopup(null);
                }}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>{t("askAiPassage")}</span>
              </button>

              <span className={styles.popoverDivider} aria-hidden="true" />

              <button
                type="button"
                className={`${styles.popoverActionBtn} ${craftTactile.tactilePress}`}
                data-selection-quote-note="true"
                disabled={busy}
                onClick={() =>
                  void saveText(visiblePopup.selection, true, activeColor)
                }
              >
                <NotebookPen size={13} aria-hidden="true" />
                <span>{t("quoteToNote")}</span>
              </button>
              {regions && attachment && (
                <button
                  type="button"
                  className={styles.popoverActionBtn}
                  onClick={() => {
                    regions.current?.selection(
                      { attachment, page, rect: passageRect(visiblePopup.selection.rects) },
                      visiblePopup.selection.text,
                      true,
                    );
                    window.getSelection()?.removeAllRanges();
                    setPopup(null);
                  }}
                >
                  {locale === "en-US" ? "Explore" : "探索"}
                </button>
              )}
              {version && (
                <PutAside
                  source={{
                    paperId: paper.id,
                    anchor: {
                      version,
                      page,
                      selection: {
                        text: visiblePopup.selection.text,
                        rects: visiblePopup.selection.rects,
                      },
                    },
                  }}
                  onAdded={() => {
                    window.getSelection()?.removeAllRanges();
                    setPopup(null);
                  }}
                />
              )}
            </div>
          ) : (
            <div
              className={`${styles.popoverCapsuleRow} ${craftTactile.selectionInnerItems}`}
              data-selection-items="true"
            >
              {regions && attachment && (
                <>
                  <button
                    type="button"
                    className={styles.popoverActionBtn}
                    data-crop-inspect
                    onClick={() => {
                      regions.current?.inspect({
                        attachment: visiblePopup.attachment,
                        page,
                        rect: visiblePopup.rect,
                      });
                      setPopup(null);
                    }}
                  >
                    {locale === "en-US" ? "Inspect" : "精读"}
                  </button>
                  <button
                    type="button"
                    className={styles.popoverActionBtn}
                    onClick={() => {
                      regions.current?.selection(
                        { attachment: visiblePopup.attachment, page, rect: visiblePopup.rect },
                        undefined,
                        true,
                      );
                      setPopup(null);
                    }}
                  >
                    {locale === "en-US" ? "Explore" : "探索"}
                  </button>
                </>
              )}
              <button
                className={`${styles.popoverActionBtn} ${craftTactile.tactilePress}`}
                type="button"
                disabled={busy}
                onClick={() => void saveClip(visiblePopup, "note")}
              >
                {t("clipInsertNote")}
              </button>
              <span className={styles.popoverDivider} aria-hidden="true" />
              <button
                className={`${styles.popoverActionBtn} ${styles.popoverActionAi} ${craftTactile.tactilePress}`}
                type="button"
                disabled={busy}
                onClick={() => void saveClip(visiblePopup, "ai")}
              >
                <Sparkles size={13} aria-hidden="true" />
                {t("clipAiAnalyze")}
              </button>
              <span className={styles.popoverDivider} aria-hidden="true" />
              <button
                className={`${styles.popoverActionBtn} ${craftTactile.tactilePress}`}
                type="button"
                disabled={busy}
                onClick={() => void saveClip(visiblePopup, "save")}
              >
                {t("clipSaveOnly")}
              </button>
              <span className={styles.popoverDivider} aria-hidden="true" />
              <button
                className={`${styles.popoverActionBtn} ${craftTactile.tactilePress}`}
                type="button"
                disabled={busy}
                onClick={() => setPopup(null)}
              >
                {t("cancel")}
              </button>
            </div>
          )}
        </div>
      )}
      <span
        className={styles.pageBadge}
        data-pdf-page-badge={page}
        aria-hidden="true"
      >
        p.{page}
      </span>
    </>
  );
});
