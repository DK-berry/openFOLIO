"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
} from "lucide-react";
import { z } from "zod";
import { type Venue, venue } from "@/shared";
import { validIssn } from "@/shared/issn";
import { libraryFetch, request } from "../api";
import styles from "./recommend.module.css";

export type RecommendRow = {
  preset?: Pick<
    Venue,
    "connectorType" | "connectorConfig" | "rankValue" | "rankSystem" | "homeUrl"
  >;
  title: string;
  abbr: string;
  kind: "journal" | "conference";
  issn?: string;
  sourceId?: string;
  verified: boolean;
  evidence: string;
  enabled: boolean;
  manual?: string;
};

export type RecommendProgress = {
  step: number;
  elapsedMs: number;
  proxy?: boolean;
  mode?: string;
  checked?: number;
  verified?: number;
  total?: number;
  generated?: number;
  verificationMs?: number;
  latestTitle?: string;
  latestEvidence?: string;
  rows?: RecommendRow[];
};

export type VenueRowFilter = "all" | "verified" | "unverified";

export const TOPIC_EXAMPLES: ReadonlyArray<{ label: string; topic: string }> = [
  { label: "气候建模", topic: "气候建模 / Climate modeling" },
  { label: "宏观经济", topic: "宏观经济 / Macroeconomics" },
  { label: "医学影像 AI", topic: "人工智能医学影像分析 / Medical Imaging AI" },
  { label: "能源与双碳政策", topic: "能源转型与碳排放政策 / Energy Transition Policy" },
];

export function useVenueRecommend() {
  const [rows, setRows] = useState<RecommendRow[]>([]);
  const [progress, setProgress] = useState<RecommendProgress | null>(null);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const [status, setStatus] = useState<{
    tone: "info" | "ok" | "error";
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      setLiveElapsedMs(Date.now() - started);
    }, 100);
    return () => window.clearInterval(timer);
  }, [busy]);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    setBusy(false);
    setRows([]);
    setProgress(null);
    setLiveElapsedMs(0);
    setStatus(null);
  }, []);

  const start = useCallback(async (rawTopic: string) => {
    const trimmed = rawTopic.trim();
    if (trimmed.length < 2) {
      setStatus({ tone: "error", text: "请输入至少 2 个字符的研究方向。" });
      return false;
    }
    controllerRef.current?.abort();
    const stop = new AbortController();
    controllerRef.current = stop;
    setBusy(true);
    setLiveElapsedMs(0);
    setRows([]);
    setStatus(null);
    setProgress({ step: 1, elapsedMs: 0 });
    try {
      const res = await libraryFetch("/api/desktop/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: trimmed }),
        signal: stop.signal,
      });
      if (!res.ok || !res.body) throw Error("request_failed");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      let done = false;
      while (!done) {
        const part = await reader.read();
        if (part.done) break;
        buffer += part.value;
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? "";
        for (const chunk of chunks) {
          const dataLine = chunk
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!dataLine) continue;
          const ev = JSON.parse(dataLine.slice(6)) as Partial<RecommendProgress> & {
            message?: string;
            item?: { title?: string; evidence?: string };
          };
          if (ev.message) throw Error(ev.message);
          if (typeof ev.elapsedMs === "number") {
            setLiveElapsedMs((prev) => Math.max(prev, ev.elapsedMs!));
          }
          setProgress((last) => ({
            step: ev.step ?? last?.step ?? 1,
            elapsedMs: ev.elapsedMs ?? last?.elapsedMs ?? 0,
            proxy: ev.proxy ?? last?.proxy,
            mode: ev.mode ?? last?.mode,
            checked: ev.checked ?? last?.checked,
            verified: ev.verified ?? last?.verified,
            total: ev.total ?? last?.total,
            generated: ev.generated ?? last?.generated,
            verificationMs: ev.verificationMs ?? last?.verificationMs,
            latestTitle: ev.item?.title ?? last?.latestTitle,
            latestEvidence: ev.item?.evidence ?? last?.latestEvidence,
            rows: ev.rows ?? last?.rows,
          }));
          if (ev.rows) {
            done = true;
            setRows(ev.rows.map((r) => ({ ...r, enabled: r.verified })));
            if (!ev.generated) {
              setStatus({
                tone: "info",
                text: "本次使用内置核心目录匹配。配置大模型后可进一步拓展候选刊会范围。",
              });
            }
          }
        }
      }
      if (!done) throw Error("stream_incomplete");
      return true;
    } catch {
      setStatus({
        tone: stop.signal.aborted ? "info" : "error",
        text: stop.signal.aborted
          ? "已取消刊会推荐与核验。"
          : "刊会推荐未完成，请检查网络或代理设置后重试。",
      });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const patchRow = useCallback((index: number, patch: Partial<RecommendRow>) => {
    setRows((list) =>
      list.map((row, idx) => (idx === index ? { ...row, ...patch } : row)),
    );
  }, []);

  const bulkSelect = useCallback((mode: "verified" | "all" | "none") => {
    setRows((list) =>
      list.map((row) => ({
        ...row,
        enabled:
          mode === "all"
            ? true
            : mode === "none"
              ? false
              : row.verified || Boolean(row.manual),
      })),
    );
  }, []);

  return {
    rows,
    setRows,
    progress,
    liveElapsedMs,
    status,
    setStatus,
    busy,
    start,
    cancel,
    reset,
    patchRow,
    bulkSelect,
  };
}

export async function saveTrackedVenues(
  rows: RecommendRow[],
  existingVenues: Venue[],
  { replaceStarterVenues = false }: { replaceStarterVenues?: boolean } = {},
): Promise<{ count: number; invalidIssn?: string }> {
  const enabled = rows.filter((r) => r.enabled);
  const bad = enabled.find((r) => r.manual && !validIssn(r.manual));
  if (bad) {
    return { count: 0, invalidIssn: bad.manual };
  }
  const venueIds: string[] = [];
  for (const r of enabled) {
    const issn = r.manual ?? r.issn;
    const sourceId = r.manual === undefined ? r.sourceId : undefined;
    const existing = existingVenues.find(
      (v) =>
        v.fullName.toLowerCase() === r.title.toLowerCase() ||
        (r.preset && v.abbr === r.abbr),
    );
    const config = {
      ...(issn && { issn }),
      ...(sourceId && { sourceId }),
      ...(!sourceId && !issn && { byTitle: true }),
    };
    const preset = r.manual === undefined ? r.preset : undefined;
    const source =
      preset && preset.connectorType !== "openalex"
        ? preset
        : { ...preset, connectorType: "openalex", connectorConfig: config };
    if (existing) {
      venueIds.push(existing.id);
      await request("/api/venues/" + existing.id, venue, "PATCH", {
        enabled: true,
        ...(r.manual !== undefined && {
          connectorType: "openalex",
          connectorConfig: config,
        }),
      });
    } else {
      const saved = await request("/api/venues", venue, "POST", {
        ...source,
        abbr: r.abbr,
        fullName: r.title,
        kind: r.kind,
        enabled: true,
      });
      venueIds.push(saved.id);
    }
  }
  if (replaceStarterVenues && venueIds.length) {
    await request(
      "/api/venues",
      z.object({ ok: z.literal(true), disabled: z.number() }),
      "PUT",
      {
        venueIds,
        replaceStarterVenues,
      },
    );
  }
  return { count: venueIds.length };
}

export function RecommendProgressCard({
  progress,
  elapsedMs,
  busy,
  failed = false,
}: {
  progress: RecommendProgress;
  elapsedMs: number;
  busy: boolean;
  failed?: boolean;
}) {
  const currentStep = progress.step;
  const total = progress.total ?? 0;
  const checked = progress.checked ?? 0;
  const verified = progress.verified ?? 0;
  const pct =
    total > 0 ? Math.min(100, Math.round((checked / total) * 100)) : 0;
  const sec = (Math.max(elapsedMs, progress.elapsedMs) / 1000).toFixed(1);

  const isFailed = failed && !busy;
  const step1State: "done" | "active" | "error" | "pending" =
    currentStep > 1 ? "done" : isFailed ? "error" : "active";
  const step2State: "done" | "active" | "error" | "pending" =
    currentStep > 2
      ? "done"
      : currentStep === 2
        ? isFailed
          ? "error"
          : "active"
        : "pending";
  const step3State: "done" | "active" | "error" | "pending" = isFailed
    ? currentStep >= 3
      ? "error"
      : "pending"
    : currentStep >= 4 || !busy
      ? "done"
      : currentStep === 3
        ? "active"
        : "pending";

  const step1Detail =
    step1State === "error"
      ? "网络或代理检测中断，请检查连接后重试"
      : progress.proxy === undefined
        ? "正在读取本机网络与系统代理配置…"
        : progress.proxy
          ? "已自动继承系统代理，准备连接数据源"
          : "直连网络就绪";

  const step2Detail =
    step2State === "error"
      ? "研究方向分析中断，请检查模型或网络设置"
      : step2State === "pending"
        ? "等待网络就绪后分析研究方向"
        : step2State === "active"
          ? progress.mode && progress.mode !== "catalog"
            ? `正在通过 ${progress.mode} 分析研究方向，生成 15–25 个候选刊会…`
            : "正在匹配内置核心刊会目录与公开索引…"
          : progress.generated
            ? `已生成 ${progress.generated} 个候选，合并去重后共 ${total || progress.generated} 个`
            : `已从内置核心目录匹配 ${total} 个候选刊会`;

  const step3Detail =
    step3State === "error"
      ? "公开索引并发核验未完成，请重试"
      : step3State === "pending"
        ? "等待候选列表生成后并发核验 OpenAlex / Crossref"
        : total > 0
          ? `并发核验刊会：已核验 ${verified} / ${total}（已检查 ${checked} / ${total}）`
          : "正在并发核验刊会元数据…";

  return (
    <div
      className={styles.progressCard}
      role="status"
      aria-live="polite"
      data-recommend-progress="true"
      data-step={currentStep}
      data-failed={isFailed ? "true" : "false"}
    >
      <div className={styles.progressTop}>
        <span className={styles.progressHeading}>
          {busy ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : isFailed ? (
            <CircleAlert style={{ color: "var(--amber)" }} aria-hidden="true" />
          ) : (
            <CheckCircle2 style={{ color: "var(--emerald)" }} aria-hidden="true" />
          )}
          <span>
            {busy
              ? "正在智能推荐并并发核验追踪刊会…"
              : isFailed
                ? "核验中断"
                : "刊会推荐与并发核验已完成"}
          </span>
        </span>
        <span className={styles.stopwatch} data-recommend-stopwatch="true">
          耗时 {sec}s
        </span>
      </div>

      <ol className={styles.stepsList} aria-label="刊会推荐实时步骤">
        <li className={styles.stepItem} data-state={step1State} data-progress-step="1">
          <span className={styles.stepIcon} aria-hidden="true">
            {step1State === "done" ? (
              <Check size={14} />
            ) : step1State === "error" ? (
              <CircleAlert size={14} />
            ) : (
              <LoaderCircle size={14} className="animate-spin" />
            )}
          </span>
          <div className={styles.stepContent}>
            <span className={styles.stepTitle}>第 1 步：读取网络与代理</span>
            <span className={styles.stepDetail}>{step1Detail}</span>
          </div>
        </li>

        <li className={styles.stepItem} data-state={step2State} data-progress-step="2">
          <span className={styles.stepIcon} aria-hidden="true">
            {step2State === "done" ? (
              <Check size={14} />
            ) : step2State === "error" ? (
              <CircleAlert size={14} />
            ) : step2State === "active" ? (
              <LoaderCircle size={14} className="animate-spin" />
            ) : (
              <span className={styles.stepPendingDot} />
            )}
          </span>
          <div className={styles.stepContent}>
            <span className={styles.stepTitle}>第 2 步：大模型分析研究方向</span>
            <span className={styles.stepDetail}>{step2Detail}</span>
          </div>
        </li>

        <li className={styles.stepItem} data-state={step3State} data-progress-step="3">
          <span className={styles.stepIcon} aria-hidden="true">
            {step3State === "done" ? (
              <Check size={14} />
            ) : step3State === "error" ? (
              <CircleAlert size={14} />
            ) : step3State === "active" ? (
              <LoaderCircle size={14} className="animate-spin" />
            ) : (
              <span className={styles.stepPendingDot} />
            )}
          </span>
          <div className={styles.stepContent}>
            <span className={styles.stepTitle}>
              第 3 步：并发核验刊会
              {total > 0 ? `（已核验 ${verified}/${total}）` : ""}
            </span>
            <span className={styles.stepDetail}>{step3Detail}</span>
            {step3State !== "pending" && total > 0 && (
              <div className={styles.verifyBarWrap}>
                <div className={styles.verifyBarTrack}>
                  <div
                    className={styles.verifyBarFill}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                {busy && progress.latestTitle && (
                  <span className={styles.latestItemLine}>
                    最新核验：{progress.latestTitle}
                    {progress.latestEvidence ? ` · ${progress.latestEvidence}` : ""}
                  </span>
                )}
              </div>
            )}
          </div>
        </li>
      </ol>
    </div>
  );
}

export function VenueCandidateList({
  rows,
  onPatch,
  onBulkSelect,
  variant = "inline",
  verificationMs,
}: {
  rows: RecommendRow[];
  onPatch: (index: number, patch: Partial<RecommendRow>) => void;
  onBulkSelect: (mode: "verified" | "all" | "none") => void;
  variant?: "inline" | "modal";
  verificationMs?: number;
}) {
  const [filter, setFilter] = useState<VenueRowFilter>("all");

  const stats = useMemo(() => {
    let verified = 0;
    let selected = 0;
    for (const r of rows) {
      if (r.verified) verified++;
      if (r.enabled) selected++;
    }
    return {
      total: rows.length,
      verified,
      unverified: rows.length - verified,
      selected,
    };
  }, [rows]);

  const indexedRows = useMemo(
    () =>
      rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => {
          if (filter === "verified") return row.verified;
          if (filter === "unverified") return !row.verified;
          return true;
        }),
    [rows, filter],
  );

  return (
    <div className={styles.resultsShell} data-venue-candidates="true">
      <div className={styles.summaryBar} data-venue-summary="true">
        <div>
          <span className={styles.summaryText}>
            找到 {stats.total} 个相关刊会 · 已选中 {stats.selected} 个
          </span>
          {verificationMs !== undefined && verificationMs > 0 && (
            <span className={styles.summarySub}>
              并发核验 {(verificationMs / 1000).toFixed(1)}s
            </span>
          )}
        </div>
        <span className={styles.privacyNote}>
          仅追踪公开论文标题与摘要目录，绝不自动付费下载 PDF
        </span>
      </div>

      <div className={styles.controlsRow}>
        <div
          className={styles.filterGroup}
          role="group"
          aria-label="筛选推荐刊会"
        >
          <button
            type="button"
            className={styles.filterPill}
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
          >
            全部 ({stats.total})
          </button>
          <button
            type="button"
            className={styles.filterPill}
            aria-pressed={filter === "verified"}
            onClick={() => setFilter("verified")}
          >
            已核验 ({stats.verified})
          </button>
          <button
            type="button"
            className={styles.filterPill}
            aria-pressed={filter === "unverified"}
            onClick={() => setFilter("unverified")}
          >
            待核对 ({stats.unverified})
          </button>
        </div>

        <div className={styles.bulkGroup}>
          <button
            type="button"
            className={styles.bulkLink}
            onClick={() => onBulkSelect("verified")}
          >
            全选已核验
          </button>
          <button
            type="button"
            className={styles.bulkLink}
            onClick={() => onBulkSelect("all")}
          >
            全选全部
          </button>
          <button
            type="button"
            className={styles.bulkLink}
            onClick={() => onBulkSelect("none")}
          >
            清空
          </button>
        </div>
      </div>

      <div
        className={`${styles.venueList} ${
          variant === "modal" ? styles.venueListModal : styles.venueListInline
        }`}
        data-venue-scroll-list="true"
      >
        {indexedRows.map(({ row: r, index }) => {
          const isManual = r.manual !== undefined && r.manual.length > 0;
          return (
            <div
              key={`${r.title}-${index}`}
              className={styles.venueRow}
              data-enabled={r.enabled ? "true" : "false"}
              data-verified={r.verified ? "true" : "false"}
              data-venue-candidate-row="true"
            >
              <button
                type="button"
                role="switch"
                className="switch"
                aria-label={`追踪刊会：${r.title}`}
                aria-checked={r.enabled}
                onClick={() => onPatch(index, { enabled: !r.enabled })}
              />

              <div className={styles.venueInfo}>
                <div className={styles.venueTitleLine}>
                  <span className={styles.venueTitle}>{r.title}</span>
                  {r.abbr && r.abbr !== r.title && (
                    <span className={styles.kindTag}>{r.abbr}</span>
                  )}
                  <span className={styles.kindTag}>
                    {r.kind === "conference" ? "会议" : "期刊"}
                  </span>
                </div>
                <div className={styles.venueMetaLine}>
                  {isManual ? (
                    <span className={styles.manualPill}>手动填写 ISSN</span>
                  ) : r.verified ? (
                    <span className={styles.verifiedPill} title={r.evidence}>
                      <Check size={11} aria-hidden="true" />
                      已核验 · {r.evidence}
                    </span>
                  ) : (
                    <span className={styles.unverifiedHint}>
                      暂未自动查到 ISSN，仍可手动开启追踪
                    </span>
                  )}
                  {(r.manual ?? r.issn) && (
                    <span className={styles.issnTag}>
                      ISSN {r.manual ?? r.issn}
                    </span>
                  )}
                </div>
              </div>

              <div className={styles.rowRight}>
                <input
                  aria-label={`${r.title} ISSN`}
                  className={styles.issnInput}
                  placeholder="补填 ISSN"
                  maxLength={9}
                  value={r.manual ?? r.issn ?? ""}
                  onChange={(e) => {
                    const value = e.target.value.trim().toUpperCase();
                    onPatch(index, {
                      manual: value ? value : undefined,
                    });
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function RecommendStatusNotice({
  status,
}: {
  status: { tone: "info" | "ok" | "error"; text: string };
}) {
  return (
    <div
      role="status"
      className={styles.statusNotice}
      data-tone={status.tone}
    >
      {status.tone === "ok" ? (
        <CheckCircle2 size={15} aria-hidden="true" />
      ) : (
        <CircleAlert size={15} aria-hidden="true" />
      )}
      <span>{status.text}</span>
    </div>
  );
}
