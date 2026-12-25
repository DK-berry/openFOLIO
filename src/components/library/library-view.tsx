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
  ChevronDown,
  Download,
  FileUp,
  Folder,
  GitBranch,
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
import { useSWRConfig } from "swr";
import {
  apiError,
  directionList,
  paper,
  paperList,
  paperCollectionList,
  paperCount,
  type PaperBatchInput,
  type PaperCollection,
  PAPER_COUNT_URL,
  PAPER_IMPORTANCE,
  PAPER_IMPORTANCE_OPTIONS,
  venueList,
  type Direction,
  type Paper,
  type PaperImportance,
} from "@/shared";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import { request, useResource } from "../api";
import { ToolbarPortal } from "../layout/workspace";
import { parseAbstractStructure } from "@/shared/abstract-structure";
import { decodeHtmlEntities } from "@/shared/html-entities";
import { isDegenerateRadarCopy } from "@/shared/radar-copy";
import { formatVenueWithYear } from "../triage/publication";
import { Dialog, Empty, LoadError, Loading, useToast } from "../ui/feedback";
import { ImportancePicker, ImportanceStars } from "../ui/importance-picker";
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
import styles from "./library.module.css";

const statusTabs = [["all", "全部"], ...readStatuses] as const;
const VIEW_STORAGE_KEY = "folio-library-view";
const VIEW_CHANGE_EVENT = "folio:library-view-change";
const LIBRARY_STATE_KEY = "openfolio:library-state";

type StoredLibraryState = {
  collectionFilter?: string;
  statusFilter?: string;
  directionFilter?: string;
  importanceFilter?: PaperImportance | "all";
  yearFilter?: string;
  pdfFilter?: PdfFilterValue;
  sortField?: PaperSortField;
  sortDir?: SortDirection;
  query?: string;
};

function readStoredLibraryState(): StoredLibraryState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(LIBRARY_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as StoredLibraryState)
      : null;
  } catch {
    return null;
  }
}

type LibraryViewMode = "compact" | "cards";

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
    if (raw === "cards" || raw === "compact") return raw;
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
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const toast = useToast();

  const viewMode = useSyncExternalStore(
    subscribeViewMode,
    readStoredViewMode,
    () => "compact" as const,
  );
  const compact = viewMode === "compact";

  const [collectionFilter, setCollectionFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<Paper | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [directionFilter, setDirectionFilter] = useState<string>("");
  const [importanceFilter, setImportanceFilter] = useState<
    PaperImportance | "all"
  >("all");
  const [yearFilter, setYearFilter] = useState<string>("all");
  const [pdfFilter, setPdfFilter] = useState<PdfFilterValue>("all");
  const [sortField, setSortField] = useState<PaperSortField>("saved");
  const [sortDir, setSortDir] = useState<SortDirection>("desc");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const restoredLibStateRef = useRef(false);

  useEffect(() => {
    const saved = readStoredLibraryState();
    const frame = requestAnimationFrame(() => {
      if (saved) {
        if (typeof saved.collectionFilter === "string")
          setCollectionFilter(saved.collectionFilter);
        if (typeof saved.statusFilter === "string")
          setStatusFilter(saved.statusFilter);
        if (typeof saved.directionFilter === "string")
          setDirectionFilter(saved.directionFilter);
        if (
          saved.importanceFilter === "all" ||
          saved.importanceFilter === 1 ||
          saved.importanceFilter === 2 ||
          saved.importanceFilter === 3
        )
          setImportanceFilter(saved.importanceFilter);
        if (typeof saved.yearFilter === "string")
          setYearFilter(saved.yearFilter);
        if (
          saved.pdfFilter === "all" ||
          saved.pdfFilter === "ready" ||
          saved.pdfFilter === "none"
        )
          setPdfFilter(saved.pdfFilter);
        if (
          saved.sortField === "saved" ||
          saved.sortField === "year" ||
          saved.sortField === "importance" ||
          saved.sortField === "title" ||
          saved.sortField === "direction"
        )
          setSortField(saved.sortField);
        if (saved.sortDir === "asc" || saved.sortDir === "desc")
          setSortDir(saved.sortDir);
        if (typeof saved.query === "string") {
          setQuery(saved.query);
          setSearch(saved.query.trim());
        }
      }
      restoredLibStateRef.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!restoredLibStateRef.current || typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(
        LIBRARY_STATE_KEY,
        JSON.stringify({
          collectionFilter,
          statusFilter,
          directionFilter,
          importanceFilter,
          yearFilter,
          pdfFilter,
          sortField,
          sortDir,
          query,
        } satisfies StoredLibraryState),
      );
    } catch {
      // Ignore storage quota restrictions
    }
  }, [
    collectionFilter,
    statusFilter,
    directionFilter,
    importanceFilter,
    yearFilter,
    pdfFilter,
    sortField,
    sortDir,
    query,
  ]);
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
    const timer = setTimeout(() => setSearch(query.trim()), 160);
    return () => clearTimeout(timer);
  }, [query]);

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

  const papersRes = useResource(
    "/api/papers?q=" + encodeURIComponent(search),
    paperList,
  );
  const collectionsRes = useResource("/api/collections", paperCollectionList);
  const totalRes = useResource(PAPER_COUNT_URL, paperCount);
  const directionsRes = useResource("/api/directions", directionList);
  const venuesRes = useResource("/api/venues", venueList);

  const collections = useMemo(
    () => collectionsRes.data ?? [],
    [collectionsRes.data],
  );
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
    () => (activeCollection ? new Set(activeCollection.paperIds) : null),
    [activeCollection],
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

  const allPapers = useMemo(() => papersRes.data ?? [], [papersRes.data]);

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
    () => computeDirectionCounts(allPapers, filterCriteria),
    [allPapers, filterCriteria],
  );
  const importanceCounts = useMemo(
    () => computeImportanceCounts(allPapers, filterCriteria),
    [allPapers, filterCriteria],
  );
  const availableYears = useMemo(
    () => computeAvailableYears(allPapers, filterCriteria),
    [allPapers, filterCriteria],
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
        papersRes.mutate(
          (list) => list?.map((row) => byId.get(row.id) ?? row),
          false,
        ),
        input.collection && collectionsRes.mutate(),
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
        papersRes.mutate(),
        collectionsRes.mutate(),
        mutate(PAPER_COUNT_URL),
      ]);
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
      await papersRes.mutate(
        (list) => list?.map((p) => (p.id === entry.id ? updated : p)),
        false,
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
      await papersRes.mutate(
        (list) => list?.map((p) => (p.id === entry.id ? result.paper : p)),
        false,
      );
      toast(`PDF 已就绪（共 ${result.pageCount} 页）`);
    } catch {
      toast("自动下载没成功，可以点「上传 PDF」手动添加", true);
      await papersRes.mutate();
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
      const response = await fetch(`/api/papers/${paperId}/download`, {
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
      await papersRes.mutate(
        (list) => list?.map((p) => (p.id === paperId ? result.paper : p)),
        false,
      );
      toast(`PDF 已就绪（共 ${result.pageCount} 页）`);
    } catch {
      toast("上传 PDF 失败，请确认文件是有效的 PDF", true);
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
    if (activeCollection) {
      chips.push({
        key: "collection",
        label: `分组：${activeCollection.name}`,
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
      const meta = PAPER_IMPORTANCE[importanceFilter];
      chips.push({
        key: "importance",
        label: `星级：${meta.stars} ${meta.label}`,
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
  const updating = Boolean(busyId || batchBusy || savingDirPaperId);

  function clearFilters() {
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
            <label className={"search " + styles.searchWrap}>
              <Search />
              <input
                type="search"
                aria-label="搜索论文"
                maxLength={200}
                placeholder="搜索论文"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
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

      {papersRes.error ? (
        <LoadError retry={() => void papersRes.mutate()} />
      ) : !papersRes.data ? (
        <Loading />
      ) : !hasAnyPapers && !hasFilters ? (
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
      ) : (
        <>
          <div
            className={styles.controlBar}
            data-library-control-bar="true"
            role="toolbar"
            aria-label="文献筛选与排序"
          >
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
                refresh={collectionsRes.mutate}
              />

              <div
                className={styles.selectWrap}
                data-active={Boolean(directionFilter)}
                data-filter-control="direction"
              >
                <select
                  aria-label="按类别筛选"
                  className={styles.filterSelect}
                  value={directionFilter}
                  onChange={(event) => setDirectionFilter(event.target.value)}
                >
                  <option value="">全部类别</option>
                  {directions.map((dir) => (
                    <option key={dir.id} value={dir.id}>
                      {dir.name}（{directionCounts.get(dir.id) ?? 0}）
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={13}
                  aria-hidden="true"
                  className={styles.selectChevron}
                />
              </div>

              <div
                className={`${styles.selectWrap} ${styles.desktopOnlyFilter}`}
                data-active={importanceFilter !== "all"}
                data-filter-control="importance"
              >
                <select
                  aria-label="按星级筛选"
                  className={styles.filterSelect}
                  value={importanceFilter}
                  onChange={(event) =>
                    setImportanceFilter(
                      event.target.value === "all"
                        ? "all"
                        : (Number(event.target.value) as PaperImportance),
                    )
                  }
                >
                  <option value="all">全部星级</option>
                  {PAPER_IMPORTANCE_OPTIONS.map(({ value, stars, label }) => (
                    <option key={value} value={value}>
                      {stars} {label}（{importanceCounts[value]}）
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={13}
                  aria-hidden="true"
                  className={styles.selectChevron}
                />
              </div>

              <div
                className={`${styles.selectWrap} ${styles.desktopOnlyFilter}`}
                data-active={yearFilter !== "all"}
                data-filter-control="year"
              >
                <select
                  aria-label="按年份筛选"
                  className={styles.filterSelect}
                  value={yearFilter}
                  onChange={(event) => setYearFilter(event.target.value)}
                >
                  <option value="all">全部年份</option>
                  {availableYears.map(({ year, count }) => (
                    <option key={year} value={year}>
                      {year}（{count}）
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={13}
                  aria-hidden="true"
                  className={styles.selectChevron}
                />
              </div>

              <div
                className={`${styles.selectWrap} ${styles.desktopOnlyFilter}`}
                data-active={pdfFilter !== "all"}
                data-filter-control="pdf"
              >
                <select
                  aria-label="按 PDF 状态筛选"
                  className={styles.filterSelect}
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
                </select>
                <ChevronDown
                  size={13}
                  aria-hidden="true"
                  className={styles.selectChevron}
                />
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
                            <select
                              aria-label="按星级筛选"
                              value={importanceFilter}
                              onChange={(event) =>
                                setImportanceFilter(
                                  event.target.value === "all"
                                    ? "all"
                                    : (Number(
                                        event.target.value,
                                      ) as PaperImportance),
                                )
                              }
                            >
                              <option value="all">全部星级</option>
                              {PAPER_IMPORTANCE_OPTIONS.map(
                                ({ value, stars, label }) => (
                                  <option key={value} value={value}>
                                    {stars} {label}（{importanceCounts[value]}）
                                  </option>
                                ),
                              )}
                            </select>
                          </label>
                          <label className={styles.moreFilterField}>
                            <span>年份</span>
                            <select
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
                            </select>
                          </label>
                          <label className={styles.moreFilterField}>
                            <span>PDF 状态</span>
                            <select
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
                            </select>
                          </label>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>

              <div className={styles.sortGroup} data-filter-control="sort">
                <div className={styles.sortSelectWrap}>
                  <select
                    aria-label="排序方式"
                    className={styles.sortSelect}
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
                  </select>
                  <ChevronDown
                    size={13}
                    aria-hidden="true"
                    className={styles.selectChevron}
                  />
                </div>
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

            <div className={styles.controlMeta}>
              <span className={styles.countLabel} data-library-count="true">
                共 {rows.length} 篇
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
                  aria-pressed={!compact}
                  onClick={() => writeStoredViewMode("cards")}
                >
                  <LayoutGrid size={14} />
                </button>
              </div>
            </div>
          </div>

          {activeChips.length > 0 && (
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

          {rows.length === 0 ? (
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
            <div className={styles.scrollArea}>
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
                    {rows.map((entry) => {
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
                          ? "缺 PDF（自动下载失败，可在精读或卡片视图手动上传）"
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
                              href={`/reader/${entry.id}`}
                              className={styles.rowTitle}
                              title={entry.title}
                            >
                              {entry.title}
                            </Link>
                            <div className={styles.rowSubline}>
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
                            <div className={styles.tableSelectWrap}>
                              <select
                                aria-label={`更新「${entry.title}」阅读状态`}
                                className={styles.tableStatusSelect}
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
                              </select>
                              <ChevronDown
                                size={12}
                                aria-hidden="true"
                                className={styles.tableSelectChevron}
                              />
                            </div>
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
                            <Link
                              href={`/reader/${entry.id}`}
                              className={styles.readActionBtn}
                            >
                              精读
                            </Link>
                            <PaperActions
                              disabled={updating}
                              groups={collections}
                              assignedIds={assignedGroupIds}
                              onOpenRelated={() => setRelatedPaper(entry)}
                              onAddReadingList={() => {
                                void fetch("/api/tasks", {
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
                </div>
              </div>
            </div>
          ) : (
            <div className={styles.scrollArea}>
              <ol
                className={styles.list}
                aria-label="我的文献列表"
                data-view="cards"
              >
                {rows.map((entry) => {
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
                        href={`/reader/${entry.id}`}
                        className={styles.titleLink}
                        title={entry.title}
                      >
                        {entry.title}
                      </Link>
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
                        <Link href={`/reader/${entry.id}`} className="primary">
                          <BookOpen />
                          精读
                        </Link>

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
                          <div className={styles.cardSelectWrap}>
                            <select
                              aria-label={`更新「${entry.title}」阅读状态`}
                              className={styles.statusSelect}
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
                            </select>
                            <ChevronDown
                              size={12}
                              aria-hidden="true"
                              className={styles.tableSelectChevron}
                            />
                          </div>
                          <PaperActions
                            disabled={updating}
                            groups={collections}
                            assignedIds={assignedGroupIds}
                            onAddReadingList={() => {
                              void fetch("/api/tasks", {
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
            </div>
          )}
        </>
      )}

      {selected.size > 0 && (
        <BatchBar
          count={selected.size}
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
              papersRes.mutate(),
              collectionsRes.mutate(),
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
            await Promise.all([papersRes.mutate(), mutate(PAPER_COUNT_URL)]);
          }}
        />
      )}
    </>
  );
}
