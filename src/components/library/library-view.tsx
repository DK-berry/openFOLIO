"use client";
import { ExploreButton } from "../discover/explore";
import { FilterStrip } from "../ui/filter-strip";
import { BusyIcon, StableLabel, useDebouncedValue, useDelayedLoading } from "../ui/timing";
import { Tooltip, SmartTruncate } from "../ui/tooltip";
import { FloatingPanel } from "../ui/floating-panel";
import { localizeStarterDirection } from "../onboarding/topic-direction";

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
  Folder,
  GitBranch,
  Images,
  LayoutGrid,
  List,
  Plus,
  Search,
  SlidersHorizontal,
  Tag,
  X,
} from "lucide-react";
import useSWR, { useSWRConfig } from "swr";
import { useLocale } from "@/i18n/client/provider";
import { notifyArtifactSourceChanged } from "../steward/artifact-copy";
import { useT } from "@/i18n/client/use-t";
import {
  directionList,
  paper,
  paperList,
  paperCount,
  type PaperBatchInput,
  type PaperCollection,
  type PaperImportance,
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
import { fetchPaperPdf, pdfDownloadError, pdfUploadError } from "./pdf-transfer";
import { usePdfProgress } from "./use-pdf-progress";
import { formatVenueTierLabel, storedVenueLabel } from "@/shared/venue-badge";
import { pdfAccess } from "@/shared/pdf-access";
import { libraryFetch, request, useResource } from "../api";
import { saveReturnPoint, readReturnPoint, forgetReturnPoint } from "../reader/return-point";
import { PutAside } from "../desk/controls";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { useWindowedSlice } from "../ui/use-windowed-slice";
import { parseAbstractStructure } from "@/shared/abstract-structure";
import { decodeHtmlEntities } from "@/shared/html-entities";
import { isDegenerateRadarCopy } from "@/shared/radar-copy";
import { formatVenueWithYear, localizeVenueTier } from "../triage/publication";
import { Dialog, Empty, InlineError, ListSkeleton, LoadError, useToast } from "../ui/feedback";
import { ImportancePicker, ImportanceStars } from "../ui/importance-picker";
import { Select } from "../ui/select";
import { ImportModal } from "./import-modal";
import { RelatedDrawer } from "./related-drawer";
import {
  BatchBar,
  CollectionMenu,
  PaperActions,
  PaperGroups,
  READ_STATUS_KEYS,
  copyBibtex,
  downloadCitations,
} from "./library-management";
import {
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

const STATUS_TAB_KEYS = [["all", "statusAll"], ...READ_STATUS_KEYS] as const;
const SORT_FIELD_KEY_LIST: ReadonlyArray<
  readonly [
    PaperSortField,
    "sortSaved" | "sortImportance" | "sortYear" | "sortDirection" | "sortTitle",
  ]
> = [
  ["saved", "sortSaved"],
  ["importance", "sortImportance"],
  ["year", "sortYear"],
  ["direction", "sortDirection"],
  ["title", "sortTitle"],
];
const PDF_FILTER_KEY_LIST: ReadonlyArray<
  readonly [PdfFilterValue, "pdfAll" | "pdfReady" | "pdfNone"]
> = [
  ["all", "pdfAll"],
  ["ready", "pdfReady"],
  ["none", "pdfNone"],
];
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

const BOILERPLATE_TLDR = /^论文关注[“"「].+[”"」]。?$/;

function venueIdOf(item: Paper): string | null {
  return typeof item.metadata.venueId === "string"
    ? item.metadata.venueId
    : null;
}

export function venueLabelFallbackOf(item: Paper): string | null {
  const label = storedVenueLabel(item.metadata);
  if (label) return label;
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
  const t = useT("library");
  const active = activeField === field;
  const ariaLabel = !active
    ? t("sortHeaderAria", { label })
    : sortDir === "desc"
      ? t("sortHeaderDescAria", { label })
      : t("sortHeaderAscAria", { label });
  return (
    <button
      type="button"
      className={styles.sortHeaderBtn}
      data-active={active}
      data-sort-header={field}
      data-sort-dir={active ? sortDir : undefined}
      aria-label={ariaLabel}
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
  const t = useT("library");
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

  const showLoading = useDelayedLoading(!checked);
  if (changed) return (
    <div role="alert" className="center">
      <p>{t("sessionChangedNotice")}</p>
      <button type="button" className="secondary" onClick={() => location.reload()}>{t("refreshPage")}</button>
    </div>
  );
  if (!checked || showLoading) return showLoading ? <ListSkeleton /> : null;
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
  const t = useT("library");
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

  const showLoading = useDelayedLoading(valid && !named.data);
  if (id !== null) {
    if (!valid || named.error) {
      return (
        <Empty
          icon={<BookOpen />}
          title={t("cannotOpenViewTitle")}
          description={t("cannotOpenViewDesc")}
        >
          {valid && (
            <button className="secondary" onClick={() => void named.mutate()}>
              {t("retry")}
            </button>
          )}
          <button className="secondary" onClick={() => select(null)}>
            {t("viewAllPapers")}
          </button>
        </Empty>
      );
    }
    if (!named.data || showLoading) return showLoading ? <ListSkeleton /> : null;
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
  const t = useT("library");
  const tCore = useT("core");
  const { locale, nowMs } = useLocale();
  const importanceLabel = (value: PaperImportance) =>
    tCore((["reference", "important", "mustRead"] as const)[value - 1]);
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
  const [failedChange, setFailedChange] = useState<PaperBatchInput>();
  const [removeFailed, setRemoveFailed] = useState(false);
  const [transferError, setTransferError] = useState<{ message: string; retry: () => void }>();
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
  const [composing, setComposing] = useState(false);
  const debounced = useDebouncedValue(query.trim(), 160, composing);
  const search = query || composing ? debounced : "";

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
  const [importMode, setImportMode] = useState<"pdf" | "search" | null>(() =>
    new URLSearchParams(window.location.search).get("import") === "pdf" ? "pdf" : null,
  );
  useEffect(() => {
    if (importMode !== "pdf") return;
    // Consume this one-shot request without changing a saved view or the back stack.
    const url = new URL(window.location.href);
    url.searchParams.delete("import");
    window.history.replaceState(null, "", url);
  }, [importMode]);
  const [relatedPaper, setRelatedPaper] = useState<Paper | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failedTag, setFailedTag] = useState<{ paper: string; direction: string }>();
  const [taggingPaperId, setTaggingPaperId] = useState<string | null>(null);
  const [savingDirPaperId, setSavingDirPaperId] = useState<string | null>(null);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const moreFiltersRef = useRef<HTMLDivElement>(null);

  const [editedDirectionPapers, setEditedDirectionPapers] = useState<
    Set<string>
  >(() => new Set());
  const [uploadTargetId, setUploadTargetId] = useState<string | null>(null);

  const tagPopoverRef = useRef<HTMLButtonElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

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
  // Saved views already follow library revisions.
  usePdfProgress(papersRes.data, scope, papersRes.mutate);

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
    () => (directionsRes.data ?? []).map((dir) => ({
      ...dir,
      name: localizeStarterDirection(dir, locale).name,
    })),
    [directionsRes.data, locale],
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
    setFailedChange(undefined);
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
      setFailedChange(input);
    } finally {
      setBatchBusy(false);
    }
  }

  async function removePaper(entry: Paper) {
    if (busyId || batchBusy || savingDirPaperId) return;
    setRemoveFailed(false);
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
      toast(t("toastRemoved"));
    } catch {
      setRemoveFailed(true);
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

    setFailedTag(undefined);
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
            ? t("toastRemovedFromDir", { name: dirName })
            : t("toastRemovedDirGeneric")
          : dirName
            ? t("toastAddedToDir", { name: dirName })
            : t("toastUpdatedDirGeneric"),
      );
    } catch {
      setFailedTag({ paper: entry.id, direction: dirId });
    } finally {
      setSavingDirPaperId(null);
    }
  }

  async function triggerDownload(entry: Paper) {
    if (busyId || batchBusy || savingDirPaperId) return;
    setBusyId(entry.id);
    setTransferError(undefined);
    try {
      const result = await fetchPaperPdf(entry.id);
      await refreshPapers((list) =>
        list?.map((p) => (p.id === entry.id ? result.paper : p)),
      );
      notifyArtifactSourceChanged({ paperId: entry.id, reason: "attachment_changed" });
      toast(t("toastPdfReady", { count: result.pageCount }));
    } catch (error) {
      setTransferError({ message: pdfDownloadError(error), retry: () => void triggerDownload(entry) });
      await refreshPapers();
    } finally {
      setBusyId(null);
    }
  }

  async function triggerUpload(paperId: string, file: File) {
    if (busyId || batchBusy || savingDirPaperId) return;
    setBusyId(paperId);
    setTransferError(undefined);
    try {
      const result = await fetchPaperPdf(paperId, file);
      await refreshPapers((list) =>
        list?.map((p) => (p.id === paperId ? result.paper : p)),
      );
      notifyArtifactSourceChanged({ paperId, reason: "attachment_changed" });
      toast(t("toastPdfReady", { count: result.pageCount }));
    } catch (error) {
      setTransferError({
        message: pdfUploadError(error),
        retry: () => { setUploadTargetId(paperId); uploadInputRef.current?.click(); },
      });
      await refreshPapers();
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
      const match = READ_STATUS_KEYS.find(([value]) => value === statusFilter);
      if (match) {
        chips.push({
          key: "status",
          label: t(match[1]),
          onRemove: () => setStatusFilter("all"),
        });
      }
    }
    if (collectionFilter) {
      chips.push({
        key: "collection",
        label: t("chipCollection", {
          name: activeCollection?.name ?? t("unavailableFallback"),
        }),
        onRemove: () => setCollectionFilter(""),
      });
    }
    if (directionFilter) {
      const dirName =
        directionMap.get(directionFilter)?.name ??
        t("selectedDirectionFallback");
      chips.push({
        key: "direction",
        label: t("chipDirection", { name: dirName }),
        onRemove: () => setDirectionFilter(""),
      });
    }
    if (importanceFilter !== "all") {
      const meta =
        importanceFilter === "2+" ? null : PAPER_IMPORTANCE[importanceFilter];
      chips.push({
        key: "importance",
        label:
          meta && importanceFilter !== "2+"
            ? t("chipImportance", {
                stars: meta.stars,
                label: tCore(
                  (["reference", "important", "mustRead"] as const)[
                    importanceFilter - 1
                  ],
                ),
              })
            : t("chipImportance2Plus"),
        onRemove: () => setImportanceFilter("all"),
      });
    }
    if (yearFilter !== "all") {
      chips.push({
        key: "year",
        label: t("chipYear", { year: yearFilter }),
        onRemove: () => setYearFilter("all"),
      });
    }
    if (pdfFilter !== "all") {
      chips.push({
        key: "pdf",
        label: pdfFilter === "ready" ? t("chipPdfReady") : t("chipPdfNone"),
        onRemove: () => setPdfFilter("all"),
      });
    }
    if (search) {
      chips.push({
        key: "search",
        label: t("chipSearch", { query: search }),
        onRemove: () => {
          setQuery("");
        },
      });
    }
    return chips;
  }, [
    t,
    tCore,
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
  const waiting = !gallery && (!paperData || pendingEmpty);
  const showSkeleton = useDelayedLoading(waiting);
  const showTransfer = useDelayedLoading(Boolean(busyId));

  function clearFilters() {
    if (activeView) return selectView(null);
    setSortField("saved");
    setSortDir("desc");
    setQuery("");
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
            {!gallery && <ExploreButton query={query} />}
            {!gallery && <label className={"search " + styles.searchWrap}>
              <Search />
              <input
                type="search"
                aria-label={t("searchPlaceholder")}
                maxLength={200}
                placeholder={t("searchPlaceholder")}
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
              onClick={() => setImportMode("search")}
            >
              <Plus />
              {t("addPaper")}
            </button>
          </div>
        </div>
      </ToolbarPortal>

      <input
        ref={uploadInputRef}
        type="file"
        accept="application/pdf,.pdf"
        aria-label={t("uploadPdfAria")}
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

      {failedChange && (
        <InlineError message={t("toastUpdateFailed")} disabled={updating} retry={() => void updatePapers(failedChange)} />
      )}
      {transferError && <InlineError {...transferError} disabled={updating} />}
      {!gallery && (papersRes.error || preview.error) ? (
        <LoadError retry={() => void refreshPapers()} />
      ) : (
        <>
          <div
            className={styles.controlBar}
            data-library-control-bar="true"
            role="toolbar"
            aria-label={t("toolbarAria")}
          >
            {!gallery ? (
              <>
                <div className={styles.controlStatus}>
                  <div
                    className="tabs"
                    role="group"
                    aria-label={t("readStatusFilterAria")}
                  >
                    {STATUS_TAB_KEYS.map(([value, labelKey]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={statusFilter === value}
                        onClick={() => setStatusFilter(value)}
                      >
                        <StableLabel>{t(labelKey)}</StableLabel>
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
                  searchable={directions.length > 6}
                  active={Boolean(directionFilter)}
                  wrapperClassName={styles.filterSelectWrap}
                  selectClassName={styles.filterSelectInput}
                  aria-label={t("directionFilterAria")}
                  value={directionFilter}
                  onChange={(event) => setDirectionFilter(event.target.value)}
                >
                  <option value="">{t("allDirections")}</option>
                  {directions.map((dir) => (
                    <option key={dir.id} value={dir.id}>
                      {t("optionWithCount", {
                        name: dir.name,
                        count: directionCounts.get(dir.id) ?? 0,
                      })}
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
                  searchable={availableYears.length > 6}
                  active={yearFilter !== "all"}
                  wrapperClassName={styles.filterSelectWrap}
                  selectClassName={styles.filterSelectYear}
                  aria-label={t("yearFilterAria")}
                  value={yearFilter}
                  onChange={(event) => setYearFilter(event.target.value)}
                >
                  <option value="all">{t("allYears")}</option>
                  {availableYears.map(({ year, count }) => (
                    <option key={year} value={year}>
                      {t("optionWithCount", { name: year, count })}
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
                  aria-label={t("pdfFilterAria")}
                  value={pdfFilter}
                  onChange={(event) =>
                    setPdfFilter(event.target.value as PdfFilterValue)
                  }
                >
                  {PDF_FILTER_KEY_LIST.map(([value, labelKey]) => (
                    <option key={value} value={value}>
                      {t(labelKey)}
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
                        aria-label={t("moreFiltersAria")}
                        aria-expanded={moreFiltersOpen}
                        aria-haspopup="true"
                        data-active={extraFilterCount > 0}
                        onClick={() => setMoreFiltersOpen((open) => !open)}
                      >
                        <SlidersHorizontal size={13} aria-hidden="true" />
                        <span>
                          {extraFilterCount > 0
                            ? t("moreFiltersActive", {
                                count: extraFilterCount,
                              })
                            : t("moreFiltersButton")}
                        </span>
                      </button>
                      {moreFiltersOpen && (
                        <FloatingPanel
                          anchor={moreFiltersRef}
                          align="end"
                          onDismiss={() => setMoreFiltersOpen(false)}
                          className={styles.moreFiltersPanel}
                          role="region"
                          aria-label={t("moreFiltersPanelAria")}
                        >
                          <label className={styles.moreFilterField}>
                            <span>{t("colImportance")}</span>
                            <ImportanceFilterSelect
                              narrow
                              value={importanceFilter}
                              counts={importanceCounts}
                              onChange={setImportanceFilter}
                            />
                          </label>
                          <label className={styles.moreFilterField}>
                            <span>{t("yearLabel")}</span>
                            <Select
                              size="md"
                              fullWidth
                              active={yearFilter !== "all"}
                              aria-label={t("yearFilterAria")}
                              value={yearFilter}
                              onChange={(event) =>
                                setYearFilter(event.target.value)
                              }
                            >
                              <option value="all">{t("allYears")}</option>
                              {availableYears.map(({ year, count }) => (
                                <option key={year} value={year}>
                                  {t("optionWithCount", { name: year, count })}
                                </option>
                              ))}
                            </Select>
                          </label>
                          <label className={styles.moreFilterField}>
                            <span>{t("pdfStatusLabel")}</span>
                            <Select
                              size="md"
                              fullWidth
                              active={pdfFilter !== "all"}
                              aria-label={t("pdfFilterAria")}
                              value={pdfFilter}
                              onChange={(event) =>
                                setPdfFilter(
                                  event.target.value as PdfFilterValue,
                                )
                              }
                            >
                              {PDF_FILTER_KEY_LIST.map(([value, labelKey]) => (
                                <option key={value} value={value}>
                                  {t(labelKey)}
                                </option>
                              ))}
                            </Select>
                          </label>
                        </FloatingPanel>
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
                  aria-label={t("sortByAria")}
                  value={sortField}
                  onChange={(event) =>
                    handleSortFieldChange(
                      event.target.value as PaperSortField,
                    )
                  }
                >
                  {SORT_FIELD_KEY_LIST.map(([value, labelKey]) => (
                    <option key={value} value={value}>
                      {t("sortByOption", { label: t(labelKey) })}
                    </option>
                  ))}
                </Select>
                <button
                  type="button"
                  className={styles.sortDirBtn}
                  data-sort-direction={sortDir}
                  aria-label={
                    sortDir === "desc"
                      ? t("sortDescSwitchAria")
                      : t("sortAscSwitchAria")
                  }
                  title={
                    sortDir === "desc" ? t("sortDescTitle") : t("sortAscTitle")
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
                <span>{t("galleryHeaderTitle")}</span>
              </div>
            )}

            <div className={styles.controlMeta}>
              <span className={styles.countLabel} data-library-count="true">
                {gallery
                  ? t("galleryCount", { count: galleryTotal })
                  : t("papersCount", { count: rows.length })}
              </span>
              <div className="tabs" role="group" aria-label={t("displayModeAria")}>
                <Tooltip text={t("listView")}>
                  <button
                    type="button"
                    aria-label={t("listView")}
                    aria-pressed={compact}
                    onClick={() => writeStoredViewMode("compact")}
                  >
                    <List size={15} />
                  </button>
                </Tooltip>
                <Tooltip text={t("cardView")}>
                  <button
                    type="button"
                    aria-label={t("cardView")}
                    aria-pressed={viewMode === "cards"}
                    onClick={() => writeStoredViewMode("cards")}
                  >
                    <LayoutGrid size={14} />
                  </button>
                </Tooltip>
                <button
                  type="button"
                  className={styles.galleryTabBtn}
                  data-library-gallery-tab="true"
                  aria-label={t("galleryView")}
                  aria-pressed={gallery}
                  onClick={() => writeStoredViewMode("gallery")}
                >
                  <Images size={14} aria-hidden="true" />
                  <span>{t("galleryTab")}</span>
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
              aria-label={t("activeFiltersAria")}
            >
              <FilterStrip className={styles.activeChips} label={t("activeFiltersAria")}>
                {activeChips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    className={styles.activeChip}
                    data-active-chip={chip.key}
                    onClick={chip.onRemove}
                  >
                    <SmartTruncate text={chip.label} />
                    <X size={12} aria-hidden="true" />
                  </button>
                ))}
              </FilterStrip>
              <button
                type="button"
                className={styles.clearAllBtn}
                onClick={clearFilters}
              >
                {t("clearFilters")}
              </button>
            </div>
          )}

          {waiting || showSkeleton ? (
            showSkeleton ? <ListSkeleton /> : null
          ) : gallery ? (
            <FigureGalleryView onTotalChange={setGalleryTotal} />
          ) : !hasAnyPapers && !hasFilters && !activeView ? (
            <Empty
              icon={<BookOpen size={42} className="accent" />}
              variant="preview"
              title={t("emptyLibraryTitle")}
              description={t("emptyLibraryDesc")}
            >
              <div className={styles.emptyActions}>
                <button
                  type="button"
                  className="primary"
                  onClick={() => setImportMode("search")}
                >
                  <Plus />
                  {t("addPaper")}
                </button>
                <Link className="secondary" href="/triage">
                  {t("goToTriage")}
                </Link>
              </div>
            </Empty>
          ) : rows.length === 0 ? (
            <Empty
              icon={<Search size={32} />}
              variant={compact ? "rows" : "icon"}
              title={t("noMatchingTitle")}
              description={t("noMatchingDesc")}
            >
              <button
                type="button"
                className="secondary"
                onClick={clearFilters}
              >
                {t("clearFilters")}
              </button>
            </Empty>
          ) : compact ? (
            <div className={styles.scrollArea + " folio-reveal"} ref={scrollArea}>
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
                        aria-label={t("selectAllAria")}
                        checked={allVisibleSelected}
                        onChange={(event) =>
                          toggleSelection(visibleRowIds, event.target.checked)
                        }
                      />
                    </div>
                    <div className={styles.colTitle} data-col="title">
                      <SortableHeaderButton
                        label={t("colPaper")}
                        field="title"
                        activeField={sortField}
                        sortDir={sortDir}
                        onSort={handleHeaderSort}
                      />
                    </div>
                    <div className={styles.colYear} data-col="year">
                      <SortableHeaderButton
                        label={t("colYear")}
                        field="year"
                        activeField={sortField}
                        sortDir={sortDir}
                        onSort={handleHeaderSort}
                      />
                    </div>
                    <div className={styles.colCategory} data-col="category">
                      <SortableHeaderButton
                        label={t("colCategory")}
                        field="direction"
                        activeField={sortField}
                        sortDir={sortDir}
                        onSort={handleHeaderSort}
                      />
                    </div>
                    <div className={styles.colImportance} data-col="importance">
                      <SortableHeaderButton
                        label={t("colImportance")}
                        field="importance"
                        activeField={sortField}
                        sortDir={sortDir}
                        onSort={handleHeaderSort}
                      />
                    </div>
                    <div className={styles.colStatus} data-col="status">
                      <span>{t("colStatus")}</span>
                    </div>
                    <div className={styles.colPdf} data-col="pdf">
                      <span>{t("colPdf")}</span>
                    </div>
                    <div className={styles.colActions} data-col="actions">
                      <span>{t("colActions")}</span>
                    </div>
                  </div>

                  <ol
                    className={styles.tableBody}
                    aria-label={t("myLibraryListAria")}
                    data-view="compact"
                  >
                    {windowedRows.map((entry) => {
                      const venue = venueMap.get(venueIdOf(entry) ?? "");
                      const pages = pageCountOf(entry);
                      const canDownload = pdfAccess(entry) !== null;
                      const venueName =
                        venue?.abbr ??
                        venue?.fullName ??
                        venueLabelFallbackOf(entry) ??
                        t("collectedPaperFallback");
                      const tierLabel = localizeVenueTier(
                        formatVenueTierLabel(
                          venue?.rankValue ?? venueTierOf(entry),
                          venue?.abbr ?? venueName,
                        ),
                        locale,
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
                      const downloading = entry.pdfStatus === "downloading";
                      const pdfTooltip = downloading ? t("pdfFetching") : pdfReady
                        ? pages
                          ? t("pdfReadyPagesTooltip", { count: pages })
                          : t("pdfReadyTooltip")
                        : entry.pdfStatus === "failed"
                          ? t("pdfFailedTooltip")
                          : canDownload
                            ? t("pdfOaTooltip")
                            : t("pdfMissingTooltip");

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
                              aria-label={t("selectPaperAria", {
                                title: entry.title,
                              })}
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
                            >
                              <SmartTruncate text={entry.title} />
                            </Link>
                            <div className={styles.rowSubline}>
                              <PublicationHint paper={entry} onOpen={() => setReviewTarget(entry)} />
                              <SmartTruncate className={styles.rowVenue} text={venueName} />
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
                                  title={t("filterCollectionTitle", {
                                    name: group.name,
                                  })}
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
                                    .join(locale === "en-US" ? ", " : "、")}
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
                                {t("uncategorized")}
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
                                {importanceLabel(entry.importance)}
                              </span>
                            </ImportancePicker>
                          </div>

                          <div className={styles.colStatus} data-col="status">
                            <Select
                              size="sm"
                              wrapperClassName={styles.tableSelectWrap}
                              selectClassName={styles.tableStatusSelect}
                              aria-label={t("updateReadStatusAria", {
                                title: entry.title,
                              })}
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
                              {READ_STATUS_KEYS.map(([value, labelKey]) => (
                                <option key={value} value={value}>
                                  {t(labelKey)}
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
                                {downloading ? t("pdfFetching") : pdfReady
                                  ? t("pdfBadgeReady")
                                  : t("pdfBadgeNone")}
                              </span>
                              <span
                                className={styles.pdfLabelCompact}
                                aria-hidden="true"
                              >
                                {downloading ? t("pdfFetching") : pdfReady
                                  ? t("pdfBadgeReadyShort")
                                  : t("pdfBadgeNoneShort")}
                              </span>
                            </span>
                          </div>

                          <div className={styles.colActions} data-col="actions">
                            <PutAside source={{paperId:entry.id}} variant="icon" />
                            <Link
                              href={`/reader/${entry.id}`} onNavigate={() => rememberRow(entry)}
                              className={styles.readActionBtn}
                            >
                              {t("deepRead")}
                            </Link>
                            <PaperActions
                              onReview={() => setReviewTarget(entry)}
                              disabled={updating}
                              onAsk={() => window.dispatchEvent(new CustomEvent("folio:ask-paper", { detail:entry }))}
                              groups={collections}
                              assignedIds={assignedGroupIds}
                              onOpenRelated={() => setRelatedPaper(entry)}
                              onDownload={!pdfReady && !downloading && canDownload ? () => void triggerDownload(entry) : undefined}
                              onUpload={pdfReady ? undefined : () => {
                                setUploadTargetId(entry.id);
                                uploadInputRef.current?.click();
                              }}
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
                                          t("toastAddReadingListFailed"),
                                      );
                                    }
                                    window.dispatchEvent(
                                      new Event("folio:tasks-updated"),
                                    );
                                    toast(t("toastAddedReadingList"));
                                  })
                                  .catch((err) =>
                                    toast(
                                      err instanceof Error && err.message
                                        ? err.message
                                        : t("toastAddReadingListFailed"),
                                      true,
                                    ),
                                  );
                              }}
                              onCopy={() =>
                                void copyBibtex(entry.id)
                                  .then(() => toast(t("toastCopiedBibtex")))
                                  .catch(() =>
                                    toast(t("toastCopyBibtexFailed"), true),
                                  )
                              }
                              onToggleGroup={(collection) =>
                                void updatePapers({
                                  paperIds: [entry.id],
                                  collection,
                                })
                              }
                              onRemove={() => { setRemoveFailed(false); setRemoveTarget(entry); }}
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
                        {t("loadMorePapers", {
                          shown: windowedRows.length,
                          total: rows.length,
                        })}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className={styles.scrollArea + " folio-reveal"} ref={scrollArea}>
              <ol
                className={styles.list}
                aria-label={t("myLibraryListAria")}
                data-view="cards"
              >
                {windowedRows.map((entry) => {
                  const venue = venueMap.get(venueIdOf(entry) ?? "");
                  const pages = pageCountOf(entry);
                  const canDownload = pdfAccess(entry) !== null;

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
                      ? t("collectedPaperWithYear", { year: venueBadge.label })
                      : t("collectedPaperFallback");
                  const tierLabel = localizeVenueTier(
                    formatVenueTierLabel(
                      venue?.rankValue ?? venueTierOf(entry),
                      venueBadge.abbr ?? venue?.abbr,
                    ),
                    locale,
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
                  const downloading = entry.pdfStatus === "downloading";
                  const pdfLabel = downloading ? t("pdfFetching") : pdfReady
                    ? pages
                      ? t("pdfCardReadyPages", { count: pages })
                      : t("pdfCardReady")
                    : t("pdfCardMissing");

                  const authorText =
                    entry.authors.length > 4
                      ? t("authorsEtAl", {
                          authors: entry.authors.slice(0, 4).join(", "),
                          count: entry.authors.length,
                        })
                      : entry.authors.join(", ");

                  return (
                    <li
                      key={entry.id}
                      className={styles.card}
                      data-library-card={entry.id}
                      data-selected={selected.has(entry.id)}
                      data-folio-card=""
                    >
                      <div className={styles.metaRow}>
                        <span className={styles.metaSource}>
                          <input
                            type="checkbox"
                            className={styles.paperCheckbox}
                            aria-label={t("selectPaperAria", {
                              title: entry.title,
                            })}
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
                          {showTransfer && busyId === entry.id ? t("pdfFetching") : pdfLabel}
                        </span>
                      </div>

                      <Link
                        href={`/reader/${entry.id}`} onNavigate={() => rememberRow(entry)}
                        className={styles.titleLink}
                      >
                        {entry.title}
                      </Link>
                      <PublicationHint paper={entry} onOpen={() => setReviewTarget(entry)} />
                      {authorText && (
                        <SmartTruncate text={authorText} className={styles.authors} />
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
                          <span>{importanceLabel(entry.importance)}</span>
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
                                  {seg.label}
                                  {locale === "en-US" ? ": " : "："}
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
                                title={t("filterDirectionTitle", {
                                  name: dir.name,
                                })}
                                onClick={() => setDirectionFilter(dir.id)}
                              >
                                <span>{dir.name}</span>
                              </button>
                            ))}
                          </div>

                          <div className={styles.tagPopoverWrap}>
                            <button
                              ref={isTagOpen ? tagPopoverRef : undefined}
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
                              <BusyIcon pending={isSavingDir}><Tag size={12} /></BusyIcon>
                              <span>{t("addDirectionBtn")}</span>
                            </button>

                            {isTagOpen && (
                              <FloatingPanel
                                anchor={tagPopoverRef}
                                align="start"
                                onDismiss={() => setTaggingPaperId(null)}
                                className={styles.tagPopover}
                                role="region"
                                aria-label={t("tagDirectionPopoverAria", {
                                  title: entry.title,
                                })}
                                data-tag-direction-popover={entry.id}
                              >
                                <div className={styles.tagPopoverHeader}>
                                  <span>{t("chooseDirectionsHint")}</span>
                                  <span className={styles.tagPopoverCount}>
                                    {t("selectedCount", {
                                      count: assignedDirs.length,
                                    })}
                                  </span>
                                </div>
                                {failedTag?.paper === entry.id && (
                                  <InlineError
                                    message={t("toastDirFailed")}
                                    retry={() => void togglePaperDirection(entry, failedTag.direction)}
                                    disabled={isSavingDir}
                                  />
                                )}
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
                              </FloatingPanel>
                            )}
                          </div>
                        </div>
                      )}

                      {entry.readProgress > 0 && (
                        <div
                          className={styles.progressTrack}
                          title={t("readingProgressTitle", {
                            percent: Math.round(entry.readProgress),
                          })}
                        >
                          <div
                            className={styles.progressFill}
                            style={{
                              width: `${Math.min(100, Math.max(0, entry.readProgress))}%`,
                            }}
                          />
                        </div>
                      )}

                      <div className={styles.actionRow} data-tooltip-group="">
                        <Link href={`/reader/${entry.id}`} onNavigate={() => rememberRow(entry)} className="primary">
                          <BookOpen />
                          {t("deepRead")}
                        </Link>

                        <PutAside variant="icon" source={{ paperId: entry.id }} />
                        <Tooltip text={t("citationNetwork")}>
                          <button
                            type="button"
                            className="icon"
                            aria-label={t("citationNetwork")}
                            data-open-related={entry.id}
                            onClick={() => setRelatedPaper(entry)}
                          >
                            <GitBranch />
                          </button>
                        </Tooltip>
                        {entry.externalUrl && (
                          <Tooltip text={t("viewSource")}>
                            <a
                              href={entry.externalUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="icon"
                              aria-label={t("viewSource")}
                            >
                              <ArrowUpRight />
                            </a>
                          </Tooltip>
                        )}
                        <div className={styles.rightActions}>
                          <Select
                            size="sm"
                            aria-label={t("updateReadStatusAria", {
                              title: entry.title,
                            })}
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
                            {READ_STATUS_KEYS.map(([value, labelKey]) => (
                              <option key={value} value={value}>
                                {t(labelKey)}
                              </option>
                            ))}
                          </Select>
                          <PaperActions
                            onDownload={!pdfReady && !downloading && canDownload ? () => void triggerDownload(entry) : undefined}
                            onUpload={!pdfReady ? () => {
                              setUploadTargetId(entry.id);
                              uploadInputRef.current?.click();
                            } : undefined}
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
                                        t("toastAddReadingListFailed"),
                                    );
                                  }
                                  window.dispatchEvent(
                                    new Event("folio:tasks-updated"),
                                  );
                                  toast(t("toastAddedReadingList"));
                                })
                                .catch((err) =>
                                  toast(
                                    err instanceof Error && err.message
                                      ? err.message
                                      : t("toastAddReadingListFailed"),
                                    true,
                                  ),
                                );
                            }}
                            onCopy={() =>
                              void copyBibtex(entry.id)
                                .then(() => toast(t("toastCopiedBibtex")))
                                .catch(() =>
                                  toast(t("toastCopyBibtexFailed"), true),
                                )
                            }
                            onToggleGroup={(collection) =>
                              void updatePapers({
                                paperIds: [entry.id],
                                collection,
                              })
                            }
                            onRemove={() => { setRemoveFailed(false); setRemoveTarget(entry); }}
                          />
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
                    {t("loadMorePapers", {
                      shown: windowedRows.length,
                      total: rows.length,
                    })}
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
          warnings={
            allPapers.filter(
              (entry) =>
                selected.has(entry.id) &&
                publicationStatus(entry, nowMs, locale).text,
            ).length
          }
          groups={collections}
          disabled={updating}
          onChange={(changes) =>
            void updatePapers({ ...changes, paperIds: [...selected] })
          }
          onExport={(format) =>
            void downloadCitations([...selected], format).catch(() =>
              toast(t("toastExportFailed"), true),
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
          title={t("removeDialogTitle")}
          close={() => {
            if (!busyId) setRemoveTarget(null);
          }}
        >
          <p className="muted">
            {t("removeDialogDesc", { title: removeTarget.title })}
          </p>
          {removeFailed && (
            <InlineError message={t("toastRemoveFailed")} disabled={!!busyId} retry={() => void removePaper(removeTarget)} />
          )}
          <footer>
            <button
              type="button"
              className="secondary"
              disabled={Boolean(busyId)}
              onClick={() => setRemoveTarget(null)}
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              className="danger"
              disabled={Boolean(busyId)}
              onClick={() => void removePaper(removeTarget)}
            >
              {t("confirmRemove")}
            </button>
          </footer>
        </Dialog>
      )}

      {importMode && (
        <ImportModal
          initialMode={importMode}
          close={() => setImportMode(null)}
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
