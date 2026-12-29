import { BusyIcon, BusyLabel, useDelayedLoading } from "../ui/timing";
import { Tooltip } from "../ui/tooltip";
import { InlineError } from "../ui/feedback";
import { useRef, useState } from "react";
import type { Locale } from "@/i18n/core/locale";
import { useFormat, useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import {
  ArrowLeft,
  ArrowUpRight,
  Bookmark,
  BookOpen,
  Clock,
  Download,
  FileUp,
  ListPlus,
  MessageCircle,
  LoaderCircle,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import {
  DEFAULT_PAPER_IMPORTANCE,
  PAPER_IMPORTANCE,
  type PaperImportance,
  type RadarFeedItem,
  type Venue,
} from "@/shared";
import { hasHighRadarMatch } from "@/shared/radar-copy";
import { pdfAccess } from "@/shared/pdf-access";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import {
  dispatchOpenScholar,
  useScholarDrawer,
} from "../scholars/scholar-context";
import { PutAside } from "../desk/controls";
import { libraryFetch } from "../api";
import { useToast } from "../ui/feedback";
import { ImportancePicker, ImportanceStars } from "../ui/importance-picker";
import { cleanAcademicTitle, EditorialAbstract } from "./editorial-abstract";
import {
  extractStructuredAuthors,
  formatAuthorRoleLabel,
  parsePaperStory,
  type PaperStory,
  type StructuredAuthor,
} from "./story-parser";
import { effectiveScore } from "./feed-filter";
import type { TaggedRadarFeedItem } from "./use-radar-pages";
import styles from "./inbox.module.css";

export type Action =
  | "save"
  | "save_and_queue_pdf"
  | "dismiss"
  | "snooze"
  | "restore";

type Props = { item: TaggedRadarFeedItem; venue?: Venue; story?: PaperStory };

const KNOWN_CONFERENCE_ABBRS = new Set([
  "AAAI",
  "ICML",
  "NEURIPS",
  "NIPS",
  "ICLR",
  "ACL",
  "EMNLP",
  "NAACL",
  "EACL",
  "COLING",
  "CONLL",
  "COLT",
  "CVPR",
  "ICCV",
  "ECCV",
  "IJCAI",
  "KDD",
  "WWW",
  "THEWEBCONF",
  "SIGIR",
  "CIKM",
  "WSDM",
  "CHI",
  "CSCW",
  "UIST",
  "IUI",
  "UMAP",
  "ACM MM",
  "MM",
  "RECSYS",
  "ICDE",
  "AAMAS",
  "ICWSM",
  "ECML-PKDD",
  "ECML PKDD",
  "ICDM",
  "UAI",
  "AISTATS",
  "ECAI",
  "KR",
  "ICAPS",
  "CORL",
  "RSS",
  "ICRA",
  "IROS",
  "SIGMOD",
  "VLDB",
]);

const CONFERENCE_NAME_PATTERN =
  /\b(conference|symposium|proceedings|workshop|findings of (?:acl|emnlp|naacl|eacl))\b/i;

export function extractPaperYear(
  publishedAt?: string | number | null,
  publicationDate?: string | null,
): string | null {
  const candidates: Array<string | number | null | undefined> = [
    publicationDate,
    publishedAt,
  ];
  for (const raw of candidates) {
    if (typeof raw === "number" && Number.isInteger(raw)) {
      if (raw >= 1900 && raw <= 2099) return String(raw);
      continue;
    }
    if (typeof raw === "string") {
      const match = raw.trim().match(/\b((?:19|20)\d{2})\b/);
      if (match?.[1]) return match[1];
    }
  }
  return null;
}

export function isConferenceVenue(
  venueAbbr?: string | null,
  venueType?: Venue["kind"] | string | null,
): boolean {
  if (venueType === "conference") return true;
  if (
    venueType === "journal" ||
    venueType === "preprint" ||
    venueType === "feed"
  ) {
    return false;
  }
  const clean = venueAbbr?.trim();
  if (!clean) return false;
  const upper = clean.toUpperCase();
  if (KNOWN_CONFERENCE_ABBRS.has(upper)) return true;
  // Strip trailing year (e.g. "AAAI 2026" -> "AAAI") before checking known abbrs
  const withoutYear = upper.replace(/\s+(?:19|20)\d{2}$/, "").trim();
  if (KNOWN_CONFERENCE_ABBRS.has(withoutYear)) return true;
  return CONFERENCE_NAME_PATTERN.test(clean);
}

export type FormattedVenueBadge = {
  label: string;
  abbr: string | null;
  year: string | null;
  isConference: boolean;
  yearIncluded: boolean;
};

export function formatVenueWithYear(
  venueAbbr?: string | null,
  venueType?: Venue["kind"] | string | null,
  publishedAt?: string | number | null,
  publicationDate?: string | null,
): FormattedVenueBadge {
  const abbr = venueAbbr?.trim() || null;
  const year = extractPaperYear(publishedAt, publicationDate);
  const isConference = isConferenceVenue(abbr, venueType);

  if (!abbr) {
    return {
      label: year ?? "",
      abbr: null,
      year,
      isConference: false,
      yearIncluded: Boolean(year),
    };
  }

  if (/\b(?:19|20)\d{2}\b/.test(abbr)) {
    return {
      label: abbr,
      abbr,
      year,
      isConference,
      yearIncluded: true,
    };
  }

  if (year) {
    return {
      label: isConference ? `${abbr} ${year}` : `${abbr} · ${year}`,
      abbr,
      year,
      isConference,
      yearIncluded: true,
    };
  }

  return {
    label: abbr,
    abbr,
    year: null,
    isConference,
    yearIncluded: false,
  };
}

export function RadarRank({
  item,
  ordinal,
}: {
  item: RadarFeedItem;
  ordinal: number;
}) {
  const t = useT("triage");
  const fmt = useFormat();
  const score = effectiveScore(item);
  return (
    <span className={styles.rank} data-radar-rank>
      <span>#{ordinal}</span>
      <span className={styles.rankScore}>
        {score === null
          ? t("rankPending")
          : t("rankScore", {
              score: fmt.number(Math.round(score * 10) / 10),
            })}
      </span>
    </span>
  );
}

const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;

export function formatIngestedFreshness(
  fetchedAt?: string | null,
  nowMs = Date.now(),
  locale: Locale = "zh-CN",
): string | null {
  if (!fetchedAt) return null;
  const ts = Date.parse(fetchedAt);
  if (Number.isNaN(ts)) return null;
  const fetchedDay = new Date(ts + SHANGHAI_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
  const today = new Date(nowMs + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
  const yesterday = new Date(nowMs - DAY_MS + SHANGHAI_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
  if (locale === "en-US") {
    if (fetchedDay === today) return "Added today";
    if (fetchedDay === yesterday) return "Added yesterday";
    return `Added ${fetchedDay.slice(5)}`;
  }
  if (fetchedDay === today) return "今日入库";
  if (fetchedDay === yesterday) return "昨日入库";
  return `${fetchedDay.slice(5)} 入库`;
}

export function localizeArrivalTag(
  tag: string | null | undefined,
  locale: Locale = "zh-CN",
): string | null {
  const clean = tag?.trim();
  if (!clean) return null;
  if (locale !== "en-US") return clean;
  if (clean.startsWith("新放榜")) {
    return clean.replace(/^新放榜\s*·\s*/, "Accepted · ");
  }
  if (clean.startsWith("新期")) {
    return clean.replace(/^新期\s*·\s*/, "New issue · ");
  }
  return clean;
}

export function localizeVenueTier(
  tier: string | null | undefined,
  locale: Locale = "zh-CN",
): string | null {
  if (!tier) return null;
  if (locale !== "en-US") return tier;
  if (tier === "领域顶会" || tier === "顶会") return "Top Venue";
  if (tier === "领域顶刊" || tier === "顶刊") return "Top Journal";
  if (tier === "未评级") return "Unrated";
  return tier;
}

export { formatVenueTierLabel };

export function QueueEntry({
  item,
  venue,
  story: providedStory,
  ordinal,
}: Props & { ordinal?: number }) {
  const t = useT("triage");
  const { locale, nowMs } = useLocale();
  const venueBadge = formatVenueWithYear(
    venue?.abbr ?? item.venueAbbr ?? item.rawVenue,
    venue?.kind,
    item.publishedAt,
    item.publicationDate,
  );
  const tier = localizeVenueTier(
    formatVenueTierLabel(item.venueTier ?? venue?.rankValue, venueBadge.abbr),
    locale,
  );
  const ingestedLabel =
    ordinal === undefined && item.stream === "latest"
      ? formatIngestedFreshness(item.fetchedAt, nowMs, locale)
      : null;
  const arrivalTag = localizeArrivalTag(item.arrivalTag, locale);
  const sourceCaption =
    [
      venueBadge.label,
      tier,
      item.classic ? t("classicBadge") : null,
      ingestedLabel,
    ]
      .filter(Boolean)
      .join(" · ") || t("paperFallback");
  const story = providedStory ?? parsePaperStory(item, locale);
  const takeaway = story.oneLineZh ?? story.summary;

  return (
    <>
      <span className={styles.cardCaption}>
        <span className={styles.cardCaptionMain}>
          <span className={styles.cardSource}>{sourceCaption}</span>
          {arrivalTag && (
            <span
              className={styles.arrivalBadge}
              data-arrival-tag="true"
              title={arrivalTag}
            >
              {arrivalTag}
            </span>
          )}
        </span>
        {ordinal !== undefined ? (
          <RadarRank item={item} ordinal={ordinal} />
        ) : (
          hasHighRadarMatch(item) && (
            <span className={styles.highMatch}>{t("highMatch")}</span>
          )
        )}
      </span>
      <strong className={styles.cardTitle}>
        {cleanAcademicTitle(item.title)}
      </strong>
      {takeaway && <span className={styles.cardTakeaway}>{takeaway}</span>}
    </>
  );
}

export function Inspector({
  item,
  venue,
  directionNames,
  act,
  onChooseImportance,
  onEnrich,
  onDownloadAndRead,
  onUploadAndRead,
  onOpenReader,
  onBackToList,
  pending,
  busyPdf,
  enriching,
}: Props & {
  directionNames: string[];
  act: (action: Action) => void;
  onChooseImportance: (importance: PaperImportance) => void;
  onEnrich: (item: RadarFeedItem) => void;
  onDownloadAndRead: (item: RadarFeedItem) => void;
  onUploadAndRead: (item: RadarFeedItem, file: File) => void;
  onOpenReader: (item: RadarFeedItem) => void;
  onBackToList?: () => void;
  pending: boolean;
  busyPdf: boolean;
  enriching: boolean;
}) {
  const t = useT("triage");
  const { locale, nowMs } = useLocale();
  const [showAllAuthors, setShowAllAuthors] = useState(false);
  const [addedToReadingList, setAddedToReadingList] = useState(false);
  const showPdf = useDelayedLoading(busyPdf);
  const [listError, setListError] = useState<string>();
  const [addingReadingList, setAddingReadingList] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { findFollowedScholar } = useScholarDrawer();
  const toast = useToast();

  async function addToReadingList() {
    if (addingReadingList || addedToReadingList) return;
    setListError(undefined);
    setAddingReadingList(true);
    try {
      const res = await libraryFetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "reading",
          title: cleanAcademicTitle(item.title).slice(0, 300),
          radarItemId: item.id,
          ...(item.externalUrl ? { sourceUrl: item.externalUrl } : {}),
          ...(item.savedPaper?.id ? { paperId: item.savedPaper.id } : {}),
        }),
      });
      if (res.ok) {
        setAddedToReadingList(true);
        window.dispatchEvent(new Event("folio:tasks-updated"));
        toast(t("toastAddedReadingList"));
      } else {
        const raw = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        if (res.status === 409) {
          setAddedToReadingList(true);
          toast(raw?.error?.message || t("toastAlreadyReadingList"));
        } else {
          setListError(raw?.error?.message || t("toastAddReadingListFailed"));
        }
      }
    } catch {
      setListError(t("toastAddReadingListFailed"));
    } finally {
      setAddingReadingList(false);
    }
  }

  const saved = item.triageStatus === "saved";
  const canDownloadPdf = pdfAccess(item) !== null;
  const displayDate =
    item.publicationDate ?? item.publishedAt?.slice(0, 10) ?? null;
  const venueBadge = formatVenueWithYear(
    venue?.abbr ?? item.venueAbbr ?? item.rawVenue,
    venue?.kind,
    item.publishedAt,
    item.publicationDate,
  );
  const showDisplayDate =
    Boolean(displayDate) &&
    !(venueBadge.yearIncluded && displayDate === venueBadge.year);
  const ingestedLabel =
    item.stream === "latest"
      ? formatIngestedFreshness(item.fetchedAt, nowMs, locale)
      : null;
  const tier = localizeVenueTier(
    formatVenueTierLabel(item.venueTier ?? venue?.rankValue, venueBadge.abbr),
    locale,
  );
  const arrivalTag = localizeArrivalTag(item.arrivalTag, locale);
  const story = parsePaperStory(item, locale);
  const authorLayout = extractStructuredAuthors(item);
  const hasAiDigest = Boolean(story.oneLineZh || story.transfer);

  function openAuthor(author: StructuredAuthor) {
    const matched = findFollowedScholar(author.name, item.matchedScholarIds);
    if (author.openAlexId) {
      dispatchOpenScholar({ openAlexId: author.openAlexId, name: author.name });
      return;
    }
    if (matched) {
      dispatchOpenScholar({
        openAlexId: matched.openAlexId,
        name: matched.displayName,
      });
      return;
    }
    dispatchOpenScholar({
      name: author.name,
      doi: item.doi,
      workKey: item.uniqueKey,
    });
  }

  const links: Array<[string, string | null | undefined]> = [
    [
      venue?.fullName ?? item.venueFullName ?? t("venueHomeFallback"),
      venue?.homeUrl,
    ],
    [t("publisherPage"), item.doi ? `https://doi.org/${item.doi}` : null],
    [
      t("arxivFree"),
      item.arxivId ? `https://arxiv.org/abs/${item.arxivId}` : null,
    ],
    [t("freePdf"), item.oaPdfUrl],
  ];
  const validLinks = links.filter((pair): pair is [string, string] =>
    Boolean(pair[1]),
  );

  const disabled = pending || busyPdf;

  return (
    <article aria-label={t("detailAria")} className={styles.detail}>
      {onBackToList && (
        <div className={styles.mobileBackBar}>
          <button
            type="button"
            className={styles.mobileBackBtn}
            onClick={onBackToList}
          >
            <ArrowLeft size={14} />
            {t("backToList")}
          </button>
        </div>
      )}
      <div className={styles.body} data-detail-body>
        <div className={styles.readingColumn}>
          {/* 1. Prominent Venue & Credibility Bar */}
          <div className={styles.eyebrow}>
            {venueBadge.label && (
              <strong
                className={styles.eyebrowVenue}
                data-venue-badge="true"
                data-venue-kind={
                  venueBadge.isConference ? "conference" : "journal"
                }
              >
                {venueBadge.label}
              </strong>
            )}
            {tier && <span className={styles.eyebrowTier}>{tier}</span>}
            {arrivalTag && (
              <span
                className={styles.arrivalBadge}
                data-arrival-tag="true"
                title={arrivalTag}
              >
                {arrivalTag}
              </span>
            )}
            {showDisplayDate && <span>{displayDate}</span>}
            {ingestedLabel && (
              <span data-ingested-freshness="true">{ingestedLabel}</span>
            )}
            {(item.citationCount ?? 0) > 0 && (
              <span>
                {t("citationsCount", { count: item.citationCount ?? 0 })}
              </span>
            )}
            {directionNames.slice(0, 2).map((d) => (
              <span key={d} className={styles.eyebrowDir}>
                {d}
              </span>
            ))}
            {hasHighRadarMatch(item) && (
              <span className={styles.highMatch}>{t("highMatch")}</span>
            )}
            <div className={styles.paperTools}>
              <PutAside source={{ radarId: item.id }} disabled={disabled} />
              <button
                type="button"
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent("folio:ask-paper", { detail: item }),
                  )
                }
              >
                <MessageCircle />
                {t("askPaper")}
              </button>
            </div>
          </div>

          {/* 2. Original English Title */}
          <h2 className={styles.detailTitle}>
            {cleanAcademicTitle(item.title)}
          </h2>

          {/* 3. First Author & Corresponding Author with Institutions */}
          {authorLayout.featured.length > 0 && (
            <div
              className={styles.authorPills}
              role="group"
              aria-label={t("authorsAria")}
            >
              {authorLayout.featured.map((author, idx) => {
                const roleLabel = formatAuthorRoleLabel(author.role, locale);
                const isCorr =
                  author.role === "corresponding" ||
                  author.role === "first_corresponding";
                const displayName = isCorr ? `${author.name}*` : author.name;
                return (
                  <button
                    key={`${author.name}-${idx}`}
                    type="button"
                    className={styles.authorPillBtn}
                    title={
                      author.affiliation
                        ? `${displayName} · ${author.affiliation}`
                        : displayName
                    }
                    onClick={() => openAuthor(author)}
                  >
                    {roleLabel && (
                      <span className={styles.authorRoleMini}>{roleLabel}</span>
                    )}
                    <span className={styles.authorNameMini}>{displayName}</span>
                    {author.affiliation && (
                      <span
                        className={styles.authorAffilMini}
                        title={author.affiliation}
                      >
                        · {author.affiliation}
                      </span>
                    )}
                  </button>
                );
              })}

              {showAllAuthors &&
                authorLayout.coauthors.map((author, idx) => (
                  <button
                    key={`co-${author.name}-${idx}`}
                    type="button"
                    className={styles.authorPillBtn}
                    title={
                      author.affiliation
                        ? `${author.name} · ${author.affiliation}`
                        : author.name
                    }
                    onClick={() => openAuthor(author)}
                  >
                    <span className={styles.authorNameMini}>{author.name}</span>
                    {author.affiliation && (
                      <span
                        className={styles.authorAffilMini}
                        title={author.affiliation}
                      >
                        · {author.affiliation}
                      </span>
                    )}
                  </button>
                ))}

              {authorLayout.coauthors.length > 0 && (
                <button
                  type="button"
                  className={styles.inlineToggle}
                  onClick={() => setShowAllAuthors((v) => !v)}
                >
                  {showAllAuthors
                    ? t("collapseCoauthors")
                    : t("moreCoauthors", {
                        count: authorLayout.coauthors.length,
                      })}
                </button>
              )}
            </div>
          )}

          {hasAiDigest && (
            <section
              className={styles.decisionCard}
              aria-label={t("paperPointsAria")}
            >
              {story.oneLineZh && (
                <div className={styles.decisionBlock}>
                  <span className={styles.decisionLabel}>
                    {t("oneLineLabel")}
                  </span>
                  <p className={styles.decisionHeadline}>{story.oneLineZh}</p>
                </div>
              )}
              {story.transfer && (
                <div className={styles.decisionBlock}>
                  <span className={styles.decisionLabel}>
                    {t("transferLabel")}
                  </span>
                  <p className={styles.decisionText}>{story.transfer}</p>
                </div>
              )}
            </section>
          )}

          <EditorialAbstract
            key={item.id}
            itemId={item.id}
            abstract={item.abstract}
            defaultExpanded={false}
            collapsedLines={hasAiDigest ? 4 : 9}
            headerAction={
              !hasAiDigest ? (
                <button
                  type="button"
                  className={styles.enrichHeaderPill}
                  data-ai-enrich-prompt="true"
                  disabled={enriching || disabled}
                  onClick={() => onEnrich(item)}
                >
                  <BusyIcon pending={enriching}><Sparkles size={12} /></BusyIcon>
                  <BusyLabel pending={enriching} idle={t("generateAiDigest")} busy={t("generating")} />
                </button>
              ) : undefined
            }
            emptyFallback={t("emptyAbstractDetail")}
            variant="detail"
          />

          {validLinks.length > 0 && (
            <div className={styles.links}>
              {validLinks.map(([label, url]) => (
                <a
                  key={`${label}-${url}`}
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {label}
                  <ArrowUpRight />
                </a>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className={styles.actionsBar} data-folio-bar="bottom">
        {listError && <InlineError message={listError} retry={() => void addToReadingList()} />}
        <div className={styles.actionsInner} data-tooltip-group="">
          {saved ? (
            <button
              type="button"
              className="primary"
              disabled={disabled}
              onClick={() => onOpenReader(item)}
            >
              {showPdf ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <BookOpen />
              )}
              {t("openReader")}
            </button>
          ) : canDownloadPdf ? (
            <button
              type="button"
              className="primary"
              disabled={disabled}
              onClick={() => onDownloadAndRead(item)}
            >
              {showPdf ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <Download />
              )}
              {t("downloadAndRead")}
            </button>
          ) : (
            <>
              <button
                type="button"
                className="primary"
                disabled={disabled}
                onClick={() => fileInputRef.current?.click()}
              >
                {showPdf ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <FileUp />
                )}
                {t("uploadAndRead")}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                aria-label={t("pickLocalPdfAria")}
                style={{ display: "none" }}
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  if (picked) onUploadAndRead(item, picked);
                  e.target.value = "";
                }}
              />
            </>
          )}

          <ImportancePicker
            className="secondary"
            disabled={disabled}
            value={
              saved
                ? (item.savedPaper?.importance ?? DEFAULT_PAPER_IMPORTANCE)
                : undefined
            }
            onChoose={onChooseImportance}
          >
            <Bookmark />
            {saved ? (
              <>
                {t("savedLabel")}{" "}
                <ImportanceStars>
                  {
                    PAPER_IMPORTANCE[
                      item.savedPaper?.importance ?? DEFAULT_PAPER_IMPORTANCE
                    ].stars
                  }
                </ImportanceStars>
              </>
            ) : (
              t("saveFirst")
            )}
          </ImportancePicker>

          <Tooltip text={addedToReadingList ? t("inReadingList") : t("addToReadingList")}>
            <button
              type="button"
              className="icon"
              disabled={disabled || addingReadingList || addedToReadingList}
              aria-label={addedToReadingList ? t("inReadingList") : t("addToReadingList")}
              data-add-reading-list="true"
              onClick={() => void addToReadingList()}
            >
              <ListPlus />
            </button>
          </Tooltip>

          {item.triageStatus === "new" && (
            <button
              type="button"
              className="secondary"
              aria-label={t("readLater")}
              title={t("laterHint")}
              disabled={disabled}
              onClick={() => act("snooze")}
            >
              <Clock />
              {t("tabLater")}
            </button>
          )}
          {item.triageStatus === "new" ? (
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              aria-label={t("notInterested")}
              onClick={() => act("dismiss")}
            >
              <X />
              <span>{t("notInterested")}</span>
            </button>
          ) : (
            !saved && (
              <button
                type="button"
                className="secondary"
                disabled={disabled}
                onClick={() => act("restore")}
              >
                <RotateCcw />
                {t("restoreInbox")}
              </button>
            )
          )}

          {item.externalUrl && (
            <a
              href={item.externalUrl}
              target="_blank"
              rel="noreferrer"
              className={styles.externalAction}
              aria-label={t("viewSource")}
              title={t("viewSource")}
            >
              <span>{t("viewSource")}</span>
              <ArrowUpRight />
            </a>
          )}
        </div>
      </div>
    </article>
  );
}
