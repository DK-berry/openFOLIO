import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { Compass, Scan, ZoomIn, Sparkles, Undo2, AlertCircle } from "lucide-react";
import type { RegionInsight, RegionKind, RegionRect, RegionRequest } from "@/shared/reader-regions";
import { libraryFetch } from "../../api";
import { rectStyle, type ClipDraft, type AnnotationResult } from "../types";
import { relative, signalRegion, exploreRegion, checkRegion } from "./actions";
import { useCopy, Evidence, type WorkspaceProps } from "./shared";
import { Formula } from "./formula";
import { Diagram } from "./diagram";
import { DataTable } from "./table";
import styles from "./regions.module.css";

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
  const [supplement, setSupplement] = useState<HTMLDivElement | null>(null);
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [ready, setReady] = useState<"loading" | "failed" | "ready">("loading");
  const [focus, setFocus] = useState<{ rect?: RegionRect; points?: [number, number][] }>({});
  const [zoom, setZoom] = useState(false),
    [original, setOriginal] = useState(false);
  const [recipient, setRecipient] = useState<{ label: string; id: string } | null>();
  const [modelState, setModelState] = useState<"idle" | "confirm" | "sending" | "failed">("idle");
  const [insight, setInsight] = useState<RegionInsight>();
  const [reviewed, setReviewed] = useState(false);
  const request = useRef<AbortController | null>(null);
  const rect = region.rect,
    kind = region.kind;
  const source = { ...query, kind, rect, temporarySessionId };
  const onFocus = useCallback<WorkspaceProps["onFocus"]>((rect, points) => setFocus({ rect, points }), []);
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
      request.current?.abort();
    };
  }, [doc, query.page, rect]);
  async function explain() {
    const abort = new AbortController();
    request.current?.abort();
    request.current = abort;
    const signal = abort.signal;
    try {
      if (modelState !== "confirm" || !recipient) {
        const response = await libraryFetch("/api/reader/regions/interpret", { signal, cache: "no-store" });
        const who = (await response.json()).recipient;
        if (!who) throw Error();
        setRecipient(who);
        setModelState("confirm");
        return;
      }
      setModelState("sending");
      if (!canvas.current || ready !== "ready") throw Error();
      const image = canvas.current.toDataURL("image/png").split(",")[1];
      if (!image || image.length > 2800000) throw Error();
      const response = await libraryFetch("/api/reader/regions/interpret", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...query,
          kind,
          rect,
          image,
          consent: true,
          recipient: recipient.id,
          depth: advanced ? "advanced" : "intro",
        }),
        signal,
        timeoutMs: 42000,
      });
      const result = await response.json();
      if (!response.ok || !result.insight) throw Error();
      if (!signal.aborted) {
        setInsight(result.insight);
        setReviewed(false);
        setModelState("idle");
      }
    } catch {
      if (!signal.aborted) setModelState("failed");
    }
  }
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
  };
  return (
    <div className={styles.workspace} data-region-kind={kind}>
      <section className={styles.original}>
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
            {!original && focus.points && (
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={styles.line}>
                <polyline
                  points={focus.points
                    .map(([x, y]) =>
                      [((x - rect.x) / rect.width) * 100, ((y - rect.y) / rect.height) * 100].join(","),
                    )
                    .join(" ")}
                  fill="none"
                  stroke="#0070e0"
                  strokeWidth="3"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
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
        {region.caption && <p className={styles.caption}>{region.caption}</p>}
        <div className={styles.tools}>
          <button type="button" onClick={() => onSource({ page: query.page, rect, text: region.caption })}>
            {t("定位原页", "Show on page")} · {query.page}
          </button>
          <button type="button" onClick={() => void explore(kind === "formula" ? region.text || region.caption : region.caption || region.text, rect)}>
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
          <button
            type="button"
            disabled={ready !== "ready" || modelState === "sending"}
            onClick={() => void explain()}
          >
            <Sparkles size={14} />
            {modelState === "sending"
              ? t("识别中…", "Reading…")
              : modelState === "confirm"
                ? t("确认发送", "Send crop")
                : t("视觉解读", "Vision analysis")}
          </button>
        </div>
        {saved === "failed" && (
          <p role="alert">
            {t(
              "保存失败，请检查附件版本或缩小框选区域。",
              "Could not save. Check the PDF version or crop a smaller area.",
            )}
          </p>
        )}
        {modelState === "confirm" && (
          <div className={styles.notice}>
            {t(
              "仅将上方原图、图注和少量相邻原文发送给 ",
              "Send only this crop, caption and short nearby excerpts to ",
            )}
            {recipient?.label}
            <button type="button" onClick={() => setModelState("idle")}>
              {t("取消", "Cancel")}
            </button>
          </div>
        )}
        {modelState === "sending" && (
          <button
            type="button"
            onClick={() => {
              request.current?.abort();
              setModelState("idle");
            }}
          >
            {t("停止", "Stop")}
          </button>
        )}
        {modelState === "failed" && (
          <p className={styles.notice} role="status">
            {t(
              "视觉模型不可用或结果无法核对。可重试、缩小框选范围或继续本机精读。",
              "Vision is unavailable or returned an unusable result. Retry, crop a smaller area, or continue locally.",
            )}
          </p>
        )}
        <div className={styles.supplement} ref={setSupplement} />
        {changed && (
          <p role="alert">
            {t("无法核对当前版本，请重新打开。", "Cannot verify this version. Reopen the paper.")}
          </p>
        )}
        {insight && (
          <div className={styles.ai}>
            <strong>{t("AI 推演 · 请对照原图", "AI interpretation · check the crop")}</strong>
            <p>{insight.intuition}</p>
            {insight.steps.map((step, i) => (
              <p key={i}>
                {i + 1}. {step.expression} {step.reason}
              </p>
            ))}
            {insight.symbols.map((s, i) => (
              <p key={i}>
                {s.label} · {[s.meaning, s.dimension, s.purpose].filter(Boolean).join(" · ")}
              </p>
            ))}
            {insight.graph && (
              <p>
                {insight.graph.edges
                  .map((e) => insight.graph!.nodes[e.from].text + " → " + insight.graph!.nodes[e.to].text)
                  .join(" / ")}
              </p>
            )}
            {insight.transcription && (
              <div>
                {[insight.transcription.headers, ...insight.transcription.rows].map((row, i) => (
                  <p key={i}>{row.map((c) => c.text || "—").join(" · ")}</p>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                setReviewed(!reviewed);
                onFocus();
              }}
            >
              {reviewed
                ? t("恢复本机识别", "Undo AI overlay")
                : t("已对照原图，采用本次推演", "I checked the crop · use this interpretation")}
            </button>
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
      <section className={styles.study}>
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
        <small className={styles.reliability}>
          <AlertCircle size={13} />
          {reviewed
            ? t("采用已确认的 AI 推演，可随时撤销。", "Confirmed AI overlay. You can undo this.")
            : t(
                "本机按版面识别，标记可能有偏差。可切换类型或重框。",
                "Local layout estimate. Check the marks, change type or recrop.",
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
