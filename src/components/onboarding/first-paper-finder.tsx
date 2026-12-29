"use client";
import { StableLabel, useDelayedLoading } from "../ui/timing";
import { SmartTruncate } from "../ui/tooltip";
import { InlineError } from "../ui/feedback";

import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSWRConfig } from "swr";
import { z } from "zod";
import {
  ArrowUpRight,
  BookOpen,
  CircleAlert,
  ExternalLink,
  FileText,
  FileUp,
  LoaderCircle,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useFormat } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { PAPER_COUNT_URL, paper } from "@/shared";
import {
  ApiFault,
  libraryFetch,
  probeLibrarySession,
  readResponseJson,
  formatHttpErrorMessage,
  request,
} from "../api";
import {
  isPreprintCandidate,
  isPreprintOnlyFallback,
  paperSearchAddResponse,
  paperSearchResponse,
  paperSearchCandidate,
  type PaperSearchCandidate,
} from "../library/paper-search-contract";
import { PublicationHint } from "../library/paper-review";
import {
  fetchPaperPdf,
  pdfDownloadError,
  pdfUploadError,
} from "../library/pdf-transfer";
import { useToast } from "../ui/feedback";
import {
  collectCandidateSourceLinks,
  extractRecommendQuery,
  firstPaperRecordStates,
  resolveFirstPaperRecordState,
  sortFirstPaperCandidates,
  type FirstPaperRecordState,
} from "./topic-direction";
import styles from "./first-paper-finder.module.css";

const localImportResult = z.strictObject({
  paper,
  created: z.boolean(),
  parsedPagesCount: z.int().nonnegative(),
});

type SavedCandidateRecord = {
  id: string;
  state: FirstPaperRecordState;
  canRetryPdf: boolean;
  errorNote?: string;
};

const finderSnapshot = z.object({
  token: z.uuid(),
  query: z.string(),
  candidates: z.array(paperSearchCandidate).min(1).max(6),
  unavailable: paperSearchResponse.shape.unavailableSources,
  records: z.record(z.string(), z.object({
    id: z.uuid(), state: z.enum(firstPaperRecordStates), canRetryPdf: z.boolean(),
  })),
  scrollTop: z.number().nonnegative(),
});
type CachedFinderState = z.infer<typeof finderSnapshot>;

// Only the history entry that opened a record can resume the search. Never
// put the query, article details or a library identifier in the URL.
function returnKey() {
  const scope = document.documentElement.dataset.librarySession;
  if (scope && location.pathname === "/directions")
    return "openfolio:first-paper-finder:" + scope;
}

function rememberSearch(state: Omit<CachedFinderState, "token" | "records"> & {
  records: Partial<Record<string, SavedCandidateRecord>>;
}) {
  const key = returnKey();
  if (!key) return;
  try {
    const snapshot = finderSnapshot.parse({ ...state, token: crypto.randomUUID() });
    sessionStorage.setItem(key, JSON.stringify(snapshot));
    history.replaceState({ ...history.state, finderReturn: snapshot.token }, "");
  } catch {
    // Storage can be unavailable. Opening the selected record must still work.
  }
}

export function DirectionsFinder({ empty }: { empty: boolean }) {
  const [started, setStarted] = useState(false);
  const [resume, setResume] = useState<CachedFinderState>();
  useEffect(() => {
    const key = returnKey();
    const token = history.state?.finderReturn;
    if (!key || !token) return;
    const controller = new AbortController();
    async function restore(key: string) {
      const { ok, session } = await probeLibrarySession({ signal: controller.signal });
      if (!ok || controller.signal.aborted || session !== document.documentElement.dataset.librarySession ||
          key !== returnKey() || token !== history.state?.finderReturn) return;
      const snapshot = finderSnapshot.parse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
      if (snapshot.token === token) setResume(snapshot);
    }
    void restore(key).catch(() => {});
    return () => controller.abort();
  }, []);
  if (!empty && !started && !resume) return null;
  return <FirstPaperFinder key={resume?.token} compact resume={resume} onSearch={() => {
    setStarted(true);
    const key = returnKey();
    if (key) {
      try { sessionStorage.removeItem(key); } catch { /* Private storage may be disabled. */ }
    }
  }} />;
}

// A queued import may still have status "none" on the initial POST.
// Only follow this attachment and never retry the save automatically.
async function checkAttachment(
  saved: ReturnType<typeof paperSearchAddResponse.parse>,
  signal: AbortSignal,
) {
  let current = saved.paper;
  if (!saved.pdfQueuedOrReady) return current;
  const deadline = Date.now() + 30_000;
  while (
    current.pdfStatus !== "ready" &&
    current.pdfStatus !== "failed" &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 900));
    signal.throwIfAborted();
    try {
      current = await request(
        "/api/papers/" + encodeURIComponent(saved.paper.id),
        paper,
        "GET",
        undefined,
        { signal, timeoutMs: 5000 },
      );
    } catch {
      // Keep a way to retry or open the saved record if the status check fails.
      break;
    }
  }
  return current;
}

export type FirstPaperFinderProps = {
  initialQuery?: string;
  resume?: CachedFinderState;
  autoSearch?: boolean;
  compact?: boolean;
  active?: boolean;
  onSearch?: () => void;
  onBeforeNavigate?: () => void;
};

export function FirstPaperFinder(props: FirstPaperFinderProps) {
  return (
    <LazyScope ns="onboarding">
      <FirstPaperFinderBody {...props} />
    </LazyScope>
  );
}

function FirstPaperFinderBody({
  initialQuery = "",
  resume: cachedInit,
  autoSearch = false,
  compact = false,
  active = true,
  onBeforeNavigate,
  onSearch,
}: FirstPaperFinderProps) {
  const t = useT("onboarding");
  const fmt = useFormat();
  const router = useRouter();
  const toast = useToast();
  const { mutate } = useSWRConfig();

  const [queryDraft, setQueryDraft] = useState<string | null>(() =>
    cachedInit ? cachedInit.query : null,
  );
  const query = queryDraft ?? extractRecommendQuery(initialQuery);
  const [operationError, setOperationError] = useState<{ message: string; retry: () => void }>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<PaperSearchCandidate[] | null>(
    () => cachedInit?.candidates ?? null,
  );
  const [unavailable, setUnavailable] = useState<CachedFinderState["unavailable"]>(
    () => cachedInit?.unavailable ?? [],
  );
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const [openingKind, setOpeningKind] = useState<
    "check" | "retry" | "upload" | null
  >(null);
  const [importingLocal, setImportingLocal] = useState(false);
  const [records, setRecords] = useState<
    Partial<Record<string, SavedCandidateRecord>>
  >(() => cachedInit?.records ?? {});

  const activeRef = useRef(active);
  const intentSeqRef = useRef(0);
  const openingRef = useRef<AbortController | null>(null);
  const savedDuringOpenRef = useRef<{
    uniqueKey: string;
    id: string;
    canRetryPdf: boolean;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const autoRanRef = useRef(false);
  const resultsListRef = useRef<HTMLUListElement | null>(null);
  const scrollTopRef = useRef(cachedInit?.scrollTop ?? 0);
  const localPdfInputRef = useRef<HTMLInputElement | null>(null);
  const rowUploadInputRefs = useRef<Record<string, HTMLInputElement | null>>(
    {},
  );

  // Sync active visibility & abort any pending auto-navigation when user switches away
  useEffect(() => {
    activeRef.current = active;
    if (!active) {
      intentSeqRef.current += 1;
      openingRef.current?.abort();
    }
  }, [active]);

  useEffect(() => {
    return () => {
      activeRef.current = false;
      intentSeqRef.current += 1;
      abortRef.current?.abort();
      openingRef.current?.abort();
    };
  }, []);

  // Restore scroll position when returning via browser Back on standalone /directions
  useEffect(() => {
    if (!cachedInit?.scrollTop) return;
    const frame = requestAnimationFrame(() => {
      if (resultsListRef.current) {
        resultsListRef.current.scrollTop = cachedInit.scrollTop;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [cachedInit]);

  function cancelActiveOperation() {
    intentSeqRef.current += 1;
    const saved = savedDuringOpenRef.current;
    openingRef.current?.abort();
    openingRef.current = null;
    savedDuringOpenRef.current = null;
    setOpeningKey(null);
    setOpeningKind(null);
    if (saved) {
      setRecords((previous) => ({
        ...previous,
        [saved.uniqueKey]: {
          id: saved.id,
          state: "finderCancelledCheck",
          canRetryPdf: saved.canRetryPdf,
        },
      }));
    }
  }

  async function runSearch(raw: string) {
    if (openingRef.current || importingLocal) return;
    const cleaned = extractRecommendQuery(raw);
    if (cleaned.length < 2) {
      setError(t("finderMinChars"));
      return;
    }
    intentSeqRef.current += 1;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    onSearch?.();
    setCandidates(null);
    setRecords({});
    scrollTopRef.current = 0;
    setOperationError(undefined);
    setSearching(true);
    setError(null);
    try {
      const params = new URLSearchParams({ q: cleaned, limit: "6" });
      const response = await libraryFetch(`/api/papers/search?${params}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const parsedJson = await readResponseJson(response);
      if (!response.ok) {
        throw new Error(
          formatHttpErrorMessage(
            response.status,
            parsedJson.ok ? parsedJson.value : undefined,
            response.headers,
          ),
        );
      }
      if (!parsedJson.ok) throw new Error(t("finderError"));
      const parsed = paperSearchResponse.parse(parsedJson.value);
      if (controller.signal.aborted || seq !== seqRef.current) return;
      if (!parsed.results.length && parsed.unavailableSources.length) {
        setError(
          t("finderUnavailable", {
            sources: fmt.list(parsed.unavailableSources),
          }),
        );
        return;
      }
      setCandidates(sortFirstPaperCandidates(parsed.results));
      setUnavailable(parsed.unavailableSources);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return;
      }
      if (seq !== seqRef.current) return;
      const offline =
        typeof navigator !== "undefined" && navigator.onLine === false;
      setError(offline ? t("finderOffline") : t("finderError"));
    } finally {
      if (seq === seqRef.current) {
        abortRef.current = null;
        setSearching(false);
      }
    }
  }

  useEffect(() => {
    if (!autoSearch || autoRanRef.current) return;
    const cleaned = extractRecommendQuery(initialQuery);
    if (cleaned.length < 2) return;
    const frame = requestAnimationFrame(() => {
      autoRanRef.current = true;
      void runSearch(cleaned);
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSearch, initialQuery]);

  async function saveAndOpen(item: PaperSearchCandidate) {
    if (openingRef.current || importingLocal) return;
    const controller = new AbortController();
    openingRef.current = controller;
    const { signal } = controller;
    const intent = ++intentSeqRef.current;
    const canRetryPdf = Boolean(
      (item.openAccessPdfUrl && /^https:\/\//i.test(item.openAccessPdfUrl)) ||
        (item.openAccessPdfAlternatives &&
          item.openAccessPdfAlternatives.length > 0),
    );
    savedDuringOpenRef.current = null;
    setOpeningKey(item.uniqueKey);
    setOperationError(undefined);
    setOpeningKind("check");
    try {
      const response = await libraryFetch("/api/papers/search", {
        method: "POST",
        signal,
        timeoutMs: 30_000,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: item.title,
          authors: item.authors,
          abstract: item.abstract,
          doi: item.doi,
          arxivId: item.arxivId,
          venueName: item.venueName,
          venueIssns: item.venueIssns,
          year: item.year,
          url: item.url,
          openAccessPdfUrl: item.openAccessPdfUrl,
          openAccessPdfVersion: item.openAccessPdfVersion,
          openAccessPdfAlternatives: item.openAccessPdfAlternatives,
          citationCount: item.citationCount,
          evidence: item.evidence,
          importance: 2,
          downloadOaPdf: true,
        }),
      });
      const parsedJson = await readResponseJson(response);
      if (!response.ok || !parsedJson.ok) {
        throw new Error(
          formatHttpErrorMessage(
            response.status,
            parsedJson.ok ? parsedJson.value : undefined,
            response.headers,
          ),
        );
      }
      const saved = paperSearchAddResponse.parse(parsedJson.value);
      void mutate(PAPER_COUNT_URL);
      if (signal.aborted || !activeRef.current || intent !== intentSeqRef.current) return;
      const id = saved.paper.id;
      savedDuringOpenRef.current = { uniqueKey: item.uniqueKey, id, canRetryPdf };

      const current = await checkAttachment(saved, signal);
      const nextState = resolveFirstPaperRecordState(
        current,
        saved.pdfQueuedOrReady,
      );

      if (signal.aborted || !activeRef.current || intent !== intentSeqRef.current) return;
      if (nextState === "finderReady") {
        setRecords((previous) => ({
          ...previous,
          [item.uniqueKey]: { id, state: "finderReady", canRetryPdf },
        }));
        onBeforeNavigate?.();
        toast(t("finderOpenedToast"));
        router.push(`/reader/${encodeURIComponent(id)}`);
        return;
      }

      setRecords((previous) => ({
        ...previous,
        [item.uniqueKey]: { id, state: nextState, canRetryPdf },
      }));
    } catch (err) {
      if (
        !signal.aborted &&
        activeRef.current &&
        intent === intentSeqRef.current
      ) {
        setOperationError({
          message: err instanceof Error ? err.message : t("finderOpenFailed"),
          retry: () => void saveAndOpen(item),
        });
      }
    } finally {
      if (openingRef.current === controller && signal.aborted) cancelActiveOperation();
      if (openingRef.current === controller) {
        openingRef.current = null;
        savedDuringOpenRef.current = null;
        setOpeningKey(null);
        setOpeningKind(null);
      }
    }
  }

  async function transferSavedPdf(
    item: PaperSearchCandidate,
    record: SavedCandidateRecord,
    file?: File,
  ) {
    if (!activeRef.current || openingRef.current || importingLocal) return;
    const controller = new AbortController();
    openingRef.current = controller;
    const intent = ++intentSeqRef.current;
    const current = () => !controller.signal.aborted && activeRef.current && intent === intentSeqRef.current;
    savedDuringOpenRef.current = {
      uniqueKey: item.uniqueKey, id: record.id, canRetryPdf: record.canRetryPdf,
    };
    setOpeningKey(item.uniqueKey);
    setOpeningKind(file ? "upload" : "retry");
    try {
      // Stopping the wait revokes navigation, not the write already in progress.
      const result = await fetchPaperPdf(record.id, file);
      if (!current()) return;
      const state = resolveFirstPaperRecordState(result.paper, false);
      setRecords(previous => ({
        ...previous, [item.uniqueKey]: { ...record, state, errorNote: undefined },
      }));
      if (state === "finderReady") {
        onBeforeNavigate?.();
        toast(t("finderOpenedToast"));
        router.push(`/reader/${encodeURIComponent(record.id)}`);
      }
    } catch (err) {
      if (!current()) return;
      let state = record.state;
      // A second window may have attached the first copy while the picker
      // was open. Read the winner without authorizing a replacement.
      if (err instanceof ApiFault && err.fault.status === 409) {
        const winner = await request(
          "/api/papers/" + encodeURIComponent(record.id), paper,
          "GET", undefined, { signal: controller.signal, timeoutMs: 5000 },
        ).catch(() => null);
        if (!current()) return;
        if (winner?.id === record.id && winner.pdfStatus === "ready" && winner.pdfPath)
          state = "finderReady";
      }
      setRecords(previous => ({
        ...previous,
        [item.uniqueKey]: {
          ...record, state, errorNote: file ? pdfUploadError(err) : pdfDownloadError(err),
        },
      }));
    } finally {
      if (openingRef.current === controller) {
        openingRef.current = null;
        savedDuringOpenRef.current = null;
        setOpeningKey(null);
        setOpeningKind(null);
      }
    }
  }

  async function handleDirectLocalPdf(file: File) {
    if (!activeRef.current || importingLocal || openingRef.current) return;
    const intent = ++intentSeqRef.current;
    setOperationError(undefined);
    setImportingLocal(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const titleFromFile = file.name.replace(/\.pdf$/i, "").trim();
      if (titleFromFile) form.set("title", titleFromFile);
      const response = await libraryFetch("/api/papers/import", {
        method: "POST",
        body: form,
      });
      const parsedJson = await readResponseJson(response);
      if (!response.ok || !parsedJson.ok) {
        throw new Error(
          formatHttpErrorMessage(
            response.status,
            parsedJson.ok ? parsedJson.value : undefined,
            response.headers,
          ),
        );
      }
      const imported = localImportResult.parse(parsedJson.value);
      void mutate(PAPER_COUNT_URL);
      if (!activeRef.current || intent !== intentSeqRef.current) return;
      onBeforeNavigate?.();
      toast(t("finderOpenedToast"));
      router.push(`/reader/${encodeURIComponent(imported.paper.id)}`);
    } catch (err) {
      if (!activeRef.current || intent !== intentSeqRef.current) return;
      setOperationError({
        message: err instanceof Error ? err.message : t("finderLocalPdfFailed"),
        retry: () => localPdfInputRef.current?.click(),
      });
    } finally {
      setImportingLocal(false);
    }
  }

  function cancelSearch(event?: MouseEvent<HTMLButtonElement>) {
    event?.preventDefault();
    event?.stopPropagation();
    seqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setSearching(false);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runSearch(query);
  }

  const showSearch = useDelayedLoading(searching);
  const showImport = useDelayedLoading(importingLocal);
  const busyAny = openingKey !== null || importingLocal;
  const preprintFallbackOnly =
    candidates !== null && isPreprintOnlyFallback(unavailable, candidates);

  return (
    <section
      className={`${styles.card} ${compact ? styles.compactCard : ""}`}
      aria-label={t("finderAria")}
      data-first-paper-finder="true"
    >
      <LazyScope ns="library" fallback={null}>
        <span hidden />
      </LazyScope>
      <div className={styles.header}>
        <div className={styles.titleWrap}>
          <strong className={styles.title}>
            <BookOpen aria-hidden="true" />
            {t("finderTitle")}
          </strong>
          <span className={styles.subtitle}>{t("finderSubtitle")}</span>
        </div>
        <div className={styles.headerActions}>
          <input
            ref={localPdfInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className={styles.hiddenFileInput}
            data-first-paper-local-input="true"
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = "";
              if (picked) void handleDirectLocalPdf(picked);
            }}
          />
          <button
            type="button"
            className={`secondary ${styles.localUploadBtn}`}
            disabled={busyAny}
            data-first-paper-local-upload="true"
            onClick={() => localPdfInputRef.current?.click()}
          >
            {showImport ? (
              <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
            ) : (
              <FileUp size={13} aria-hidden="true" />
            )}
            <StableLabel alternate={showImport ? t("finderLocalPdfBtn") : t("finderLocalPdfUploading")}>
              {showImport ? t("finderLocalPdfUploading") : t("finderLocalPdfBtn")}
            </StableLabel>
          </button>
        </div>
      </div>

      <form className={styles.searchForm} onSubmit={handleSubmit}>
        <input
          className={styles.searchInput}
          aria-label={t("finderInputAria")}
          data-first-paper-input="true"
          placeholder={t("finderPlaceholder")}
          maxLength={300}
          disabled={busyAny}
          value={query}
          onChange={(e) => setQueryDraft(e.target.value)}
        />
        {searching ? (
          <button
            key="cancel"
            type="button"
            className="secondary"
            data-first-paper-cancel-search="true"
            onClick={cancelSearch}
          >
            <X size={14} aria-hidden="true" />
            <StableLabel alternate={t("finderSearchBtn")}>{t("finderCancel")}</StableLabel>
          </button>
        ) : (
          <button
            key="search"
            type="submit"
            className="primary"
            data-first-paper-search-btn="true"
            disabled={query.trim().length < 2 || busyAny}
          >
            <Search size={14} aria-hidden="true" />
            <StableLabel alternate={t("finderCancel")}>{t("finderSearchBtn")}</StableLabel>
          </button>
        )}
      </form>

      <div className={styles.feedback}>
      {operationError && <InlineError {...operationError} disabled={busyAny} />}
      {showSearch && !error && !operationError && (
        <div className={styles.statusRow} role="status" aria-live="polite">
          <span className={styles.statusMain}>
            <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
            <span>{t("finderSearching")}</span>
          </span>
        </div>
      )}

      {error && !operationError && (
        <div
          className={styles.statusRow}
          role="alert"
          data-tone="error"
          data-first-paper-error="true"
        >
          <span className={styles.statusMain}>
            <CircleAlert size={14} aria-hidden="true" />
            <span>{error}</span>
          </span>
          <div className={styles.emptyActions}>
            <button
              type="button"
              className="secondary"
              disabled={busyAny}
              onClick={() => void runSearch(query)}
            >
              {t("finderRetry")}
            </button>
            <Link
              className="secondary"
              href="/library"
              onClick={() => {
                void onBeforeNavigate?.();
              }}
            >
              {t("finderLocalPdfLink")}
            </Link>
          </div>
        </div>
      )}

      </div>

      {!searching && unavailable.length > 0 && candidates && (
        <div
          className={styles.statusRow}
          role="status"
          data-first-paper-partial-sources="true"
          data-preprint-fallback={preprintFallbackOnly ? "true" : "false"}
        >
          <span className={styles.statusMain}>
            <CircleAlert size={13} aria-hidden="true" />
            <span>
              {t(
                preprintFallbackOnly
                  ? "finderPreprintFallbackSources"
                  : "finderPartialSources",
                { sources: fmt.list(unavailable) },
              )}
            </span>
          </span>
        </div>
      )}

      {!searching && candidates && candidates.length === 0 && (
        <div
          className={styles.emptyHint}
          role="status"
          data-first-paper-empty="true"
        >
          <span>{t("finderNoResults")}</span>
          <div className={styles.emptyActions}>
            <Link
              className="secondary"
              href="/library"
              onClick={() => {
                void onBeforeNavigate?.();
              }}
            >
              {t("finderLocalPdfLink")}
            </Link>
          </div>
        </div>
      )}

      {candidates && candidates.length > 0 && (
        <ul
          ref={resultsListRef}
          className={styles.resultsList}
          aria-label={t("finderResultsAria")}
          data-first-paper-results="true"
          onScroll={(e) => {
            scrollTopRef.current = e.currentTarget.scrollTop;
          }}
        >
          {candidates.map((item) => {
            const hasOaPdf = Boolean(
              item.openAccessPdfUrl &&
                /^https:\/\//i.test(item.openAccessPdfUrl),
            );
            const isPreprint = isPreprintCandidate(item);
            const authorLine =
              fmt.list(item.authors.slice(0, 3)) +
              (item.authors.length > 3 ? " et al." : "");
            const arxivLabel = item.arxivId ? `arXiv ${item.arxivId}` : null;
            const venueLabel =
              item.venueName &&
              !(arxivLabel && /^arxiv\b/i.test(item.venueName.trim()))
                ? item.venueName
                : null;
            const metaParts = [
              venueLabel,
              arxivLabel,
              item.year ? String(item.year) : null,
              authorLine || null,
            ].filter(Boolean);
            const record = records[item.uniqueKey];
            const isOpening = openingKey === item.uniqueKey;
            const sources = record ? collectCandidateSourceLinks(item) : [];

            return (
              <li
                key={item.uniqueKey}
                className={styles.resultItem}
                data-first-paper-item="true"
                data-has-oa-pdf={hasOaPdf ? "true" : "false"}
                data-is-preprint={isPreprint ? "true" : "false"}
                data-record-state={record?.state ?? ""}
              >
                <div className={styles.resultBody}>
                  <SmartTruncate className={styles.resultTitle} text={item.title} />
                  <div className={styles.resultMeta}>
                    {record && (
                      <span
                        role="status"
                        className={styles.recordStatus}
                        data-state={
                          record.state === "finderReady" ? "ready" : "warn"
                        }
                        data-first-paper-record-status="true"
                      >
                        {record.errorNote ?? t(record.state)}
                      </span>
                    )}
                    {isPreprint && (
                      <span
                        className={styles.preprintBadge}
                        data-first-paper-preprint="true"
                      >
                        {t("finderPreprintBadge")}
                      </span>
                    )}
                    {item.evidence && item.evidence.length > 0 && (
                      <PublicationHint
                        paper={{
                          doi: item.doi ?? null,
                          arxivId: item.arxivId ?? null,
                          uniqueKey: item.uniqueKey,
                          metadata: { publicationEvidence: item.evidence },
                        }}
                      />
                    )}
                    {hasOaPdf && !record && (
                      <span className={styles.oaBadge}>
                        <FileText size={11} aria-hidden="true" />
                        {t("finderOaPdfBadge")}
                      </span>
                    )}
                    {metaParts.length > 0 && (
                      <span>{metaParts.join(" · ")}</span>
                    )}
                  </div>
                  {record &&
                    record.state !== "finderReady" &&
                    sources.length > 0 && (
                      <div
                        className={styles.sourceLinks}
                        data-first-paper-sources="true"
                      >
                        <span className={styles.sourcesLabel}>
                          {t("finderSourcesLabel")}
                        </span>
                        {sources.map((src) => (
                          <a
                            key={src.url}
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.sourceLink}
                            data-first-paper-source-link="true"
                          >
                            {src.label}
                            <ExternalLink size={10} aria-hidden="true" />
                          </a>
                        ))}
                      </div>
                    )}
                </div>

                <div className={styles.resultAction}>
                  {isOpening ? (
                    <>
                      <button
                        type="button"
                        className="secondary"
                        disabled
                        data-first-paper-checking="true"
                      >
                        <LoaderCircle
                          size={13}
                          className="animate-spin"
                          aria-hidden="true"
                        />
                        {openingKind === "retry"
                          ? t("finderRetryingPdf")
                          : openingKind === "upload"
                            ? t("finderUploadingPdf")
                            : t("finderOpening")}
                      </button>
                      <button
                        type="button"
                        className={`secondary ${styles.actionBtn}`}
                        data-first-paper-cancel-check="true"
                        onClick={cancelActiveOperation}
                      >
                        <X size={12} aria-hidden="true" />
                        {t("finderCancelCheck")}
                      </button>
                    </>
                  ) : record ? (
                    record.state === "finderReady" ? (
                      <button
                        type="button"
                        className={`primary ${styles.actionBtn}`}
                        disabled={busyAny}
                        data-first-paper-open-ready="true"
                        onClick={() => {
                          void onBeforeNavigate?.();
                          router.push(
                            `/reader/${encodeURIComponent(record.id)}`,
                          );
                        }}
                      >
                        <ArrowUpRight size={13} aria-hidden="true" />
                        {t("finderOpenReader")}
                      </button>
                    ) : (
                      <>
                        {record.canRetryPdf && (
                          <button
                            type="button"
                            className={`secondary ${styles.actionBtn}`}
                            disabled={busyAny}
                            data-first-paper-retry-pdf="true"
                            onClick={() => void transferSavedPdf(item, record)}
                          >
                            <RefreshCw size={12} aria-hidden="true" />
                            {t("finderRetryPdf")}
                          </button>
                        )}
                        <input
                          ref={(node) => {
                            rowUploadInputRefs.current[item.uniqueKey] = node;
                          }}
                          type="file"
                          accept="application/pdf,.pdf"
                          className={styles.hiddenFileInput}
                          data-first-paper-upload-input="true"
                          onChange={(e) => {
                            const picked = e.target.files?.[0];
                            e.target.value = "";
                            if (picked) {
                              void transferSavedPdf(item, record, picked);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className={`secondary ${styles.actionBtn}`}
                          disabled={busyAny}
                          data-first-paper-upload-btn="true"
                          onClick={() =>
                            rowUploadInputRefs.current[item.uniqueKey]?.click()
                          }
                        >
                          <FileUp size={12} aria-hidden="true" />
                          {t("finderUploadPdf")}
                        </button>
                        <button
                          type="button"
                          className={`secondary ${styles.actionBtn}`}
                          disabled={busyAny}
                          data-first-paper-record="true"
                          onClick={() => {
                            if (!initialQuery) rememberSearch({
                              query, candidates, unavailable, records, scrollTop: scrollTopRef.current,
                            });
                            void onBeforeNavigate?.();
                            router.push(
                              `/reader/${encodeURIComponent(record.id)}`,
                            );
                          }}
                        >
                          {t("finderRecord")}
                        </button>
                      </>
                    )
                  ) : (
                    <button
                      type="button"
                      className={hasOaPdf ? "primary" : "secondary"}
                      disabled={busyAny}
                      data-first-paper-read-btn="true"
                      onClick={() => void saveAndOpen(item)}
                    >
                      <ArrowUpRight size={13} aria-hidden="true" />
                      {hasOaPdf ? t("finderReadNow") : t("finderSaveRecord")}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
