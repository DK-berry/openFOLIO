import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Plus, X } from "lucide-react";
import { z } from "zod";
import { scholarKey } from "@/shared/v6";
import { useT } from "@/i18n/client/use-t";
import { request } from "../api";
import {
  backfillHref,
  DistributionBar,
  formatCount,
  type ScholarStats,
  type VenueStats,
} from "./insights-tables";
import styles from "./insights.module.css";

function DetailDrawer({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const t = useT("scholars");
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={styles.drawer}
      aria-label={title}
      onCancel={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className={styles.drawerInner}>
        <header className={styles.drawerHeader}>
          <h2>{title}</h2>
          <button
            type="button"
            className="icon"
            aria-label={t("closeDetailAria")}
            onClick={close}
          >
            <X size={18} />
          </button>
        </header>
        <div className={styles.drawerBody}>{children}</div>
      </div>
    </dialog>
  );
}

function YearDistribution({
  years,
  counts,
}: {
  years: number[];
  counts: Record<string, number>;
}) {
  const t = useT("scholars");
  const maximum = Math.max(1, ...Object.values(counts));
  return (
    <section className={styles.detailSection}>
      <h3>{t("yearlyOutputTitle")}</h3>
      <div className={styles.yearChart}>
        {years.map((year) => {
          const count = counts[year] ?? 0;
          return (
            <div
              className={styles.yearBar}
              key={year}
              aria-label={t("yearPaperCount", { year: String(year), count })}
            >
              <span>{formatCount(count)}</span>
              <span
                aria-hidden="true"
                style={{
                  height: count ? Math.max(3, (count / maximum) * 58) : 2,
                }}
              />
              <small>{year}</small>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function VenueDetail({
  venue,
  years,
  close,
}: {
  venue: VenueStats;
  years: number[];
  close: () => void;
}) {
  const t = useT("scholars");
  return (
    <DetailDrawer title={venue.abbr} close={close}>
      <div>
        <p className={styles.detailSubtitle}>{venue.fullName}</p>
        <p className={styles.muted}>
          {[
            venue.type === "conference"
              ? t("venueTypeConference")
              : t("venueTypeJournal"),
            venue.tier,
            t("papersCount", { count: venue.totalCount }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      <YearDistribution years={years} counts={venue.byYear} />
      {!!venue.byDirection.length && (
        <section className={styles.detailSection}>
          <h3>{t("topDirectionsTitle")}</h3>
          <ul className={styles.detailList}>
            {venue.byDirection.map((row) => (
              <li key={row.directionId}>
                <span>{row.name}</span>
                <DistributionBar count={row.count} max={venue.totalCount} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!venue.topScholars.length && (
        <section className={styles.detailSection}>
          <h3>{t("colTopScholars")}</h3>
          <ul className={styles.detailList}>
            {venue.topScholars.map((scholar) => (
              <li key={scholar.scholarId}>
                <span>{scholar.name}</span>
                <span>{t("papersCount", { count: scholar.count })}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className={styles.detailSection}>
        <h3>{t("latestPapersTitle")}</h3>
        <ul className={styles.paperList}>
          {venue.papers.map((paper) => (
            <li key={paper.id}>
              {paper.doi ? (
                <a
                  href={`https://doi.org/${encodeURI(paper.doi)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {paper.title} <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              ) : (
                <span>{paper.title}</span>
              )}
              <small>{paper.year}</small>
            </li>
          ))}
        </ul>
      </section>
      <Link
        className={styles.backfillLink}
        href={backfillHref(venue.venueId)}
        onClick={close}
      >
        {t("viewInBackfillLink")} <ArrowUpRight size={15} aria-hidden="true" />
      </Link>
    </DetailDrawer>
  );
}

const followResponse = z.object({
  scholar: z.object({ openAlexId: scholarKey }),
});

export function ScholarDetail({
  scholar,
  years,
  close,
  onFollow,
}: {
  scholar: ScholarStats;
  years: number[];
  close: () => void;
  onFollow: (id: string) => Promise<void>;
}) {
  const t = useT("scholars");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const activeSpan =
    scholar.activeFrom === scholar.activeTo
      ? scholar.activeFrom
      : `${scholar.activeFrom}–${scholar.activeTo}`;
  async function follow() {
    setPending(true);
    setError(false);
    const id = scholar.scholarKey ?? scholar.openAlexId;
    try {
      const result = id
        ? await request(
            `/api/scholars/${encodeURIComponent(id)}/follow`,
            followResponse,
            "PUT",
            {
              displayName: scholar.name,
              affiliation: scholar.affiliation,
            },
          )
        : await request("/api/scholars", followResponse, "POST", {
            name: scholar.name,
            institution: scholar.affiliation ?? "",
            category: "other",
            followed: true,
          });
      await onFollow(result.scholar.openAlexId);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <DetailDrawer title={scholar.name} close={close}>
      <div className={styles.personInfo}>
        {scholar.affiliation && (
          <p className={styles.detailSubtitle}>{scholar.affiliation}</p>
        )}
        {scholar.isFollowed ? (
          <span className={styles.followState}>
            <Check size={15} /> {t("followedState")}
          </span>
        ) : (
          <button
            className="secondary"
            type="button"
            onClick={() => void follow()}
            disabled={pending}
          >
            <Plus size={15} />{" "}
            {pending ? t("followingBtn") : t("addFollowBtn")}
          </button>
        )}
        {error && <p role="alert">{t("followFailedAlert")}</p>}
      </div>
      <dl className={styles.detailMetrics}>
        <div>
          <dt>{t("colTotal")}</dt>
          <dd>{formatCount(scholar.totalCount)}</dd>
        </div>
        <div>
          <dt>{t("firstLastAuthorLabel")}</dt>
          <dd>
            {scholar.firstAuthorCount} / {scholar.lastAuthorCount}
          </dd>
        </div>
        <div>
          <dt>{t("activeYearsLabel")}</dt>
          <dd>{activeSpan ?? "—"}</dd>
        </div>
      </dl>
      <section className={styles.detailSection}>
        <h3>{t("venueDistributionTitle")}</h3>
        {scholar.byVenue.length ? (
          <ul className={styles.detailList}>
            {scholar.byVenue.map((venue) => (
              <li key={venue.venueId}>
                <span title={venue.venueName}>{venue.venueAbbr}</span>
                <DistributionBar
                  count={venue.count}
                  max={scholar.byVenue[0]!.count}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>{t("emptyVenuePapers")}</p>
        )}
      </section>
      <YearDistribution years={years} counts={scholar.byYear} />
    </DetailDrawer>
  );
}
