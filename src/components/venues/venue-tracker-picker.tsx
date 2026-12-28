"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CheckCircle2, CircleAlert, LoaderCircle } from "lucide-react";
import { z } from "zod";
import { type Venue, venue } from "@/shared";
import { validIssn } from "@/shared/issn";
import { LazyScope } from "@/i18n/client/lazy-scope";
import type { VenueDiscovery, VenueEvidence } from "@/shared/venue-recommendation";
import { useT } from "@/i18n/client/use-t";
import { libraryFetch, request } from "../api";
import { extractRecommendQuery } from "../onboarding/topic-direction";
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
  evidence: VenueEvidence;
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
  latestEvidence?: VenueEvidence;
  discovery?: VenueDiscovery;
  rows?: RecommendRow[];
};

export type VenueRowFilter = "all" | "verified" | "unverified";

function evidenceLabel(evidence: VenueEvidence, t: ReturnType<typeof useT<"venues">>) {
  if (evidence === "OpenAlex" || evidence === "Crossref") return evidence;
  return t(evidence === "catalog" ? "catalogEvidence" : "pendingEvidence");
}

function sameVenue(row: RecommendRow, existing: Venue) {
  return row.kind === existing.kind &&
    row.title.trim().toLowerCase() === existing.fullName.trim().toLowerCase();
}

export function useVenueRecommend() {
  const t = useT("venues");
  const [rows, setRows] = useState<RecommendRow[]>([]);
  const [isFallback, setIsFallback] = useState(false);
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

  useEffect(() => () => controllerRef.current?.abort(), []);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setBusy(false);
    setRows([]);
    setIsFallback(false);
    setProgress(null);
    setLiveElapsedMs(0);
    setStatus(null);
  }, []);

  const start = useCallback(
    async (rawTopic: string, catalogOnly = false) => {
      const trimmed = rawTopic.trim();
      if (trimmed.length < 2) {
        setStatus({
          tone: "error",
          text: t("topicMinCharsNotice"),
        });
        return false;
      }
      const queryTopic = extractRecommendQuery(trimmed);
      controllerRef.current?.abort();
      const stop = new AbortController();
      controllerRef.current = stop;
      setBusy(true);
      setLiveElapsedMs(0);
      setRows([]);
      setIsFallback(false);
      setStatus(null);
      setProgress({ step: 1, elapsedMs: 0, mode: catalogOnly ? "catalog" : undefined });
      try {
        const res = await libraryFetch("/api/desktop/recommend", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ topic: queryTopic, catalogOnly }),
          signal: stop.signal,
        });
        if (!res.ok || !res.body) throw Error("request_failed");
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        let done = false;
        while (!done) {
          const part = await reader.read();
          stop.signal.throwIfAborted();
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
              item?: { title?: string; evidence?: VenueEvidence };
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
              const genericFallback = ev.discovery === "general";
              setIsFallback(genericFallback);
              setRows(
                ev.rows.map((r) => ({
                  ...r,
                  enabled: r.verified && (ev.discovery === "topic" || (!ev.discovery && Boolean(ev.generated))),
                })),
              );
              if (genericFallback || !ev.generated) {
                setStatus({
                  tone: "info",
                  text: t(genericFallback ? "genericFallbackNotice" : "catalogFallbackNotice"),
                });
              }
            }
          }
        }
        if (!done) throw Error("stream_incomplete");
        return true;
      } catch {
        if (controllerRef.current !== stop) return false;
        setStatus({
          tone: stop.signal.aborted ? "info" : "error",
          text: t(stop.signal.aborted ? "recommendCancelledNotice" : "recommendIncompleteNotice"),
        });
        return false;
      } finally {
        if (controllerRef.current === stop) setBusy(false);
      }
    },
    [t],
  );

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

  // Abbreviations are unique in storage but not in the literature. Check
  // the entire selection before creating an interest or enabling any venue.
  function checkVenueNames(venues: Venue[]) {
    const collision = rows.find((row) => row.enabled &&
      !venues.some((v) => sameVenue(row, v)) &&
      venues.some((v) => v.abbr === row.abbr));
    if (!collision) return true;
    setStatus({ tone: "error", text: t("venueNameConflict", { abbr: collision.abbr }) });
    return false;
  }

  return {
    rows,
    checkVenueNames,
    setRows,
    isFallback,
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
    const existing = existingVenues.find((v) => sameVenue(r, v));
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

type RecommendProgressCardProps = {
  progress: RecommendProgress;
  elapsedMs: number;
  busy: boolean;
  failed?: boolean;
};

export function RecommendProgressCard(props: RecommendProgressCardProps) {
  return (
    <LazyScope ns="venues">
      <RecommendProgressCardBody {...props} />
    </LazyScope>
  );
}

function RecommendProgressCardBody({
  progress,
  elapsedMs,
  busy,
  failed = false,
}: RecommendProgressCardProps) {
  const t = useT("venues");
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
      ? t("step1Error")
      : progress.proxy === undefined
        ? t("step1Reading")
        : progress.proxy
          ? t("step1Proxy")
          : t("step1Direct");

  const step2Detail =
    step2State === "error"
      ? t("step2Error")
      : step2State === "pending"
        ? t("step2Pending")
        : step2State === "active"
          ? progress.mode && progress.mode !== "catalog"
            ? t("step2Analyzing", { mode: progress.mode })
            : t("step2MatchingCatalog")
          : progress.generated
            ? t("step2Generated", {
                generated: progress.generated,
                total: total || progress.generated,
              })
            : t("step2MatchedCatalog", { count: total });

  const step3Detail =
    step3State === "error"
      ? t("step3Error")
      : step3State === "pending"
        ? t("step3Pending")
        : total > 0
          ? t("step3Progress", { verified, total, checked })
          : t("step3VerifyingMeta");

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
            <CircleAlert
              style={{ color: "var(--amber)" }}
              aria-hidden="true"
            />
          ) : (
            <CheckCircle2
              style={{ color: "var(--emerald)" }}
              aria-hidden="true"
            />
          )}
          <span>
            {busy
              ? t("progressHeadingBusy")
              : isFailed
                ? t("progressHeadingFailed")
                : t("progressHeadingDone")}
          </span>
        </span>
        <span className={styles.stopwatch} data-recommend-stopwatch="true">
          {t("elapsedLabel", { sec })}
        </span>
      </div>

      <ol className={styles.stepsList} aria-label={t("stepsListAria")}>
        <li
          className={styles.stepItem}
          data-state={step1State}
          data-progress-step="1"
        >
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
            <span className={styles.stepTitle}>{t("step1Title")}</span>
            <span className={styles.stepDetail}>{step1Detail}</span>
          </div>
        </li>

        <li
          className={styles.stepItem}
          data-state={step2State}
          data-progress-step="2"
        >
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
            <span className={styles.stepTitle}>
              {progress.mode === "catalog"
                ? t("step2TitleCatalog")
                : t("step2Title")}
            </span>
            <span className={styles.stepDetail}>{step2Detail}</span>
          </div>
        </li>

        <li
          className={styles.stepItem}
          data-state={step3State}
          data-progress-step="3"
        >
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
              {t("step3Title")}
              {total > 0 ? t("step3TitleCount", { verified, total }) : ""}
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
                    {t("latestVerifiedPrefix", { title: progress.latestTitle })}
                    {progress.latestEvidence
                      ? ` · ${evidenceLabel(progress.latestEvidence, t)}`
                      : ""}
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

type VenueCandidateListProps = {
  rows: RecommendRow[];
  general: boolean;
  onPatch: (index: number, patch: Partial<RecommendRow>) => void;
  onBulkSelect: (mode: "verified" | "all" | "none") => void;
  variant?: "inline" | "modal";
  verificationMs?: number;
};

export function VenueCandidateList(props: VenueCandidateListProps) {
  return (
    <LazyScope ns="venues">
      <VenueCandidateListBody {...props} />
    </LazyScope>
  );
}

function VenueCandidateListBody({
  rows,
  general,
  onPatch,
  onBulkSelect,
  variant = "inline",
  verificationMs,
}: VenueCandidateListProps) {
  const t = useT("venues");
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
            {t(general ? "generalSummary" : "candidatesSummary", {
              total: stats.total,
              selected: stats.selected,
            })}
          </span>
          {verificationMs !== undefined && verificationMs > 0 && (
            <span className={styles.summarySub}>
              {t("concurrentVerifySec", {
                sec: (verificationMs / 1000).toFixed(1),
              })}
            </span>
          )}
        </div>
        <span className={styles.privacyNote}>{t("privacyNote")}</span>
      </div>

      <div className={styles.controlsRow}>
        <div
          className={styles.filterGroup}
          role="group"
          aria-label={t("filterCandidatesAria")}
        >
          <button
            type="button"
            className={styles.filterPill}
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
          >
            {t("filterAll", { count: stats.total })}
          </button>
          <button
            type="button"
            className={styles.filterPill}
            aria-pressed={filter === "verified"}
            onClick={() => setFilter("verified")}
          >
            {t("filterVerified", { count: stats.verified })}
          </button>
          <button
            type="button"
            className={styles.filterPill}
            aria-pressed={filter === "unverified"}
            onClick={() => setFilter("unverified")}
          >
            {t("filterUnverified", { count: stats.unverified })}
          </button>
        </div>

        <div className={styles.bulkGroup}>
          <button
            type="button"
            className={styles.bulkLink}
            onClick={() => onBulkSelect("verified")}
          >
            {t("selectAllVerified")}
          </button>
          <button
            type="button"
            className={styles.bulkLink}
            onClick={() => onBulkSelect("all")}
          >
            {t("selectAll")}
          </button>
          <button
            type="button"
            className={styles.bulkLink}
            onClick={() => onBulkSelect("none")}
          >
            {t("clearAll")}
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
                aria-label={t("trackCandidateAria", { title: r.title })}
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
                    {r.kind === "conference"
                      ? t("kindConference")
                      : t("kindJournal")}
                  </span>
                </div>
                <div className={styles.venueMetaLine}>
                  {isManual ? (
                    <span className={styles.manualPill}>
                      {t("manualIssnPill")}
                    </span>
                  ) : r.verified ? (
                    <span
                      className={styles.verifiedPill}
                      title={evidenceLabel(r.evidence, t)}
                    >
                      <Check size={11} aria-hidden="true" />
                      {t("verifiedEvidencePill", {
                        evidence: evidenceLabel(r.evidence, t),
                      })}
                    </span>
                  ) : (
                    <span className={styles.unverifiedHint}>
                      {t("unverifiedHint")}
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
                  placeholder={t("issnPlaceholder")}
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
    <div role="status" className={styles.statusNotice} data-tone={status.tone}>
      {status.tone === "ok" ? (
        <CheckCircle2 size={15} aria-hidden="true" />
      ) : (
        <CircleAlert size={15} aria-hidden="true" />
      )}
      <span>{status.text}</span>
    </div>
  );
}
