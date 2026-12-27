"use client";

import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  type Ref,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import {
  Download,
  ExternalLink,
  FileUp,
  LoaderCircle,
  RotateCcw,
} from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Highlight, Paper } from "@/shared";
import { elsevierDoi } from "@/shared/elsevier-doi";
import { useDesk } from "../desk/provider";
import type { useReadingPosition } from "./use-reading-position";
import { useToast } from "../ui/feedback";
import { formatReaderAbstract } from "./abstract-format";
import { PdfPage } from "./pdf-page";
import type { InteractionMode, JumpTarget, PageRect } from "./types";
import styles from "./reader.module.css";

type PdfJsModule = typeof import("pdfjs-dist");

export function createRetryableLoader<T>(loader: () => Promise<T>) {
  let cached: Promise<T> | null = null;
  return () => {
    if (!cached) {
      cached = loader().catch((error: unknown) => {
        cached = null;
        throw error;
      });
    }
    return cached;
  };
}

export const loadPdfJs = createRetryableLoader<PdfJsModule>(() =>
  import("pdfjs-dist").then((mod) => {
    if (!mod.GlobalWorkerOptions.workerSrc) {
      mod.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
    }
    return mod;
  }),
);

type Geometry = { width: number; height: number };
type Loaded = {
  key: string;
  doc: PDFDocumentProxy;
  pdfjs: PdfJsModule;
  sizes: Geometry[];
};

export type PreviewControls = {
  begin: () => number | undefined;
  restore: () => void;
};

export function PdfViewer({
  previewControls,
  reading,
  paper,
  scale,
  mode,
  highlights,
  jumpTarget,
  currentPage,
  searchRects,
  busyPdf,
  onDocLoaded,
  onFitScaleChange,
  onCurrentPageChange,
  onCreateHighlight,
  onAskSelection,
  onSelectHighlight,
  onSaveClip,
  onSaveQuickExplain,
  onGlanceCitation,
  onDownloadOa,
  onUploadPdf,
}: Pick<
  ComponentProps<typeof PdfPage>,
  | "onCreateHighlight"
  | "onAskSelection"
  | "onSelectHighlight"
  | "onSaveClip"
  | "onSaveQuickExplain"
  | "onGlanceCitation"
> & {
  previewControls: Ref<PreviewControls>;
  reading: ReturnType<typeof useReadingPosition>;
  paper: Paper;
  scale: number;
  mode: InteractionMode;
  highlights: Highlight[];
  jumpTarget: JumpTarget | null;
  currentPage: number;
  searchRects: Map<number, PageRect[]>;
  busyPdf: boolean;
  onDocLoaded: (doc: PDFDocumentProxy | null) => void;
  onFitScaleChange: (scale: number) => void;
  onCurrentPageChange: (page: number) => void;
  onDownloadOa: () => Promise<void>;
  onUploadPdf: (file: File, source?: "browser") => Promise<void>;
}) {
  const { session } = useDesk();
  const { initial, save } = reading;
  const scrollRef = useRef<HTMLDivElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const browserPdfRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const jumpToast = useRef(toast);
  useEffect(() => {
    jumpToast.current = toast;
  }, [toast]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [pulse, setPulse] = useState<JumpTarget | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const hasPdf = paper.pdfStatus === "ready";
  const revision =
    typeof paper.metadata.pdfSha256 === "string"
      ? paper.metadata.pdfSha256
      : paper.pdfPath;
  const pdfVersion = typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision) ? revision : null;
  const loadKey = `${paper.id}:${revision}:${retryNonce}`;
  const pdf = hasPdf && loaded?.key === loadKey ? loaded : null;
  const loadError = hasPdf && errorKey === loadKey;
  const loadingPdf = hasPdf && !pdf && !loadError;
  const positionRef = useRef<{ page: number; offset: number }>({
    page: 1,
    offset: 0,
  });
  // The viewport can move freely during inspection. Only this frozen reading
  // position is eligible for the throttled, pagehide and unmount writes.
  const origin = useRef<{
    key: string;
    reading: { page: number; offset: number };
    x: number;
    y: number;
  } | null>(null);
  const lastJump = useRef<JumpTarget | null>(null);
  const restoredKeyRef = useRef<string | null>(null);
  const navLockUntilRef = useRef<number>(0);
  const programmatic = useRef<{top:number;left:number} | null>(null);
  function rememberScroll(view:HTMLElement) {
    programmatic.current = { top:view.scrollTop, left:view.scrollLeft };
  }
  const byPage = useMemo(() => {
    const grouped = new Map<number, Highlight[]>();
    for (const h of highlights) {
      const records = grouped.get(h.page) ?? [];
      records.push(h);
      grouped.set(h.page, records);
    }
    return grouped;
  }, [highlights]);

  if (!hasPdf && loaded !== null) {
    setLoaded(null);
  }

  useEffect(() => {
    if (!hasPdf) return;
    let cancelled = false;
    let task: ReturnType<PdfJsModule["getDocument"]> | undefined;
    async function load() {
      try {
        const pdfjs = await loadPdfJs();
        if (cancelled) return;
        task = pdfjs.getDocument({
          url: `/api/papers/${paper.id}/pdf` + (pdfVersion ? "?v=" + pdfVersion : ""),
          httpHeaders: { "X-Library-Session": session },
          verbosity: pdfjs.VerbosityLevel.ERRORS,
        });
        const doc = await task.promise;
        if (cancelled) return;
        // Measure page 1 & immediate neighbors first so first-paint never blocks on scanning far pages
        const initialCount = Math.min(doc.numPages, 3);
        const initialBatch = await Promise.all(
          Array.from({ length: initialCount }, async (_, i) => {
            const p = await doc.getPage(i + 1);
            try {
              const { width, height } = p.getViewport({ scale: 1 });
              return { width, height };
            } finally {
              p.cleanup();
            }
          }),
        );
        if (cancelled) return;
        const fallbackSize = initialBatch[0] ?? { width: 612, height: 792 };
        const sizes: Geometry[] = Array.from(
          { length: doc.numPages },
          (_, i) => initialBatch[i] ?? { ...fallbackSize },
        );
        setLoaded({ key: loadKey, doc, pdfjs, sizes });
        onDocLoaded(doc);

        // Progressively refine far-page dimensions in the background
        if (doc.numPages > initialCount) {
          for (
            let start = initialCount + 1;
            start <= doc.numPages && !cancelled;
            start += 16
          ) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            if (cancelled) return;
            const batch = await Promise.all(
              Array.from(
                { length: Math.min(16, doc.numPages - start + 1) },
                async (_, i) => {
                  const p = await doc.getPage(start + i);
                  try {
                    const { width, height } = p.getViewport({ scale: 1 });
                    return { index: start + i - 1, width, height };
                  } finally {
                    p.cleanup();
                  }
                },
              ),
            );
            if (cancelled) return;
            setLoaded((prev) => {
              if (!prev || prev.key !== loadKey) return prev;
              let changed = false;
              const nextSizes = prev.sizes.slice();
              for (const item of batch) {
                const cur = nextSizes[item.index];
                if (
                  !cur ||
                  Math.abs(cur.width - item.width) > 0.5 ||
                  Math.abs(cur.height - item.height) > 0.5
                ) {
                  nextSizes[item.index] = {
                    width: item.width,
                    height: item.height,
                  };
                  changed = true;
                }
              }
              return changed ? { ...prev, sizes: nextSizes } : prev;
            });
          }
        }
      } catch {
        if (!cancelled) setErrorKey(loadKey);
      }
    }
    void load();
    return () => {
      cancelled = true;
      if (task) void task.destroy().catch(() => {});
      onDocLoaded(null);
    };
  }, [hasPdf, loadKey, onDocLoaded, paper.id, pdfVersion, session]);

  const pdfKey = pdf?.key ?? null;
  useImperativeHandle(
    previewControls,
    () => ({
      begin() {
        const view = scrollRef.current;
        if (!view || !pdfKey || restoredKeyRef.current !== pdfKey) return;
        if (origin.current?.key === pdfKey) return origin.current.reading.page;
        const page = positionRef.current.page;
        const card = view
          .querySelector<HTMLElement>(`[data-pdf-page="${page}"]`)
          ?.getBoundingClientRect();
        if (!card?.height || !card.width) return;
        const bounds = view.getBoundingClientRect();
        // Keep signed offsets: the first line can be below the viewport edge,
        // and a zoomed page can be horizontally scrolled.
        const x = (bounds.left - card.left) / card.width;
        const y = (bounds.top - card.top) / card.height;
        origin.current = { key: pdfKey, reading: positionRef.current, x, y };
        return page;
      },
      restore() {
        const saved = origin.current;
        const view = scrollRef.current;
        if (!view || !saved || saved.key !== pdfKey) return;
        const { page } = saved.reading;
        const card = view
          .querySelector<HTMLElement>(`[data-pdf-page="${page}"]`)
          ?.getBoundingClientRect();
        if (!card) return;
        const bounds = view.getBoundingClientRect();
        navLockUntilRef.current = 0;
        view.scrollTo({
          top: view.scrollTop + card.top - bounds.top + saved.y * card.height,
          left:
            view.scrollLeft + card.left - bounds.left + saved.x * card.width,
          behavior: "instant",
        });
        rememberScroll(view);
        positionRef.current = saved.reading;
        origin.current = null;
        onCurrentPageChange(page);
      },
    }),
    [pdfKey, onCurrentPageChange],
  );

  const widestPage = useMemo(
    () => (pdf ? Math.max(...pdf.sizes.map(({ width }) => width)) : 0),
    [pdf],
  );
  const pageCount = pdf?.sizes.length ?? 0;
  const [fitReadyKey, setFitReadyKey] = useState<string | null>(null);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !pdfKey || widestPage <= 0) return;
    let settledFrame = 0;
    let markedReady = false;
    const observer = new ResizeObserver(() => {
      const available = scroller.clientWidth - 40;
      if (available > 0) {
        onFitScaleChange(available / widestPage);
        if (!markedReady) {
          markedReady = true;
          cancelAnimationFrame(settledFrame);
          settledFrame = requestAnimationFrame(() => {
            setFitReadyKey(pdfKey);
          });
        }
      }
    });
    observer.observe(scroller);
    return () => {
      cancelAnimationFrame(settledFrame);
      observer.disconnect();
    };
  }, [onFitScaleChange, pdfKey, widestPage]);

  // Preserve viewport vertical reading anchor using page-top relative (page, offset)
  // and suppress remapping before initial position restore finishes so reloads have zero drift.
  const prevScaleRef = useRef(scale);
  useEffect(() => {
    const scroller = scrollRef.current;
    const prevScale = prevScaleRef.current;
    prevScaleRef.current = scale;
    if (
      !scroller ||
      !pdfKey ||
      restoredKeyRef.current !== pdfKey ||
      prevScale <= 0 ||
      Math.abs(scale - prevScale) < 0.001
    ) {
      return;
    }
    const { page, offset } = positionRef.current;
    const node = scroller.querySelector<HTMLElement>(
      `[data-pdf-page="${page}"]`,
    );
    if (!node) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const cardRect = node.getBoundingClientRect();
    const pageTop = cardRect.top - scrollerRect.top + scroller.scrollTop;
    const nextTop = Math.max(
      0,
      Math.min(
        scroller.scrollHeight - scroller.clientHeight,
        pageTop + offset * cardRect.height,
      ),
    );
    navLockUntilRef.current = 0;
    scroller.scrollTop = nextTop;
    rememberScroll(scroller);
  }, [scale, pdfKey]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !pdfKey || pageCount === 0) return;
    const visible = new Set<HTMLElement>();
    let frame = 0;
    let moved = false;
    function report() {
      if (!scroller) return;
      if (
        restoredKeyRef.current !== pdfKey ||
        performance.now() < navLockUntilRef.current
      ) {
        return;
      }
      const { top, bottom } = scroller.getBoundingClientRect();
      let max = 0;
      let page = 1;
      let bestNode: HTMLElement | null = null;
      for (const node of visible) {
        const bounds = node.getBoundingClientRect();
        const pixels =
          Math.min(bottom, bounds.bottom) - Math.max(top, bounds.top);
        if (pixels > max) {
          max = pixels;
          page = Number(node.dataset.pdfPage);
          bestNode = node;

        }
      }
      if (max > 0 && bestNode) {
        const nodeBounds = bestNode.getBoundingClientRect();
        const pageTop = nodeBounds.top - top + scroller.scrollTop;
        const pageHeight = Math.max(1, nodeBounds.height);
        const offset = Math.max(
          0,
          Math.min(1, (scroller.scrollTop - pageTop) / pageHeight),
        );
        positionRef.current = { page, offset };
        onCurrentPageChange(page);
        const previous = programmatic.current;
        if (moved && origin.current?.key !== pdfKey && (!previous ||
          Math.abs(scroller.scrollTop - previous.top) > 1 || Math.abs(scroller.scrollLeft - previous.left) > 1)) {
          programmatic.current = null;
          const overflow = scroller.scrollWidth - scroller.clientWidth;
          const horizontal = overflow > 0 ? Math.max(0, Math.min(1, scroller.scrollLeft / overflow)) : 0;
          // The most visible sheet can start below the viewport edge.
          // Preserve the preceding lines without changing legacy offsets.
          const lead = Math.max(0, Math.min(1, (nodeBounds.top - top) / scroller.clientHeight));
          save({ page, offset, horizontal, lead });
        }
        moved = false;
      }
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!(target instanceof HTMLElement)) continue;
          if (isIntersecting) visible.add(target);
          else visible.delete(target);
        }
        report();
      },
      { root: scroller },
    );
    function handleScroll() {
      cancelAnimationFrame(frame);
      moved = true;
      frame = requestAnimationFrame(report);
    }
    scroller.addEventListener("scroll", handleScroll, { passive: true });
    scroller.querySelectorAll("[data-pdf-page]").forEach(el => observer.observe(el));
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", handleScroll);
      cancelAnimationFrame(frame);
      if (origin.current?.key === pdfKey) origin.current = null;
    };
  }, [pdfKey, pageCount, onCurrentPageChange, save]);

  // fitReadyKey already waits for the measured layout. Restore within that
  // commit: a second queued frame can overwrite a page jump made meanwhile.
  useLayoutEffect(() => {
    const view = scrollRef.current;
    if (!initial || !pdfKey || !view || fitReadyKey !== pdfKey || restoredKeyRef.current === pdfKey) return;
    const { page, offset, horizontal, lead = 0 } = initial;
    const card = view.querySelector<HTMLElement>(`[data-pdf-page="${page}"]`)?.getBoundingClientRect();
    restoredKeyRef.current = pdfKey;
    if (!card) {
      jumpToast.current("此版 PDF 无法恢复原位置，请重新定位", true);
      return;
    }
    positionRef.current = { page, offset };
    onCurrentPageChange(page);
    const top = card.top - view.getBoundingClientRect().top + view.scrollTop + offset * card.height - lead * view.clientHeight;
    navLockUntilRef.current = 0;
    view.scrollTo({
      top: page === 1 && !offset ? 0 : top,
      left: horizontal * (view.scrollWidth - view.clientWidth),
      behavior: "instant",
    });
    rememberScroll(view);
  }, [initial, pdfKey, fitReadyKey, onCurrentPageChange]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!pdf || !scroller || !jumpTarget || lastJump.current === jumpTarget) return;
    lastJump.current = jumpTarget;
    if (jumpTarget.preview && origin.current?.key !== pdfKey) return;
    const page = Math.min(pdf.sizes.length, Math.max(1, jumpTarget.page));
    const target = scroller.querySelector<HTMLElement>(
      `[data-pdf-page="${page}"]`,
    );
    if (!target) return;
    const bounds = scroller.getBoundingClientRect();
    const card = target.getBoundingClientRect();
    const rect = page === jumpTarget.page ? jumpTarget.rects?.[0] : undefined;
    const pageTop = card.top - bounds.top + scroller.scrollTop;
    const pageStart = pageTop - 18;
    const pageEnd = Math.max(
      pageStart,
      pageTop + card.height - bounds.height + 18,
    );
    const rectCenter = rect
      ? pageTop + (rect.y + rect.height / 2) * card.height - bounds.height / 2
      : pageStart;
    const x = rect
      ? card.left -
        bounds.left +
        (rect.x + rect.width / 2) * card.width -
        bounds.width / 2
      : 0;
    const top = Math.max(
      0,
      Math.min(
        scroller.scrollHeight - scroller.clientHeight,
        Math.max(pageStart, Math.min(pageEnd, rectCenter)),
      ),
    );
    const left = Math.max(
      0,
      Math.min(
        scroller.scrollWidth - scroller.clientWidth,
        scroller.scrollLeft + x,
      ),
    );
    const instant =
      restoredKeyRef.current !== pdfKey ||
      jumpTarget.preview ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      Math.abs(top - scroller.scrollTop) > scroller.clientHeight * 1.5;
    navLockUntilRef.current = instant ? 0 : performance.now() + 950;
    scroller.scrollTo({ top, left, behavior: instant ? "instant" : "smooth" });
    if (instant) rememberScroll(scroller);
    const offset = Math.max(0, Math.min(1, (top - pageTop) / Math.max(1, card.height)));
    positionRef.current = { page, offset };
    onCurrentPageChange(page);
    if (pdfKey && origin.current?.key !== pdfKey) {
      restoredKeyRef.current = pdfKey;
      save({ page, offset, horizontal: left / Math.max(1, scroller.scrollWidth - scroller.clientWidth) }, true);
    }
    let dismiss: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    const deadline = performance.now() + 850;
    function reveal(now: number) {
      if (!scroller || !jumpTarget) return;
      if (Math.abs(scroller.scrollTop - top) > 3 && now < deadline) {
        frame = requestAnimationFrame(reveal);
        return;
      }
      navLockUntilRef.current = 0;
      if (!instant) rememberScroll(scroller);
      setPulse({
        ...jumpTarget,
        page,
        rects: rect ? jumpTarget.rects : undefined,
      });
      jumpToast.current(`已定位到第 ${page} 页`);
      dismiss = setTimeout(() => setPulse(null), 2400);
    }
    frame = requestAnimationFrame(reveal);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(dismiss);
    };
  }, [pdf, jumpTarget, pdfKey, save, onCurrentPageChange]);

  if (!hasPdf) {
    const canDownloadPdf = Boolean(
      paper.oaPdfUrl ||
      paper.arxivId ||
      elsevierDoi(paper.doi) ||
      /arxiv\.org\/(?:abs|pdf|html)\//i.test(paper.externalUrl ?? ""),
    );
    const rawPdfError =
      typeof paper.metadata.pdfError === "string" && paper.metadata.pdfError
        ? paper.metadata.pdfError
        : null;
    const friendlyError = rawPdfError
      ? /未获取到这篇论文的 PDF/.test(rawPdfError)
        ? rawPdfError
        : /SHA-256|校验/i.test(rawPdfError)
          ? "PDF 文件处理失败，请重试或换一个本地 PDF 上传。"
          : /暂无开放获取|no oa/i.test(rawPdfError)
            ? "暂未找到开放获取的 PDF，可直接拖入或选择本地 PDF 文件。"
            : "自动下载未成功，可直接拖入或选择本地 PDF 文件。"
      : null;

    const abstractSections = formatReaderAbstract(paper.abstract);

    function handleDropPdf(event: React.DragEvent<HTMLDivElement>) {
      event.preventDefault();
      setDragActive(false);
      if (busyPdf) return;
      const dropped = event.dataTransfer.files?.[0];
      if (!dropped) return;
      const isPdf =
        dropped.type === "application/pdf" ||
        dropped.name.toLowerCase().endsWith(".pdf");
      if (!isPdf) {
        toast("请拖入 .pdf 格式的论文文件", true);
        return;
      }
      void onUploadPdf(dropped);
    }

    return (
      <div className={styles.pdfPane}>
        <div className={styles.pagesStack}>
          <article className={styles.emptyReaderCard}>
            {/* Prominent, calm local PDF drag/click upload zone at top */}
            <div
              className={
                dragActive
                  ? `${styles.uploadDropCard} ${styles.uploadDropCardActive}`
                  : styles.uploadDropCard
              }
              data-pdf-dropzone="true"
              onDragOver={(event) => {
                event.preventDefault();
                if (!dragActive) setDragActive(true);
              }}
              onDragLeave={(event) => {
                if (
                  event.currentTarget.contains(event.relatedTarget as Node | null)
                ) {
                  return;
                }
                setDragActive(false);
              }}
              onDrop={handleDropPdf}
            >
              <div className={styles.uploadDropLead}>
                <span className={styles.uploadDropIcon} aria-hidden="true">
                  {busyPdf ? (
                    <LoaderCircle className="animate-spin" size={20} />
                  ) : (
                    <FileUp size={20} />
                  )}
                </span>
                <div className={styles.uploadDropCopy}>
                  <strong>
                    {dragActive
                      ? "松开即可上传本地 PDF"
                      : "拖入本地 PDF 到此处，或点击上传开始精读"}
                  </strong>
                  <span>
                    支持本地 .pdf 全文解析、划词高亮、框选截图与页码溯源问答
                  </span>
                </div>
              </div>

              <div className={styles.pdfActionGrid}>
                <button
                  type="button"
                  className="primary"
                  disabled={busyPdf}
                  data-reader-upload-btn="true"
                  onClick={() => uploadInputRef.current?.click()}
                >
                  {busyPdf ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <FileUp />
                  )}
                  上传本地 PDF
                </button>

                {canDownloadPdf && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busyPdf}
                    onClick={() => void onDownloadOa()}
                  >
                    {busyPdf ? (
                      <LoaderCircle className="animate-spin" />
                    ) : (
                      <Download />
                    )}
                    尝试自动获取
                  </button>
                )}

                {paper.externalUrl && (
                  <a
                    href={paper.externalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="secondary"
                  >
                    <ExternalLink />
                    打开原文
                  </a>
                )}
              </div>

              <input
                ref={uploadInputRef}
                type="file"
                accept="application/pdf,.pdf"
                aria-label="上传论文 PDF"
                style={{ display: "none" }}
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  if (picked) void onUploadPdf(picked);
                  e.target.value = "";
                }}
              />
            </div>

            <p className="muted">
              也可在日常浏览器打开原文下载（需在设置中开启下载目录监听）或点右上角 openFOLIO Connector 一键发送。
            </p>

            {friendlyError && (
              <div role="alert" className={styles.friendlyErrorBox}>
                <p>{friendlyError}</p>
                {rawPdfError && (
                  <details className={styles.errorDetails}>
                    <summary>查看技术详情</summary>
                    <span>{rawPdfError}</span>
                  </details>
                )}
              </div>
            )}

            <div className={styles.emptyMeta}>
              <span>
                {paper.pdfStatus === "failed" ? "暂无本地 PDF" : "摘要预览模式"}
              </span>
              {paper.publishedAt && (
                <span>· {paper.publishedAt.slice(0, 10)}</span>
              )}
              {paper.doi && (
                <a
                  href={`https://doi.org/${paper.doi}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  出版商页面
                </a>
              )}
              {paper.arxivId && (
                <a
                  href={`https://arxiv.org/abs/${paper.arxivId}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  arXiv 免费版
                </a>
              )}
            </div>

            <h2>{paper.title}</h2>
            {paper.authors.length > 0 && (
              <p className={styles.emptyAuthors}>{paper.authors.join(", ")}</p>
            )}

            <div className={styles.abstractBox} data-reader-abstract="true">
              {abstractSections.length > 0 ? (
                <div className={styles.abstractSections}>
                  {abstractSections.map((sec, sIdx) => (
                    <div key={sIdx} className={styles.abstractSection}>
                      {sec.label && (
                        <div className={styles.abstractSectionLabel}>
                          {sec.label}
                        </div>
                      )}
                      {sec.paragraphs.map((para, pIdx) => (
                        <p key={pIdx} className={styles.abstractPara}>
                          {para}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              ) : (
                <p className={styles.abstractPara}>
                  暂无摘要信息。上传本地 PDF 后即可流畅阅读、划线批注与向 AI 提问。
                </p>
              )}
            </div>

            <details className={styles.institutionDownload}>
              <summary>通过机构下载本篇</summary>
              <p>
                请在已登录机构账号的常用浏览器中打开下方校方入口并下载 PDF。机构访问状态以校方页面显示为准，本篇
                PDF 尚未核对。
              </p>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const address = new FormData(event.currentTarget).get(
                    "portal",
                  );
                  const url =
                    typeof address === "string"
                      ? URL.parse(address.trim())
                      : null;
                  if (
                    url?.protocol !== "https:" ||
                    url.username ||
                    url.password
                  ) {
                    toast("请输入学校图书馆的公开 HTTPS 资源入口", true);
                    return;
                  }
                  window.open(url.href, "_blank", "noopener,noreferrer");
                }}
              >
                <label>
                  学校图书馆公开资源入口
                  <input name="portal" type="url" required />
                </label>
                <button className="secondary">打开机构入口</button>
              </form>
              <p>
                从校方入口进入出版商，搜索
                {paper.doi ? (
                  <>
                    {" "}
                    DOI <code>{paper.doi}</code>
                  </>
                ) : (
                  "上方论文标题"
                )}
                。 若文章页提供 PDF 下载，将文件保存到本机后交给 openFOLIO 核对。
              </p>
              <button
                type="button"
                className="secondary"
                disabled={busyPdf}
                onClick={() => browserPdfRef.current?.click()}
              >
                核对并添加下载的 PDF
              </button>
              <input
                ref={browserPdfRef}
                type="file"
                accept="application/pdf,.pdf"
                aria-label="选择浏览器下载的论文 PDF"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void onUploadPdf(file, "browser");
                  event.target.value = "";
                }}
              />
            </details>
          </article>
        </div>
      </div>
    );
  }

  return (
    <div ref={scrollRef} className={styles.pdfPane} aria-label="PDF 阅读区">
      <div className={styles.pagesStack}>
        {loadingPdf && (
          <div role="status" className="center">
            <LoaderCircle className="animate-spin" />
            正在渲染 PDF 页面…
          </div>
        )}

        {loadError && (
          <div role="alert" className={styles.emptyReaderCard}>
            <h2>PDF 渲染遇到问题</h2>
            <p className="muted">
              当前 PDF 暂时无法显示，你可以先重试加载，或重新上传本地 PDF 文件。
            </p>
            <div className={styles.pdfActionGrid} style={{ marginTop: 14 }}>
              <button
                type="button"
                className="primary"
                disabled={busyPdf}
                onClick={() => {
                  setErrorKey(null);
                  setRetryNonce((n) => n + 1);
                }}
              >
                <RotateCcw />
                重试加载
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busyPdf}
                onClick={() => uploadInputRef.current?.click()}
              >
                <FileUp />
                重新上传 PDF
              </button>
              <input
                ref={uploadInputRef}
                type="file"
                accept="application/pdf,.pdf"
                aria-label="重新上传 PDF"
                style={{ display: "none" }}
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  if (picked) void onUploadPdf(picked);
                  e.target.value = "";
                }}
              />
            </div>
          </div>
        )}

        {pdf?.sizes.map(
          ({ width: naturalWidth, height: naturalHeight }, index) => {
            const page = index + 1;
            const width = naturalWidth * scale;
            const height = naturalHeight * scale;
            return (
              <div
                key={`${pdf.key}-${page}`}
                data-pdf-page={page}
                className={styles.pagePlaceholder}
                style={{ width, height }}
              >
                {Math.abs(page - currentPage) <= 2 && (
                  <PdfPage
                    paper={paper}
                    pdfjs={pdf.pdfjs}
                    doc={pdf.doc}
                    page={page}
                    scale={scale}
                    width={width}
                    height={height}
                    mode={mode}
                    highlights={byPage.get(page) ?? []}
                    searchRects={searchRects.get(page) ?? []}
                    pulse={
                      pulse?.page === page && pulse.nonce === jumpTarget?.nonce
                        ? pulse
                        : undefined
                    }
                    onCreateHighlight={onCreateHighlight}
                    onAskSelection={onAskSelection}
                    onSelectHighlight={onSelectHighlight}
                    onSaveClip={onSaveClip}
                    onSaveQuickExplain={onSaveQuickExplain}
                    onGlanceCitation={onGlanceCitation}
                  />
                )}
              </div>
            );
          },
        )}
      </div>
    </div>
  );
}
