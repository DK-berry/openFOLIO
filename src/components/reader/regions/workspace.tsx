import { useCallback, useId, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { Compass, Scan, ZoomIn, Undo2, AlertCircle } from "lucide-react";
import type { RegionKind, RegionRect, RegionRequest } from "@/shared/reader-regions";
import { rectStyle, type ClipDraft, type AnnotationResult } from "../types";
import { relative, signalRegion, exploreRegion, checkRegion } from "./actions";
import { useCopy, Evidence, type WorkspaceProps } from "./shared";
import { useAnalysis } from "./analysis";
import { groupedPaths } from "./overlays";
import { MathText } from "./math-text";
import { Formula } from "./formula";
import { Diagram } from "./diagram";
import { DataTable } from "./table";
import styles from "./regions.module.css";

function Caption({ text }: { text: string }) {
  const id = useId();
  const t = useCopy();
  const [expanded, setExpanded] = useState(false);
  const line = text.replace(/\s+/gu, " ").trim();
  const preview =
    line.length > 220 ? line.match(/^.{0,180}(?:\s|[。！？；，])/u)?.[0].trimEnd() : undefined;
  return (
    <div className={styles.caption} data-region-caption="">
      <p id={id}>{preview && !expanded ? preview + "…" : line}</p>
      {preview && (
        <button
          type="button"
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t("收起图注", "Collapse caption") : t("展开图注", "Show full caption")}
        </button>
      )}
    </div>
  );
}

function Direction({
  surface,
  rect,
  points,
  dashed,
}: {
  surface: Element;
  rect: RegionRect;
  points: [number, number][];
  dashed?: boolean;
}) {
  const uid = useId();
  const [size, resize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      resize({ width: entry.contentRect.width, height: entry.contentRect.height }),
    );
    observer.observe(surface);
    return () => observer.disconnect();
  }, [surface]);
  if (!size.width || !size.height || points.length < 2) return null;
  const xy = points.map(([x, y]) => [
    ((x - rect.x) / rect.width) * size.width,
    ((y - rect.y) / rect.height) * size.height,
  ]);
  const line = xy.map((p) => p.join(",")).join(" ");
  return (
    <svg aria-hidden="true" className={styles.line} viewBox={"0 0 " + size.width + " " + size.height}>
      <defs>
        <marker
          id={uid}
          markerWidth="14"
          markerHeight="14"
          refX="12"
          refY="7"
          markerUnits="userSpaceOnUse"
          orient="auto"
        >
          <path d="M 1 1 L 13 7 L 1 13 L 4 7 Z" fill="#0058c7" stroke="white" strokeWidth="1" />
        </marker>
      </defs>
      <polyline points={line} fill="none" stroke="white" strokeWidth="5" strokeLinejoin="round" />
      <polyline
        points={line}
        fill="none"
        stroke="#0058c7"
        strokeWidth="3"
        strokeLinejoin="round"
        strokeDasharray={dashed ? "6 4" : undefined}
        markerEnd={"url(#" + uid + ")"}
      />
      <circle cx={xy[0][0]} cy={xy[0][1]} r="3.5" fill="#0058c7" stroke="white" />
    </svg>
  );
}

type Props = Pick<WorkspaceProps, "region" | "advanced" | "onSource"> & {
  onSave: (draft: ClipDraft, label: string) => Promise<AnnotationResult>;
  doc: PDFDocumentProxy;
  query: RegionRequest;
  temporarySessionId?: string;
  onSymbolVisit: (index: number) => void;
  changeKind: (kind: RegionKind) => void;
};
export function RegionWorkspace({
  region,
  doc,
  query,
  advanced,
  temporarySessionId,
  onSymbolVisit,
  changeKind,
  onSource,
  onSave,
}: Props) {
  const t = useCopy(),
    canvas = useRef<HTMLCanvasElement>(null);
  const sourcePane = useRef<HTMLElement>(null);
  function showCrop() {
    // Keep scrolling local to the crop pane. In the single column layout
    // the original is already sticky and the pane has no scroll box.
    if (sourcePane.current) sourcePane.current.scrollTop = 0;
  }
  const [supplement, setSupplement] = useState<HTMLDivElement | null>(null);
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [ready, setReady] = useState<"loading" | "failed" | "ready">("loading");
  const [focus, setFocus] = useState<{ rect?: RegionRect; points?: [number, number][]; dashed?: boolean }>(
    {},
  );
  const [zoom, setZoom] = useState(false),
    [original, setOriginal] = useState(false);
  const {
    buttons,
    status,
    insight,
    setInsight,
    reviewed,
    setReviewed,
    tool,
    dimensions,
    startVision,
    visionDisabled,
  } = useAnalysis(
    region,
    query,
    advanced,
    () => canvas.current,
    ready === "ready",
  );
  const rect = region.rect,
    kind = region.kind;
  const source = { ...query, kind, rect, temporarySessionId };
  const onFocus = useCallback<WorkspaceProps["onFocus"]>(
    (rect, points, dashed) => setFocus({ rect, points, dashed }),
    [],
  );
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    async function render(output: HTMLCanvasElement) {
      try {
        const page = await doc.getPage(query.page);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(9, 1600 / (base.width * rect.width), 1500 / (base.height * rect.height));
        const viewport = page.getViewport({ scale });
        output.width = Math.max(1, Math.ceil(viewport.width * rect.width));
        output.height = Math.max(1, Math.ceil(viewport.height * rect.height));
        task = page.render({
          canvas: output,
          viewport,
          transform: [1, 0, 0, 1, -rect.x * viewport.width, -rect.y * viewport.height],
        });
        await task.promise;
        if (!cancelled) setReady("ready");
      } catch {
        if (!cancelled) setReady("failed");
      }
    }
    void render(target);
    return () => {
      cancelled = true;
      task?.cancel();
      target.width = 0;
      target.height = 0;
    };
  }, [doc, query.page, rect]);
  const [changed, setChanged] = useState(false);
  const [saved, save] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const verify = useRef<AbortController | null>(null);
  useEffect(() => () => verify.current?.abort(), []);
  async function saveOriginal() {
    if (!canvas.current || ready !== "ready") return;
    save("saving");
    try {
      const image = await new Promise<Blob | null>((resolve) =>
        canvas.current!.toBlob(resolve, "image/png"),
      );
      if (!image) throw Error();
      const result = await onSave(
        { page: query.page, attachment: query.attachment, rect, image, pageText: "" },
        region.caption,
      );
      if (result === "stale") setChanged(true);
      save(result === "saved" ? "saved" : "failed");
    } catch {
      save("failed");
    }
  }
  async function explore(text: string, box: RegionRect) {
    verify.current?.abort();
    const controller = new AbortController();
    verify.current = controller;
    const { signal } = controller;
    if (!(await checkRegion(query, signal).catch(() => false))) {
      if (!signal.aborted) setChanged(true);
      return;
    }
    if (signal.aborted) return;
    exploreRegion(
      { ...source, rect: box, kind: kind === "figure" && box !== rect ? "module" : kind },
      text,
    );
  }
  const props: WorkspaceProps = {
    region,
    advanced,
    onSource,
    insight: reviewed ? insight : undefined,
    onFocus,
    onExplore: explore,
    supplement,
    surface: original ? null : surface,
    onVisionAnalyze: startVision,
    visionDisabled,
  };
  return (
    <div className={styles.workspace} data-region-kind={kind}>
      <section ref={sourcePane} className={styles.original}>
        <div className={styles.bar}>
          <strong>{t("PDF 原图", "PDF original")}</strong>
          <div className={styles.tools}>
            <button type="button" aria-pressed={original} onClick={() => setOriginal(!original)}>
              <Scan size={14} />
              {original ? t("显示标记", "Show marks") : t("只看原图", "Hide marks")}
            </button>
            <button
              type="button"
              aria-pressed={zoom}
              onClick={() => {
                if (!zoom && kind !== "formula") signalRegion(source, "figure_zoom", Date.now());
                setZoom(!zoom);
              }}
            >
              <ZoomIn size={15} />
              {zoom ? t("适应", "Fit") : t("放大", "Zoom")}
            </button>
          </div>
        </div>
        <div className={styles.paper} data-zoom={zoom}>
          <div className={styles.image} ref={setSurface}>
            <canvas ref={canvas} aria-label={region.caption || t("所选 PDF 区域", "Selected PDF region")} />
            {ready === "ready" && !original && focus.rect && (
              <div className={styles.focus} style={rectStyle(relative(focus.rect, rect))} />
            )}
            {!original && surface && focus.points && (
              <Direction rect={rect} surface={surface} points={focus.points} dashed={focus.dashed} />
            )}
          </div>
          {ready !== "ready" && (
            <p role="status">
              {ready === "loading"
                ? t("渲染原图…", "Rendering…")
                : t("无法显示，请回到原页重框。", "Rendering failed. Recrop on the original page.")}
            </p>
          )}
        </div>
        {region.caption && <Caption key={region.id} text={region.caption} />}
        <div className={styles.tools}>
          <button type="button" onClick={() => onSource({ page: query.page, rect, text: region.caption })}>
            {t("定位原页", "Show on page")} · {query.page}
          </button>
          <button
            type="button"
            onClick={() =>
              void explore(
                kind === "formula" ? region.text || region.caption : region.caption || region.text,
                rect,
              )
            }
          >
            <Compass size={15} />
            {t("继续探索", "Explore")}
          </button>
          <button
            type="button"
            data-region-save
            disabled={ready !== "ready" || saved === "saved" || saved === "saving"}
            onClick={() => void saveOriginal()}
            title={t("仅存入本地图鉴，不调用模型", "Save to the local gallery without a model call")}
          >
            {saved === "saved"
              ? t("已存图鉴", "Saved")
              : saved === "saving"
                ? t("保存中…", "Saving…")
                : t("存入图鉴", "Save to gallery")}
          </button>
          {buttons}
        </div>
        {saved === "failed" && (
          <p role="alert">
            {t(
              "保存失败，请检查附件版本或缩小框选区域。",
              "Could not save. Check the PDF version or crop a smaller area.",
            )}
          </p>
        )}
        {status}
        <div className={styles.supplement} ref={setSupplement} />
        {changed && (
          <p role="alert">
            {t("无法核对当前版本，请重新打开。", "Cannot verify this version. Reopen the paper.")}
          </p>
        )}
        {insight && (
          <div className={styles.ai}>
            <strong>
              {tool} ·{" "}
              {insight.mode === "text"
                ? t("AI 仅据文字解读，未读图", "AI interpretation from text only")
                : t("AI 据原图与文字推演，请核对", "AI interpretation of the crop and text · verify")}
            </strong>
            {dimensions && <small>{dimensions} · PNG</small>}
            {insight.reading && (
              <>
                <div data-reading>
                  <small>{t("原式转写候选", "Candidate transcription")}</small>
                  <MathText text={insight.reading} formula />
                  {insight.reading.includes("\\begin{") && (
                    <small className={styles.panHint}>
                      {t(
                        "矩阵较宽时，可在式内左右滑动查看各列。",
                        "Scroll within a wide matrix to see the remaining columns.",
                      )}
                    </small>
                  )}
                </div>
                <details className={styles.details}>
                  <summary>{t("查看或复制原始 TeX", "View or copy original TeX")}</summary>
                  <pre className={styles.raw}>{insight.reading}</pre>
                </details>
              </>
            )}
            <small>
              {t(
                "下方为模型解释。示例参数与函数选择请对照原文核实。",
                "Model explanation. Check example parameters and function choices against the source.",
              )}
            </small>
            <p>
              <MathText text={insight.intuition} />
            </p>
            {insight.steps.map((step, i) => (
              <p key={i} className={styles.mathStep} data-analysis-step={i + 1}>
                <span>{i + 1}.</span>
                <span>
                  <MathText text={step.expression} symbol /> <MathText text={step.reason} />
                </span>
              </p>
            ))}
            {insight.steps.some((s) => s.expression.includes("\\") || s.reason.includes("\\")) && (
              <details className={styles.details}>
                <summary>{t("查看或复制推演原文", "View or copy original steps")}</summary>
                {insight.steps.map((step, i) => (
                  <pre key={i} className={styles.raw}>
                    {[step.expression, step.reason].filter(Boolean).join("\n")}
                  </pre>
                ))}
              </details>
            )}
            {insight.symbols.map((s, i) => (
              <p key={i}>
                <MathText text={s.label} symbol /> ·{" "}
                <MathText text={[s.meaning, s.dimension, s.purpose].filter(Boolean).join(" · ")} />
              </p>
            ))}
            {insight.uncertainEdges ? (
              <p className={styles.notice} data-uncertain-edges={insight.uncertainEdges}>
                {t(
                  `已过滤 ${insight.uncertainEdges} 条坐标偏差较大的连线，其余节点与结论已保留，请对照原图核对。`,
                  `Filtered ${insight.uncertainEdges} edge(s) with off-margin coordinates. Remaining nodes and summary were kept—verify against the original.`,
                )}
              </p>
            ) : null}
            {insight.graph && (
              <p>
                <MathText
                  text={groupedPaths(insight.graph)
                    .map(
                      (e) =>
                        insight.graph!.nodes[e.from].text +
                        " → " +
                        insight.graph!.nodes[e.to].text +
                        (e.parallel?.length ? " ×" + (e.parallel.length + 1) : ""),
                    )
                    .join(" / ")}
                />
              </p>
            )}
            {insight.transcription && (
              <div>
                {[insight.transcription.headers, ...insight.transcription.rows].map((row, i) => (
                  <p key={i}>{row.map((c) => c.text || "—").join(" · ")}</p>
                ))}
              </div>
            )}
            {!reviewed &&
              (insight.graph ||
                insight.transcription ||
                (kind === "formula" && (insight.symbols.length > 0 || insight.steps.length > 0))) && (
                <button
                  type="button"
                  onClick={() => {
                    showCrop();
                    setOriginal(false);
                    setReviewed(true);
                    onFocus();
                  }}
                >
                  {t("已对照原图，采用本次推演", "I checked the crop · use this interpretation")}
                </button>
              )}
            <button
              type="button"
              onClick={() => {
                setInsight(undefined);
                setReviewed(false);
                onFocus();
              }}
            >
              <Undo2 size={14} />
              {t("移除", "Remove")}
            </button>
          </div>
        )}
      </section>
      <section
        className={styles.study}
        onClickCapture={(e) => {
          if (
            e.target instanceof Element &&
            e.target.closest(
              "button[data-symbol],button[data-flow-edge],button[data-parallel],button[data-node]",
            )
          )
            showCrop();
        }}
      >
        <div className={styles.tools}>
          {(["figure", "table", "formula"] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => {
                if (kind !== k) changeKind(k);
              }}
            >
              {k === "figure"
                ? t("图解", "Diagram")
                : k === "table"
                  ? t("实验表", "Table")
                  : t("公式", "Equation")}
            </button>
          ))}
        </div>
        {reviewed && (
          <div className={styles.tools}>
            <button
              type="button"
              onClick={() => {
                setReviewed(false);
                onFocus();
                showCrop();
              }}
            >
              <Undo2 size={14} />
              {t("恢复本机识别", "Undo AI overlay")}
            </button>
          </div>
        )}
        <small className={styles.reliability}>
          <AlertCircle size={13} />
          {reviewed
            ? t("采用已确认的 AI 推演，可随时撤销。", "Confirmed AI overlay. You can undo this.")
            : t(
                kind === "figure"
                  ? "本机解析 PDF 矢量与文字，可能漏掉连线。可重框单个子图。"
                  : kind === "formula"
                    ? "本机解析 PDF 文字层与位置，未使用 OCR。可重框单行。"
                    : "本机按版面识别，标记可能有偏差。可切换类型或重框。",
                kind === "figure"
                  ? "Local PDF paths and labels. Connections can be missed. Recrop a single panel."
                  : kind === "formula"
                    ? "Local PDF text and positions, no OCR. Recrop a single row."
                    : "Local layout estimate. Check the marks, change type or recrop.",
              )}
        </small>
        {kind === "table" ? (
          <DataTable key={String(reviewed)} {...props} />
        ) : kind === "formula" ? (
          <Formula key={String(reviewed)} {...props} onSymbolVisit={onSymbolVisit} />
        ) : (
          <Diagram key={String(reviewed)} {...props} />
        )}
        <details className={styles.details}>
          <summary>
            {t("相邻原文", "Nearby text")} · {region.evidence.length}
          </summary>
          {region.evidence.map((e, i) => (
            <Evidence key={i} mark={e} onSource={onSource} />
          ))}
        </details>
      </section>
    </div>
  );
}
