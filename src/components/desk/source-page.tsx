"use client";
import { useT } from "@/i18n/client/use-t";

import { useEffect, useRef, useState } from "react";
import type {
  PDFDocumentLoadingTask,
  PDFPageProxy,
  RenderTask,
} from "pdfjs-dist";
import type { Anchor } from "@/shared/desk";
import { rectStyle } from "../reader/types";
import { useDesk } from "./provider";
import styles from "./desk.module.css";

// A single clean source page. The actual reader (including its annotations,
// progress observer, notes and AI panes) is never mounted in this window.
export function SourcePage({
  paperId,
  anchor,
  projecting = false,
  onUnavailable,
}: {
  paperId: string;
  anchor: Anchor;
  projecting?: boolean;
  onUnavailable?: () => void;
}) {
  const t = useT("core");
  const { session } = useDesk();
  const canvas = useRef<HTMLCanvasElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const { page, version } = anchor;
  useEffect(() => {
    const node = canvas.current;
    let loading: PDFDocumentLoadingTask | undefined;
    let render: RenderTask | undefined;
    let renderedPage: PDFPageProxy | undefined;
    let disposed = false;
    void (async () => {
      const { loadPdfJs } = await import("../reader/pdf-viewer");
      const pdf = await loadPdfJs();
      if (disposed) return;
      loading = pdf.getDocument({
        url: "/api/papers/" + encodeURIComponent(paperId) + "/pdf?v=" + version,
        httpHeaders: { "X-Library-Session": session },
        disableAutoFetch: true,
        disableStream: true,
        verbosity: pdf.VerbosityLevel.ERRORS,
      });
      const doc = await loading.promise;
      const source = await doc.getPage(page);
      renderedPage = source;
      if (disposed || !node) return;
      try {
        const base = source.getViewport({ scale: 1 });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetW = projecting
          ? 1920
          : Math.min(
              1920,
              Math.max(
                960,
                Math.round((node.parentElement?.clientWidth || 960) * dpr),
              ),
            );
        const viewport = source.getViewport({
          scale: Math.min(targetW / base.width, 3000 / base.height),
        });
        node.width = Math.ceil(viewport.width);
        node.height = Math.ceil(viewport.height);
        render = source.render({ canvas: node, viewport });
        await render.promise;
        if (!disposed) setStatus("ready");
      } finally {
        source.cleanup();
      }
    })().catch(() => {
      if (!disposed) {
        setStatus("error");
        onUnavailable?.();
      }
    });
    return () => {
      disposed = true;
      render?.cancel();
      renderedPage?.cleanup();
      void loading?.destroy().catch(() => {});
      if (node) {
        node.width = 0;
        node.height = 0;
      }
    };
  }, [session, page, paperId, projecting, version, onUnavailable]);
  useEffect(() => {
    if (status === "ready" && !projecting)
      mark.current?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [status, projecting]);
  return (
    <div className={styles.proof} data-ready={status} data-source-page={page}>
      {!projecting && status !== "ready" && (
        <p role="status">
          {status === "loading" ? t("openingSource") : t("sourceChanged")}
        </p>
      )}
      <div>
        <canvas ref={canvas} aria-label={t("sourcePage", { page: page })} />
        {status === "ready" &&
          anchor.selection?.rects.map((rect, i) => (
            <span
              key={i}
              ref={i === 0 ? mark : undefined}
              style={rectStyle(rect)}
              data-source-hit="exact"
            />
          ))}
      </div>
    </div>
  );
}
