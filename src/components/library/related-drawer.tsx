"use client";

import { libraryFetch } from "../api";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { z } from "zod";
import {
  ArrowUpRight,
  BookMarked,
  BookOpen,
  CheckCircle2,
  GitBranch,
  History,
  LoaderCircle,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import {
  apiError,
  httpUrl,
  paper as paperSchema,
  type Paper,
  type Venue,
} from "@/shared";
import { formatVenueWithYear } from "../triage/publication";
import { useToast } from "../ui/feedback";
import styles from "./related-drawer.module.css";

const relatedWorkSchema = z.object({
  title: z.string(),
  authors: z.array(z.string()).default([]),
  year: z.number().int().nullable().optional().default(null),
  venue: z.string().nullable().optional().default(null),
  citationCount: z.number().int().nullable().optional().default(null),
  doi: z.string().nullable().optional().default(null),
  url: z.string().nullable().optional().default(null),
  inFolioPaperId: z.string().nullable().optional().default(null),
});

const relatedResponseSchema = z.object({
  paperId: z.string(),
  earlierWorks: z.array(relatedWorkSchema).default([]),
  laterWorks: z.array(relatedWorkSchema).default([]),
  similarInFolio: z.array(relatedWorkSchema).default([]),
});

const importResultSchema = z.object({
  paper: paperSchema,
  created: z.boolean(),
  parsedPagesCount: z.number().int().nonnegative().optional(),
});

type RelatedWork = z.infer<typeof relatedWorkSchema>;
type RelatedResponse = z.infer<typeof relatedResponseSchema>;

function workKey(work: RelatedWork, section: string, idx: number): string {
  return `${section}:${work.doi ?? work.url ?? work.title}:${idx}`;
}

function externalHrefOf(work: RelatedWork): string | null {
  if (work.url) {
    const parsed = httpUrl.safeParse(work.url.trim());
    if (parsed.success) return parsed.data;
  }
  if (work.doi) {
    const cleanDoi = work.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").trim();
    if (cleanDoi) return `https://doi.org/${cleanDoi}`;
  }
  return null;
}

function formatAuthors(authors: string[]): string {
  if (authors.length === 0) return "";
  if (authors.length <= 3) return authors.join(", ");
  return `${authors.slice(0, 3).join(", ")} 等 ${authors.length} 人`;
}

async function fetchRelatedSafe(url: string): Promise<{
  data: RelatedResponse | null;
  unavailable: boolean;
}> {
  const res = await libraryFetch(url);
  if (res.status === 404) {
    return { data: null, unavailable: true };
  }
  if (!res.ok) {
    throw new Error("无法加载引文脉络");
  }
  return {
    data: relatedResponseSchema.parse(await res.json()),
    unavailable: false,
  };
}

export function RelatedDrawer({
  paper,
  venues = [],
  onClose,
  onPaperImported,
}: {
  paper: Paper;
  venues?: Venue[];
  onClose: () => void;
  onPaperImported: () => Promise<void>;
}) {
  const toast = useToast();
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [importedIds, setImportedIds] = useState<Record<string, string>>({});
  const venueById = useMemo(
    () => new Map(venues.map((v) => [v.id, v] as const)),
    [venues],
  );
  const venueByAbbr = useMemo(
    () =>
      new Map(
        venues.map((v) => [v.abbr.trim().toUpperCase(), v] as const),
      ),
    [venues],
  );

  const { data, error, isLoading, mutate } = useSWR(
    `/api/papers/${encodeURIComponent(paper.id)}/related`,
    fetchRelatedSafe,
    { shouldRetryOnError: false },
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function handleImportWork(work: RelatedWork, key: string) {
    if (importingKey) return;
    setImportingKey(key);
    try {
      const validUrl = work.url
        ? httpUrl.safeParse(work.url.trim()).success
          ? work.url.trim()
          : undefined
        : undefined;
      const publishedAt =
        work.year && work.year >= 1000 && work.year <= 9999
          ? `${work.year}-01-01`
          : undefined;
      const cleanAuthors = work.authors
        .map((a) => a.trim())
        .filter((a) => a.length > 0)
        .slice(0, 100);

      const payload: Record<string, unknown> = {
        title: work.title.trim(),
        ...(cleanAuthors.length > 0 ? { authors: cleanAuthors } : {}),
        ...(work.doi?.trim() ? { doi: work.doi.trim() } : {}),
        ...(validUrl ? { externalUrl: validUrl } : {}),
        ...(publishedAt ? { publishedAt } : {}),
        lookupRemote: cleanAuthors.length === 0 && Boolean(work.doi),
      };

      const res = await libraryFetch("/api/papers/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (!res.ok) {
        const err = apiError.safeParse(json);
        throw new Error(err.success ? err.data.error.message : "导入文献失败");
      }

      const parsed = importResultSchema.parse(json);
      setImportedIds((prev) => ({ ...prev, [key]: parsed.paper.id }));
      await onPaperImported();
      toast(
        parsed.created
          ? `已导入「${work.title.slice(0, 28)}」到我的文献`
          : "文献库中已有这篇论文",
      );
    } catch {
      toast("导入文献库失败，请稍后重试", true);
    } finally {
      setImportingKey(null);
    }
  }

  const related = data?.data;
  const seedVenueId =
    typeof paper.metadata.venueId === "string" ? paper.metadata.venueId : null;
  const seedVenue = seedVenueId ? venueById.get(seedVenueId) : undefined;
  const seedVenueFallback =
    (typeof paper.metadata.venueAbbr === "string" && paper.metadata.venueAbbr) ||
    (typeof paper.metadata.rawVenue === "string" && paper.metadata.rawVenue) ||
    (typeof paper.metadata.venue === "string" && paper.metadata.venue) ||
    null;
  const seedVenueBadge = formatVenueWithYear(
    seedVenue?.abbr ?? seedVenueFallback,
    seedVenue?.kind,
    paper.publishedAt,
  );

  function renderWorkCard(
    work: RelatedWork,
    section: "similar" | "earlier" | "later",
    idx: number,
  ) {
    const key = workKey(work, section, idx);
    const resolvedFolioId = work.inFolioPaperId ?? importedIds[key] ?? null;
    const extUrl = externalHrefOf(work);
    const authorsText = formatAuthors(work.authors);
    const isBusy = importingKey === key;
    const matchedVenue = work.venue
      ? venueByAbbr.get(work.venue.trim().toUpperCase())
      : undefined;
    const workVenueBadge = formatVenueWithYear(
      work.venue,
      matchedVenue?.kind,
      work.year,
    );

    return (
      <article key={key} className={styles.workCard} data-related-work={section}>
        {resolvedFolioId ? (
          <Link
            href={`/reader/${resolvedFolioId}`}
            className={styles.workTitleLink}
            onClick={onClose}
          >
            {work.title}
          </Link>
        ) : (
          <div className={styles.workTitle}>{work.title}</div>
        )}

        {authorsText && <div className={styles.workAuthors}>{authorsText}</div>}

        <div className={styles.workMeta}>
          {workVenueBadge.label && (
            <span
              className={styles.venueBadge}
              data-venue-badge="true"
              data-venue-kind={
                workVenueBadge.isConference ? "conference" : "journal"
              }
            >
              {workVenueBadge.label}
            </span>
          )}
          {work.citationCount !== null && work.citationCount !== undefined && (
            <span className={styles.citeBadge}>
              引用 {work.citationCount}
            </span>
          )}
        </div>

        <div className={styles.workActions}>
          {resolvedFolioId ? (
            <Link
              href={`/reader/${resolvedFolioId}`}
              className={styles.inFolioBadge}
              onClick={onClose}
            >
              {section === "similar" ? (
                <>
                  <BookOpen size={13} />
                  打开精读
                </>
              ) : (
                <>
                  <CheckCircle2 size={13} />
                  已在库内 · 去精读
                </>
              )}
            </Link>
          ) : (
            <button
              type="button"
              className={styles.actionBtn}
              disabled={Boolean(importingKey)}
              onClick={() => void handleImportWork(work, key)}
            >
              {isBusy ? (
                <LoaderCircle size={13} className="animate-spin" />
              ) : (
                <Plus size={13} />
              )}
              导入文献库
            </button>
          )}

          {extUrl && (
            <a
              href={extUrl}
              target="_blank"
              rel="noreferrer"
              className={styles.actionLink}
            >
              看原文
              <ArrowUpRight size={13} />
            </a>
          )}
        </div>
      </article>
    );
  }

  return (
    <>
      <div
        className={styles.backdrop}
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        className={styles.drawer}
        role="dialog"
        aria-modal="true"
        aria-label="引文脉络"
        data-related-drawer="true"
      >
        <div className={styles.header}>
          <div className={styles.headerTitleWrap}>
            <span className={styles.headerIcon} aria-hidden="true">
              <GitBranch size={15} />
            </span>
            <h2 className={styles.headerTitle}>引文脉络</h2>
          </div>
          <button
            type="button"
            className="icon"
            aria-label="关闭引文脉络"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className={styles.body}>
          {/* Current Seed Paper */}
          <div className={styles.seedCard}>
            <span className={styles.seedEyebrow}>当前锚点论文</span>
            <div className={styles.seedTitle}>{paper.title}</div>
            <div className={styles.seedMeta}>
              {seedVenueBadge.label && (
                <span
                  className={styles.venueBadge}
                  data-venue-badge="true"
                  data-venue-kind={
                    seedVenueBadge.isConference ? "conference" : "journal"
                  }
                >
                  {seedVenueBadge.label}
                </span>
              )}
              {paper.authors.length > 0 && (
                <span>{formatAuthors(paper.authors)}</span>
              )}
              {paper.citationCount !== null && (
                <span>引用 {paper.citationCount}</span>
              )}
            </div>
          </div>

          {isLoading ? (
            <div className={styles.centerState}>
              <LoaderCircle size={24} className="accent animate-spin" />
              <p>正在检索参考文献、后续被引与库内关联文献…</p>
            </div>
          ) : error ? (
            <div className={styles.centerState}>
              <h3>暂时无法加载引文脉络</h3>
              <p>请检查网络连接或稍后重试。</p>
              <button
                type="button"
                className="secondary"
                onClick={() => void mutate()}
              >
                重试
              </button>
            </div>
          ) : data?.unavailable ? (
            <div className={styles.centerState}>
              <GitBranch size={28} className="accent" />
              <h3>引文脉络服务正在准备中</h3>
              <p>
                后端 `/api/papers/[id]/related` 接口就绪后，将自动展示库内关联文献、奠基参考文献与后续前沿工作。
              </p>
            </div>
          ) : related ? (
            <>
              {/* 1. Similar In Folio */}
              <section
                className={styles.section}
                aria-label="库内关联文献"
                data-related-section="similar"
              >
                <div className={styles.sectionHeader}>
                  <h3 className={styles.sectionTitle}>
                    <BookMarked size={14} className="accent" />
                    库内关联文献
                  </h3>
                  <span className={styles.sectionCount}>
                    {related.similarInFolio.length}
                  </span>
                </div>
                {related.similarInFolio.length === 0 ? (
                  <p className={styles.sectionEmpty}>
                    当前文献库中暂无高相似关联文献。
                  </p>
                ) : (
                  <div className={styles.worksList}>
                    {related.similarInFolio.map((w, idx) =>
                      renderWorkCard(w, "similar", idx),
                    )}
                  </div>
                )}
              </section>

              {/* 2. Earlier Works (References) */}
              <section
                className={styles.section}
                aria-label="奠基前作（参考文献）"
                data-related-section="earlier"
              >
                <div className={styles.sectionHeader}>
                  <h3 className={styles.sectionTitle}>
                    <History size={14} className="accent" />
                    奠基前作（参考文献）
                  </h3>
                  <span className={styles.sectionCount}>
                    {related.earlierWorks.length}
                  </span>
                </div>
                {related.earlierWorks.length === 0 ? (
                  <p className={styles.sectionEmpty}>
                    暂未解析到该论文的奠基参考文献记录。
                  </p>
                ) : (
                  <div className={styles.worksList}>
                    {related.earlierWorks.map((w, idx) =>
                      renderWorkCard(w, "earlier", idx),
                    )}
                  </div>
                )}
              </section>

              {/* 3. Later & Frontier Works */}
              <section
                className={styles.section}
                aria-label="后续与相关前沿"
                data-related-section="later"
              >
                <div className={styles.sectionHeader}>
                  <h3 className={styles.sectionTitle}>
                    <Sparkles size={14} className="accent" />
                    后续与相关前沿
                  </h3>
                  <span className={styles.sectionCount}>
                    {related.laterWorks.length}
                  </span>
                </div>
                {related.laterWorks.length === 0 ? (
                  <p className={styles.sectionEmpty}>
                    暂未发现后续被引或相关前沿工作。
                  </p>
                ) : (
                  <div className={styles.worksList}>
                    {related.laterWorks.map((w, idx) =>
                      renderWorkCard(w, "later", idx),
                    )}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>
      </aside>
    </>
  );
}
