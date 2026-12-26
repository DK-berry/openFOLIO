"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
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
  const { session } = useDesk();
  const canvas = useRef<HTMLCanvasElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const { page, version } = anchor;
  useEffect(() => {
    let loading: PDFDocumentLoadingTask | undefined;
    let render: RenderTask | undefined;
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
      const node = canvas.current;
      if (disposed || !node) return;
      const base = source.getViewport({ scale: 1 });
      const viewport = source.getViewport({
        scale: Math.min(1920 / base.width, 3000 / base.height),
      });
      node.width = Math.ceil(viewport.width);
      node.height = Math.ceil(viewport.height);
      render = source.render({ canvas: node, viewport });
      await render.promise;
      if (!disposed) setStatus("ready");
    })().catch(() => {
      if (!disposed) {
        setStatus("error");
        onUnavailable?.();
      }
    });
    return () => {
      disposed = true;
      render?.cancel();
      void loading?.destroy().catch(() => {});
    };
  }, [session, page, paperId, version, onUnavailable]);
  useEffect(() => {
    if (status === "ready" && !projecting)
      mark.current?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [status, projecting]);
  return (
    <div className={styles.proof} data-ready={status} data-source-page={page}>
      {!projecting && status !== "ready" && (
        <p role="status">
          {status === "loading" ? "正在打开原文…" : "原 PDF 已更换或不可用"}
        </p>
      )}
      <div>
        <canvas ref={canvas} aria-label={`原文第 ${page} 页`} />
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
