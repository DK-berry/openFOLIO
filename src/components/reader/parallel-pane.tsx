"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  GitCompareArrows,
  LoaderCircle,
  Maximize2,
  X,
} from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { paper as paperSchema, paperList, type Paper } from "@/shared";
import type { ParallelCompareResponseV1 } from "@/shared/reader-companion-v1";
import { libraryFetch, useResource } from "../api";
import { useDesk } from "../desk/provider";
import { loadPdfJs } from "./pdf-viewer";
import { fetchParallelCompare } from "./companion-api";
import styles from "./companion.module.css";

type LoadedSecondaryPdf = {
  key: string;
  doc: PDFDocumentProxy;
  sizes: Array<{ width: number; height: number }>;
};

function SecondaryPdfPageCanvas({
  doc,
  page,
  scale,
  width,
  height,
}: {
  doc: PDFDocumentProxy;
  page: number;
  scale: number;
  width: number;
  height: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const surface = canvasRef.current;
    if (!surface) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    void (async () => {
      try {
        const pdfPage = await doc.getPage(page);
        if (cancelled || !surface) return;
        const viewport = pdfPage.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        surface.width = Math.max(1, Math.round(viewport.width * dpr));
        surface.height = Math.max(1, Math.round(viewport.height * dpr));
        task = pdfPage.render({
          canvas: surface,
          viewport,
          transform: [dpr, 0, 0, dpr, 0, 0],
        });
        await task.promise;
      } catch {
        // Ignore aborted render on rapid scroll/zoom
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, page, scale]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width, height, display: "block" }}
      aria-label={`右侧对照第 ${page} 页`}
    />
  );
}

export function ParallelPickerPopover({
  currentPaperId,
  activePaperId,
  onGlancePaper,
  onSelectPaper,
  onExitParallel,
}: {
  currentPaperId: string;
  activePaperId: string | null;
  onGlancePaper: (id: string, title: string) => void;
  onSelectPaper: (paperId: string) => void;
  onExitParallel: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { session } = useDesk();
  const papersRes = useResource(open ? "/api/papers" : null, paperList, session);

  useEffect(() => {
    if (!open) return;
    function onOutside(event: PointerEvent) {
      if (event.target instanceof Node && !wrapRef.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    window.addEventListener("pointerdown", onOutside);
    return () => window.removeEventListener("pointerdown", onOutside);
  }, [open]);

  const candidates = useMemo(() => {
    // Reuse the library list. Opening this picker must never contact a
    // publication service just to suggest papers with a shared direction or author.
    const papers = papersRes.data ?? [];
    const current = papers.find((p) => p.id === currentPaperId);
    const authors = new Set(
      current?.authors.map((name) => name.trim().toLowerCase()).filter(Boolean),
    );
    const directions = new Set(current?.directionIds);
    const list = papers.filter((p) => p.id !== currentPaperId);
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? list.filter(
          (p) =>
            p.title.toLowerCase().includes(needle) ||
            p.authors.some((a) => a.toLowerCase().includes(needle)),
        )
      : list;
    return filtered
      .map((paper) => ({
        paper,
        relation: paper.directionIds.some((id) => directions.has(id))
          ? "同一方向"
          : paper.authors.some((author) => authors.has(author.trim().toLowerCase()))
            ? "共同作者"
            : null,
      }))
      .sort(
        (a, b) =>
          Number(!!b.relation) - Number(!!a.relation) ||
          Number(b.paper.pdfStatus === "ready") - Number(a.paper.pdfStatus === "ready"),
      );
  }, [currentPaperId, papersRes.data, query]);

  return (
    <div ref={wrapRef} className={styles.echoWrap}>
      <button
        type="button"
        className={styles.parallelBtn}
        aria-pressed={Boolean(activePaperId)}
        aria-expanded={open}
        data-reader-parallel-btn="true"
        onClick={() => {
          if (activePaperId) {
            onExitParallel();
            setOpen(false);
          } else {
            setOpen((prev) => !prev);
          }
        }}
      >
        <Columns2 aria-hidden="true" />
        <span>{activePaperId ? "退出并排" : "并排"}</span>
      </button>

      {open && !activePaperId && (
        <div
          className={styles.pickerPopover}
          role="dialog"
          aria-label="选择并排对照论文"
          data-parallel-picker="true"
        >
          <div className={styles.popoverHeader}>
            <div>
              <strong>选择一篇论文并排精读</strong>
              <small>自动收起侧栏，左右独立翻页与缩放</small>
            </div>
            <button
              type="button"
              className={styles.iconCloseBtn}
              aria-label="关闭选择列表"
              onClick={() => setOpen(false)}
            >
              <X aria-hidden="true" />
            </button>
          </div>
          <div className={styles.pickerSearchWrap}>
            <input
              type="search"
              className={styles.pickerSearchInput}
              placeholder="搜索库内标题或作者…"
              aria-label="搜索并排对照论文"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className={styles.pickerList}>
            {!papersRes.data ? (
              <div className={styles.echoEmpty}>正在读取我的文献…</div>
            ) : candidates.length === 0 ? (
              <div className={styles.echoEmpty}>
                暂未找到可对照的其他论文，可先收藏更多文献入库。
              </div>
            ) : (
              candidates.slice(0, 40).map(({ paper: item, relation }) => (
                <div key={item.id} className={styles.pickerRow}>
                  <button
                    type="button"
                    className={styles.pickerItem}
                    data-glance-candidate={item.id}
                    aria-label={`轻瞥《${item.title}》`}
                    onClick={() => {
                      setOpen(false);
                      setQuery("");
                      onGlancePaper(item.id, item.title);
                    }}
                  >
                    <span className={styles.pickerItemTitle}>{item.title}</span>
                    <span className={styles.pickerItemMeta}>
                      {relation && <span>{relation}</span>}
                      {item.pdfStatus === "ready" && (
                        <span className={styles.pdfReadyDot} aria-hidden="true" />
                      )}
                      <span>{item.pdfStatus === "ready" ? "本地 PDF 就绪" : "摘要对照"}</span>
                      {item.publishedAt && <span>· {item.publishedAt.slice(0, 4)}</span>}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={styles.paneMiniBtn}
                    aria-label={`并排对照《${item.title}》`}
                    data-parallel-candidate={item.id}
                    onClick={() => {
                      setOpen(false);
                      setQuery("");
                      onSelectPaper(item.id);
                    }}
                  >
                    <Columns2 aria-hidden="true" />
                    <span>并排</span>
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function ParallelCompareCapsule({
  leftPaperId,
  rightPaperId,
  leftTitle,
  rightTitle,
  initialCompare,
}: {
  leftPaperId: string;
  rightPaperId: string;
  leftTitle: string;
  rightTitle: string;
  initialCompare?: ParallelCompareResponseV1 | null;
}) {
  const [open, setOpen] = useState(Boolean(initialCompare));
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ParallelCompareResponseV1 | null>(initialCompare ?? null);
  const pairKey = `${leftPaperId}::${rightPaperId}`;
  const loadedPairRef = useRef<string | null>(initialCompare ? pairKey : null);

  useEffect(() => {
    if (loadedPairRef.current !== pairKey) {
      setData(initialCompare ?? null);
      setOpen(Boolean(initialCompare));
      loadedPairRef.current = initialCompare ? pairKey : null;
    }
  }, [initialCompare, pairKey]);

  async function toggleCompare() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (loading || (data && loadedPairRef.current === pairKey)) return;
    setLoading(true);
    try {
      const res = await fetchParallelCompare(
        { leftPaperId, rightPaperId },
        { leftTitle, rightTitle },
      );
      loadedPairRef.current = pairKey;
      setData(res);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.compareFloatingAnchor}>
      <button
        type="button"
        className={styles.comparePillBtn}
        aria-expanded={open}
        data-parallel-compare-pill="true"
        onClick={() => void toggleCompare()}
      >
        <GitCompareArrows aria-hidden="true" />
        <span>对照差异</span>
      </button>

      {open && (
        <section
          className={styles.compareCard}
          aria-label="双文核心差异对照"
          data-parallel-compare-card="true"
        >
          <div className={styles.popoverHeader}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <strong>三行核心差异</strong>
              {data?.offlineFallback && (
                <span className={styles.offlinePill}>本地摘要兜底</span>
              )}
            </div>
            <button
              type="button"
              className={styles.iconCloseBtn}
              aria-label="收起差异卡"
              onClick={() => setOpen(false)}
            >
              <X aria-hidden="true" />
            </button>
          </div>

          <div className={styles.compareRows}>
            {loading ? (
              <div className={styles.loadingInline} role="status">
                <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
                <span>正在提炼两篇论文的问题、方法与结论差异…</span>
              </div>
            ) : (
              data?.rows.map((row) => (
                <div
                  key={row.dimension}
                  className={styles.compareRow}
                  data-compare-dimension={row.dimension}
                >
                  <span className={styles.compareRowLabel}>{row.label}</span>
                  <div className={styles.compareCols}>
                    <div className={styles.compareSide}>
                      <span className={styles.compareSideLabel} title={data.leftTitle}>
                        左 · {data.leftTitle}
                      </span>
                      {row.leftSummary}
                    </div>
                    <div className={styles.compareSide}>
                      <span className={styles.compareSideLabel} title={data.rightTitle}>
                        右 · {data.rightTitle}
                      </span>
                      {row.rightSummary}
                    </div>
                  </div>
                  <div className={styles.compareDeltaLine}>
                    <strong>关键差异</strong>
                    {row.keyDelta}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
}

export function SecondaryParallelPane({
  paperId,
  onTitleResolved,
  onClose,
}: {
  paperId: string;
  onTitleResolved?: (title: string) => void;
  onClose: () => void;
}) {
  const { session } = useDesk();
  const paperRes = useResource(
    `/api/papers/${encodeURIComponent(paperId)}`,
    paperSchema,
    session,
  );
  const secondaryPaper: Paper | undefined = paperRes.data;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<LoadedSecondaryPdf | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    if (secondaryPaper?.title) onTitleResolved?.(secondaryPaper.title);
  }, [onTitleResolved, secondaryPaper?.title]);

  const hasPdf = secondaryPaper?.pdfStatus === "ready";
  const pdfKey = `${paperId}:${String(secondaryPaper?.metadata.pdfSha256 ?? secondaryPaper?.pdfPath ?? "")}`;

  useEffect(() => {
    if (!hasPdf) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    let loadingTask: ReturnType<(typeof import("pdfjs-dist"))["getDocument"]> | undefined;

    void (async () => {
      try {
        const [pdfjs, res] = await Promise.all([
          loadPdfJs(),
          libraryFetch(`/api/papers/${encodeURIComponent(paperId)}/pdf`, {
            signal: controller.signal,
          }),
        ]);
        if (!res.ok) throw new Error("pdf_unavailable");
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (cancelled) return;
        loadingTask = pdfjs.getDocument({
          data: bytes,
          verbosity: pdfjs.VerbosityLevel.ERRORS,
        });
        const doc = await loadingTask.promise;
        if (cancelled) return;
        const sizes: Array<{ width: number; height: number }> = [];
        for (let p = 1; p <= doc.numPages; p += 1) {
          const page = await doc.getPage(p);
          const vp = page.getViewport({ scale: 1 });
          sizes.push({ width: vp.width, height: vp.height });
        }
        if (cancelled) return;
        setLoadFailed(false);
        setCurrentPage(1);
        setLoaded({ key: pdfKey, doc, sizes });
        const containerW = scrollRef.current?.clientWidth ?? 560;
        const firstW = sizes[0]?.width ?? 612;
        if (containerW > 120) {
          setScale(Math.max(0.45, Math.min(1.6, (containerW - 36) / firstW)));
        }
      } catch {
        if (!cancelled) setLoadFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      void loadingTask?.destroy();
    };
  }, [hasPdf, paperId, pdfKey]);

  const activePdf = loaded?.key === pdfKey ? loaded : null;
  const totalPages = activePdf?.sizes.length ?? 0;

  function jumpToPage(nextPage: number) {
    if (!totalPages) return;
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setCurrentPage(clamped);
    const node = scrollRef.current?.querySelector<HTMLElement>(
      `[data-secondary-page="${clamped}"]`,
    );
    node?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function adjustZoom(delta: number) {
    setScale((prev) => Math.max(0.4, Math.min(2.4, Math.round((prev + delta) * 100) / 100)));
  }

  return (
    <section
      className={styles.parallelRightPane}
      aria-label="右侧并排对照阅读区"
      data-parallel-right-pane="true"
    >
      <header className={styles.paneSubBar}>
        <span
          className={styles.paneSubTitle}
          title={secondaryPaper?.title ?? "正在载入对照论文…"}
        >
          {secondaryPaper?.title ?? "正在载入对照论文…"}
        </span>

        {totalPages > 0 && (
          <div className={styles.paneMiniControls} aria-label="右侧缩放与页码">
            <button
              type="button"
              className={styles.paneMiniBtn}
              aria-label="右侧缩小"
              onClick={() => adjustZoom(-0.15)}
            >
              −
            </button>
            <span>{Math.round(scale * 100)}%</span>
            <button
              type="button"
              className={styles.paneMiniBtn}
              aria-label="右侧放大"
              onClick={() => adjustZoom(0.15)}
            >
              +
            </button>
            <button
              type="button"
              className={styles.paneMiniBtn}
              aria-label="右侧上一页"
              disabled={currentPage <= 1}
              onClick={() => jumpToPage(currentPage - 1)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <span>
              {currentPage}/{totalPages}
            </span>
            <button
              type="button"
              className={styles.paneMiniBtn}
              aria-label="右侧下一页"
              disabled={currentPage >= totalPages}
              onClick={() => jumpToPage(currentPage + 1)}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        )}

        <Link
          href={`/reader/${encodeURIComponent(paperId)}`}
          className={styles.paneMiniBtn}
          aria-label="全屏打开右侧论文"
          title="全屏打开这篇论文"
        >
          <Maximize2 aria-hidden="true" />
        </Link>
        <button
          type="button"
          className={styles.paneMiniBtn}
          aria-label="关闭右侧并排"
          title="退出并排对照"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </header>

      <div
        ref={scrollRef}
        className={styles.secondaryScroll}
        onScroll={(event) => {
          if (!activePdf) return;
          const scroller = event.currentTarget;
          const top = scroller.getBoundingClientRect().top;
          const nodes = scroller.querySelectorAll<HTMLElement>("[data-secondary-page]");
          let bestPage = currentPage;
          let bestDist = Infinity;
          nodes.forEach((node) => {
            const dist = Math.abs(node.getBoundingClientRect().top - top - 20);
            if (dist < bestDist) {
              bestDist = dist;
              bestPage = Number(node.dataset.secondaryPage) || bestPage;
            }
          });
          if (bestPage !== currentPage) setCurrentPage(bestPage);
        }}
      >
        {!secondaryPaper ? (
          <div className={styles.loadingInline} role="status">
            <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
            <span>正在加载对照论文…</span>
          </div>
        ) : hasPdf && !loadFailed ? (
          !activePdf ? (
            <div className={styles.loadingInline} role="status">
              <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
              <span>正在渲染对照 PDF…</span>
            </div>
          ) : (
            activePdf.sizes.map((size, idx) => {
              const p = idx + 1;
              const width = Math.round(size.width * scale);
              const height = Math.round(size.height * scale);
              return (
                <div
                  key={p}
                  data-secondary-page={p}
                  className={styles.secondaryPageBox}
                  style={{ width, height }}
                >
                  {Math.abs(p - currentPage) <= 2 && (
                    <SecondaryPdfPageCanvas
                      doc={activePdf.doc}
                      page={p}
                      scale={scale}
                      width={width}
                      height={height}
                    />
                  )}
                </div>
              );
            })
          )
        ) : (
          <article className={styles.secondaryFallbackCard}>
            <span className={styles.notInLibBadge}>
              {loadFailed ? "PDF 暂未加载，已切换摘要对照" : "暂无本地 PDF · 摘要对照"}
            </span>
            <h3>{secondaryPaper.title}</h3>
            {secondaryPaper.authors.length > 0 && (
              <small>{secondaryPaper.authors.join(", ")}</small>
            )}
            {typeof secondaryPaper.metadata.aiTldr === "string" &&
              secondaryPaper.metadata.aiTldr.trim() && (
                <p className={styles.glanceDigest}>{secondaryPaper.metadata.aiTldr.trim()}</p>
              )}
            <p>
              {secondaryPaper.abstract?.trim() ||
                "该篇暂未保存本地摘要或 PDF，可点击右上角全屏打开后上传 PDF。"}
            </p>
          </article>
        )}
      </div>
    </section>
  );
}
