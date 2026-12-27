"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { z } from "zod";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  Globe,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  UserPlus,
  Users,
} from "lucide-react";
import {
  scholar as scholarSchema,
  scholarGraphResponse,
  scholarSearchCandidate,
  type ScholarEdge,
} from "@/shared";
import dynamic from "next/dynamic";
import { useT } from "@/i18n/client/use-t";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { libraryFetch } from "../api";
import { Empty, Loading, useToast } from "../ui/feedback";
import {
  hasMissingScholarLinks,
  normalizeOpenAlexId,
  useScholarDrawer,
} from "./scholar-context";
import { AddScholarModal } from "./add-scholar-modal";
const ScholarGraph = dynamic(
  () => import("./scholar-graph").then((mod) => mod.ScholarGraph),
  { ssr: false, loading: () => <Loading /> },
);
import styles from "./scholars.module.css";

type ViewMode = "graph" | "list";
type FilterTab =
  | "all"
  | "followed"
  | "missing_links"
  | "primary"
  | "general"
  | "other";

type CompatibleScholar = z.infer<typeof scholarSchema>;
type CompatibleCandidate = z.infer<typeof scholarSearchCandidate>;

const scholarListSchema = z.array(scholarSchema);
const searchListSchema = z.array(scholarSearchCandidate);
const followRespSchema = z.object({ scholar: scholarSchema });
const syncRespSchema = z.object({
  syncedScholars: z.number().int().nonnegative().optional().default(0),
  newWorks: z.number().int().nonnegative().optional().default(0),
  failedBatches: z.number().int().nonnegative().optional().default(0),
});
const enrichAllRespSchema = z.object({
  enriched: z.number().int().nonnegative().optional().default(0),
  edgesBuilt: z.number().int().nonnegative().optional().default(0),
  missingLinksCount: z.number().int().nonnegative().optional().default(0),
});

type GraphBundle = {
  nodes: CompatibleScholar[];
  edges: ScholarEdge[];
  missingLinksCount: number;
  unavailable: boolean;
};

async function fetchScholarGraphSafe(): Promise<GraphBundle> {
  const graphRes = await libraryFetch("/api/scholars/graph");
  if (graphRes.ok) {
    const parsed = scholarGraphResponse.parse(await graphRes.json());
    return {
      nodes: parsed.nodes,
      edges: parsed.edges,
      missingLinksCount: parsed.missingLinksCount,
      unavailable: false,
    };
  }
  const listRes = await libraryFetch("/api/scholars");
  if (listRes.status === 404) {
    return { nodes: [], edges: [], missingLinksCount: 0, unavailable: true };
  }
  if (!listRes.ok) {
    throw new Error("SCHOLARS_LOAD_FAILED");
  }
  const nodes = scholarListSchema.parse(await listRes.json());
  return {
    nodes,
    edges: [],
    missingLinksCount: nodes.filter(hasMissingScholarLinks).length,
    unavailable: false,
  };
}

async function searchScholarsSafe(
  url: string,
  signal?: AbortSignal,
): Promise<CompatibleCandidate[]> {
  const res = await libraryFetch(url, signal ? { signal } : undefined);
  if (!res.ok) return [];
  return searchListSchema.parse(await res.json());
}

function getMonogram(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

function formatCompact(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString("en-US");
}

export function ScholarsView() {
  const t = useT("scholars");
  const toast = useToast();
  const {
    openScholar,
    syncFollowedList,
    recordFollowState,
    setMissingLinksCount,
  } = useScholarDrawer();

  const { data, error, isLoading, mutate } = useSWR(
    "/api/scholars/graph",
    fetchScholarGraphSafe,
    {
      shouldRetryOnError: false,
    },
  );

  const [viewMode, setViewMode] = useState<ViewMode>("graph");
  const [tab, setTab] = useState<FilterTab>("all");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [enrichingAll, setEnrichingAll] = useState(false);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [busyFollowIds, setBusyFollowIds] = useState<Set<string>>(
    () => new Set(),
  );

  useEffect(() => {
    if (data?.nodes) {
      syncFollowedList(data.nodes);
      setMissingLinksCount(data.missingLinksCount);
    }
  }, [
    data?.missingLinksCount,
    data?.nodes,
    setMissingLinksCount,
    syncFollowedList,
  ]);

  useEffect(() => {
    function handleUpdated() {
      void mutate();
    }
    function handleStateMutated(event: Event) {
      const scopes =
        event instanceof CustomEvent &&
        Array.isArray((event.detail as { scopes?: unknown } | null)?.scopes)
          ? (event.detail as { scopes: unknown[] }).scopes.filter(
              (s): s is string => typeof s === "string",
            )
          : [];
      if (scopes.length === 0 || scopes.includes("scholars")) {
        void mutate();
      }
    }
    window.addEventListener("folio:scholars-updated", handleUpdated);
    window.addEventListener("folio:state-mutated", handleStateMutated);
    return () => {
      window.removeEventListener("folio:scholars-updated", handleUpdated);
      window.removeEventListener("folio:state-mutated", handleStateMutated);
    };
  }, [mutate]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const timer = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  const activeSearchTerm = query.trim() ? debouncedQuery : "";
  const searchKey =
    activeSearchTerm && viewMode === "list"
      ? `/api/scholars/search?q=${encodeURIComponent(activeSearchTerm)}`
      : null;

  const searchAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => searchAbortRef.current?.abort(), []);

  const {
    data: searchResults,
    isLoading: searching,
    mutate: mutateSearch,
  } = useSWR(
    searchKey,
    (url: string) => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      return searchScholarsSafe(url, controller.signal);
    },
    {
      shouldRetryOnError: false,
      keepPreviousData: false,
    },
  );

  const nodes = useMemo(() => data?.nodes ?? [], [data?.nodes]);
  const edges = useMemo(() => data?.edges ?? [], [data?.edges]);
  const followedCount = useMemo(
    () => nodes.filter((s) => Boolean(s.followedAt)).length,
    [nodes],
  );
  const missingLinksCount = useMemo(
    () =>
      data?.missingLinksCount ??
      nodes.filter((s) => hasMissingScholarLinks(s)).length,
    [data?.missingLinksCount, nodes],
  );

  const otherCount = useMemo(
    () =>
      nodes.filter((s) => s.group !== "primary" && s.group !== "general")
        .length,
    [nodes],
  );

  const filteredNodes = useMemo(() => {
    const qLower = query.trim().toLowerCase();
    return nodes.filter((s) => {
      if (tab === "followed" && !s.followedAt) return false;
      if (tab === "missing_links" && !hasMissingScholarLinks(s)) return false;
      if (tab === "primary" && s.group !== "primary") return false;
      if (tab === "general" && s.group !== "general") return false;
      if (
        tab === "other" &&
        (s.group === "primary" || s.group === "general")
      ) {
        return false;
      }
      if (qLower) {
        return [
          s.displayName,
          s.displayNameZh,
          s.affiliation,
          s.bio,
          ...s.topics,
        ].some((v) => v?.toLowerCase().includes(qLower));
      }
      return true;
    });
  }, [nodes, query, tab]);

  const visibleList: Array<CompatibleScholar | CompatibleCandidate> = useMemo(
    () => {
      if (viewMode === "list" && activeSearchTerm) {
        return searchResults ?? filteredNodes;
      }
      return filteredNodes;
    },
    [activeSearchTerm, filteredNodes, searchResults, viewMode],
  );

  async function handleToggleFollow(
    s: CompatibleScholar | CompatibleCandidate,
  ) {
    const cleanId = normalizeOpenAlexId(s.openAlexId);
    if (busyFollowIds.has(cleanId)) return;
    const isFollowed = Boolean(s.followedAt);

    setBusyFollowIds((prev) => new Set(prev).add(cleanId));
    try {
      const res = await libraryFetch(
        `/api/scholars/${encodeURIComponent(cleanId)}/follow`,
        {
          method: isFollowed ? "DELETE" : "PUT",
          headers: isFollowed
            ? undefined
            : { "Content-Type": "application/json" },
          body: isFollowed
            ? undefined
            : JSON.stringify({
                displayName: s.displayName,
                affiliation: s.affiliation,
                orcid: s.orcid,
                hIndex: s.hIndex,
                worksCount: s.worksCount,
                citedByCount: s.citedByCount,
                topics: s.topics,
              }),
        },
      );
      if (!res.ok) throw new Error("follow toggle failed");
      const updated = followRespSchema.parse(await res.json()).scholar;
      recordFollowState(updated);

      if (searchKey) {
        await mutateSearch(
          (prev) =>
            prev?.map((c) =>
              normalizeOpenAlexId(c.openAlexId) === cleanId
                ? { ...c, ...updated }
                : c,
            ),
          { revalidate: false },
        );
      }
      await mutate(
        (prev) => {
          if (!prev) return prev;
          const exists = prev.nodes.some(
            (x) => normalizeOpenAlexId(x.openAlexId) === cleanId,
          );
          const nextNodes = exists
            ? prev.nodes.map((x) =>
                normalizeOpenAlexId(x.openAlexId) === cleanId ? updated : x,
              )
            : [updated, ...prev.nodes];
          return {
            ...prev,
            nodes: nextNodes,
            missingLinksCount: nextNodes.filter(hasMissingScholarLinks).length,
          };
        },
        { revalidate: false },
      );
      window.dispatchEvent(new Event("folio:scholars-updated"));
      toast(
        updated.followedAt
          ? t("followedToast", { name: updated.displayName })
          : t("unfollowedSimpleToast"),
      );
    } catch {
      toast(t("followUpdateFailedToast"), true);
    } finally {
      setBusyFollowIds((prev) => {
        const next = new Set(prev);
        next.delete(cleanId);
        return next;
      });
    }
  }

  async function handleEnrichAll() {
    if (enrichingAll) return;
    setEnrichingAll(true);
    try {
      const res = await libraryFetch("/api/scholars/enrich-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.status === 404) {
        toast(t("enrichUnavailableToast"), true);
        return;
      }
      if (!res.ok) {
        toast(t("enrichFailedToast"), true);
        return;
      }
      const parsed = enrichAllRespSchema.parse(await res.json());
      await mutate();
      window.dispatchEvent(new Event("folio:scholars-updated"));
      toast(
        t("enrichDoneToast", {
          enriched: parsed.enriched,
          edges: parsed.edgesBuilt,
        }),
      );
    } catch {
      toast(t("enrichFailedToast"), true);
    } finally {
      setEnrichingAll(false);
    }
  }

  async function handleSyncScholars() {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await libraryFetch("/api/scholars/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        toast(t("syncUnavailableToast"), true);
        return;
      }
      const parsed = syncRespSchema.parse(await res.json());
      await mutate();
      toast(
        t("syncDoneToast", {
          scholars: parsed.syncedScholars,
          works: parsed.newWorks,
        }),
      );
    } catch {
      toast(t("syncFailedToast"), true);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <>
      <ToolbarPortal>
        <div className={styles.toolbarRight}>
          <button
            type="button"
            className="secondary"
            disabled={enrichingAll || data?.unavailable}
            onClick={() => void handleEnrichAll()}
          >
            <Sparkles className={enrichingAll ? "animate-spin" : ""} />
            {t("enrichAllBtn")}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={syncing || data?.unavailable}
            onClick={() => void handleSyncScholars()}
          >
            <RefreshCw className={syncing ? "animate-spin" : ""} />
            {t("syncNewWorksBtn")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={data?.unavailable}
            data-add-scholar-btn="true"
            onClick={() => setAddModalOpen(true)}
          >
            <UserPlus />
            {t("addScholarTitle")}
          </button>
        </div>
      </ToolbarPortal>

      {isLoading ? (
        <Loading />
      ) : error ? (
        <Empty
          icon={<Users size={36} className="accent" />}
          title={t("emptyErrorTitle")}
          description={t("emptyErrorDesc")}
        >
          <button
            type="button"
            className="secondary"
            onClick={() => void mutate()}
          >
            {t("retry")}
          </button>
        </Empty>
      ) : data?.unavailable ? (
        <Empty
          icon={<Users size={38} className="accent" />}
          title={t("unavailableTitle")}
          description={t("unavailableDesc")}
        />
      ) : (
        <div className={styles.scroll}>
          <div className={styles.container}>
            <div className={styles.controlsRow}>
              <label className={styles.searchBox}>
                {searching ? (
                  <LoaderCircle size={16} className="animate-spin" />
                ) : (
                  <Search size={16} />
                )}
                <input
                  type="search"
                  aria-label={t("searchScholarsAria")}
                  placeholder={t("searchScholarsPlaceholder")}
                  value={query}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setQuery(nextVal);
                    if (!nextVal.trim()) setDebouncedQuery("");
                  }}
                />
              </label>

              <div
                className={styles.filterPills}
                role="group"
                aria-label={t("filterPillsAria")}
              >
                <button
                  type="button"
                  className={styles.filterPill}
                  aria-pressed={tab === "all"}
                  onClick={() => setTab("all")}
                >
                  {t("filterAllCount", { count: nodes.length })}
                </button>
                <button
                  type="button"
                  className={styles.filterPill}
                  aria-pressed={tab === "followed"}
                  onClick={() => setTab("followed")}
                >
                  {t("filterFollowedCount", { count: followedCount })}
                </button>
                <button
                  type="button"
                  className={`${styles.filterPill} ${styles.filterPillAmber}`}
                  aria-pressed={tab === "missing_links"}
                  onClick={() => setTab("missing_links")}
                >
                  <AlertCircle size={13} />
                  {t("filterMissingLinksCount", { count: missingLinksCount })}
                </button>
                <button
                  type="button"
                  className={styles.filterPill}
                  aria-pressed={tab === "primary"}
                  onClick={() => setTab("primary")}
                >
                  {t("catPrimary")}
                </button>
                <button
                  type="button"
                  className={styles.filterPill}
                  aria-pressed={tab === "general"}
                  onClick={() => setTab("general")}
                >
                  {t("catGeneral")}
                </button>
                {otherCount > 0 && (
                  <button
                    type="button"
                    className={styles.filterPill}
                    aria-pressed={tab === "other"}
                    onClick={() => setTab("other")}
                  >
                    {t("filterOtherCount", { count: otherCount })}
                  </button>
                )}
              </div>

              <div
                className={`tabs ${styles.viewModeTabs}`}
                role="group"
                aria-label={t("graphViewModeAria")}
              >
                <button
                  type="button"
                  aria-pressed={viewMode === "graph"}
                  onClick={() => setViewMode("graph")}
                >
                  {t("modeGraph")}
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "list"}
                  onClick={() => setViewMode("list")}
                >
                  {t("modeList")}
                </button>
              </div>
            </div>

            {viewMode === "graph" ? (
              filteredNodes.length === 0 ? (
                nodes.length === 0 ? (
                  <Empty
                    icon={<Users size={36} className="accent" />}
                    title={t("emptyNoScholarsTitle")}
                    description={t("emptyNoScholarsDesc")}
                  >
                    <button
                      type="button"
                      className="primary"
                      onClick={() => setAddModalOpen(true)}
                    >
                      <UserPlus size={14} aria-hidden="true" />
                      {t("addScholarTitle")}
                    </button>
                  </Empty>
                ) : (
                  <Empty
                    icon={<Users size={36} className="accent" />}
                    title={t("emptyFilteredGraphTitle")}
                    description={t("emptyFilteredGraphDesc")}
                  >
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setTab("all");
                        setQuery("");
                        setDebouncedQuery("");
                      }}
                    >
                      {t("showAllScholarsBtn")}
                    </button>
                  </Empty>
                )
              ) : (
                <ScholarGraph
                  nodes={filteredNodes}
                  edges={edges}
                  enrichingAll={enrichingAll}
                  onEnrichAll={() => void handleEnrichAll()}
                  onSelectNode={(scholar) =>
                    openScholar({
                      openAlexId: normalizeOpenAlexId(scholar.openAlexId),
                      name: scholar.displayName,
                      initialScholar: scholar,
                    })
                  }
                />
              )
            ) : (
              <>
                {activeSearchTerm && (
                  <div className={styles.searchStatus}>
                    <span>
                      {searching
                        ? t("searchingQuery", { query: activeSearchTerm })
                        : t("foundMatchingScholars", {
                            count: visibleList.length,
                            query: activeSearchTerm,
                          })}
                    </span>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setQuery("");
                        setDebouncedQuery("");
                      }}
                    >
                      {t("clearSearchBtn")}
                    </button>
                  </div>
                )}

                {visibleList.length === 0 && !searching ? (
                  <Empty
                    icon={<Users size={36} className="accent" />}
                    title={
                      activeSearchTerm
                        ? t("emptySearchTitle", { query: activeSearchTerm })
                        : tab === "followed"
                          ? t("emptyFollowedTitle")
                          : tab === "missing_links"
                            ? t("emptyAllLinksCompleteTitle")
                            : t("emptyGenericTitle")
                    }
                    description={
                      activeSearchTerm
                        ? t("emptySearchDesc")
                        : t("emptyListDesc")
                    }
                  >
                    {!activeSearchTerm && nodes.length === 0 ? (
                      <button
                        type="button"
                        className="primary"
                        onClick={() => setAddModalOpen(true)}
                      >
                        <UserPlus size={14} aria-hidden="true" />
                        {t("addScholarTitle")}
                      </button>
                    ) : !activeSearchTerm && tab !== "all" ? (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setTab("all")}
                      >
                        {t("browseAllScholarsBtn")}
                      </button>
                    ) : null}
                  </Empty>
                ) : (
                  <div className={styles.grid} data-scholars-grid="true">
                    {visibleList.map((s) => {
                      const cleanId = normalizeOpenAlexId(s.openAlexId);
                      const isFollowed = Boolean(s.followedAt);
                      const isBusy = busyFollowIds.has(cleanId);
                      const missingLinks = hasMissingScholarLinks(s);

                      return (
                        <article
                          key={cleanId}
                          className={styles.card}
                          data-scholar-card={cleanId}
                        >
                          <button
                            type="button"
                            className={styles.cardMain}
                            onClick={() =>
                              openScholar({
                                openAlexId: cleanId,
                                name: s.displayName,
                                initialScholar: "id" in s ? s : undefined,
                              })
                            }
                          >
                            <div className={styles.cardTop}>
                              <div className={styles.avatar} aria-hidden="true">
                                {getMonogram(s.displayName)}
                              </div>
                              <div className={styles.identity}>
                                <span className={styles.name}>
                                  {s.displayName}
                                </span>
                                {s.displayNameZh && (
                                  <span className={styles.nameZh}>
                                    {s.displayNameZh}
                                  </span>
                                )}
                                {s.affiliation && (
                                  <span className={styles.affiliationRow}>
                                    <span className={styles.affiliation}>
                                      {s.affiliation}
                                    </span>
                                    {s.manualFields?.includes(
                                      "institution",
                                    ) && (
                                      <span
                                        className={styles.verifiedBadge}
                                        title={t("verifiedAffiliationTitle")}
                                      >
                                        <CheckCircle2 size={10} />
                                        {t("verifiedBadge")}
                                      </span>
                                    )}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className={styles.linkPillsRow}>
                              {s.homepageUrl ? (
                                <span className={styles.linkBadgeReady}>
                                  <Globe size={11} />
                                  {t("badgeHomepage")}
                                </span>
                              ) : (
                                <span className={styles.linkBadgeMissing}>
                                  {t("badgeMissingHomepage")}
                                </span>
                              )}
                              {s.googleScholarUrl ? (
                                <span className={styles.linkBadgeReady}>
                                  <ExternalLink size={11} />
                                  Scholar
                                </span>
                              ) : (
                                <span className={styles.linkBadgeMissing}>
                                  {t("badgeMissingScholar")}
                                </span>
                              )}
                              {s.orcid && (
                                <span className={styles.linkBadgeReady}>
                                  ORCID
                                </span>
                              )}
                              {s.githubUrl && (
                                <span className={styles.linkBadgeReady}>
                                  GitHub
                                </span>
                              )}
                              {missingLinks && !s.orcid && (
                                <span className={styles.linkBadgeMissing}>
                                  {t("badgeMissingOrcid")}
                                </span>
                              )}
                            </div>

                            {s.topics.length > 0 && (
                              <div className={styles.topics}>
                                {s.topics.slice(0, 3).map((topic) => (
                                  <span key={topic} className={styles.topic}>
                                    {topic}
                                  </span>
                                ))}
                              </div>
                            )}
                          </button>

                          <div className={styles.cardFooter}>
                            <div className={styles.stats}>
                              <div className={styles.stat}>
                                <span className={styles.statValue}>
                                  {formatCompact(s.worksCount)}
                                </span>
                                <span className={styles.statLabel}>
                                  {t("statPapers")}
                                </span>
                              </div>
                              <div className={styles.stat}>
                                <span className={styles.statValue}>
                                  {formatCompact(s.citedByCount)}
                                </span>
                                <span className={styles.statLabel}>
                                  {t("statCitations")}
                                </span>
                              </div>
                              <div className={styles.stat}>
                                <span className={styles.statValue}>
                                  {formatCompact(s.hIndex)}
                                </span>
                                <span className={styles.statLabel}>h-index</span>
                              </div>
                            </div>

                            <button
                              type="button"
                              className={styles.followToggle}
                              data-followed={isFollowed}
                              aria-pressed={isFollowed}
                              disabled={isBusy}
                              onClick={() => void handleToggleFollow(s)}
                            >
                              {isFollowed ? (
                                <>
                                  <Check size={14} />
                                  {t("followed")}
                                </>
                              ) : (
                                <>
                                  <Plus size={14} />
                                  {t("follow")}
                                </>
                              )}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {addModalOpen && (
        <AddScholarModal
          onClose={() => setAddModalOpen(false)}
          onScholarAdded={(created) => {
            recordFollowState(created);
            void mutate(
              (prev) => {
                if (!prev) return prev;
                const cleanId = normalizeOpenAlexId(created.openAlexId);
                const exists = prev.nodes.some(
                  (n) => normalizeOpenAlexId(n.openAlexId) === cleanId,
                );
                const nextNodes = exists
                  ? prev.nodes.map((n) =>
                      normalizeOpenAlexId(n.openAlexId) === cleanId
                        ? created
                        : n,
                    )
                  : [created, ...prev.nodes];
                return {
                  ...prev,
                  nodes: nextNodes,
                  missingLinksCount: nextNodes.filter(hasMissingScholarLinks)
                    .length,
                };
              },
              { revalidate: true },
            );
            window.dispatchEvent(new Event("folio:scholars-updated"));
          }}
          onSelectScholar={(s) =>
            openScholar({
              openAlexId: normalizeOpenAlexId(s.openAlexId),
              name: s.displayName,
            })
          }
        />
      )}
    </>
  );
}
