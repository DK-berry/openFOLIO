"use client";

import {
  useEffect,
  useMemo,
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

const loadPdfJs = createRetryableLoader<PdfJsModule>(() =>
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

export function PdfViewer({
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
  onDownloadOa,
  onUploadPdf,
}: Pick<
  ComponentProps<typeof PdfPage>,
  "onCreateHighlight" | "onAskSelection" | "onSelectHighlight" | "onSaveClip"
> & {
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
  const pdfVersion = (revision && revision.trim()) || "default";
  const loadKey = `${paper.id}:${revision}:${retryNonce}`;
  const pdf = hasPdf && loaded?.key === loadKey ? loaded : null;
  const loadError = hasPdf && errorKey === loadKey;
  const loadingPdf = hasPdf && !pdf && !loadError;
  const positionRef = useRef<{ page: number; offset: number }>({
    page: 1,
    offset: 0,
  });
  const lastSavedPosRef = useRef<string>("");
  const restoredKeyRef = useRef<string | null>(null);
  const navLockUntilRef = useRef<number>(0);
  const byPage = useMemo(() => {
    const grouped = new Map<number, Highlight[]>();
    for (const h of highlights) {
      const records = grouped.get(h.page) ?? [];
      records.push(h);
      grouped.set(h.page, records);
    }
    return grouped;
  }, [highlights]);

  useEffect(() => {
    if (!hasPdf) return;
    let cancelled = false;
    let task: ReturnType<PdfJsModule["getDocument"]> | undefined;
    async function load() {
      try {
        const pdfjs = await loadPdfJs();
        if (cancelled) return;
        task = pdfjs.getDocument({
          url: `/api/papers/${paper.id}/pdf?v=${encodeURIComponent(revision ?? "")}`,
          verbosity: pdfjs.VerbosityLevel.ERRORS,
        });
        const doc = await task.promise;
        if (cancelled) return;
        // Measure page 1 & immediate neighbors first so first-paint never blocks on scanning far pages
        const initialCount = Math.min(doc.numPages, 3);
        const initialBatch = await Promise.all(
          Array.from({ length: initialCount }, async (_, i) => {
            const p = await doc.getPage(i + 1);
            const { width, height } = p.getViewport({ scale: 1 });
            return { width, height };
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
                  const { width, height } = p.getViewport({ scale: 1 });
                  return { index: start + i - 1, width, height };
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
  }, [hasPdf, loadKey, onDocLoaded, paper.id, revision]);

  const pdfKey = pdf?.key ?? null;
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
    scroller.scrollTop = nextTop;
  }, [scale, pdfKey]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !pdfKey || pageCount === 0) return;
    const visible = new Set<HTMLElement>();
    let frame = 0;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const positionUrl = `/api/papers/${encodeURIComponent(paper.id)}/position`;

    function flushPosition(keepalive = false) {
      if (restoredKeyRef.current !== pdfKey) return;
      const { page, offset } = positionRef.current;
      const roundedOffset = Math.max(0, Math.min(1, Number(offset.toFixed(4))));
      const sig = `${pdfVersion}:${page}:${roundedOffset}`;
      if (sig === lastSavedPosRef.current) return;
      lastSavedPosRef.current = sig;
      void fetch(positionUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pdfVersion,
          page,
          offset: roundedOffset,
        }),
        keepalive,
      }).catch(() => {});
    }

    function scheduleSave() {
      if (saveTimer) return;
      saveTimer = setTimeout(() => {
        saveTimer = null;
        flushPosition(false);
      }, 1200);
    }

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
        if (restoredKeyRef.current === pdfKey) {
          scheduleSave();
        }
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
      frame = requestAnimationFrame(report);
    }
    function handleVisibility() {
      if (document.visibilityState === "hidden") flushPosition(true);
    }
    function handlePageHide() {
      flushPosition(true);
    }
    scroller.addEventListener("scroll", handleScroll, { passive: true });
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    scroller
      .querySelectorAll("[data-pdf-page]")
      .forEach((el) => observer.observe(el));
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", handleScroll);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      cancelAnimationFrame(frame);
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      flushPosition(true);
    };
  }, [pdfKey, pageCount, onCurrentPageChange, paper.id, pdfVersion]);

  // Restore saved page-by-page + offset reading position once per loaded PDF version
  // AFTER ResizeObserver has stabilized fitScale so repeated reloads stay pixel-exact.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (
      !pdf ||
      !scroller ||
      !pdfKey ||
      fitReadyKey !== pdfKey ||
      restoredKeyRef.current === pdfKey
    ) {
      return;
    }
    let cancelled = false;
    fetch(
      `/api/papers/${encodeURIComponent(paper.id)}/position?pdfVersion=${encodeURIComponent(pdfVersion)}`,
      { cache: "no-store" },
    )
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          raw: {
            position?: { page: number; offset: number; pdfVersion: string } | null;
          } | null,
        ) => {
          if (cancelled || restoredKeyRef.current === pdfKey) return;
          const saved = raw?.position;
          if (!saved || saved.page < 1) {
            lastSavedPosRef.current = `${pdfVersion}:1:0`;
            restoredKeyRef.current = pdfKey;
            return;
          }
          const targetPage = Math.min(pdf.sizes.length, saved.page);
          const targetOffset = Math.max(0, Math.min(1, saved.offset ?? 0));
          positionRef.current = { page: targetPage, offset: targetOffset };
          lastSavedPosRef.current = `${pdfVersion}:${targetPage}:${Number(targetOffset.toFixed(4))}`;
          onCurrentPageChange(targetPage);
          requestAnimationFrame(() => {
            if (cancelled || !scrollRef.current) return;
            const node = scrollRef.current.querySelector<HTMLElement>(
              `[data-pdf-page="${targetPage}"]`,
            );
            if (!node) {
              restoredKeyRef.current = pdfKey;
              return;
            }
            const scrollerRect = scrollRef.current.getBoundingClientRect();
            const cardRect = node.getBoundingClientRect();
            const pageTop =
              cardRect.top - scrollerRect.top + scrollRef.current.scrollTop;
            const top = Math.max(
              0,
              Math.min(
                scrollRef.current.scrollHeight - scrollRef.current.clientHeight,
                pageTop + targetOffset * cardRect.height,
              ),
            );
            navLockUntilRef.current = performance.now() + 260;
            scrollRef.current.scrollTo({ top, behavior: "instant" });
            requestAnimationFrame(() => {
              if (!cancelled) {
                positionRef.current = { page: targetPage, offset: targetOffset };
                onCurrentPageChange(targetPage);
                restoredKeyRef.current = pdfKey;
              }
            });
            if (targetPage > 1) {
              jumpToast.current(`已续读至第 ${targetPage} 页`);
            }
          });
        },
      )
      .catch(() => {
        if (!cancelled) restoredKeyRef.current = pdfKey;
      });
    return () => {
      cancelled = true;
    };
  }, [pdf, pdfKey, fitReadyKey, paper.id, pdfVersion, onCurrentPageChange]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!pdf || !scroller || !jumpTarget) return;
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
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      Math.abs(top - scroller.scrollTop) > scroller.clientHeight * 1.5;
    navLockUntilRef.current = performance.now() + (instant ? 180 : 950);
    scroller.scrollTo({ top, left, behavior: instant ? "instant" : "smooth" });
    positionRef.current = { page, offset: 0 };
    onCurrentPageChange(page);
    if (pdfKey) {
      restoredKeyRef.current = pdfKey;
      const sig = `${pdfVersion}:${page}:0`;
      if (sig !== lastSavedPosRef.current) {
        lastSavedPosRef.current = sig;
        void fetch(`/api/papers/${encodeURIComponent(paper.id)}/position`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pdfVersion, page, offset: 0 }),
        }).catch(() => {});
      }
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
  }, [pdf, jumpTarget, pdfKey, pdfVersion, paper.id, onCurrentPageChange]);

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
