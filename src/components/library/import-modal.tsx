"use client";
import { BusyIcon, StableLabel, useDelayedLoading } from "../ui/timing";
import { MiddleEllipsis } from "../ui/tooltip";

import { errors, formatHttpErrorMessage, libraryFetch } from "../api";
import { PublicationHint } from "./paper-review";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  ChevronRight,
  FileUp,
  LoaderCircle,
  Plus,
  Search,
} from "lucide-react";
import { z } from "zod";
import { useFormat } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import {
  apiError,
  paper,
  PAPER_IMPORTANCE_OPTIONS,
  paperImportance,
  type Paper,
  type PaperCollection,
  type PaperImportance,
} from "@/shared";
import { Dialog, EmptyState, InlineError, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import {
  isPreprintCandidate,
  paperSearchAddResponse,
  paperSearchResponse,
  type PaperSearchCandidate,
} from "./paper-search-contract";
import styles from "./library.module.css";
import modal from "./import-modal.module.css";

const importResult = z.strictObject({
  paper,
  created: z.boolean(),
  parsedPagesCount: z.int().nonnegative(),
});
const IMPORT_TABS = [
  ["search", "importTabSearch"],
  ["pdf", "importTabPdf"],
  ["manual", "importTabManual"],
] as const;

async function readResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
  fallbackError: string,
): Promise<T> {
  const data: unknown = await response.json();
  if (!response.ok) {
    throw new Error(
      apiError.safeParse(data).data?.error.message ?? fallbackError,
    );
  }
  return schema.parse(data);
}

export function ImportModal({
  initialMode,
  close,
  onImported,
  collections,
}: {
  initialMode: "pdf" | "search";
  close: () => void;
  onImported: (imported: Paper, openReader?: boolean) => Promise<void>;
  collections: PaperCollection[];
}) {
  const t = useT("library");
  const tCore = useT("core");
  const fmt = useFormat();
  const importanceLabel = (value: PaperImportance) =>
    tCore((["reference", "important", "mustRead"] as const)[value - 1]);
  const toast = useToast();
  const [mode, setMode] = useState<(typeof IMPORT_TABS)[number][0]>(initialMode);
  const [importance, setImportance] = useState<PaperImportance>(2);
  const [collectionId, setCollectionId] = useState("");
  const [searchResult, setSearchResult] =
    useState<z.infer<typeof paperSearchResponse>>();
  const [searching, setSearching] = useState(false);
  const showSearch = useDelayedLoading(searching);
  const showSkeleton = useDelayedLoading(searching && !searchResult);
  const [searchError, setSearchError] = useState("");
  const [failedAdd, setFailedAdd] = useState<{ key: string; message: string }>();
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const showSubmit = useDelayedLoading(submitting);
  const [error, setError] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [editedTitle, setEditedTitle] = useState<string | null>(null);
  const pdfTitle = editedTitle ?? file?.name.replace(/\.pdf$/i, "") ?? "";
  const [dragging, setDragging] = useState(false);
  const searchForm = useRef<HTMLFormElement>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
    };
  }, []);

  const choices = {
    importance,
    collectionIds: collectionId ? [collectionId] : [],
  };

  function pickFile(picked: File | null) {
    setError("");
    setFile(picked);
    if (!editedTitle?.trim()) setEditedTitle(null);
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (typeof value === "string" && value.trim())
        query.set(key, value.trim());
    }
    if (!query.has("q")) return;
    // Cancel any previous in-flight search instead of dropping the new query or flashing blank
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const seq = ++searchSeqRef.current;

    setSearchError("");
    setSearching(true);
    if (query.has("venue")) setSearchResult(undefined);
    try {
      const response = await libraryFetch(`/api/papers/search?${query}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const parsed = await readResponse(
        response,
        paperSearchResponse,
        t("actionFailedRetry"),
      );
      if (controller.signal.aborted || seq !== searchSeqRef.current) return;
      setSearchResult(parsed);
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
      if (seq !== searchSeqRef.current) return;
      setSearchError(
        error instanceof Error ? error.message : t("errorSearchFailed"),
      );
    } finally {
      if (seq === searchSeqRef.current) {
        searchAbortRef.current = null;
        setSearching(false);
      }
    }
  }

  async function saveMetadata(fields: Record<string, unknown>) {
    return readResponse(
      await libraryFetch("/api/papers/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fields, ...choices }),
      }),
      paperSearchAddResponse,
      t("actionFailedRetry"),
    );
  }

  async function addCandidate({
    uniqueKey,
    title,
    authors,
    abstract,
    doi,
    arxivId,
    venueName,
    venueIssns,
    year,
    url,
    openAccessPdfUrl,
    openAccessPdfVersion,
    openAccessPdfAlternatives,
    citationCount,
    evidence,
  }: PaperSearchCandidate) {
    if (adding) return;
    setFailedAdd(undefined);
    setAdding(uniqueKey);
    try {
      const result = await saveMetadata({
        title,
        authors,
        abstract,
        doi,
        arxivId,
        venueName,
        venueIssns,
        year,
        url,
        openAccessPdfUrl,
        openAccessPdfVersion,
        openAccessPdfAlternatives,
        citationCount,
        evidence,
      });
      setAdded((current) => ({ ...current, [uniqueKey]: result.paper.id }));
      await onImported(result.paper);
    } catch (error) {
      setFailedAdd({
        key: uniqueKey,
        message: error instanceof Error ? error.message : t("errorAddLibraryFailed"),
      });
    } finally {
      setAdding(null);
    }
  }

  async function submitLocal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const form = new FormData(event.currentTarget);
    const openAfter =
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
      "open";
    setError("");
    setSubmitting(true);
    try {
      if (mode === "pdf") {
        if (!file) throw new Error(t("errorPickPdfFirst"));
        form.set("file", file);
        const response = await libraryFetch("/api/papers/import", { method: "POST", body: form });
        if (!response.ok) {
          if (response.status === 400) throw new Error(t("errorImportPdf"));
          if (response.status === 409) throw new Error(errors()("PDF_CONFLICT"));
          if (response.status === 413) throw new Error(errors()("PDF_TOO_LARGE"));
          throw new Error(formatHttpErrorMessage(response.status, null, response.headers));
        }
        const result = importResult.parse(await response.json());
        toast(
          result.created
            ? t("toastImportedPdfPages", { count: result.parsedPagesCount })
            : t("toastAlreadyExistsKept"),
        );
        await onImported(result.paper, openAfter);
      } else {
        const value = (key: string) => String(form.get(key) ?? "").trim();
        const result = await saveMetadata({
          title: value("title"),
          authors: value("authors")
            .split(/[,，;\n]/)
            .map((name) => name.trim())
            .filter(Boolean),
          abstract: value("abstract") || undefined,
          venueName: value("venueName") || undefined,
          year: value("year") ? Number(value("year")) : undefined,
          url: value("url") || undefined,
          downloadOaPdf: false,
        });
        toast(
          result.alreadyExists
            ? t("toastAlreadyExists")
            : t("toastAddedToLibrary"),
        );
        await onImported(result.paper, openAfter);
      }
      close();
    } catch (error) {
      setError(
        error instanceof Error ? error.message : t("errorImportFailed"),
      );
    } finally {
      setSubmitting(false);
    }
  }

  const options = (
    <div className={modal.options}>
      <label>
        {mode === "search" ? t("defaultImportanceLabel") : t("importanceLabel")}
        <Select
          size="lg"
          fullWidth
          value={importance}
          onChange={(event) =>
            setImportance(paperImportance.parse(Number(event.target.value)))
          }
        >
          {PAPER_IMPORTANCE_OPTIONS.map(({ value, stars }) => (
            <option key={value} value={value}>
              {stars} {importanceLabel(value)}
            </option>
          ))}
        </Select>
      </label>
      {collections.length > 0 && (
        <label>
          {t("assignCollectionLabel")}
          <Select
            size="lg"
            fullWidth
            searchable={collections.length > 6}
            value={collectionId}
            onChange={(event) => setCollectionId(event.target.value)}
          >
            <option value="">{t("noCollectionOption")}</option>
            {collections.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </label>
      )}
    </div>
  );

  return (
    <Dialog title={t("importDialogTitle")} close={close}>
      <div className={modal.addPaperModal}>
        <div className="tabs" role="group" aria-label={t("importModeAria")}>
          {IMPORT_TABS.map(([value, labelKey]) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              disabled={submitting}
              onClick={() => {
                setMode(value);
                setError("");
              }}
            >
              <StableLabel>{t(labelKey)}</StableLabel>
            </button>
          ))}
        </div>

        <section hidden={mode !== "search"} className={modal.searchPanel}>
          <form
            ref={searchForm}
            className={modal.searchForm}
            onSubmit={(event) => void search(event)}
          >
            <div className={modal.query}>
              <input
                name="q"
                aria-label={t("searchQueryPlaceholder")}
                placeholder={t("searchQueryPlaceholder")}
                maxLength={512}
                required
              />
              <button type="submit" className="primary">
                {showSearch ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Search />
                )}
                <StableLabel alternate={showSearch ? t("searchBtn") : t("searchingShort")}>
                  {showSearch ? t("searchingShort") : t("searchBtn")}
                </StableLabel>
              </button>
            </div>
            <div className={modal.filters}>
              <input
                name="venue"
                aria-label={t("filterVenuePlaceholder")}
                placeholder={t("filterVenuePlaceholder")}
                maxLength={256}
              />
              <input
                name="year"
                aria-label={t("filterYearPlaceholder")}
                placeholder={t("filterYearPlaceholder")}
                inputMode="numeric"
                pattern="[1-9][0-9]{3}"
                maxLength={4}
              />
              <input
                name="author"
                aria-label={t("filterAuthorPlaceholder")}
                placeholder={t("filterAuthorPlaceholder")}
                maxLength={256}
              />
            </div>
          </form>
          {mode === "search" && options}
          <div className={modal.results} aria-busy={searching}>
            {!showSkeleton && !searchResult && !searchError && (
              <EmptyState
                variant="preview"
                icon={<Search />}
                title={t("searchQueryPlaceholder")}
                description={t("searchHelp")}
              />
            )}
            {showSkeleton && (
              <div
                role="status"
                aria-label={t("searchingAria")}
                className={modal.skeletons}
              >
                {Array.from({ length: 3 }, (_, index) => (
                  <div key={index} aria-hidden>
                    <span />
                    <span />
                    <span />
                  </div>
                ))}
              </div>
            )}
            {showSearch && !showSkeleton && searchResult && (
              <div
                role="status"
                className={modal.updatingBar}
                data-search-updating="true"
              >
                <LoaderCircle size={13} className="animate-spin" />
                <span>{t("updatingResults")}</span>
              </div>
            )}
            {!showSkeleton && searchError && (
              <InlineError message={searchError} retry={() => searchForm.current?.requestSubmit()} disabled={searching} />
            )}
            {!showSkeleton && searchResult && (
              <>
                {searchResult.unavailableSources.length > 0 && (
                  <p className={modal.notice} role="status">
                    {t("sourcesUnavailable", {
                      sources: fmt.list(searchResult.unavailableSources),
                    })}
                  </p>
                )}
                {searchResult.results.length === 0 && (
                  <p className={modal.empty} role="status">
                    {t(searchResult.venueStatus === "ambiguous" ? "venueAmbiguous"
                      : searchResult.venueStatus === "unavailable" ? "venueUnavailable"
                      : searchResult.venueStatus === "partial" ? "venuePartial" : "noSearchResults")}
                  </p>
                )}
                <ul className={modal.resultList}>
                  {searchResult.results.map((result) => {
                    const paperId =
                      added[result.uniqueKey] ?? result.existingPaperId;
                    const authorLine =
                      fmt.list(result.authors.slice(0, 4)) +
                      (result.authors.length > 4 ? " et al." : "");
                    const publication = [
                      result.venueName,
                      result.year,
                      result.citationCount
                        ? t("citationsCount", { count: result.citationCount })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    const hasRadarOnly =
                      result.inRadar && !result.inLibrary && !paperId;
                    const safeOaUrl =
                      result.openAccessPdfUrl &&
                      /^https?:\/\//i.test(result.openAccessPdfUrl)
                        ? result.openAccessPdfUrl
                        : null;
                    const isPreprint = isPreprintCandidate(result);
                    const hasHintBadges =
                      isPreprint ||
                      Boolean(result.evidence && result.evidence.length > 0);
                    return (
                      <li key={result.uniqueKey} className={modal.result}>
                        <div>
                          <h3>{result.title}</h3>
                          {hasHintBadges && (
                            <div className={modal.metaBadges}>
                              {isPreprint && (
                                <span
                                  className={modal.preprintBadge}
                                  data-preprint-badge="true"
                                >
                                  {t("preprintBadge")}
                                </span>
                              )}
                              <PublicationHint paper={{
                                doi: result.doi ?? null, arxivId: result.arxivId ?? null,
                                uniqueKey: result.uniqueKey, metadata: { publicationEvidence: result.evidence ?? [] },
                              }} />
                            </div>
                          )}
                          {result.doi && <p><MiddleEllipsis text={result.doi} /></p>}
                          {result.arxivId && <p><MiddleEllipsis text={"arXiv " + result.arxivId} /></p>}
                          {authorLine && <p>{authorLine}</p>}
                          {(publication || safeOaUrl || hasRadarOnly) && (
                            <p className={modal.publication}>
                              {publication && <span>{publication}</span>}
                              {hasRadarOnly && (
                                <span
                                  className={modal.radarBadge}
                                  data-in-radar-badge="true"
                                >
                                  {t("inRadarBadge")}
                                </span>
                              )}
                              {safeOaUrl && (
                                <a
                                  href={safeOaUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className={modal.oaLink}
                                  title={t("freeOaTitle")}
                                >
                                  {t("freeOaLink")}
                                  <ArrowUpRight size={11} aria-hidden="true" />
                                </a>
                              )}
                            </p>
                          )}
                          {result.abstract && (
                            <details className={modal.abstract}>
                              <summary aria-label={t("toggleAbstractAria")}>
                                <span>{result.abstract}</span>
                              </summary>
                            </details>
                          )}
                        </div>
                        <div className={modal.action}>
                          {paperId ? (
                            added[result.uniqueKey] ? (
                              <span className={modal.saved}>
                                {t("addedToLibrary")} ·{" "}
                                <Link
                                  href={`/reader/${paperId}`}
                                  onClick={close}
                                >
                                  {t("openDeepRead")}{" "}
                                  <ArrowUpRight aria-label="↗" size={12} />
                                </Link>
                              </span>
                            ) : (
                              <>
                                <span className={modal.saved}>
                                  {t("alreadyInLibrary")}
                                </span>
                                <Link
                                  href={`/reader/${paperId}`}
                                  onClick={close}
                                >
                                  {t("openDeepRead")}{" "}
                                  <ArrowUpRight aria-label="↗" size={12} />
                                </Link>
                              </>
                            )
                          ) : (
                            <button
                              type="button"
                              className="secondary"
                              disabled={adding !== null}
                              onClick={() => void addCandidate(result)}
                            >
                              <BusyIcon pending={adding === result.uniqueKey}><Plus aria-hidden /></BusyIcon>
                              {t("addToLibrary")}
                            </button>
                          )}
                        </div>
                        {failedAdd?.key === result.uniqueKey && (
                          <InlineError message={failedAdd.message} retry={() => void addCandidate(result)} disabled={!!adding} />
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        </section>

        {mode !== "search" && (
          <form
            className={modal.localForm}
            onSubmit={(event) => void submitLocal(event)}
          >
            <div className="fields">
              {mode === "pdf" ? (
                <>
                  <label
                    className={
                      styles.dropzone +
                      (dragging ? " " + styles.dropzoneActive : "")
                    }
                    onDragOver={(event) => {
                      event.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDragging(false);
                      pickFile(event.dataTransfer.files[0] ?? null);
                    }}
                  >
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      aria-label={t("chooseLocalPdfAria")}
                      onChange={(event) =>
                        pickFile(event.target.files?.[0] ?? null)
                      }
                    />
                    <FileUp size={24} className="accent" />
                    <span className={styles.dropzoneTitle}>
                      {file ? t("dropzoneReplace") : t("dropzonePrompt")}
                    </span>
                    <span className={styles.dropzoneHint}>
                      {t("dropzoneHint")}
                    </span>
                    {file && (
                      <span className={styles.filePill}>
                        <MiddleEllipsis text={file.name} />
                        <span>{Math.max(1, Math.round(file.size / 1024))} KB</span>
                      </span>
                    )}
                  </label>
                  <details className="advanced-disclosure">
                    <summary>
                      <ChevronRight size={14} />
                      {t("optionalMetaSummary")}
                    </summary>
                    <div className="advanced-disclosure-body">
                      <label>
                        {t("paperTitleLabel")}
                        <input
                          name="title"
                          value={pdfTitle}
                          onChange={(event) => setEditedTitle(event.target.value)}
                        />
                      </label>
                      <label>
                        DOI
                        <input
                          name="doi"
                          maxLength={512}
                          placeholder={t("doiOptionalPlaceholder")}
                        />
                      </label>
                      <label>
                        {t("authorsLabel")}
                        <input
                          name="authors"
                          placeholder={t("authorsCommaPlaceholder")}
                        />
                      </label>
                      <label>
                        {t("abstractLabel")}
                        <textarea name="abstract" rows={2} />
                      </label>
                    </div>
                  </details>
                </>
              ) : (
                <>
                  <label>
                    {t("paperTitleLabel")}
                    <input name="title" maxLength={512} required />
                  </label>
                  <label>
                    {t("authorsLabel")}
                    <input
                      name="authors"
                      placeholder={t("authorsCommaPlaceholder")}
                    />
                  </label>
                  <div className={modal.manualPublication}>
                    <label>
                      {t("venueFieldLabel")}
                      <input name="venueName" maxLength={512} />
                    </label>
                    <label>
                      {t("yearLabel")}
                      <input
                        name="year"
                        inputMode="numeric"
                        pattern="[1-9][0-9]{3}"
                        maxLength={4}
                      />
                    </label>
                  </div>
                  <label>
                    {t("paperUrlLabel")}
                    <input name="url" type="url" maxLength={4096} />
                  </label>
                  <label>
                    {t("abstractLabel")}
                    <textarea name="abstract" rows={2} maxLength={80_000} />
                  </label>
                  {options}
                </>
              )}
              <div className="folio-feedback-line">
                {error && <p role="alert" className={modal.error}>{error} {tCore("savedSafe")}</p>}
              </div>
            </div>
            <footer>
              <button type="button" className="secondary" onClick={close}>
                {t("cancel")}
              </button>
              <button type="submit" className="secondary" disabled={submitting}>
                {t("saveOnly")}
              </button>
              <button
                type="submit"
                className="primary"
                value="open"
                disabled={submitting}
              >
                <LoaderCircle aria-hidden className={showSubmit ? "animate-spin" : "invisible"} />
                {t("saveAndOpen")}
              </button>
            </footer>
          </form>
        )}
      </div>
    </Dialog>
  );
}
