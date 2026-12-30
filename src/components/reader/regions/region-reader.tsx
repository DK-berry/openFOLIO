"use client";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "next/navigation";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { ScanSearch, X, Crop } from "lucide-react";
import {
  regionKind,
  regionRect,
  type RegionPage,
  type RegionRequest,
  type ReadingRegion,
  type RegionKind,
  type RegionEvidence,
} from "@/shared/reader-regions";
import { useToast } from "../../ui/feedback";
import {
  checkRegion,
  countFormulaVisit,
  exploreRegion,
  hit,
  localRegions,
  signalRegion,
  type ReaderActions,
  type InspectAction,
} from "./actions";
import { useCopy } from "./shared";
import type { ClipDraft, AnnotationResult } from "../types";
import { RegionWorkspace } from "./workspace";
import styles from "./regions.module.css";

type Opened = {
  query: RegionRequest;
  result?: RegionPage;
  index: number;
  error?: string;
  sequence: number;
};
type Props = {
  ref: Ref<ReaderActions>;
  doc: PDFDocumentProxy | null;
  paperId: string;
  attachment?: string;
  page: number;
  preview: boolean;
  onSource: (source: RegionEvidence, attachment: string) => void;
  onCrop: () => void;
  onSave: (draft: ClipDraft, label: string) => Promise<AnnotationResult>;
  onLocated: (page: number, rect?: RegionEvidence["rect"][]) => void;
};
export function RegionReader({
  ref,
  doc,
  paperId,
  attachment,
  page,
  preview,
  onSource,
  onSave,
  onCrop,
  onLocated,
}: Props) {
  const t = useCopy(),
    toast = useToast(),
    params = useSearchParams();
  const temporarySessionId = params.get("temporarySessionId")?.slice(0, 128) || undefined;
  const [opened, setOpen] = useState<Opened | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [readingSource, setReadingSource] = useState(false);
  const seen = useRef(new Map<string, number>());
  const controller = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const deepLink = useRef("");
  const unavailable = t(
    "附件已换版或无法核对，请重新打开论文。",
    "The PDF changed or cannot be verified. Reopen the paper.",
  );
  const current = opened?.query.paperId === paperId && opened.query.attachment === attachment ? opened : null;
  const region = current?.result?.regions[current.index];
  const shown = !!current && !!doc && !(preview && readingSource);
  const kindName = (kind: RegionKind) =>
    kind === "figure" ? t("图", "Figure") : kind === "formula" ? t("公式", "Equation") : t("表", "Table");
  function close() {
    controller.current?.abort();
    setReadingSource(false);
    setOpen(null);
  }
  useEffect(() => () => controller.current?.abort(), [paperId, attachment, doc]);
  useEffect(() => {
    const element = dialog.current;
    if (!element || !shown) return;
    element.showModal();
    return () => element.close();
  }, [shown]);
  function noteVisit(r: ReadingRegion, q: RegionRequest, at: number, symbol?: number) {
    const source = { ...q, rect: r.rect, kind: r.kind, temporarySessionId };
    const count = countFormulaVisit(seen.current, source, symbol);
    if (count > 1) signalRegion(source, "formula_revisit", at, count);
  }
  async function inspect(action: InspectAction, automatic = false) {
    if (
      !doc ||
      !attachment ||
      action.attachment !== attachment ||
      action.page > doc.numPages ||
      action.page < 1
    ) {
      if (!action.point) toast(unavailable, true);
      return;
    }
    const query = { paperId, attachment, page: action.page, kind: action.kind, rect: action.rect };
    const at = Date.now(),
      serial = ++sequence.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setReadingSource(false);
    const base = { query, index: 0, sequence: serial };
    if (!action.point) setOpen(base);
    try {
      const result = await localRegions(query, abort.signal);
      if (abort.signal.aborted) return;
      const index = action.point ? result.regions.findIndex((r) => hit(r, action.point!)) : 0;
      if (index < 0 || (action.point && window.getSelection()?.toString().trim())) return;
      if (automatic)
        onLocated(query.page, result.regions[index] ? [result.regions[index].rect] : undefined);
      if (!automatic && result.regions[index]) noteVisit(result.regions[index], query, at);
      setOpen({ ...base, result, index });
    } catch (error) {
      if (!abort.signal.aborted && !action.point)
        setOpen({
          ...base,
          error:
            error instanceof Error && error.message === "409"
              ? unavailable
              : t(
                  "这页太复杂或无法读取。可重试，或框选后保存原图。",
                  "This page is too complex or unreadable. Retry or crop it to save the original.",
                ),
        });
    }
  }
  useImperativeHandle(ref, () => ({
    inspect,
    selection(action, text, explore) {
      if (!attachment || attachment !== action.attachment || !action.rect) return;
      const source = { paperId, page: action.page, attachment, rect: action.rect, temporarySessionId };
      if (explore) exploreRegion({ ...source, kind: text ? "selection" : "area" }, text);
      else signalRegion({ ...source, kind: text ? "selection" : "area" }, "passage_select", Date.now());
    },
  }));
  useEffect(() => {
    if (!doc || !params.has("inspect")) return;
    const id = params.toString();
    if (deepLink.current === id) return;
    const task = setTimeout(() => {
      deepLink.current = id;
      const kind = regionKind.safeParse(params.get("inspect")).data;
      const [x, y, width, height] = (params.get("rect") ?? "").split(",").map(Number);
      const rect = regionRect.safeParse({ x, y, width, height }).data;
      const n = Number(params.get("page"));
      if (!kind || !Number.isSafeInteger(n) || (params.has("rect") && !rect)) {
        toast(unavailable, true);
        return;
      }
      void inspect({ attachment: params.get("attachment") ?? undefined, kind, page: n, rect }, true);
    }, 0);
    return () => clearTimeout(task);
  });
  const unnumbered = current?.result?.regions.filter((r) => r.kind === "formula" && !r.caption) ?? [];
  const pick = (i: number, at: number) => {
    if (!current?.result || i === current.index) return;
    noteVisit(current.result.regions[i], current.query, at);
    setOpen({ ...current, index: i });
  };
  async function source(mark: RegionEvidence) {
    if (!current) return;
    const signal = controller.current?.signal;
    if (await checkRegion({ ...current.query, page: mark.page }, signal).catch(() => false)) {
      if (signal?.aborted) return;
      setReadingSource(true);
      onSource(mark, current.query.attachment);
    } else if (!signal?.aborted)
      setOpen((prev) => (prev?.sequence === current.sequence ? { ...prev, error: unavailable } : prev));
  }
  return (
    <>
      <button
        data-region-open
        type="button"
        className={styles.open}
        disabled={!doc || !attachment}
        title={
          attachment
            ? t("精读本页的图、表与公式", "Inspect figures, tables and equations on this page")
            : unavailable
        }
        onClick={() => void inspect({ page, attachment })}
      >
        <ScanSearch size={16} />
        {t("图表精读", "Inspect")}
      </button>
      {current &&
        doc &&
        createPortal(
          <dialog
            ref={dialog}
            className={styles.panel}
            data-region-reader
            aria-label={t("图表与公式精读", "Figures, tables and equations")}
            onCancel={close}
            onClick={(e) => {
              if (e.target === e.currentTarget) close();
            }}
          >
            <div className={styles.frame}>
              <header className={styles.head}>
                <strong>
                  <ScanSearch size={17} />
                  {t("图表与公式", "Figures & equations")}
                </strong>
                <span>p.{current.query.page}</span>
                <div className={styles.tools}>
                  <button type="button" aria-pressed={!advanced} onClick={() => setAdvanced(false)}>
                    {t("入门", "Essentials")}
                  </button>
                  <button type="button" aria-pressed={advanced} onClick={() => setAdvanced(true)}>
                    {t("进阶", "Advanced")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      onCrop();
                    }}
                  >
                    <Crop size={14} />
                    {t("重框", "Recrop")}
                  </button>
                  <button type="button" className={styles.dismiss} data-region-close onClick={close}>
                    <X size={16} />
                    {t("收起", "Close")}
                  </button>
                </div>
              </header>
              {current.result && current.result.regions.length > 1 && (
                <nav className={styles.tabs}>
                  {current.result.regions.map((r, i) => (
                    <button
                      type="button"
                      key={r.id}
                      data-region-tab={r.kind}
                      title={r.caption || r.text}
                      aria-pressed={i === current.index}
                      onClick={() => pick(i, Date.now())}
                    >
                      {kindName(r.kind)}{" "}
                      {r.caption.match(
                        /^\([a-z\d]+\)|(?:Fig(?:ure)?|Table|Tab|图|表)\.?\s*([A-Z]?\d+)/i,
                      )?.[1] ??
                        r.caption.match(/^\([a-z\d]+\)/i)?.[0] ??
                        (unnumbered.includes(r)
                          ? t("· 未编号", "· Unnumbered") +
                            (unnumbered.length > 1 ? " " + (unnumbered.indexOf(r) + 1) : "")
                          : i + 1)}
                      {current.result!.regions.filter((other) => r.caption && other.caption === r.caption)
                        .length > 1 &&
                        " · " +
                          (current.result!.regions.filter(
                            (other) => other.caption === r.caption && other.rect.x < r.rect.x,
                          ).length +
                            1)}
                    </button>
                  ))}
                </nav>
              )}
              {region && current.error && (
                <div className={styles.notice} role="alert">
                  {current.error}
                </div>
              )}
              {region ? (
                <RegionWorkspace
                  onSave={onSave}
                  key={JSON.stringify([paperId, attachment, current.sequence, region.id])}
                  region={region}
                  doc={doc}
                  query={current.query}
                  advanced={advanced}
                  temporarySessionId={temporarySessionId}
                  onSource={source}
                  onSymbolVisit={(index) => noteVisit(region, current.query, Date.now(), index)}
                  changeKind={(kind) => void inspect({ ...current.query, rect: region.rect, kind })}
                />
              ) : (
                <div className={styles.empty} role="status">
                  {current.error ??
                    (current.result
                      ? t(
                          "未找到能可靠定位的图、表或公式。请框选你想看的原页区域。",
                          "No reliably located item on this page. Crop the area you want to inspect.",
                        )
                      : t(
                          "正在本机核对附件并定位原页…",
                          "Verifying the attachment and locating content locally…",
                        ))}
                  {current.error && (
                    <button type="button" onClick={() => void inspect(current.query)}>
                      {t("重试", "Retry")}
                    </button>
                  )}
                  {(current.error || current.result) && (
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        onCrop();
                      }}
                    >
                      {t("框选原页", "Crop on page")}
                    </button>
                  )}
                </div>
              )}
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
}
