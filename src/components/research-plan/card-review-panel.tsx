"use client";

import { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  FileSearch,
  FileText,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import type { Locale } from "@/i18n/core/locale";
import type { PlanView } from "@/shared/plan-http-v2";
import { reviewGroups } from "@/shared/plan-http-v2";
import { useReadingPlanT, type ReadingPlanTranslator } from "./i18n";
import { formatCountdown } from "./logic";
import type { ReadingPlanGapReason } from "./types";
import styles from "./reading-plan.module.css";

export type ReviewGroupsPayload = ReturnType<typeof reviewGroups.parse>;

type CardEvidenceKind =
  | "author_goal"
  | "result_positive"
  | "result_negative"
  | "result_mixed";

type CardReviewSelection = Readonly<{
  included: boolean;
  evidenceKind: CardEvidenceKind;
  grouping: "independent" | "confirmed";
  groupKey: string;
  question: string;
}>;

export type CardReviewPanelProps = Readonly<{
  view: PlanView;
  nowMs: number;
  busy?: boolean;
  locale?: Locale;
  canReturnToPreview?: boolean;
  onInspectPaper?: (paperId: string, page: number) => void;
  onRefreshCards: () => void;
  onApproveGroups: (groups: ReviewGroupsPayload) => void;
  onReturnToPreview?: () => void;
}>;

function gapLabel(reason: ReadingPlanGapReason, t: ReadingPlanTranslator): string {
  switch (reason) {
    case "no_original":
      return t("gapNoOriginal");
    case "source_changed":
      return t("gapSourceChanged");
    case "attachment_changed":
      return t("gapAttachmentChanged");
    case "page_mismatch":
      return t("gapPageMismatch");
    case "cache_mismatch":
      return t("gapCacheMismatch");
    case "index_unknown":
      return t("gapIndexUnknown");
    case "identity_conflict":
      return t("gapIdentityConflict");
    case "no_supported_objective":
      return t("gapNoSupportedObjective");
    case "unclear_objective":
      return t("gapUnclearObjective");
    case "no_peer":
      return t("gapNoPeer");
    case "reader_unavailable":
      return t("gapReaderUnavailable");
  }
}

function defaultQuestionForCard(card: PlanView["cards"][number]): string {
  const cleanTitle = card.title.trim();
  if (cleanTitle.length <= 160) return cleanTitle;
  return `${cleanTitle.slice(0, 157)}...`;
}

function toMember(cardId: string, kind: CardEvidenceKind) {
  switch (kind) {
    case "author_goal":
      return { id: cardId, role: "author_goal" as const, direction: "question" as const };
    case "result_positive":
      return { id: cardId, role: "author_result" as const, direction: "positive" as const };
    case "result_negative":
      return { id: cardId, role: "author_result" as const, direction: "negative" as const };
    case "result_mixed":
      return { id: cardId, role: "author_result" as const, direction: "mixed" as const };
  }
}

export function CardReviewPanel(props: CardReviewPanelProps) {
  const {
    view,
    nowMs,
    busy = false,
    locale: overrideLocale,
    canReturnToPreview = false,
    onInspectPaper,
    onRefreshCards,
    onApproveGroups,
    onReturnToPreview,
  } = props;

  const { locale, t } = useReadingPlanT(overrideLocale);

  const paperTitleMap = useMemo(
    () => new Map(view.papers.map((p) => [p.id, p.title])),
    [view.papers],
  );

  // Reset per-card review state whenever the server rotates card IDs or switches plans.
  const cardsSignature = useMemo(
    () => `${view.snapshot.id}:${view.cards.map((c) => c.id).join(",")}`,
    [view.snapshot.id, view.cards],
  );

  const [editsBySig, setEditsBySig] = useState<{
    sig: string;
    entries: Record<string, CardReviewSelection>;
  }>(() => ({ sig: "", entries: {} }));

  const selections = useMemo(() => {
    const activeEntries = editsBySig.sig === cardsSignature ? editsBySig.entries : {};
    const out: Record<string, CardReviewSelection> = {};
    for (const card of view.cards) {
      out[card.id] = activeEntries[card.id] ?? {
        included: true,
        evidenceKind: "author_goal",
        grouping: "independent",
        groupKey: t("reviewGroupKeyDefault"),
        question: defaultQuestionForCard(card),
      };
    }
    return out;
  }, [editsBySig, cardsSignature, view.cards, t]);

  function updateCard(cardId: string, patch: Partial<CardReviewSelection>) {
    setEditsBySig((prev) => {
      const base = prev.sig === cardsSignature ? prev.entries : {};
      const current = selections[cardId];
      if (!current) return prev;
      return {
        sig: cardsSignature,
        entries: {
          ...base,
          [cardId]: { ...current, ...patch },
        },
      };
    });
  }

  const cardExpiryMs = Date.parse(view.cardExpiresAt);
  const remainingSeconds = Number.isFinite(cardExpiryMs)
    ? Math.max(0, Math.ceil((cardExpiryMs - nowMs) / 1000))
    : 0;
  const cardsExpired = !view.cardsValid || remainingSeconds <= 0;

  const built = useMemo(() => {
    const includedCards = view.cards.filter((c) => selections[c.id]?.included);
    if (includedCards.length === 0) {
      return { ok: false as const, error: t("reviewValidationNeedCard"), groupsCount: 0, cardsCount: 0 };
    }

    const independent: ReviewGroupsPayload = [];
    const confirmedBuckets = new Map<
      string,
      { question: string; members: ReturnType<typeof toMember>[] }
    >();

    for (const card of includedCards) {
      const sel = selections[card.id]!;
      const question = sel.question.trim();
      if (!question) {
        return {
          ok: false as const,
          error: t("reviewValidationEmptyQuestion"),
          groupsCount: 0,
          cardsCount: includedCards.length,
        };
      }
      const member = toMember(card.id, sel.evidenceKind);
      if (sel.grouping === "independent") {
        independent.push({
          relation: "independent",
          question,
          members: [member],
        });
      } else {
        const key = sel.groupKey.trim() || t("reviewGroupKeyDefault");
        const bucket = confirmedBuckets.get(key) ?? { question, members: [] };
        if (!bucket.question && question) bucket.question = question;
        bucket.members.push(member);
        confirmedBuckets.set(key, bucket);
      }
    }

    const confirmed: ReviewGroupsPayload = [];
    for (const [groupKey, bucket] of confirmedBuckets) {
      if (bucket.members.length < 2) {
        return {
          ok: false as const,
          error: t("reviewValidationConfirmedMinTwo", { group: groupKey }),
          groupsCount: 0,
          cardsCount: includedCards.length,
        };
      }
      confirmed.push({
        relation: "confirmed",
        question: bucket.question,
        members: bucket.members,
      });
    }

    const combined = [...confirmed, ...independent];
    const parsed = reviewGroups.safeParse(combined);
    if (!parsed.success) {
      return {
        ok: false as const,
        error: t("errorInvalidInput"),
        groupsCount: combined.length,
        cardsCount: includedCards.length,
      };
    }

    return {
      ok: true as const,
      groups: parsed.data,
      groupsCount: parsed.data.length,
      cardsCount: includedCards.length,
    };
  }, [view.cards, selections, t]);

  return (
    <section
      className={styles.root}
      aria-label={t("reviewStepTitle")}
      data-card-review-panel="true"
      data-cards-expired={cardsExpired ? "true" : "false"}
      data-locale={locale}
    >
      <header className={styles.header}>
        <div className={styles.headerTitleBlock}>
          <div className={styles.titleRow}>
            <h2 className={styles.title}>{t("reviewStepTitle")}</h2>
            {cardsExpired ? (
              <span className={`${styles.pill} ${styles.pillDanger}`} data-card-timer="expired">
                <Clock aria-hidden="true" />
                {t("reviewCardExpiredBadge")}
              </span>
            ) : (
              <span
                className={`${styles.pill} ${
                  remainingSeconds <= 60 ? styles.pillWarning : styles.pillAccent
                }`}
                data-card-timer="open"
              >
                <Clock aria-hidden="true" />
                {t("reviewCardCountdown", { value: formatCountdown(remainingSeconds) })}
              </span>
            )}
          </div>
          <p className={styles.subtitle}>
            {t("reviewStepSubtitle", { count: view.cards.length })}
          </p>
        </div>

        <div className={styles.headerControls}>
          {canReturnToPreview && onReturnToPreview && (
            <button
              type="button"
              className={styles.btn}
              disabled={busy}
              onClick={onReturnToPreview}
              data-action="return-to-preview"
            >
              <span>{t("reviewBackToPreview")}</span>
            </button>
          )}
          <button
            type="button"
            className={styles.btn}
            disabled={busy}
            onClick={onRefreshCards}
            data-action="refresh-cards"
          >
            <RefreshCw className={busy ? styles.spin : undefined} aria-hidden="true" />
            <span>{t("reviewRefreshCards")}</span>
          </button>
        </div>
      </header>

      <div className={styles.banners}>
        {cardsExpired && (
          <div className={`${styles.banner} ${styles.bannerDanger}`} role="alert" data-cards-expired-banner="true">
            <div className={styles.bannerBody}>
              <Clock className={styles.bannerIcon} aria-hidden="true" />
              <div className={styles.bannerText}>
                <span className={styles.bannerDesc}>{t("reviewCardsExpiredBanner")}</span>
              </div>
            </div>
            <div className={styles.bannerActions}>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={busy}
                onClick={onRefreshCards}
                data-action="refresh-expired-cards"
              >
                <RefreshCw aria-hidden="true" />
                <span>{t("reviewRefreshCards")}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <div className={styles.workspace}>
        {/* Left: Verifiable Original Passage Cards */}
        <div className={styles.column}>
          {view.cards.length === 0 ? (
            <div className={styles.emptyState} data-empty-state="no-cards">
              <FileSearch className={styles.emptyIcon} aria-hidden="true" />
              <h3 className={styles.emptyTitle}>{t("reviewNoCardsTitle")}</h3>
              <p className={styles.emptyBody}>{t("reviewNoCardsBody")}</p>
            </div>
          ) : (
            <ol className={styles.rowsList} data-review-cards-list="true">
              {view.cards.map((card, index) => {
                const sel = selections[card.id]!;
                return (
                  <li key={card.id}>
                    <article
                      className={`${styles.rowCard} ${sel.included ? styles.rowCardChecked : styles.rowCardMuted}`}
                      data-review-card={card.id}
                      data-paper-id={card.paperId}
                    >
                      <div className={styles.rowHead}>
                        <label className={styles.checkboxLabel}>
                          <input
                            type="checkbox"
                            className={styles.checkbox}
                            checked={sel.included}
                            disabled={busy || cardsExpired}
                            aria-label={`${index + 1}. ${card.title}`}
                            onChange={(e) => updateCard(card.id, { included: e.target.checked })}
                            data-review-card-check={card.id}
                          />
                        </label>
                        <div className={styles.rowTitleArea}>
                          <h3 className={styles.rowTitle}>{card.title}</h3>
                          <div className={styles.rowMetaBadges}>
                            <span className={`${styles.pill} ${styles.pillAccent}`}>
                              <FileText aria-hidden="true" />
                              {t("sourcePdfBadge", { page: card.page })}
                            </span>
                            {onInspectPaper && (
                              <button
                                type="button"
                                className={`${styles.btn} ${styles.btnAccentGhost} ${styles.btnCompact}`}
                                onClick={() => onInspectPaper(card.paperId, card.page)}
                                data-action="inspect-card-source"
                              >
                                <BookOpen aria-hidden="true" />
                                <span>{t("viewOriginalPage", { page: card.page })}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className={styles.evidenceBox}>
                        <blockquote className={styles.quote}>{card.quote}</blockquote>
                        {(card.context.before || card.context.after) && (
                          <div className={styles.quoteContext}>
                            {card.context.before}
                            <span className={styles.quoteHighlight}>{card.quote}</span>
                            {card.context.after}
                          </div>
                        )}
                      </div>

                      {sel.included && (
                        <div className={styles.reviewControlsGrid}>
                          <label className={styles.field}>
                            <span className={styles.fieldLabel}>{t("reviewCardInclude")}</span>
                            <select
                              className={styles.select}
                              value={sel.evidenceKind}
                              disabled={busy || cardsExpired}
                              onChange={(e) =>
                                updateCard(card.id, {
                                  evidenceKind: e.target.value as CardEvidenceKind,
                                })
                              }
                              data-card-role-select={card.id}
                            >
                              <option value="author_goal">{t("reviewRoleGoal")}</option>
                              <option value="result_positive">{t("reviewRoleResultPositive")}</option>
                              <option value="result_negative">{t("reviewRoleResultNegative")}</option>
                              <option value="result_mixed">{t("reviewRoleResultMixed")}</option>
                            </select>
                          </label>

                          <label className={styles.field}>
                            <span className={styles.fieldLabel}>{t("bucketSameQuestion")}</span>
                            <select
                              className={styles.select}
                              value={sel.grouping}
                              disabled={busy || cardsExpired}
                              onChange={(e) =>
                                updateCard(card.id, {
                                  grouping: e.target.value as "independent" | "confirmed",
                                })
                              }
                              data-card-grouping-select={card.id}
                            >
                              <option value="independent">{t("reviewModeIndependent")}</option>
                              <option value="confirmed">{t("reviewModeConfirmed")}</option>
                            </select>
                          </label>

                          {sel.grouping === "confirmed" && (
                            <label className={styles.field}>
                              <span className={styles.fieldLabel}>{t("reviewGroupKeyLabel")}</span>
                              <input
                                type="text"
                                className={styles.input}
                                maxLength={40}
                                value={sel.groupKey}
                                disabled={busy || cardsExpired}
                                onChange={(e) => updateCard(card.id, { groupKey: e.target.value })}
                                data-card-group-key={card.id}
                              />
                            </label>
                          )}

                          <label className={`${styles.field} ${styles.reviewQuestionField}`}>
                            <span className={styles.fieldLabel}>{t("reviewQuestionLabel")}</span>
                            <input
                              type="text"
                              className={styles.input}
                              maxLength={300}
                              placeholder={t("reviewQuestionPlaceholder")}
                              value={sel.question}
                              disabled={busy || cardsExpired}
                              onChange={(e) => updateCard(card.id, { question: e.target.value })}
                              data-card-question-input={card.id}
                            />
                          </label>
                        </div>
                      )}
                    </article>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {/* Right: Unverified / Reader-Unavailable Gaps (never silently included) */}
        <aside className={styles.sidePanel} aria-label={t("reviewGapsTitle", { count: view.gaps.length })}>
          <div className={styles.bucketHeader + " " + styles.bucketHeaderReview}>
            <h3 className={styles.bucketTitle}>
              {t("reviewGapsTitle", { count: view.gaps.length })}
            </h3>
            <p className={styles.bucketDesc}>{t("bucketNeedsReviewDesc")}</p>
          </div>
          {view.gaps.length === 0 ? (
            <p className={styles.mutedNote}>{t("noNeedsReviewItems")}</p>
          ) : (
            <div className={`${styles.groupCard} ${styles.groupCardReview}`}>
              <ul className={styles.paperMiniList} data-review-gaps-list="true">
                {view.gaps.map((gap) => (
                  <li
                    key={`${gap.paperId}:${gap.reason}`}
                    className={styles.paperMiniItem}
                    data-gap-paper={gap.paperId}
                    data-gap-reason={gap.reason}
                  >
                    <div className={styles.paperMiniTop}>
                      <span className={styles.paperMiniTitle}>
                        {paperTitleMap.get(gap.paperId) ?? gap.paperId}
                      </span>
                      <span className={`${styles.pill} ${styles.pillWarning}`}>
                        <AlertTriangle aria-hidden="true" />
                        {t("notVerifiedTag")}
                      </span>
                    </div>
                    <div className={styles.paperMiniMeta}>
                      <span>{gapLabel(gap.reason, t)}</span>
                      <span>·</span>
                      <span>{t("notIncludedByDefault")}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>

      {/* Explicit Approval Footer */}
      {view.cards.length > 0 && (
        <footer className={styles.footer} data-card-review-footer="true">
          <div className={styles.footerSummary}>
            {built.ok ? (
              <span className={styles.footerImpact}>
                {t("reviewApprovedSummary", {
                  cards: built.cardsCount,
                  groups: built.groupsCount,
                })}
              </span>
            ) : (
              <span className={styles.footerError} role="alert" data-review-validation-error="true">
                <AlertCircle aria-hidden="true" />
                <span>{built.error}</span>
              </span>
            )}
          </div>
          <div className={styles.footerActions}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={busy || cardsExpired || !built.ok}
              onClick={() => {
                if (built.ok) onApproveGroups(built.groups);
              }}
              data-action="approve-cards-preview"
            >
              {busy ? (
                <LoaderCircle className={styles.spin} aria-hidden="true" />
              ) : (
                <CheckCircle2 aria-hidden="true" />
              )}
              <span>{busy ? t("reviewGeneratingPreview") : t("reviewGeneratePreview")}</span>
            </button>
          </div>
        </footer>
      )}
    </section>
  );
}
