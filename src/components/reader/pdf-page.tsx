"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { PDFDocumentProxy, RenderTask, TextLayer } from "pdfjs-dist";
import type { Highlight } from "@/shared";
import { useToast } from "../ui/feedback";
import { HIGHLIGHT_COLORS } from "./annotation-format";
import { areaText, readPageText } from "./pdf-content";
import {
  highlightRects,
  rectStyle,
  type ClipAction,
  type ClipDraft,
  type InteractionMode,
  type PageRect,
  type SelectionContext,
} from "./types";
import styles from "./reader.module.css";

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
    canvas.toBlob(resolve, "image/png"),
  );
}

type Popup =
  | { mode: "text"; selection: SelectionContext }
  | { mode: "crop"; rect: PageRect; image: Blob };

export function PdfPage({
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
}: {
  pdfjs: typeof import("pdfjs-dist");
  doc: PDFDocumentProxy;
  page: number;
  scale: number;
  width: number;
  height: number;
  mode: InteractionMode;
  highlights: Highlight[];
  searchRects: PageRect[];
  pulse?: { nonce: number; rects?: PageRect[] };
  onCreateHighlight: (
    selection: SelectionContext,
    color: string,
    quote: boolean,
  ) => Promise<boolean>;
  onAskSelection: (selection: SelectionContext) => void;
  onSelectHighlight: (highlight: Highlight) => void;
  onSaveClip: (draft: ClipDraft, action: ClipAction) => Promise<boolean>;
}) {
  const card = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const readyCanvas = useRef<HTMLCanvasElement | null>(null);
  const dragging = useRef<{ x: number; y: number } | null>(null);
  const toast = useToast();
  const [popup, setPopup] = useState<Popup | null>(null);
  const [marquee, setMarquee] = useState<PageRect | null>(null);
  const [color, setColor] = useState<string>(HIGHLIGHT_COLORS[0].hex);
  const [busy, setBusy] = useState(false);
  const [failedScale, setFailedScale] = useState<number | null>(null);
  const [previousMode, setPreviousMode] = useState(mode);
  if (previousMode !== mode) {
    setPreviousMode(mode);
    setPopup(null);
    setMarquee(null);
  }

  useEffect(() => {
    const surface = canvas.current;
    const textBox = text.current;
    if (!surface || !textBox) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    let textLayer: TextLayer | undefined;

    async function render() {
      try {
        const pdfPage = await doc.getPage(page);
        if (cancelled || !surface || !textBox) return;
        const viewport = pdfPage.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const targetW = Math.max(1, Math.round(viewport.width * dpr));
        const targetH = Math.max(1, Math.round(viewport.height * dpr));

        // Render onto an offscreen buffer first so zooming never flashes blank white
        const buffer = document.createElement("canvas");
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

        textBox.replaceChildren();
        textBox.style.setProperty(
          "--total-scale-factor",
          String(viewport.scale * viewport.userUnit),
        );
        textLayer = new pdfjs.TextLayer({
          textContentSource: pdfPage.streamTextContent(),
          container: textBox,
          viewport,
        });
        await textLayer.render();
      } catch {
        if (!cancelled) setFailedScale(scale);
      }
    }
    void render();
    return () => {
      cancelled = true;
      task?.cancel();
      textLayer?.cancel();
    };
  }, [doc, page, pdfjs, scale]);

  useEffect(() => {
    if (!popup) return;
    function close(event: globalThis.PointerEvent) {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-selection-popover]")
      )
        return;
      setPopup(null);
    }
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [popup]);

  function handleMouseUp() {
    if (mode !== "text" || !card.current) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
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
    if (rects.length)
      setPopup({ mode: "text", selection: { page, text: value, rects } });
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
    try {
      const image = await cropCanvas(readyCanvas.current, rect);
      if (!image) throw new Error("No crop image");
      setPopup({ mode: "crop", rect, image });
    } catch {
      toast("截图失败，请重新框选", true);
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
                (text) => areaText(text, draft.rect),
                () => "",
              )
          : "";
      if (
        await onSaveClip(
          { page, rect: draft.rect, image: draft.image, pageText },
          action,
        )
      )
        setPopup(null);
    } finally {
      setBusy(false);
    }
  }

  async function saveText(selection: SelectionContext, quote: boolean) {
    setBusy(true);
    try {
      if (await onCreateHighlight(selection, color, quote)) {
        setPopup(null);
        window.getSelection()?.removeAllRanges();
      }
    } finally {
      setBusy(false);
    }
  }

  const visiblePopup = popup?.mode === mode ? popup : null;
  const draftRect =
    marquee ?? (visiblePopup?.mode === "crop" ? visiblePopup.rect : null);
  const anchor =
    visiblePopup?.mode === "text" ? visiblePopup.selection.rects[0] : draftRect;
  const above =
    visiblePopup?.mode === "text" && anchor && anchor.y * height > 105;

  return (
    <>
      <div
        ref={card}
        className={`${styles.pageCard} ${mode === "crop" ? styles.cropMode : ""}`}
        onMouseUp={handleMouseUp}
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
                    ? `查看第 ${page} 页剪藏`
                    : `查看高亮：${h.text.slice(0, 30)}`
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
              style={rectStyle(rect)}
            />
          ))}
        <span className={styles.pageBadge}>p.{page}</span>
        {failedScale === scale && (
          <p className={styles.pageRenderError}>这一页暂时无法显示</p>
        )}
      </div>
      {visiblePopup && anchor && (
        <div
          data-selection-popover="true"
          className={`${styles.selectionPopover} ${above ? styles.popoverAbove : ""}`}
          style={{
            left: `clamp(min(50%, 205px), ${(anchor.x + anchor.width / 2) * 100}%, max(50%, calc(100% - 205px)))`,
            top: `${(anchor.y + (above ? 0 : anchor.height)) * 100}%`,
          }}
        >
          {visiblePopup.mode === "text" ? (
            <>
              <div
                className={styles.swatches}
                role="group"
                aria-label="高亮颜色"
              >
                {HIGHLIGHT_COLORS.map((choice) => (
                  <button
                    key={choice.hex}
                    type="button"
                    aria-pressed={color === choice.hex}
                    disabled={busy}
                    onClick={() => setColor(choice.hex)}
                  >
                    <span
                      className={styles.colorDot}
                      style={{ backgroundColor: choice.hex }}
                    />
                    {choice.label}
                  </button>
                ))}
              </div>
              <div className={styles.popActions}>
                <button
                  className={styles.popBtn}
                  type="button"
                  disabled={busy}
                  onClick={() => void saveText(visiblePopup.selection, false)}
                >
                  高亮
                </button>
                <button
                  className={styles.popBtn}
                  type="button"
                  disabled={busy}
                  onClick={() => void saveText(visiblePopup.selection, true)}
                >
                  引用到笔记
                </button>
                <button
                  className={styles.popBtn}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    onAskSelection(visiblePopup.selection);
                    window.getSelection()?.removeAllRanges();
                    setPopup(null);
                  }}
                >
                  问 AI
                </button>
              </div>
            </>
          ) : (
            <div className={styles.popActions}>
              <button
                className={styles.popBtn}
                type="button"
                disabled={busy}
                onClick={() => void saveClip(visiblePopup, "note")}
              >
                插入笔记
              </button>
              <button
                className={styles.popBtn}
                type="button"
                disabled={busy}
                onClick={() => void saveClip(visiblePopup, "ai")}
              >
                AI 拆解图表/公式
              </button>
              <button
                className={styles.popBtn}
                type="button"
                disabled={busy}
                onClick={() => void saveClip(visiblePopup, "save")}
              >
                仅保存剪藏
              </button>
              <button
                className={styles.popBtn}
                type="button"
                disabled={busy}
                onClick={() => setPopup(null)}
              >
                取消
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
