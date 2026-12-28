"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSWRConfig } from "swr";
import {
  ArrowUpRight,
  BookOpen,
  CircleAlert,
  FileText,
  LoaderCircle,
  Search,
  X,
} from "lucide-react";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useFormat } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { PAPER_COUNT_URL, paper } from "@/shared";
import { libraryFetch, readResponseJson, formatHttpErrorMessage, request } from "../api";
import {
  paperSearchAddResponse,
  paperSearchResponse,
  type PaperSearchCandidate,
} from "../library/paper-search-contract";
import { useToast } from "../ui/feedback";
import {
  extractRecommendQuery,
  sortFirstPaperCandidates,
} from "./topic-direction";
import styles from "./first-paper-finder.module.css";

// A queued import may still have status "none" on the initial POST.
// Only follow this attachment and never retry the save automatically.
async function checkAttachment(
  saved: ReturnType<typeof paperSearchAddResponse.parse>,
  signal: AbortSignal,
) {
  let current = saved.paper;
  if (!saved.pdfQueuedOrReady) return current;
  const deadline = Date.now() + 30_000;
  while (current.pdfStatus !== "ready" && current.pdfStatus !== "failed" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 900));
    signal.throwIfAborted();
    try {
      current = await request(
        "/api/papers/" + encodeURIComponent(saved.paper.id), paper,
        "GET", undefined, { signal, timeoutMs: 5000 },
      );
    } catch {
      // Keep a way to open the saved record if the status check fails.
      break;
    }
  }
  return current;
}

export type FirstPaperFinderProps = {
  initialQuery?: string;
  autoSearch?: boolean;
  compact?: boolean;
  onSearch?: () => void;
  onBeforeNavigate?: () => Promise<void> | void;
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
  autoSearch = false,
  compact = false,
  onBeforeNavigate,
  onSearch,
}: FirstPaperFinderProps) {
  const t = useT("onboarding");
  const fmt = useFormat();
  const router = useRouter();
  const toast = useToast();
  const { mutate } = useSWRConfig();

  const [queryDraft, setQueryDraft] = useState<string | null>(null);
  const query = queryDraft ?? extractRecommendQuery(initialQuery);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<PaperSearchCandidate[] | null>(
    null,
  );
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [openingKey, setOpeningKey] = useState<string | null>(null);

  const [records, setRecords] = useState<Partial<Record<string, {
    id: string;
    state: "finderMissing" | "finderAbstract" | "finderWaiting";
  }>>>({});
  const openingRef = useRef<AbortController | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const autoRanRef = useRef(false);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      openingRef.current?.abort();
    };
  }, []);

  async function runSearch(raw: string) {
    if (openingRef.current) return;
    const cleaned = extractRecommendQuery(raw);
    if (cleaned.length < 2) {
      setError(t("finderMinChars"));
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    onSearch?.();
    setCandidates(null);
    setRecords({});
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
        setError(t("finderUnavailable", { sources: fmt.list(parsed.unavailableSources) }));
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
    if (openingRef.current) return;
    const controller = new AbortController();
    openingRef.current = controller;
    const { signal } = controller;
    setOpeningKey(item.uniqueKey);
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
      const id = saved.paper.id;
      const current = await checkAttachment(saved, signal);
      if (signal.aborted) return;
      if (current.pdfStatus === "ready" && current.pdfPath) {
        await onBeforeNavigate?.();
        toast(t("finderOpenedToast"));
        router.push(`/reader/${encodeURIComponent(id)}`);
        return;
      }
      const waiting = saved.pdfQueuedOrReady && current.pdfStatus !== "failed";
      setRecords((previous) => ({
        ...previous,
        [item.uniqueKey]: {
          id,
          state: waiting ? "finderWaiting" : current.abstract ? "finderAbstract" : "finderMissing",
        },
      }));
    } catch (err) {
      if (!signal.aborted)
        toast(err instanceof Error ? err.message : t("finderOpenFailed"), true);
    } finally {
      openingRef.current = null;
      setOpeningKey(null);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runSearch(query);
  }

  return (
    <section
      className={`${styles.card} ${compact ? styles.compactCard : ""}`}
      aria-label={t("finderAria")}
      data-first-paper-finder="true"
    >
      <div className={styles.header}>
        <div className={styles.titleWrap}>
          <strong className={styles.title}>
            <BookOpen aria-hidden="true" />
            {t("finderTitle")}
          </strong>
          <span className={styles.subtitle}>{t("finderSubtitle")}</span>
        </div>
      </div>

      <form className={styles.searchForm} onSubmit={handleSubmit}>
        <input
          className={styles.searchInput}
          aria-label={t("finderInputAria")}
          data-first-paper-input="true"
          placeholder={t("finderPlaceholder")}
          maxLength={300}
          disabled={openingKey !== null}
          value={query}
          onChange={(e) => setQueryDraft(e.target.value)}
        />
        {searching ? (
          <button
            type="button"
            className="secondary"
            onClick={() => abortRef.current?.abort()}
          >
            <X size={14} aria-hidden="true" />
            {t("finderCancel")}
          </button>
        ) : (
          <button
            type="submit"
            className="primary"
            data-first-paper-search-btn="true"
            disabled={query.trim().length < 2 || openingKey !== null}
          >
            <Search size={14} aria-hidden="true" />
            {t("finderSearchBtn")}
          </button>
        )}
      </form>

      {searching && (
        <div className={styles.statusRow} role="status" aria-live="polite">
          <span className={styles.statusMain}>
            <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
            <span>{t("finderSearching")}</span>
          </span>
        </div>
      )}

      {error && (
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

      {!searching && unavailable.length > 0 && candidates && (
        <div className={styles.statusRow} role="status">
          <span className={styles.statusMain}>
            <CircleAlert size={13} aria-hidden="true" />
            <span>
              {t("finderPartialSources", { sources: fmt.list(unavailable) })}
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
          className={styles.resultsList}
          aria-label={t("finderResultsAria")}
          data-first-paper-results="true"
        >
          {candidates.map((item) => {
            const hasOaPdf = Boolean(
              item.openAccessPdfUrl && /^https:\/\//i.test(item.openAccessPdfUrl),
            );
            const authorLine =
              fmt.list(item.authors.slice(0, 3)) +
              (item.authors.length > 3 ? " et al." : "");
            const metaParts = [
              item.venueName,
              item.year ? String(item.year) : null,
              authorLine || null,
            ].filter(Boolean);
            const record = records[item.uniqueKey];
            const isOpening = openingKey === item.uniqueKey;

            return (
              <li
                key={item.uniqueKey}
                className={styles.resultItem}
                data-first-paper-item="true"
                data-has-oa-pdf={hasOaPdf ? "true" : "false"}
              >
                <div className={styles.resultBody}>
                  <span className={styles.resultTitle}>{item.title}</span>
                  <div className={styles.resultMeta}>
                    {record && <span role="status">{t(record.state)}</span>}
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
                </div>
                <div className={styles.resultAction}>
                  {record ? (
                    <button
                      type="button"
                      className="secondary"
                      disabled={openingKey !== null}
                      data-first-paper-record="true"
                      onClick={() => {
                        void onBeforeNavigate?.();
                        router.push(`/reader/${encodeURIComponent(record.id)}`);
                      }}
                    >
                      {t("finderRecord")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={hasOaPdf ? "primary" : "secondary"}
                      disabled={openingKey !== null}
                      data-first-paper-read-btn="true"
                      onClick={() => void saveAndOpen(item)}
                    >
                      {isOpening ? (
                        <LoaderCircle
                          size={13}
                          className="animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <ArrowUpRight size={13} aria-hidden="true" />
                      )}
                      {isOpening ? t("finderOpening") : hasOaPdf ? t("finderReadNow") : t("finderSaveRecord")}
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
