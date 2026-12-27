"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  BookOpen,
  Check,
  Download,
  FileUp,
  Folder,
  GitBranch,
  Images,
  LayoutGrid,
  List,
  LoaderCircle,
  Plus,
  Search,
  SlidersHorizontal,
  Tag,
  X,
} from "lucide-react";
import { z } from "zod";
import useSWR, { useSWRConfig } from "swr";
import {
  apiError,
  directionList,
  paper,
  paperList,
  paperCount,
  type PaperBatchInput,
  type PaperCollection,
  PAPER_COUNT_URL,
  PAPER_IMPORTANCE,
  venueList,
  type Direction,
  type Paper,
} from "@/shared";
import {
  defaultCriteria,
  libraryCriteria,
  viewId,
  viewResult,
  type ViewResult,
} from "@/shared/library-views";
import { SavedViews, ImportanceFilterSelect } from "./saved-views";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import { libraryFetch, request, useResource } from "../api";
import { saveReturnPoint, readReturnPoint, forgetReturnPoint } from "../reader/return-point";
import { PutAside } from "../desk/controls";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { useWindowedSlice } from "../ui/use-windowed-slice";
import { parseAbstractStructure } from "@/shared/abstract-structure";
import { decodeHtmlEntities } from "@/shared/html-entities";
import { isDegenerateRadarCopy } from "@/shared/radar-copy";
import { formatVenueWithYear } from "../triage/publication";
import { Dialog, Empty, LoadError, Loading, useToast } from "../ui/feedback";
import { ImportancePicker, ImportanceStars } from "../ui/importance-picker";
import { Select } from "../ui/select";
import { ImportModal } from "./import-modal";
import { RelatedDrawer } from "./related-drawer";
import {
  BatchBar,
  CollectionMenu,
  PaperActions,
  PaperGroups,
  copyBibtex,
  downloadCitations,
  readStatuses,
} from "./library-management";
import {
  PDF_FILTER_OPTIONS,
  SORT_FIELD_OPTIONS,
  computeAvailableYears,
  computeDirectionCounts,
  computeImportanceCounts,
  defaultSortDirection,
  filterAndSortLibraryPapers,
  matchedDirectionsOf,
  paperYearOf,
  toggleTableSort,
  type PaperSortField,
  type PdfFilterValue,
  type SortDirection,
} from "./library-query";
import {
  readLibraryState,
  saveLibraryState,
  loadLibraryCollections,
  LibrarySessionChanged,
  scopedRequest,
} from "./library-session";
import { publicationStatus } from "@/shared/publication-status";
import { PaperReview, PublicationHint } from "./paper-review";
import { FigureGalleryView } from "../gallery/figure-gallery-view";
import { fetchGalleryClips } from "../gallery/gallery-api";
import styles from "./library.module.css";

const statusTabs = [["all", "全部"], ...readStatuses] as const;
const VIEW_STORAGE_KEY = "folio-library-view";
const VIEW_CHANGE_EVENT = "folio:library-view-change";

type LibraryViewMode = "compact" | "cards" | "gallery";

function subscribeViewMode(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(VIEW_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(VIEW_CHANGE_EVENT, callback);
  };
}

function readStoredViewMode(): LibraryViewMode {
  try {
    const raw = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (raw === "cards" || raw === "compact" || raw === "gallery") return raw;
  } catch {
    // Ignore storage access failures in restricted environments.
  }
  return "compact";
}

function writeStoredViewMode(mode: LibraryViewMode) {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, mode);
  } catch {
    // Ignore storage write failures.
  }
  window.dispatchEvent(new Event(VIEW_CHANGE_EVENT));
}

const downloadResultSchema = z.strictObject({
  paper,
  pageCount: z.int().positive(),
  parser: z.enum(["mineru", "docling", "pdftotext", "builtin"]),
});

const BOILERPLATE_TLDR = /^论文关注[“"「].+[”"」]。?$/;

function venueIdOf(item: Paper): string | null {
  return typeof item.metadata.venueId === "string"
    ? item.metadata.venueId
    : null;
}

export function venueLabelFallbackOf(item: Paper): string | null {
  for (const key of [
    "venueAbbr",
    "venueName",
    "rawVenue",
    "venue",
    "journal",
    "publicationVenue",
  ] as const) {
    const val = item.metadata[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  if (item.arxivId) return "arXiv";
  const url = (item.externalUrl ?? item.oaPdfUrl ?? "").toLowerCase();
  if (/arxiv\.org/.test(url)) return "arXiv";
  if (/dl\.acm\.org/.test(url)) return "ACM";
  if (/sciencedirect\.com/.test(url)) return "ScienceDirect";
  if (/springer\.com|link\.springer\.com/.test(url)) return "Springer";
  if (/ieeexplore\.ieee\.org/.test(url)) return "IEEE";
  if (/aclanthology\.org/.test(url)) return "ACL Anthology";
  if (/proceedings\.mlr\.press/.test(url)) return "PMLR";
  if (/openreview\.net/.test(url)) return "OpenReview";
  if (/ojs\.aaai\.org|aaai\.org/.test(url)) return "AAAI";
  return null;
}

export type ExcerptSegment = {
  label?: string;
  body: string;
};

const EXCERPT_MARKER_RE =
  /(做法|方法|发现|结论|问题|局限|启发|贡献)\s*[：:]\s*/g;

export function splitLibraryExcerptSegments(raw: string): ExcerptSegment[] {
  const cleaned = decodeHtmlEntities(raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  const matches = [...cleaned.matchAll(EXCERPT_MARKER_RE)];
  if (matches.length === 0) {
    return [{ body: cleaned }];
  }

  const segments: ExcerptSegment[] = [];
  const firstIdx = matches[0]!.index ?? 0;
  if (firstIdx > 0) {
    const lead = cleaned.slice(0, firstIdx).trim();
    if (lead) segments.push({ body: lead });
  }

  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i]!;
    const label = current[1]!;
    const bodyStart = (current.index ?? 0) + current[0].length;
    const bodyEnd =
      i + 1 < matches.length
        ? (matches[i + 1]!.index ?? cleaned.length)
        : cleaned.length;
    const body = cleaned.slice(bodyStart, bodyEnd).trim();
    if (body) {
      segments.push({ label, body });
    }
  }

  return segments.length > 0 ? segments : [{ body: cleaned }];
}

function venueTierOf(item: Paper): string | null {
  const val = item.metadata.venueTier;
  return typeof val === "string" && val.trim() ? val.trim() : null;
}

function pageCountOf(item: Paper): number | null {
  return typeof item.metadata.pageCount === "number"
    ? item.metadata.pageCount
    : null;
}

export function resolveLibraryCardExcerpt(
  item: Pick<Paper, "abstract" | "metadata">,
): ExcerptSegment[] {
  const tldr =
    typeof item.metadata.aiTldr === "string" ? item.metadata.aiTldr.trim() : "";
  if (tldr && !BOILERPLATE_TLDR.test(tldr) && !isDegenerateRadarCopy(tldr)) {
    const segments = splitLibraryExcerptSegments(tldr).filter(
      (seg) => !isDegenerateRadarCopy(seg.body),
    );
    if (segments.length > 0) return segments;
  }
  const transfer =
    typeof item.metadata.aiTransferNote === "string"
      ? item.metadata.aiTransferNote.trim()
      : "";
  if (
    transfer &&
    !BOILERPLATE_TLDR.test(transfer) &&
    !isDegenerateRadarCopy(transfer)
  ) {
    const segments = splitLibraryExcerptSegments(transfer).filter(
      (seg) => !isDegenerateRadarCopy(seg.body),
    );
    if (segments.length > 0) return segments;
  }
  return parseAbstractStructure(item.abstract).sections.flatMap((section) =>
    section.paragraphs.map((body, index) => ({
      label: index === 0 ? section.label : undefined,
      body,
    })),
  );
}

function excerptOf(item: Paper): ExcerptSegment[] {
  return resolveLibraryCardExcerpt(item);
}

function SortableHeaderButton({
  label,
  field,
  activeField,
  sortDir,
  onSort,
}: {
  label: string;
  field: PaperSortField;
  activeField: PaperSortField;
  sortDir: SortDirection;
  onSort: (field: PaperSortField) => void;
}) {
  const active = activeField === field;
  return (
    <button
      type="button"
      className={styles.sortHeaderBtn}
      data-active={active}
      data-sort-header={field}
      data-sort-dir={active ? sortDir : undefined}
      aria-label={`按${label}排序${active ? (sortDir === "desc" ? "（当前降序）" : "（当前升序）") : ""}`}
      onClick={() => onSort(field)}
    >
      <span>{label}</span>
      {active ? (
        sortDir === "desc" ? (
          <ArrowDown size={12} aria-hidden="true" />
        ) : (
          <ArrowUp size={12} aria-hidden="true" />
        )
      ) : (
        <ArrowUpDown
          size={11}
          aria-hidden="true"
          className={styles.sortIdleIcon}
        />
      )}
    </button>
  );
}

export function LibraryView() {
  const { data, error, mutate } = useSWR(
    "/api/collections",
    loadLibraryCollections,
    {
      revalidateOnMount: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      shouldRetryOnError: false,
    },
  );
  const { mutate: revalidate } = useSWRConfig();
  const [cachedScope] = useState(data?.scope);
  const [checked, setChecked] = useState(false);

  // Back navigation may restore a stale route and SWR cache on the same port.
  // Wait for this mount's collections request before reading filters or rows.
  useEffect(() => {
    let active = true;
    let previous = cachedScope;
    let checking = false;
    async function check() {
      if (checking) return;
      checking = true;
      const fresh = await mutate();
      if (!active) return;
      if (previous && fresh && fresh.scope !== previous) {
        // These metadata keys are shared with the workspace.
        await Promise.all([
          revalidate(PAPER_COUNT_URL, undefined),
          revalidate("/api/directions", undefined),
          revalidate("/api/venues", undefined),
        ]);
      }
      previous = fresh?.scope;
      checking = false;
      if (active) setChecked(true);
    }
    // SWR throttles focus events. The engine can restart even inside that window.
    void check();
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    return () => {
      active = false;
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
    };
  }, [cachedScope, mutate, revalidate]);

  // The entire document (including the desk and reader) belongs to the
  // original engine. Never rebind it to a new session or replay its filters.
  const changed = error instanceof LibrarySessionChanged;
  useEffect(() => {
    if (!changed || location.pathname !== "/library" ||
        document.documentElement.dataset.audienceCover ||
        document.querySelector("dialog[open], [contenteditable=true], [data-steward-panel]") ||
        Array.from(document.querySelectorAll("textarea")).some((el) => el.value))
      return;
    location.reload();
  }, [changed]);

  if (changed) return (
    <div role="alert" className="center">
      <p>文库已切换，请先复制未保存的内容，再刷新页面。</p>
      <button type="button" className="secondary" onClick={() => location.reload()}>刷新页面</button>
    </div>
  );
  if (!checked) return <Loading />;
  if (error || !data) return <LoadError retry={() => void mutate()} />;
  return (
    <ScopedLibrary
      key={data.scope}
      scope={data.scope}
      collections={data.collections}
      refreshCollections={mutate}
    />
  );
}

type LibraryProps = {
  scope: string;
  collections: PaperCollection[];
  refreshCollections: () => Promise<unknown>;
};

function ScopedLibrary(props: LibraryProps) {
  const { scope } = props;
  const [selection, setSelection] = useState(() => {
    const ids = new URLSearchParams(window.location.search).getAll("view");
    return { id: ids.length > 1 ? "" : (ids.at(0) ?? null), revision: 0 };
  });
  const { id, revision } = selection;
  const valid = id !== null && viewId.safeParse(id).success;
  const named = useSWR(
    valid ? "/api/papers?view=" + id + "#" + scope : null,
    (path) => scopedRequest(scope, path, viewResult),
    { shouldRetryOnError: false, dedupingInterval: 0 },
  );

  // Detect edits from another window without polling the paper list.
  const { data, mutate } = named;
  const { refreshCollections } = props;
  useEffect(() => {
    if (!data) return;
    const controller = new AbortController();
    const timer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const response = await libraryFetch("/api/library-views", {
          method: "HEAD",
          cache: "no-store",
          headers: { "X-Library-Session": scope },
          signal: controller.signal,
        });
        if (response.status === 403) await refreshCollections();
        else if (
          response.ok &&
          response.headers.get("X-Library-Revision") !== data.revision
        ) {
          await Promise.all([mutate(), refreshCollections()]);
        }
      } catch {
        // Retry the lightweight check when the local engine is available again.
      }
    }, 3000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [data, scope, mutate, refreshCollections]);

  function select(next: string | null) {
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("view", next);
    else url.searchParams.delete("view");
    window.history.replaceState(null, "", url);
    if (next && next === id) void named.mutate();
    setSelection({ id: next, revision: revision + 1 });
  }

  if (id !== null) {
    if (!valid || named.error) {
      return (
        <Empty
          icon={<BookOpen />}
          title="无法打开此视图"
          description="视图可能已删除、来自其他文库或暂时无法读取。"
        >
          {valid && (
            <button className="secondary" onClick={() => void named.mutate()}>
              重试
            </button>
          )}
          <button className="secondary" onClick={() => select(null)}>
            查看全部文献
          </button>
        </Empty>
      );
    }
    if (!named.data) return <Loading />;
  }
  return (
    <LibraryContents
      {...props}
      key={revision + ":" + (named.data?.view.updatedAt ?? "")}
      result={named.data}
      restoreSession={revision === 0}
      selectView={select}
      refreshView={named.mutate}
    />
  );
}

function LibraryContents({
  scope,
  collections,
  refreshCollections,
  restoreSession,
  result,
  selectView,
  refreshView,
}: LibraryProps & {
  restoreSession: boolean;
  result?: ViewResult;
  selectView: (id: string | null) => void;
  refreshView: () => Promise<unknown>;
}) {
  const activeView = result?.view;
  const [origin] = useState(() => {
    if (!restoreSession) return;
    const point = readReturnPoint(scope);
    if (point?.route === "library" && point.view === (activeView?.id ?? null) &&
        point.updated === activeView?.updatedAt) return point;
  });
  const scrollArea = useRef<HTMLDivElement>(null);
  const didRestore = useRef(false);
  const [initial] = useState(
    () =>
      origin?.criteria ?? activeView?.criteria ??
      (restoreSession ? readLibraryState(scope) : defaultCriteria),
  );
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const toast = useToast();

  const viewMode = useSyncExternalStore(
    subscribeViewMode,
    readStoredViewMode,
    () => "compact" as const,
  );
  const compact = viewMode === "compact";
  const gallery = viewMode === "gallery";
  const [galleryTotal, setGalleryTotal] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    if (gallery) return;
    void fetchGalleryClips({ limit: 1 }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setGalleryTotal(res.counts.all);
        }
      })
      .catch(() => {
        // Silent badge fetch: gallery view itself surfaces any errors.
      });
    return () => controller.abort();
  }, [scope, gallery]);

  const [collectionFilter, setCollectionFilter] = useState(
    initial.collectionFilter,
  );
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [reviewTarget, setReviewTarget] = useState<Paper | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Paper | null>(null);
  const [statusFilter, setStatusFilter] = useState(initial.statusFilter);
  const [directionFilter, setDirectionFilter] = useState(initial.directionFilter);
  const [importanceFilter, setImportanceFilter] = useState(
    initial.importanceFilter,
  );
  const [yearFilter, setYearFilter] = useState(initial.yearFilter);
  const [pdfFilter, setPdfFilter] = useState(initial.pdfFilter);
  const [sortField, setSortField] = useState(initial.sortField);
  const [sortDir, setSortDir] = useState(initial.sortDir);
  const [query, setQuery] = useState(initial.query);
  const [search, setSearch] = useState(initial.query.trim());
  const [composing, setComposing] = useState(false);

  const current = useMemo(
    () => ({
      collectionFilter,
      statusFilter,
      directionFilter,
      importanceFilter,
      yearFilter,
      pdfFilter,
      sortField,
      sortDir,
      query,
    }),
    [
      collectionFilter,
      statusFilter,
      directionFilter,
      importanceFilter,
      yearFilter,
      pdfFilter,
      sortField,
      sortDir,
      query,
    ],
  );
  useEffect(() => {
    if (!composing && !activeView) saveLibraryState(scope, current);
  }, [composing, activeView, scope, current]);
  const [showImport, setShowImport] = useState(false);
  const [relatedPaper, setRelatedPaper] = useState<Paper | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [taggingPaperId, setTaggingPaperId] = useState<string | null>(null);
  const [savingDirPaperId, setSavingDirPaperId] = useState<string | null>(null);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const moreFiltersRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreFiltersOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !moreFiltersRef.current?.contains(event.target)
      ) {
        setMoreFiltersOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMoreFiltersOpen(false);
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [moreFiltersOpen]);
  const [editedDirectionPapers, setEditedDirectionPapers] = useState<
    Set<string>
  >(() => new Set());
  const [uploadTargetId, setUploadTargetId] = useState<string | null>(null);

  const tagPopoverRef = useRef<HTMLDivElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (composing || query.trim() === search) return;
    const timer = setTimeout(() => setSearch(query.trim()), 160);
    return () => clearTimeout(timer);
  }, [composing, query, search]);

  useEffect(() => {
    if (!taggingPaperId) return;
    function onDown(e: MouseEvent) {
      if (!tagPopoverRef.current?.contains(e.target as Node)) {
        setTaggingPaperId(null);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setTaggingPaperId(null);
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [taggingPaperId]);

  const draft = useMemo(() => {
    if (!activeView) return;
    const next = { ...current, query: search };
    const changes = libraryCriteria
      .keyof()
      .options.filter(
        (key) =>
          key !== "sortDir" &&
          key !== "sortField" &&
          next[key] !== activeView.criteria[key],
      )
      .map((key) => [key, next[key]]);
    if (changes.length) return Object.fromEntries(changes);
  }, [current, activeView, search]);
  const preview = useSWR(
    draft && activeView
      ? [
          "/api/library-views/" + activeView.id + "/preview",
          scope,
          draft,
          result?.revision,
        ]
      : null,
    ([path, owner, changes]) =>
      scopedRequest(owner, path, viewResult, "POST", changes),
    { shouldRetryOnError: false, keepPreviousData: false },
  );
  const missingGroup =
    collectionFilter && !collections.some((g) => g.id === collectionFilter);
  const papersRes = useSWR(
    activeView || missingGroup
      ? null
      : "/api/papers?q=" + encodeURIComponent(search) + "#" + scope,
    (path) => scopedRequest(scope, path, paperList),
    { shouldRetryOnError: false, keepPreviousData: false },
  );
  const saved = draft ? preview.data : result;
  const paperData = useMemo(
    () => saved?.papers ?? (missingGroup ? [] : papersRes.data),
    [saved, missingGroup, papersRes.data],
  );

  const totalRes = useResource(PAPER_COUNT_URL, paperCount);
  const directionsRes = useResource("/api/directions", directionList);
  const venuesRes = useResource("/api/venues", venueList);

  // A late category row can add height to every card above the reading point.
  const measuringCards = viewMode === "cards" && (directionsRes.isLoading || venuesRes.isLoading);
  useEffect(() => {
    if (!origin || !paperData || didRestore.current || measuringCards || viewMode === "gallery") return;
    const frame = requestAnimationFrame(() => {
      const host = scrollArea.current;
      if (origin.mode !== viewMode) {
        writeStoredViewMode(origin.mode);
        return;
      }
      didRestore.current = true;
      forgetReturnPoint();
      // A user may already be typing by the time the rows finish measuring.
      if (!host || (document.activeElement && document.activeElement !== document.body)) return;
      const id = CSS.escape(origin.item);
      const row = host.querySelector<HTMLElement>(`[data-library-row="${id}"],[data-library-card="${id}"]`);
      if (row) {
        host.scrollTop += row.getBoundingClientRect().top - host.getBoundingClientRect().top - origin.top;
        row.querySelector("a")?.focus({preventScroll:true});
      } else {
        host.scrollTop = origin.scroll;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [origin, paperData, viewMode, measuringCards]);

  function rememberRow(entry: Paper) {
    const host = scrollArea.current;
    const id = CSS.escape(entry.id);
    const row = host?.querySelector<HTMLElement>(`[data-library-row="${id}"],[data-library-card="${id}"]`);
    if (!host || !row) return;
    saveReturnPoint({
      session: scope, route:"library", paper: entry.id, item: entry.id,
      mode: viewMode === "cards" ? "cards" : "compact", view: activeView?.id ?? null, updated:activeView?.updatedAt,
      top:row.getBoundingClientRect().top - host.getBoundingClientRect().top,
      scroll:host.scrollTop, criteria:current,
    });
  }

  function refreshPapers(change?: (list?: Paper[]) => Paper[] | undefined) {
    if (draft) return preview.mutate();
    if (activeView) return refreshView();
    return change ? papersRes.mutate(change, false) : papersRes.mutate();
  }


  const collectionByPaper = useMemo(() => {
    const byPaper = new Map<string, PaperCollection[]>();
    for (const group of collections) {
      for (const paperId of group.paperIds) {
        const assigned = byPaper.get(paperId) ?? [];
        assigned.push(group);
        byPaper.set(paperId, assigned);
      }
    }
    return byPaper;
  }, [collections]);

  const activeCollection = useMemo(
    () => collections.find(({ id }) => id === collectionFilter) ?? null,
    [collections, collectionFilter],
  );

  const activeCollectionPaperIds = useMemo(
    () => (collectionFilter ? new Set(activeCollection?.paperIds ?? []) : null),
    [collectionFilter, activeCollection],
  );

  const directions: Direction[] = useMemo(
    () => directionsRes.data ?? [],
    [directionsRes.data],
  );
  const directionMap = useMemo(
    () => new Map(directions.map((d) => [d.id, d])),
    [directions],
  );
  const venueMap = useMemo(
    () => new Map(venuesRes.data?.map((v) => [v.id, v]) ?? []),
    [venuesRes.data],
  );

  const allPapers = useMemo(() => paperData ?? [], [paperData]);

  const filterCriteria = useMemo(
    () => ({
      statusFilter,
      collectionPaperIds: activeCollectionPaperIds,
      directionFilter,
      importanceFilter,
      yearFilter,
      pdfFilter,
      explicitlyEditedIds: editedDirectionPapers,
    }),
    [
      statusFilter,
      activeCollectionPaperIds,
      directionFilter,
      importanceFilter,
      yearFilter,
      pdfFilter,
      editedDirectionPapers,
    ],
  );

  const directionCounts = useMemo(
    () =>
      saved
        ? new Map(saved.facets.directions)
        : computeDirectionCounts(allPapers, filterCriteria),
    [saved, allPapers, filterCriteria],
  );
  const importanceCounts = useMemo(
    () =>
      saved?.facets.stars ?? computeImportanceCounts(allPapers, filterCriteria),
    [saved, allPapers, filterCriteria],
  );
  const availableYears = useMemo(
    () =>
      saved?.facets.years ?? computeAvailableYears(allPapers, filterCriteria),
    [saved, allPapers, filterCriteria],
  );
  const rows = useMemo(
    () =>
      filterAndSortLibraryPapers(
        allPapers,
        filterCriteria,
        sortField,
        sortDir,
        directionMap,
      ),
    [allPapers, filterCriteria, sortField, sortDir, directionMap],
  );

  const visibleRowIds = useMemo(() => rows.map((item) => item.id), [rows]);
  const originIndex = useMemo(
    () => (origin?.item ? rows.findIndex((item) => item.id === origin.item) : -1),
    [origin, rows],
  );
  const {
    visibleItems: windowedRows,
    hasMore: hasMoreRows,
    loadMore: loadMoreRows,
    sentinelRef: librarySentinelRef,
  } = useWindowedSlice(rows, {
    initialCount: originIndex >= 0 ? Math.max(60, originIndex + 20) : 60,
    stepCount: 60,
    resetKey: `${viewMode}|${sortField}|${sortDir}|${search}|${collectionFilter}|${statusFilter}|${directionFilter}|${importanceFilter}|${yearFilter}|${pdfFilter}|${activeView?.id ?? ""}`,
  });
  const selectedVisibleCount = useMemo(
    () => visibleRowIds.filter((id) => selected.has(id)).length,
    [visibleRowIds, selected],
  );
  const allVisibleSelected =
    visibleRowIds.length > 0 && selectedVisibleCount === visibleRowIds.length;
  const someVisibleSelected =
    selectedVisibleCount > 0 && selectedVisibleCount < visibleRowIds.length;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  function toggleSelection(ids: string[], checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function handleSortFieldChange(nextField: PaperSortField) {
    setSortField(nextField);
    setSortDir(defaultSortDirection(nextField));
  }

  function handleHeaderSort(field: PaperSortField) {
    const next = toggleTableSort(sortField, sortDir, field);
    setSortField(next.field);
    setSortDir(next.dir);
  }

  async function updatePapers(input: PaperBatchInput) {
    if (busyId || batchBusy || savingDirPaperId) return;
    setBatchBusy(true);
    try {
      const updated = await request(
        "/api/papers/batch",
        paperList,
        "PATCH",
        input,
      );
      const byId = new Map(updated.map((row) => [row.id, row]));
      await Promise.all([
        refreshPapers((list) => list?.map((row) => byId.get(row.id) ?? row)),
        input.collection && refreshCollections(),
      ]);
    } catch {
      toast("未能更新论文，请重试", true);
    } finally {
      setBatchBusy(false);
    }
  }

  async function removePaper(entry: Paper) {
    if (busyId || batchBusy || savingDirPaperId) return;
    setBusyId(entry.id);
    try {
      await request(`/api/papers/${entry.id}`, paper, "DELETE");
      toggleSelection([entry.id], false);
      setRemoveTarget(null);
      await Promise.all([
        refreshPapers(),
        refreshCollections(),
        mutate(PAPER_COUNT_URL),
      ]);
      window.dispatchEvent(new Event("folio:papers-changed"));
      toast("已移出收藏");
    } catch {
      toast("未能移出收藏，请重试", true);
    } finally {
      setBusyId(null);
    }
  }

  async function togglePaperDirection(entry: Paper, dirId: string) {
    if (savingDirPaperId || batchBusy || busyId) return;
    const current = matchedDirectionsOf(entry, editedDirectionPapers);
    const exists = current.includes(dirId);
    const nextIds = exists
      ? current.filter((id) => id !== dirId)
      : [...current, dirId];

    setSavingDirPaperId(entry.id);
    try {
      const updated = await request(`/api/papers/${entry.id}`, paper, "PATCH", {
        directionIds: nextIds,
      });
      setEditedDirectionPapers((prev) => {
        const next = new Set(prev);
        next.add(entry.id);
        return next;
      });
      await refreshPapers((list) =>
        list?.map((p) => (p.id === entry.id ? updated : p)),
      );
      const dirName = directionMap.get(dirId)?.name;
      toast(
        exists
          ? dirName
            ? `已移出「${dirName}」`
            : "已移除方向归类"
          : dirName
            ? `已归类至「${dirName}」`
            : "已更新方向归类",
      );
    } catch {
      toast("更新方向归类失败，请重试", true);
    } finally {
      setSavingDirPaperId(null);
    }
  }

  async function triggerDownload(entry: Paper) {
    if (busyId || batchBusy || savingDirPaperId) return;
    setBusyId(entry.id);
    try {
      const result = await request(
        `/api/papers/${entry.id}/download`,
        downloadResultSchema,
        "POST",
        {},
      );
      await refreshPapers((list) =>
        list?.map((p) => (p.id === entry.id ? result.paper : p)),
      );
      toast(`PDF 已就绪（共 ${result.pageCount} 页）`);
    } catch {
      toast("自动下载没成功，可以点「上传 PDF」手动添加", true);
      await refreshPapers();
    } finally {
      setBusyId(null);
    }
  }

  async function triggerUpload(paperId: string, file: File) {
    if (busyId || batchBusy || savingDirPaperId) return;
    setBusyId(paperId);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await libraryFetch(`/api/papers/${paperId}/download`, {
        method: "POST",
        body: form,
      });
      const json = await response.json();
      if (!response.ok) {
        const parsedErr = apiError.safeParse(json);
        throw new Error(
          parsedErr.success ? parsedErr.data.error.message : "上传 PDF 失败",
        );
      }
      const result = downloadResultSchema.parse(json);
      await refreshPapers((list) =>
        list?.map((p) => (p.id === paperId ? result.paper : p)),
      );
      toast(`PDF 已就绪（共 ${result.pageCount} 页）`);
    } catch (error) {
      toast(error instanceof Error && error.message.includes("文库已切换") ? error.message : "上传 PDF 失败，请确认文件是有效的 PDF", true);
    } finally {
      setBusyId(null);
      setUploadTargetId(null);
    }
  }

  const activeChips = useMemo(() => {
    const chips: Array<{
      key: string;
      label: string;
      onRemove: () => void;
    }> = [];
    if (statusFilter !== "all") {
      chips.push({
        key: "status",
        label: readStatuses.find(([value]) => value === statusFilter)![1],
        onRemove: () => setStatusFilter("all"),
      });
    }
    if (collectionFilter) {
      chips.push({
        key: "collection",
        label: `分组：${activeCollection?.name ?? "不可用"}`,
        onRemove: () => setCollectionFilter(""),
      });
    }
    if (directionFilter) {
      const dirName = directionMap.get(directionFilter)?.name ?? "已选类别";
      chips.push({
        key: "direction",
        label: `类别：${dirName}`,
        onRemove: () => setDirectionFilter(""),
      });
    }
    if (importanceFilter !== "all") {
      const meta =
        importanceFilter === "2+" ? null : PAPER_IMPORTANCE[importanceFilter];
      chips.push({
        key: "importance",
        label: meta ? `星级：${meta.stars} ${meta.label}` : "星级：两星以上",
        onRemove: () => setImportanceFilter("all"),
      });
    }
    if (yearFilter !== "all") {
      chips.push({
        key: "year",
        label: `年份：${yearFilter}`,
        onRemove: () => setYearFilter("all"),
      });
    }
    if (pdfFilter !== "all") {
      chips.push({
        key: "pdf",
        label: pdfFilter === "ready" ? "PDF：已有 PDF" : "PDF：缺 PDF",
        onRemove: () => setPdfFilter("all"),
      });
    }
    if (search) {
      chips.push({
        key: "search",
        label: `关键词：${search}`,
        onRemove: () => {
          setQuery("");
          setSearch("");
        },
      });
    }
    return chips;
  }, [
    activeCollection,
    collectionFilter,
    statusFilter,
    directionFilter,
    directionMap,
    importanceFilter,
    yearFilter,
    pdfFilter,
    search,
  ]);

  const hasFilters =
    activeChips.length > 0 || Boolean(query.trim()) || statusFilter !== "all";
  const hasAnyPapers = (totalRes.data?.total ?? allPapers.length) > 0;
  const pendingEmpty = rows.length === 0 && query.trim() !== search;
  const updating = Boolean(busyId || batchBusy || savingDirPaperId);

  function clearFilters() {
    if (activeView) return selectView(null);
    setSortField("saved");
    setSortDir("desc");
    setQuery("");
    setSearch("");
    setCollectionFilter("");
    setStatusFilter("all");
    setDirectionFilter("");
    setImportanceFilter("all");
    setYearFilter("all");
    setPdfFilter("all");
  }

  return (
    <>
      <ToolbarPortal>
        <div className={styles.toolbarControls}>
          <div className={styles.toolbarRight}>
            {!gallery && <label className={"search " + styles.searchWrap}>
              <Search />
              <input
                type="search"
                aria-label="搜索论文"
                maxLength={200}
                placeholder="搜索论文"
                value={query}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={(e) => {
                  setQuery(e.currentTarget.value);
                  setComposing(false);
                }}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>}
            <button
              type="button"
              className="primary"
              onClick={() => setShowImport(true)}
            >
              <Plus />
              添加论文
            </button>
          </div>
        </div>
      </ToolbarPortal>

      <input
        ref={uploadInputRef}
        type="file"
        accept="application/pdf,.pdf"
        aria-label="为论文上传 PDF"
        style={{ display: "none" }}
        onChange={(e) => {
          const picked = e.target.files?.[0];
          if (picked && uploadTargetId) {
            void triggerUpload(uploadTargetId, picked);
          }
          e.target.value = "";
        }}
      />

      {!gallery && <SavedViews
        scope={scope}
        current={{ ...current, query: query.trim() }}
        active={activeView}
        apply={selectView}
        disabled={
          composing || search !== query.trim() || updating || !paperData
        }
        collections={collections}
        directions={directions}
        count={rows.length}
      />}

      {!gallery && (papersRes.error || preview.error) ? (
        <LoadError retry={() => void refreshPapers()} />
      ) : !gallery && (!paperData || pendingEmpty) ? (
        <Loading />
      ) : (
        <>
          <div
            className={styles.controlBar}
            data-library-control-bar="true"
            role="toolbar"
            aria-label="文献筛选与排序"
          >
            {!gallery ? (
              <>
                <div className={styles.controlStatus}>
                  <div className="tabs" role="group" aria-label="阅读状态筛选">
                    {statusTabs.map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={statusFilter === value}
                        onClick={() => setStatusFilter(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className={styles.controlFilters}>
              <CollectionMenu
                groups={collections}
                current={collectionFilter}
                total={totalRes.data?.total ?? allPapers.length}
                onChange={setCollectionFilter}
                refresh={refreshCollections}
              />

              <div data-filter-control="direction">
                <Select
                  size="md"
                  active={Boolean(directionFilter)}
                  wrapperClassName={styles.filterSelectWrap}
                  selectClassName={styles.filterSelectInput}
                  aria-label="按类别筛选"
                  value={directionFilter}
                  onChange={(event) => setDirectionFilter(event.target.value)}
                >
                  <option value="">全部类别</option>
                  {directions.map((dir) => (
                    <option key={dir.id} value={dir.id}>
                      {dir.name}（{directionCounts.get(dir.id) ?? 0}）
                    </option>
                  ))}
                </Select>
              </div>

              <div
                className={styles.desktopOnlyFilter}
                data-filter-control="importance"
              >
                <ImportanceFilterSelect
                  value={importanceFilter}
                  counts={importanceCounts}
                  onChange={setImportanceFilter}
                />
              </div>

              <div
                className={styles.desktopOnlyFilter}
                data-filter-control="year"
              >
                <Select
                  size="md"
                  active={yearFilter !== "all"}
                  wrapperClassName={styles.filterSelectWrap}
                  selectClassName={styles.filterSelectYear}
                  aria-label="按年份筛选"
                  value={yearFilter}
                  onChange={(event) => setYearFilter(event.target.value)}
                >
                  <option value="all">全部年份</option>
                  {availableYears.map(({ year, count }) => (
                    <option key={year} value={year}>
                      {year}（{count}）
                    </option>
                  ))}
                </Select>
              </div>

              <div
                className={styles.desktopOnlyFilter}
                data-filter-control="pdf"
              >
                <Select
                  size="md"
                  active={pdfFilter !== "all"}
                  wrapperClassName={styles.filterSelectWrap}
                  selectClassName={styles.filterSelectPdf}
                  aria-label="按 PDF 状态筛选"
                  value={pdfFilter}
                  onChange={(event) =>
                    setPdfFilter(event.target.value as PdfFilterValue)
                  }
                >
                  {PDF_FILTER_OPTIONS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
              </div>

              <div
                ref={moreFiltersRef}
                className={`${styles.moreFiltersWrap} ${styles.narrowMoreFilter}`}
                data-filter-control="more"
              >
                {(() => {
                  const extraFilterCount =
                    Number(importanceFilter !== "all") +
                    Number(yearFilter !== "all") +
                    Number(pdfFilter !== "all");
                  return (
                    <>
                      <button
                        type="button"
                        className={styles.filterTrigger}
                        aria-label="更多筛选"
                        aria-expanded={moreFiltersOpen}
                        aria-haspopup="true"
                        data-active={extraFilterCount > 0}
                        onClick={() => setMoreFiltersOpen((open) => !open)}
                      >
                        <SlidersHorizontal size={13} aria-hidden="true" />
                        <span>
                          {extraFilterCount > 0
                            ? `筛选 (${extraFilterCount})`
                            : "更多筛选"}
                        </span>
                      </button>
                      {moreFiltersOpen && (
                        <div
                          className={styles.moreFiltersPanel}
                          role="region"
                          aria-label="更多筛选条件"
                        >
                          <label className={styles.moreFilterField}>
                            <span>星级</span>
                            <ImportanceFilterSelect
                              narrow
                              value={importanceFilter}
                              counts={importanceCounts}
                              onChange={setImportanceFilter}
                            />
                          </label>
                          <label className={styles.moreFilterField}>
                            <span>年份</span>
                            <Select
                              size="md"
                              fullWidth
                              active={yearFilter !== "all"}
                              aria-label="按年份筛选"
                              value={yearFilter}
                              onChange={(event) =>
                                setYearFilter(event.target.value)
                              }
                            >
                              <option value="all">全部年份</option>
                              {availableYears.map(({ year, count }) => (
                                <option key={year} value={year}>
                                  {year}（{count}）
                                </option>
                              ))}
                            </Select>
                          </label>
                          <label className={styles.moreFilterField}>
                            <span>PDF 状态</span>
                            <Select
                              size="md"
                              fullWidth
                              active={pdfFilter !== "all"}
                              aria-label="按 PDF 状态筛选"
                              value={pdfFilter}
                              onChange={(event) =>
                                setPdfFilter(
                                  event.target.value as PdfFilterValue,
                                )
                              }
                            >
                              {PDF_FILTER_OPTIONS.map(([value, label]) => (
                                <option key={value} value={value}>
                                  {label}
                                </option>
                              ))}
                            </Select>
                          </label>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>

              <div className={styles.sortGroup} data-filter-control="sort">
                <Select
                  size="md"
                  variant="inline"
                  wrapperClassName={styles.sortSelectWrap}
                  selectClassName={styles.sortSelect}
                  aria-label="排序方式"
                  value={sortField}
                  onChange={(event) =>
                    handleSortFieldChange(
                      event.target.value as PaperSortField,
                    )
                  }
                >
                  {SORT_FIELD_OPTIONS.map(([value, label]) => (
                    <option key={value} value={value}>
                      按{label}
                    </option>
                  ))}
                </Select>
                <button
                  type="button"
                  className={styles.sortDirBtn}
                  data-sort-direction={sortDir}
                  aria-label={
                    sortDir === "desc"
                      ? "当前降序，切换为升序"
                      : "当前升序，切换为降序"
                  }
                  title={
                    sortDir === "desc" ? "降序（点击切换升序）" : "升序（点击切换降序）"
                  }
                  onClick={() =>
                    setSortDir((prev) => (prev === "desc" ? "asc" : "desc"))
                  }
                >
                  {sortDir === "desc" ? (
                    <ArrowDown size={13} aria-hidden="true" />
                  ) : (
                    <ArrowUp size={13} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
              </>
            ) : (
              <div className={styles.galleryBarLead}>
                <Images size={15} className="accent" aria-hidden="true" />
                <span>全库视觉图鉴</span>
              </div>
            )}

            <div className={styles.controlMeta}>
              <span className={styles.countLabel} data-library-count="true">
                {gallery ? `共 ${galleryTotal} 张图表` : `共 ${rows.length} 篇`}
              </span>
              <div className="tabs" role="group" aria-label="文献显示方式">
                <button
                  type="button"
                  aria-label="列表视图"
                  title="列表视图"
                  aria-pressed={compact}
                  onClick={() => writeStoredViewMode("compact")}
                >
                  <List size={15} />
                </button>
                <button
                  type="button"
                  aria-label="卡片视图"
                  title="卡片视图"
                  aria-pressed={viewMode === "cards"}
                  onClick={() => writeStoredViewMode("cards")}
                >
                  <LayoutGrid size={14} />
                </button>
                <button
                  type="button"
                  className={styles.galleryTabBtn}
                  data-library-gallery-tab="true"
                  aria-label="图鉴视图"
                  title="图鉴"
                  aria-pressed={gallery}
                  onClick={() => writeStoredViewMode("gallery")}
                >
                  <Images size={14} aria-hidden="true" />
                  <span>图鉴</span>
                  {galleryTotal > 0 && (
                    <span className={styles.galleryTabBadge}>
                      {galleryTotal > 99 ? "99+" : galleryTotal}
                    </span>
                  )}
                </button>
              </div>
            </div>
          </div>

          {!gallery && (activeChips.length > 0 || activeView) && (
            <div
              className={styles.activeFilterBar}
              data-active-filter-bar="true"
              role="region"
              aria-label="已选筛选条件"
            >
              <div className={styles.activeChips}>
                {activeChips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    className={styles.activeChip}
                    data-active-chip={chip.key}
                    onClick={chip.onRemove}
                  >
                    <span className="truncate">{chip.label}</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={styles.clearAllBtn}
                onClick={clearFilters}
              >
                清空筛选
              </button>
            </div>
          )}

          {gallery ? (
            <FigureGalleryView onTotalChange={setGalleryTotal} />
          ) : !hasAnyPapers && !hasFilters && !activeView ? (
            <Empty
              icon={<BookOpen size={42} className="accent" />}
              title="还没有收藏论文"
              description="在「待审阅」里点收藏，或把论文链接、DOI、PDF 直接添加进来。"
            >
              <div className={styles.emptyActions}>
                <button
                  type="button"
                  className="primary"
                  onClick={() => setShowImport(true)}
                >
                  <Plus />
                  添加论文
                </button>
                <Link className="secondary" href="/triage">
                  前往待审阅
                </Link>
              </div>
            </Empty>
          ) : rows.length === 0 ? (
            <Empty
              icon={<Search size={32} />}
              title="没有符合条件的论文"
              description="试试调整筛选条件、清空筛选或更换搜索词。"
            >
              <button
                type="button"
                className="secondary"
                onClick={clearFilters}
              >
                清空筛选
              </button>
            </Empty>
          ) : compact ? (
            <div className={styles.scrollArea} ref={scrollArea}>
              <div className={styles.tableShell}>
                <div className={styles.tableFrame}>
                  <div
                    className={styles.tableHeader}
                    data-table-header="true"
                    role="row"
                  >
                    <div className={styles.colSelect} data-col="select">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        className={styles.paperCheckbox}
                        aria-label="全选当前列表文献"
                        checked={allVisibleSelected}
                        onChange={(event) =>
                          toggleSelection(visibleRowIds, event.target.checked)
                        }
                      />
                    </div>
                    <div className={styles.colTitle} data-col="title">
                      <SortableHeaderButton
                        label="文献"
                        field="title"
                        activeField={sortField}
                        sortDir={sortDir}
                        onSort={handleHeaderSort}
                      />
                    </div>
                    <div className={styles.colYear} data-col="year">
                      <SortableHeaderButton
                        label="年份"
                        field="year"
                        activeField={sortField}
                        sortDir={sortDir}
                        onSort={handleHeaderSort}
                      />
                    </div>
                    <div className={styles.colCategory} data-col="category">
                      <SortableHeaderButton
                        label="类别"
                        field="direction"
                        activeField={sortField}
                        sortDir={sortDir}
                        onSort={handleHeaderSort}
                      />
                    </div>
                    <div className={styles.colImportance} data-col="importance">
                      <SortableHeaderButton
                        label="星级"
                        field="importance"
                        activeField={sortField}
                        sortDir={sortDir}
                        onSort={handleHeaderSort}
                      />
                    </div>
                    <div className={styles.colStatus} data-col="status">
                      <span>状态</span>
                    </div>
                    <div className={styles.colPdf} data-col="pdf">
                      <span>PDF</span>
                    </div>
                    <div className={styles.colActions} data-col="actions">
                      <span>操作</span>
                    </div>
                  </div>

                  <ol
                    className={styles.tableBody}
                    aria-label="我的文献列表"
                    data-view="compact"
                  >
                    {windowedRows.map((entry) => {
                      const venue = venueMap.get(venueIdOf(entry) ?? "");
                      const pages = pageCountOf(entry);
                      const hasOa = Boolean(entry.oaPdfUrl || entry.arxivId);
                      const venueName =
                        venue?.abbr ??
                        venue?.fullName ??
                        venueLabelFallbackOf(entry) ??
                        "收录文献";
                      const tierLabel = formatVenueTierLabel(
                        venue?.rankValue ?? venueTierOf(entry),
                        venue?.abbr ?? venueName,
                      );
                      const yearText = paperYearOf(entry) ?? "—";
                      const assignedDirIds = matchedDirectionsOf(
                        entry,
                        editedDirectionPapers,
                      );
                      const assignedDirs = assignedDirIds
                        .map((id) => directionMap.get(id))
                        .filter((d): d is Direction => Boolean(d));
                      const primaryDir = assignedDirs[0] ?? null;
                      const assignedGroups =
                        collectionByPaper.get(entry.id) ?? [];
                      const assignedGroupIds = new Set(
                        assignedGroups.map((g) => g.id),
                      );
                      const pdfReady = entry.pdfStatus === "ready";
                      const pdfTooltip = pdfReady
                        ? pages
                          ? `PDF 已就绪 · ${pages} 页`
                          : "PDF 已就绪"
                        : entry.pdfStatus === "failed"
                          ? "缺 PDF（自动下载失败，可在论文操作中上传）"
                          : hasOa
                            ? "缺 PDF（支持自动获取或上传）"
                            : "缺 PDF";

                      return (
                        <li
                          key={entry.id}
                          className={styles.tableRow}
                          data-library-row={entry.id}
                          data-selected={selected.has(entry.id)}
                        >
                          <div className={styles.colSelect} data-col="select">
                            <input
                              type="checkbox"
                              className={styles.paperCheckbox}
                              aria-label={`选择「${entry.title}」`}
                              checked={selected.has(entry.id)}
                              onChange={(event) =>
                                toggleSelection([entry.id], event.target.checked)
                              }
                            />
                          </div>

                          <div className={styles.colTitle} data-col="title">
                            <Link
                              href={`/reader/${entry.id}`} onNavigate={() => rememberRow(entry)}
                              className={styles.rowTitle}
                              title={entry.title}
                            >
                              {entry.title}
                            </Link>
                            <div className={styles.rowSubline}>
                              <PublicationHint paper={entry} onOpen={() => setReviewTarget(entry)} />
                              <span
                                className={styles.rowVenue}
                                title={venueName}
                              >
                                {venueName}
                              </span>
                              {tierLabel && (
                                <span className={styles.rowTier}>
                                  {tierLabel}
                                </span>
                              )}
                              {assignedGroups.slice(0, 2).map((group) => (
                                <button
                                  key={group.id}
                                  type="button"
                                  className={styles.rowGroupTag}
                                  title={`筛选分组「${group.name}」`}
                                  onClick={() => setCollectionFilter(group.id)}
                                >
                                  <Folder size={10} aria-hidden="true" />
                                  <span className="truncate">{group.name}</span>
                                </button>
                              ))}
                              {assignedGroups.length > 2 && (
                                <span
                                  className={styles.rowGroupOverflow}
                                  title={assignedGroups
                                    .map((g) => g.name)
                                    .join("、")}
                                >
                                  +{assignedGroups.length - 2}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className={styles.colYear} data-col="year">
                            <span className={styles.yearText}>{yearText}</span>
                          </div>

                          <div
                            className={styles.colCategory}
                            data-col="category"
                          >
                            {primaryDir ? (
                              <button
                                type="button"
                                className={styles.categoryPill}
                                title={assignedDirs
                                  .map((d) => d.name)
                                  .join(" · ")}
                                onClick={() => setDirectionFilter(primaryDir.id)}
                              >
                                <span className={styles.categoryPillText}>
                                  {primaryDir.name}
                                </span>
                                {assignedDirs.length > 1 && (
                                  <span className={styles.categoryExtra}>
                                    +{assignedDirs.length - 1}
                                  </span>
                                )}
                              </button>
                            ) : (
                              <span className={styles.categoryEmpty}>
                                未分类
                              </span>
                            )}
                          </div>

                          <div
                            className={styles.colImportance}
                            data-col="importance"
                          >
                            <ImportancePicker
                              className={styles.tableStarsBtn}
                              value={entry.importance}
                              disabled={updating}
                              onChoose={(value) =>
                                void updatePapers({
                                  paperIds: [entry.id],
                                  importance: value,
                                })
                              }
                            >
                              <ImportanceStars>
                                {PAPER_IMPORTANCE[entry.importance].stars}
                              </ImportanceStars>
                              <span className="sr-only">
                                {PAPER_IMPORTANCE[entry.importance].label}
                              </span>
                            </ImportancePicker>
                          </div>

                          <div className={styles.colStatus} data-col="status">
                            <Select
                              size="sm"
                              wrapperClassName={styles.tableSelectWrap}
                              selectClassName={styles.tableStatusSelect}
                              aria-label={`更新「${entry.title}」阅读状态`}
                              value={entry.readStatus}
                              disabled={updating}
                              onChange={(event) =>
                                void updatePapers({
                                  paperIds: [entry.id],
                                  readStatus: event.target
                                    .value as Paper["readStatus"],
                                })
                              }
                            >
                              {readStatuses.map(([value, label]) => (
                                <option key={value} value={value}>
                                  {label}
                                </option>
                              ))}
                            </Select>
                          </div>

                          <div className={styles.colPdf} data-col="pdf">
                            <span
                              className={styles.pdfBadge}
                              title={pdfTooltip}
                              data-pdf-ready={pdfReady}
                            >
                              <span
                                className={styles.statusDot}
                                data-state={pdfReady ? "ready" : "none"}
                                aria-hidden="true"
                              />
                              <span className={styles.pdfLabelFull}>
                                {pdfReady ? "已有 PDF" : "未下载"}
                              </span>
                              <span
                                className={styles.pdfLabelCompact}
                                aria-hidden="true"
                              >
                                {pdfReady ? "PDF" : "未下载"}
                              </span>
                            </span>
                          </div>

                          <div className={styles.colActions} data-col="actions">
                            <PutAside source={{paperId:entry.id}} variant="icon" />
                            <Link
                              href={`/reader/${entry.id}`} onNavigate={() => rememberRow(entry)}
                              className={styles.readActionBtn}
                            >
                              精读
                            </Link>
                            <PaperActions
                              onReview={() => setReviewTarget(entry)}
                              disabled={updating}
                              onAsk={() => window.dispatchEvent(new CustomEvent("folio:ask-paper", { detail:entry }))}
                              groups={collections}
                              assignedIds={assignedGroupIds}
                              onOpenRelated={() => setRelatedPaper(entry)}
                              onDownload={!pdfReady && hasOa ? () => void triggerDownload(entry) : undefined}
                              onUpload={() => {setUploadTargetId(entry.id);uploadInputRef.current?.click();}}
                              directions={directions}
                              assignedDirections={assignedDirIds}
                              onDirection={id => void togglePaperDirection(entry,id)}
                              onAddReadingList={() => {
                                void libraryFetch("/api/tasks", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({
                                    kind: "reading",
                                    title: entry.title.slice(0, 300),
                                    paperId: entry.id,
                                  }),
                                })
                                  .then(async (res) => {
                                    if (!res.ok) {
                                      const payload = (await res
                                        .json()
                                        .catch(() => null)) as {
                                        error?: string;
                                      } | null;
                                      throw new Error(
                                        payload?.error ||
                                          "加入精读清单失败，请重试",
                                      );
                                    }
                                    window.dispatchEvent(
                                      new Event("folio:tasks-updated"),
                                    );
                                    toast("已加入精读清单");
                                  })
                                  .catch((err) =>
                                    toast(
                                      err instanceof Error && err.message
                                        ? err.message
                                        : "加入精读清单失败，请重试",
                                      true,
                                    ),
                                  );
                              }}
                              onCopy={() =>
                                void copyBibtex(entry.id)
                                  .then(() => toast("已复制 BibTeX"))
                                  .catch(() =>
                                    toast("复制 BibTeX 失败，请重试", true),
                                  )
                              }
                              onToggleGroup={(collection) =>
                                void updatePapers({
                                  paperIds: [entry.id],
                                  collection,
                                })
                              }
                              onRemove={() => setRemoveTarget(entry)}
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                  {hasMoreRows && (
                    <div
                      ref={librarySentinelRef}
                      className="center"
                      style={{ padding: "14px 0" }}
                      data-library-window-sentinel="true"
                    >
                      <button
                        type="button"
                        className="secondary"
                        onClick={loadMoreRows}
                      >
                        继续加载更多文献（已显示 {windowedRows.length} / {rows.length}）
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className={styles.scrollArea} ref={scrollArea}>
              <ol
                className={styles.list}
                aria-label="我的文献列表"
                data-view="cards"
              >
                {windowedRows.map((entry) => {
                  const venue = venueMap.get(venueIdOf(entry) ?? "");
                  const pages = pageCountOf(entry);
                  const hasOa = Boolean(entry.oaPdfUrl || entry.arxivId);
                  const isBusy = busyId === entry.id;
                  const excerptSegments = excerptOf(entry);
                  const venueName =
                    venue?.abbr ??
                    venue?.fullName ??
                    venueLabelFallbackOf(entry);
                  const venueBadge = formatVenueWithYear(
                    venueName,
                    venue?.kind,
                    entry.publishedAt,
                  );
                  const resolvedVenueLabel = venueBadge.abbr
                    ? venueBadge.label
                    : venueBadge.label
                      ? `收录文献 · ${venueBadge.label}`
                      : "收录文献";
                  const tierLabel = formatVenueTierLabel(
                    venue?.rankValue ?? venueTierOf(entry),
                    venueBadge.abbr ?? venue?.abbr,
                  );
                  const assignedDirIds = matchedDirectionsOf(
                    entry,
                    editedDirectionPapers,
                  );
                  const assignedDirs = assignedDirIds
                    .map((id) => directionMap.get(id))
                    .filter((d): d is Direction => Boolean(d));
                  const assignedGroups = collectionByPaper.get(entry.id) ?? [];
                  const assignedGroupIds = new Set(
                    assignedGroups.map((g) => g.id),
                  );
                  const isTagOpen = taggingPaperId === entry.id;
                  const isSavingDir = savingDirPaperId === entry.id;
                  const pdfReady = entry.pdfStatus === "ready";
                  const pdfLabel = pdfReady
                    ? pages
                      ? `已有 PDF · ${pages} 页`
                      : "已有 PDF"
                    : "缺 PDF";

                  const authorText =
                    entry.authors.length > 4
                      ? `${entry.authors.slice(0, 4).join(", ")} 等 ${entry.authors.length} 人`
                      : entry.authors.join(", ");

                  return (
                    <li
                      key={entry.id}
                      className={styles.card}
                      data-library-card={entry.id}
                      data-selected={selected.has(entry.id)}
                    >
                      <div className={styles.metaRow}>
                        <span className={styles.metaSource}>
                          <input
                            type="checkbox"
                            className={styles.paperCheckbox}
                            aria-label={`选择「${entry.title}」`}
                            checked={selected.has(entry.id)}
                            onChange={(event) =>
                              toggleSelection([entry.id], event.target.checked)
                            }
                          />
                          <span
                            className={styles.venuePill}
                            data-venue-badge="true"
                            data-venue-kind={
                              venueBadge.isConference ? "conference" : "journal"
                            }
                          >
                            {resolvedVenueLabel}
                          </span>
                          {tierLabel && (
                            <span className={styles.tierPill}>{tierLabel}</span>
                          )}
                        </span>
                        <span className={styles.pdfStatus}>
                          <span
                            className={styles.statusDot}
                            data-state={pdfReady ? "ready" : "none"}
                            aria-hidden="true"
                          />
                          {pdfLabel}
                        </span>
                      </div>

                      <Link
                        href={`/reader/${entry.id}`} onNavigate={() => rememberRow(entry)}
                        className={styles.titleLink}
                        title={entry.title}
                      >
                        {entry.title}
                      </Link>
                      <PublicationHint paper={entry} onOpen={() => setReviewTarget(entry)} />
                      {authorText && (
                        <div className={styles.authors}>{authorText}</div>
                      )}

                      <div className={styles.cardMetaStrip}>
                        <ImportancePicker
                          className={styles.importance}
                          value={entry.importance}
                          disabled={updating}
                          onChoose={(value) =>
                            void updatePapers({
                              paperIds: [entry.id],
                              importance: value,
                            })
                          }
                        >
                          <ImportanceStars>
                            {PAPER_IMPORTANCE[entry.importance].stars}
                          </ImportanceStars>
                          <span>{PAPER_IMPORTANCE[entry.importance].label}</span>
                        </ImportancePicker>

                        <PaperGroups
                          groups={collections}
                          assigned={assignedGroups}
                          disabled={updating}
                          onFilter={setCollectionFilter}
                          onChange={(collection) =>
                            void updatePapers({
                              paperIds: [entry.id],
                              collection,
                            })
                          }
                        />
                      </div>

                      {excerptSegments.length > 0 && (
                        <div
                          className={styles.excerptStack}
                          data-library-excerpt="true"
                        >
                          {excerptSegments.map((seg, sIdx) => (
                            <p
                              key={sIdx}
                              className={
                                seg.label ? styles.excerptLine : styles.excerpt
                              }
                            >
                              {seg.label && (
                                <strong className={styles.excerptPrefix}>
                                  {seg.label}：
                                </strong>
                              )}
                              {seg.body}
                            </p>
                          ))}
                        </div>
                      )}

                      {directions.length > 0 && (
                        <div
                          className={styles.cardDirRow}
                          data-paper-directions={entry.id}
                        >
                          <div
                            className="contents"
                            data-assigned-directions={entry.id}
                          >
                            {assignedDirs.map((dir) => (
                              <button
                                key={dir.id}
                                type="button"
                                className={styles.cardDirChip}
                                title={`筛选「${dir.name}」类别`}
                                onClick={() => setDirectionFilter(dir.id)}
                              >
                                <span>{dir.name}</span>
                              </button>
                            ))}
                          </div>

                          <div
                            ref={isTagOpen ? tagPopoverRef : undefined}
                            className={styles.tagPopoverWrap}
                          >
                            <button
                              type="button"
                              className={styles.addDirBtn}
                              aria-expanded={isTagOpen}
                              aria-haspopup="true"
                              disabled={isSavingDir}
                              data-tag-direction-btn={entry.id}
                              onClick={() =>
                                setTaggingPaperId((prev) =>
                                  prev === entry.id ? null : entry.id,
                                )
                              }
                            >
                              {isSavingDir ? (
                                <LoaderCircle
                                  size={12}
                                  className="animate-spin"
                                />
                              ) : (
                                <Tag size={12} />
                              )}
                              <span>+ 归类方向</span>
                            </button>

                            {isTagOpen && (
                              <div
                                className={styles.tagPopover}
                                role="region"
                                aria-label={`为「${entry.title}」归类研究方向`}
                                data-tag-direction-popover={entry.id}
                              >
                                <div className={styles.tagPopoverHeader}>
                                  <span>选择研究方向（可多选）</span>
                                  <span className={styles.tagPopoverCount}>
                                    已选 {assignedDirs.length}
                                  </span>
                                </div>
                                <div className={styles.tagPopoverList}>
                                  {directions.map((dir) => {
                                    const active = assignedDirIds.includes(
                                      dir.id,
                                    );
                                    return (
                                      <button
                                        key={dir.id}
                                        type="button"
                                        className={styles.tagPopoverItem}
                                        aria-pressed={active}
                                        disabled={isSavingDir}
                                        data-tag-option={dir.id}
                                        onClick={() =>
                                          void togglePaperDirection(
                                            entry,
                                            dir.id,
                                          )
                                        }
                                      >
                                        <span className={styles.tagOptionLead}>
                                          <span className="truncate">
                                            {dir.name}
                                          </span>
                                        </span>
                                        {active && <Check size={14} />}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {entry.readProgress > 0 && (
                        <div
                          className={styles.progressTrack}
                          title={`阅读进度 ${Math.round(entry.readProgress)}%`}
                        >
                          <div
                            className={styles.progressFill}
                            style={{
                              width: `${Math.min(100, Math.max(0, entry.readProgress))}%`,
                            }}
                          />
                        </div>
                      )}

                      <div className={styles.actionRow}>
                        <Link href={`/reader/${entry.id}`} onNavigate={() => rememberRow(entry)} className="primary">
                          <BookOpen />
                          精读
                        </Link>

                        <PutAside source={{paperId:entry.id}}/>
                        <button
                          type="button"
                          className="secondary"
                          data-open-related={entry.id}
                          onClick={() => setRelatedPaper(entry)}
                        >
                          <GitBranch />
                          引文脉络
                        </button>

                        {!pdfReady && hasOa && (
                          <button
                            type="button"
                            className="secondary"
                            disabled={isBusy}
                            onClick={() => void triggerDownload(entry)}
                          >
                            {isBusy ? (
                              <LoaderCircle className="animate-spin" />
                            ) : (
                              <Download />
                            )}
                            获取 PDF
                          </button>
                        )}

                        {!pdfReady && (
                          <button
                            type="button"
                            className="secondary"
                            disabled={isBusy}
                            onClick={() => {
                              setUploadTargetId(entry.id);
                              uploadInputRef.current?.click();
                            }}
                          >
                            {isBusy && uploadTargetId === entry.id ? (
                              <LoaderCircle className="animate-spin" />
                            ) : (
                              <FileUp />
                            )}
                            上传 PDF
                          </button>
                        )}

                        <div className={styles.rightActions}>
                          <Select
                            size="sm"
                            aria-label={`更新「${entry.title}」阅读状态`}
                            value={entry.readStatus}
                            disabled={updating}
                            onChange={(event) =>
                              void updatePapers({
                                paperIds: [entry.id],
                                readStatus: event.target
                                  .value as Paper["readStatus"],
                              })
                            }
                          >
                            {readStatuses.map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </Select>
                          <PaperActions
                            onReview={() => setReviewTarget(entry)}
                            disabled={updating}
                            onAsk={() => window.dispatchEvent(new CustomEvent("folio:ask-paper", { detail:entry }))}
                            groups={collections}
                            assignedIds={assignedGroupIds}
                            onAddReadingList={() => {
                              void libraryFetch("/api/tasks", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  kind: "reading",
                                  title: entry.title.slice(0, 300),
                                  paperId: entry.id,
                                }),
                              })
                                .then(async (res) => {
                                  if (!res.ok) {
                                    const payload = (await res
                                      .json()
                                      .catch(() => null)) as {
                                      error?: string;
                                    } | null;
                                    throw new Error(
                                      payload?.error ||
                                        "加入精读清单失败，请重试",
                                    );
                                  }
                                  window.dispatchEvent(
                                    new Event("folio:tasks-updated"),
                                  );
                                  toast("已加入精读清单");
                                })
                                .catch((err) =>
                                  toast(
                                    err instanceof Error && err.message
                                      ? err.message
                                      : "加入精读清单失败，请重试",
                                    true,
                                  ),
                                );
                            }}
                            onCopy={() =>
                              void copyBibtex(entry.id)
                                .then(() => toast("已复制 BibTeX"))
                                .catch(() =>
                                  toast("复制 BibTeX 失败，请重试", true),
                                )
                            }
                            onToggleGroup={(collection) =>
                              void updatePapers({
                                paperIds: [entry.id],
                                collection,
                              })
                            }
                            onRemove={() => setRemoveTarget(entry)}
                          />
                          {entry.externalUrl && (
                            <a
                              href={entry.externalUrl}
                              target="_blank"
                              rel="noreferrer"
                              className={styles.extLink}
                            >
                              看原文
                              <ArrowUpRight />
                            </a>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
              {hasMoreRows && (
                <div
                  ref={librarySentinelRef}
                  className="center"
                  style={{ padding: "14px 0" }}
                  data-library-window-sentinel="true"
                >
                  <button
                    type="button"
                    className="secondary"
                    onClick={loadMoreRows}
                  >
                    继续加载更多文献（已显示 {windowedRows.length} / {rows.length}）
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {!gallery && selected.size > 0 && (
        <BatchBar
          count={selected.size}
          warnings={allPapers.filter(entry => selected.has(entry.id) && publicationStatus(entry).text).length}
          groups={collections}
          disabled={updating}
          onChange={(changes) =>
            void updatePapers({ ...changes, paperIds: [...selected] })
          }
          onExport={(format) =>
            void downloadCitations([...selected], format).catch(() =>
              toast("未能导出引用，请重试", true),
            )
          }
          onClear={() => setSelected(new Set())}
        />
      )}

      {reviewTarget && <PaperReview paper={reviewTarget} scope={scope}
        close={() => setReviewTarget(null)}
        onChange={updated => {
          setReviewTarget(updated);
          void refreshPapers();
          void mutate(`/api/papers/${updated.id}`, updated, false);
        }} />}
      {removeTarget && (
        <Dialog
          title="移出收藏"
          close={() => {
            if (!busyId) setRemoveTarget(null);
          }}
        >
          <p className="muted">
            移出「{removeTarget.title}」？该论文的
            PDF、笔记和高亮也会从文献库删除。
          </p>
          <footer>
            <button
              type="button"
              className="secondary"
              disabled={Boolean(busyId)}
              onClick={() => setRemoveTarget(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="danger"
              disabled={Boolean(busyId)}
              onClick={() => void removePaper(removeTarget)}
            >
              确认移出
            </button>
          </footer>
        </Dialog>
      )}

      {showImport && (
        <ImportModal
          close={() => setShowImport(false)}
          collections={collections}
          onImported={async (imported, openReader) => {
            await Promise.all([
              refreshPapers(),
              refreshCollections(),
              mutate(PAPER_COUNT_URL),
            ]);
            if (openReader) {
              router.push(`/reader/${imported.id}`);
            }
          }}
        />
      )}

      {relatedPaper && (
        <RelatedDrawer
          paper={relatedPaper}
          venues={venuesRes.data ?? []}
          onClose={() => setRelatedPaper(null)}
          onPaperImported={async () => {
            await Promise.all([refreshPapers(), mutate(PAPER_COUNT_URL)]);
          }}
        />
      )}
    </>
  );
}
