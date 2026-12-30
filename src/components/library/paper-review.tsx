"use client";
import { MiddleEllipsis } from "../ui/tooltip";

import { useState } from "react";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { paper as schema, type Paper } from "@/shared";
import {
  getReview,
  pendingCount,
  publicationYearOnly,
  reviewFields,
  type Field,
  type Origin,
  type ReviewAction,
} from "@/shared/paper-review";
import { identifiers } from "@/shared/identifiers";
import {
  doiLink,
  kindLabel,
  publicationStatus,
  type Evidence,
  type SourcePaper,
} from "@/shared/publication-status";
import { noteLibraryHeader } from "@/app/api/papers/[id]/notes/contract";
import { libraryFetch, probeLibrarySession } from "../api";
import { Dialog } from "../ui/feedback";
import { scopedRequest } from "./library-session";
import styles from "./paper-review.module.css";

const EN_KIND_LABELS: Record<Evidence["kind"], string> = {
  retraction: "Retraction",
  correction: "Correction",
  concern: "Expression of concern",
  reinstatement: "Reinstatement",
  update: "Other update",
  unflagged: "No retraction flag",
  preprint: "Preprint",
  published: "Published version",
};

const FIELD_KEYS: Record<
  Field,
  "reviewFieldTitle" | "reviewFieldAuthors" | "reviewFieldPublishedAt" | "reviewFieldAbstract"
> = {
  title: "reviewFieldTitle",
  authors: "reviewFieldAuthors",
  publishedAt: "reviewFieldPublishedAt",
  abstract: "reviewFieldAbstract",
};

function show(value: string | string[] | null, emptyLabel: string) {
  return (Array.isArray(value) ? value.join("\n") : value) || emptyLabel;
}

export function PublicationHint(props: {
  paper: SourcePaper;
  onOpen?: () => void;
  always?: boolean;
}) {
  return (
    <LazyScope ns="library" fallback={null}>
      <PublicationHintBody {...props} />
    </LazyScope>
  );
}

function PublicationHintBody({
  paper,
  onOpen,
  always,
}: {
  paper: SourcePaper;
  onOpen?: () => void;
  always?: boolean;
}) {
  const t = useT("library");
  const { locale, nowMs } = useLocale();
  const { text, evidence } = publicationStatus(paper, nowMs, locale);
  const count = pendingCount(paper);
  const hint =
    text ||
    (count
      ? t("reviewPendingCount", { count })
      : evidence.some((item) => item.role === "version")
        ? t("reviewLinkedVersion")
        : "");
  if (!hint && !always) return null;
  const className = text ? styles.warning : styles.hint;
  return onOpen ? (
    <button
      type="button"
      className={className}
      onClick={onOpen}
      title={t("reviewTitle")}
    >
      {hint || t("reviewVerifyBtn")}
    </button>
  ) : (
    <span className={className}>{hint}</span>
  );
}

function Assertion({ item }: { item: Evidence }) {
  const t = useT("library");
  const { locale } = useLocale();
  const notice = item.role === "notice";
  const version = item.role === "version";
  const kindText =
    locale === "en-US" ? EN_KIND_LABELS[item.kind] : kindLabel[item.kind];
  const sourceText =
    item.source === "Crossref · 出版方"
      ? t("reviewPublisherSource")
      : item.source;
  return (
    <li>
      <strong>
        {notice && t("reviewNoticePrefix")}
        {kindText}
        {!notice && !version && item.source !== "OpenAlex" && t("reviewNoticeSuffix")}
      </strong>
      <div>
        {sourceText}
        {item.record && " #" + item.record}
        {item.date && " · " + item.date}
      </div>
      {item.target && (
        <div>
          {notice && t("reviewPointsToOriginal")}
          <a
            href={doiLink(item.target)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {item.target}
          </a>
        </div>
      )}
      {item.noticeId && (
        <div>
          <a
            href={"https://openalex.org/" + item.noticeId}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("reviewOpenAlexNotice")}
          </a>
        </div>
      )}
      <small>
        {item.seen
          ? t("reviewSeenOn", { date: item.seen.slice(0, 10) })
          : t("reviewLocalUnknownDate")}
      </small>
    </li>
  );
}

export function PaperReview(props: {
  paper: Paper;
  scope?: string;
  readerScope?: string;
  onChange: (value: Paper) => void;
  close: () => void;
}) {
  return (
    <LazyScope ns="library">
      <PaperReviewBody {...props} />
    </LazyScope>
  );
}

function PaperReviewBody({
  paper,
  scope,
  readerScope,
  onChange,
  close,
}: {
  paper: Paper;
  scope?: string;
  readerScope?: string;
  onChange: (value: Paper) => void;
  close: () => void;
}) {
  const t = useT("library");
  const { locale, nowMs } = useLocale();
  const [editing, setEditing] = useState<Field>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const review = getReview(paper);
  const { evidence, text } = publicationStatus(paper, nowMs, locale);

  function localizeOrigin(origin?: Origin): string {
    if (!origin) return t("reviewSourceLibrary");
    switch (origin) {
      case "手动":
        return t("reviewSourceManual");
      case "导入":
        return t("reviewSourceImport");
      case "检索":
        return t("reviewSourceSearch");
      case "巡检":
        return t("reviewSourcePatrol");
      default:
        return origin;
    }
  }
  // Retraction Watch can report a single DOI in both directions. Keep both
  // assertions in storage but display each self-referential event only once.
  const visible = evidence.filter(
    (item) =>
      !(
        item.role === "notice" &&
        item.target === item.subject &&
        evidence.some(
          (other) =>
            other.role === "original" &&
            other.source === item.source &&
            other.kind === item.kind &&
            other.target === item.target &&
            other.record === item.record &&
            other.date === item.date,
        )
      ),
  );
  const { doi, arxivId } = identifiers(paper);
  const path = "/api/papers/" + encodeURIComponent(paper.id);
  async function submit(change: ReviewAction) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      let session = scope;
      if (readerScope) {
        const res = await libraryFetch(path + "/notes", {
          method: "HEAD",
          cache: "no-store",
          headers: { [noteLibraryHeader]: readerScope },
        });
        if (!res.ok || res.headers.get(noteLibraryHeader) !== readerScope)
          throw new Error(t("reviewLibrarySwitched"));
        const head = await probeLibrarySession();
        session = head.session ?? undefined;
      }
      if (!session) throw new Error(t("reviewRefreshRetry"));
      const updated = await scopedRequest(
        session,
        path + "/review",
        schema,
        "POST",
        {
          change,
          revision: review.revision ?? null,
          readerScope,
        },
      );
      setEditing(undefined);
      onChange(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("reviewSaveFailed"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("reviewTitle")} close={close}>
      <div className={styles.panel}>
        <section>
          <strong className={text ? styles.status : undefined}>
            {text || t("reviewUnknownStatus")}
          </strong>
          {doi && (
            <div>
              DOI{" "}
              <a href={doiLink(doi)} target="_blank" rel="noopener noreferrer">
                <MiddleEllipsis text={doi} />
              </a>
            </div>
          )}
          {arxivId && <div>arXiv <MiddleEllipsis text={arxivId} /></div>}
          {!!visible.length && (
            <ul>
              {visible.map((item, i) => (
                <Assertion item={item} key={i} />
              ))}
            </ul>
          )}
          {review.check && (
            <p role="status">
              Crossref · {review.check.at.slice(0, 10)} ·{" "}
              {
                {
                  received: t("reviewCheckReceived"),
                  empty: t("reviewCheckEmpty"),
                  failed: t("reviewCheckFailed"),
                }[review.check.result]
              }
            </p>
          )}
          {doi ? (
            <div className={styles.line}>
              <small>{t("reviewCrossrefHint")}</small>
              <button
                className="secondary"
                type="button"
                disabled={busy || !!editing}
                onClick={() => void submit({ action: "check", doi })}
              >
                {t("reviewCheckThisPaper")}
              </button>
            </div>
          ) : (
            <small>{t("reviewNoDoiHint")}</small>
          )}
        </section>
        {error && (
          <p role="alert" className={styles.status}>
            {error}
          </p>
        )}
        {reviewFields.map((field) => {
          const state = review.fields[field];
          const offer = state?.offer;
          const label = t(FIELD_KEYS[field]);
          const year = field === "publishedAt" ? publicationYearOnly(paper) : undefined;
          return (
            <section key={field} aria-label={label}>
              <div className={styles.line}>
                <strong>
                  {label} <small>{localizeOrigin(state?.source)}</small>
                </strong>
                <div>
                  {state?.undo && (
                    <button
                      disabled={busy || !!editing}
                      type="button"
                      onClick={() => void submit({ action: "undo", field })}
                    >
                      {t("reviewUndo")}
                    </button>
                  )}
                  {editing !== field && (
                    <button
                      disabled={busy || !!editing}
                      type="button"
                      onClick={() => setEditing(field)}
                    >
                      {t("reviewEdit")}
                    </button>
                  )}
                </div>
              </div>
              {editing === field ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const raw = String(
                      new FormData(event.currentTarget).get("value") ?? "",
                    ).trim();
                    void submit({
                      action: "edit",
                      field,
                      value:
                        field === "authors"
                          ? raw
                              .split(/\n/)
                              .map((s) => s.trim())
                              .filter(Boolean)
                          : raw,
                    });
                  }}
                >
                  <textarea
                    name="value"
                    aria-label={label}
                    required
                    rows={field === "abstract" ? 6 : 2}
                    placeholder={
                      field === "authors"
                        ? t("reviewAuthorsPerLinePlaceholder")
                        : field === "publishedAt"
                          ? (year ?? "YYYY") + "-MM-DD"
                          : label
                    }
                    defaultValue={
                      year ? "" : Array.isArray(paper[field])
                        ? paper[field].join("\n")
                        : (paper[field] ?? "")
                    }
                  />
                  <button disabled={busy} type="submit">
                    {t("save")}
                  </button>
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() => setEditing(undefined)}
                  >
                    {t("cancel")}
                  </button>
                </form>
              ) : (
                <p className={styles.value}>
                  {show(year ?? paper[field], t("reviewNoneValue"))}
                </p>
              )}
              {offer && (
                <div className={styles.offer}>
                  <small>
                    {localizeOrigin(offer.source)}
                    {offer.kept && t("reviewKeptLibraryValue")}
                  </small>
                  <p className={styles.value}>
                    {show(offer.value, t("reviewNoneValue"))}
                  </p>
                  {!offer.kept && (
                    <button
                      disabled={busy || !!editing}
                      type="button"
                      onClick={() => void submit({ action: "keep", field })}
                    >
                      {t("reviewKeep")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || !!editing}
                    onClick={() => void submit({ action: "accept", field })}
                  >
                    {t("reviewAccept")}
                  </button>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </Dialog>
  );
}
