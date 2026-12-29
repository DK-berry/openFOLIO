import { useState } from "react";
import { BookOpen } from "lucide-react";
import { useT } from "@/i18n/client/use-t";
import type { Paper, RadarFeedItem } from "@/shared";
import { PutAside } from "../desk/controls";
import { useInterestDetails } from "../interests/triage-interest-bar";
import { RecommendationExplainSlot } from "./adapters/recommendation-adapter";
import { useFeedT } from "./feed-i18n";
import styles from "./inbox.module.css";

// Keep each page inside the explanation API's 50-paper batch limit.
const pageSize = 30;

export function LibraryFeedList({
  items, linked, activeId, onSelect, onRead,
}: {
  items: readonly RadarFeedItem[];
  linked: ReadonlyMap<string, Paper>;
  activeId?: string;
  onSelect: (item: RadarFeedItem) => void;
  onRead: (item: RadarFeedItem) => void;
}) {
  const t = useT("triage");
  const { t: feed } = useFeedT();
  const [index, setIndex] = useState(() =>
    Math.floor(Math.max(0, items.findIndex((item) => item.id === activeId)) / pageSize),
  );
  const total = Math.ceil(items.length / pageSize);
  const page = Math.min(index, total - 1);
  const rows = items.slice(page * pageSize, (page + 1) * pageSize);
  const ids = rows.map((row) => row.savedPaper?.id).join(",");
  const details = useInterestDetails("paperIds=" + encodeURIComponent(ids));
  const labels = {
    ready: t("libraryPdfReady"),
    downloading: t("libraryPdfFetching"),
    queued: t("libraryPdfFetching"),
    failed: t("libraryPdfFailed"),
    none: t("libraryPdfNone"),
  };

  return (
    <section className={styles.libraryList} aria-label={feed("sourceLibraryTab")} data-library-feed-list>
      <ul className={styles.queue} key={page}>
        {rows.map((item) => {
          const paper = linked.get(item.id);
          if (!paper) return null;
          const explanation = details?.items[paper.id];
          const info = [
            paper.publishedAt?.slice(0, 4),
            item.venueAbbr || item.venueFullName,
            labels[paper.pdfStatus],
          ];
          return (
            <li key={paper.id} className={styles.libraryRow} data-library-row={paper.id}>
              <button
                className={styles.queueItem}
                type="button"
                aria-current={item.id === activeId}
                onClick={() => onSelect(item)}
              >
                <strong>{paper.title}</strong>
                <span className={styles.cardCaption}>{info.filter(Boolean).join(" · ")}</span>
              </button>
              <div className={styles.libraryActions}>
                {explanation && <RecommendationExplainSlot subjectId={paper.id} explanation={explanation} />}
                <button type="button" onClick={() => onRead(item)}>
                  <BookOpen size={15} aria-hidden="true" />{t("openReaderShort")}
                </button>
                <PutAside variant="inline" label={feed("putPaperOnDesk")} source={{ paperId: paper.id }} />
              </div>
            </li>
          );
        })}
      </ul>
      {total > 1 && (
        <div className={styles.libraryPages}>
          <button type="button" disabled={!page} onClick={() => setIndex(page - 1)}>{t("prevPage")}</button>
          {t("pageOfTotal", { page: page + 1, total })}
          <button type="button" disabled={page + 1 >= total} onClick={() => setIndex(page + 1)}>{t("nextPage")}</button>
        </div>
      )}
    </section>
  );
}
