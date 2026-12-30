"use client";

import Link from "next/link";
import { PaperReview, PublicationHint } from "../library/paper-review";
import { fetchPaperPdf, pdfDownloadError, pdfUploadError } from "../library/pdf-transfer";
import { usePdfProgress } from "../library/use-pdf-progress";
import { useSearchParams } from "next/navigation";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Download,
  FileDown,
  FileText,
  FileUp,
  ListPlus,
  LoaderCircle,
  Moon,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Sun,
} from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import {
  highlight,
  paper,
  type Highlight,
  type Paper,
  PAPER_IMPORTANCE,
  type PaperImportance,
} from "@/shared";
import { EMPTY_NOTE, useLibraryNote } from "./library-note";
import { RegionReader } from "./regions/region-reader";
import { checkRegion, type ReaderActions } from "./regions/actions";
import type { RegionRect } from "@/shared/reader-regions";
import { annotationToken, pdfAccess, pdfCopy, replacementToken } from "@/shared/pdf-access";
import { ImportancePicker, ImportanceStars } from "../ui/importance-picker";
import { ApiFault, decodeFault, LibraryChanged, libraryFetch, request, useResource } from "../api";
import { Dialog, Feedback, LoadError, Loading, useToast } from "../ui/feedback";
import { PanelErrorBoundary } from "../ui/panel-error-boundary";
import { Select } from "../ui/select";
import { AiInspector, type InspectorTab } from "./ai-inspector";
import { annotationMarkdown } from "./annotation-format";
import { NoteStudio, appendMarkdown, useNoteDraft } from "./note-studio";
import { returnHref } from "./return-point";
import { DeskButton } from "../desk/controls";
import { useDesk } from "../desk/provider";
import { useReadingPosition } from "./use-reading-position";
import { type ReaderSettings, pdfDigest } from "@/shared/desk";
import { currentSource } from "@/shared/reader-source";
import { readPageText, citationRects } from "./pdf-content";
import { PdfViewer, type PreviewControls } from "./pdf-viewer";
import { ReaderDrawer, type DrawerTab } from "./reader-drawer";
import { CitationGlanceCard } from "./citation-glance-card";
import { notifyArtifactSourceChanged } from "../steward/artifact-copy";
import { EchoPopover } from "./echo-popover";
import {
  ParallelCompareCapsule,
  ParallelPickerPopover,
  SecondaryParallelPane,
} from "./parallel-pane";
import {
  fetchCitationGlance,
  formatEchoNoteMarkdown,
  formatQuickExplainNote,
} from "./companion-api";
import type {
  QuickExplainResponseV1,
  ReaderEchoItemV1,
  ReaderGlanceRequestV1,
  ReaderGlanceResponseV1,
} from "@/shared/reader-companion-v1";
import companionStyles from "./companion.module.css";
import {
  READER_READ_STATUS_KEYS,
  resolveReaderBackTarget,
} from "./reader-utils";
import {
  briefPayloadSchema,
  highlightListSchema,
  highlightRects,
  scaleRect,
  type AnnotationResult,
  type ClipAction,
  type ClipDraft,
  type InteractionMode,
  type JumpTarget,
  type PageRect,
  type OpenSource,
  type Passage,
  type SelectionContext,
} from "./types";
import { SegmentedCapsule } from "../ui-craft";
import styles from "./reader.module.css";

const LEFT_DEFAULT = "(min-width: 1400px)";
const RIGHT_DEFAULT = "(min-width: 961px)";
function subscribeViewport(listener: () => void) {
  const queries = [LEFT_DEFAULT, RIGHT_DEFAULT].map((query) =>
    window.matchMedia(query),
  );
  for (const query of queries) query.addEventListener("change", listener);
  return () => {
    for (const query of queries) query.removeEventListener("change", listener);
  };
}

const PAPER_TONE_KEY = "folio:reader-paper-tone";
const PAPER_TONE_EVENT = "folio:reader-paper-tone-change";

function subscribePaperTone(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(PAPER_TONE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(PAPER_TONE_EVENT, listener);
  };
}

function readPaperTone(): "soft" | "original" {
  try {
    const saved = window.localStorage.getItem(PAPER_TONE_KEY);
    if (saved === "original" || saved === "soft") return saved;
  } catch {
    // Ignore storage access errors.
  }
  return "soft";
}

function writePaperTone(next: "soft" | "original") {
  try {
    window.localStorage.setItem(PAPER_TONE_KEY, next);
  } catch {
    // Ignore storage access errors.
  }
  window.dispatchEvent(new Event(PAPER_TONE_EVENT));
}

function subscribeNoop() {
  return () => {};
}

type ReaderProps = { paperId: string; libraryScope: string };

function ReaderInner({ paperId, libraryScope }: ReaderProps) {
  const t = useT("reader");
  const tCore = useT("core");
  const { locale } = useLocale();
  const importanceLabel = (value: PaperImportance) =>
    tCore((["reference", "important", "mustRead"] as const)[value - 1]);
  const toast = useToast();
  const { session } = useDesk();
  const searchParams = useSearchParams();
  const fromParam = searchParams.get("from");
  const initialPageParam = Number.parseInt(searchParams.get("page") ?? "", 10);
  const initialTargetPageRef = useRef<number | null>(
    !searchParams.has("inspect") && Number.isSafeInteger(initialPageParam) && initialPageParam >= 1
      ? initialPageParam
      : null,
  );
  const regionControls = useRef<ReaderActions | null>(null);
  const glanceAbortRef = useRef<AbortController | null>(null);
  const [glanceState, setGlanceState] = useState<{
    loading: boolean;
    data: ReaderGlanceResponseV1 | null;
    label?: string;
  } | null>(null);
  const [parallel, setParallel] = useState<{
    paperId: string;
    echo?: ReaderEchoItemV1;
    visit: number;
  } | null>(null);
  const parallelPaperId = parallel?.paperId ?? null;
  const [parallelTitle, setParallelTitle] = useState<string>(
    t("comparePaperDefaultTitle"),
  );
  const savedLayoutBeforeParallel = useRef<{
    left: boolean | null;
    right: boolean | null;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | undefined>(undefined);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const paperTone = useSyncExternalStore(
    subscribePaperTone,
    readPaperTone,
    () => "soft" as const,
  );
  const referrerBack = useSyncExternalStore(
    subscribeNoop,
    () => document.referrer || null,
    () => null,
  );
  const currentOrigin = useSyncExternalStore(
    subscribeNoop,
    () => window.location.origin,
    () => null,
  );

  function togglePaperTone() {
    writePaperTone(paperTone === "soft" ? "original" : "soft");
  }

  const returnPath = useSyncExternalStore(
    subscribeNoop, () => returnHref(session, paperId), () => null,
  );
  const backTarget = resolveReaderBackTarget(
    returnPath ?? fromParam,
    referrerBack,
    currentOrigin,
    locale,
  );

  const [reviewing, setReviewing] = useState(false);
  const paperRes = useResource(`/api/papers/${paperId}`, paper, session);
  usePdfProgress(paperRes.data, session, paperRes.mutate);
  const briefRes = useResource(
    `/api/papers/${paperId}/brief`,
    briefPayloadSchema,session,
  );
  const highlightsRes = useResource(
    `/api/papers/${paperId}/highlights`,
    highlightListSchema,session,
  );
  const noteRes = useLibraryNote(paperId, libraryScope);

  const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");
  const [fitScale, setFitScale] = useState(1);
  const [manualScale, setManualScale] = useState(1);
  const scale = zoomMode === "fit" ? fitScale : manualScale;
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const wideLeft = useSyncExternalStore(
    subscribeViewport,
    () => window.matchMedia(LEFT_DEFAULT).matches,
    () => false,
  );
  const wideRight = useSyncExternalStore(
    subscribeViewport,
    () => window.matchMedia(RIGHT_DEFAULT).matches,
    () => true,
  );
  const [drawerOpen, setDrawerOpen] = useState<boolean | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState<boolean | null>(null);
  const paperHasPdf = paperRes.data?.pdfStatus === "ready";
  const leftOpen = drawerOpen ?? (paperHasPdf && wideLeft);
  const rightOpen = inspectorOpen ?? wideRight;
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("outline");
  const [studioTab, setStudioTab] = useState<"notes" | "ai">("notes");
  const [inspectorWidth, setInspectorWidth] = useState(420);
  const resizeStart = useRef(0);
  const [mode, setMode] = useState<InteractionMode>("text");
  const [activeTab, setActiveTab] = useState<InspectorTab>("brief");
  const [jumpTarget, setJumpTarget] = useState<JumpTarget | null>(null);
  const [searchRects, setSearchRects] = useState<Map<number, PageRect[]>>(
    new Map(),
  );
  const jumpNonce = useRef(0);
  const previewControls = useRef<PreviewControls>(null);
  const checking = useRef<AbortController | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [preview, setPreview] = useState<{
    from: number;
    message: string;
  } | null>(null);
  const preferences = useMemo(() => ({
    zoom: zoomMode === "fit" ? null : manualScale,
    drawer: drawerTab, left: drawerOpen, right: inspectorOpen,
    studio: studioTab, inspector: activeTab,
  }), [activeTab, drawerOpen, drawerTab, inspectorOpen, manualScale, studioTab, zoomMode]);
  const restoreSettings = useCallback((saved: ReaderSettings) => {
    setZoomMode(saved.zoom === null ? "fit" : "manual");
    setManualScale(saved.zoom ?? 1);
    setDrawerTab(saved.drawer);
    setDrawerOpen(saved.right && !window.matchMedia(LEFT_DEFAULT).matches ? false : saved.left);
    setInspectorOpen(saved.right);
    setStudioTab(saved.studio);
    setActiveTab(saved.inspector);
  }, []);
  const version = paperHasPdf ? pdfDigest.safeParse(paperRes.data?.metadata.pdfSha256).data : null;
  const reading = useReadingPosition(paperId, version ?? null, preferences, restoreSettings, Boolean(preview));
  const [selectedPassage, setSelectedPassage] = useState<Passage | null>(null);
  const [busyPdf, setBusyPdf] = useState(false);
  const [replacement, setReplacement] = useState<{ file: File; token: string } | null>(null);
  const [generatingBrief, setGeneratingBrief] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [addingReadingTask, setAddingReadingTask] = useState(false);

  async function addPaperToReadingList() {
    if (!paperRes.data || addingReadingTask) return;
    setAddingReadingTask(true);
    try {
      const res = await libraryFetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "reading",
          title: paperRes.data.title.slice(0, 300),
          paperId,
        }),
      });
      if (!res.ok) throw new Error();
      window.dispatchEvent(new Event("folio:tasks-updated"));
      toast(t("toastAddedReadingList"));
    } catch {
      toast(t("toastAddReadingListFailed"), true);
    } finally {
      setAddingReadingTask(false);
    }
  }

  useEffect(() => {
    if (!exportOpen && !moreOpen) return;
    function closeOutside(event: PointerEvent) {
      if (!(event.target instanceof Node)) return;
      if (exportOpen && !exportMenuRef.current?.contains(event.target)) {
        setExportOpen(false);
      }
      if (moreOpen && !moreMenuRef.current?.contains(event.target)) {
        setMoreOpen(false);
      }
    }
    function closeEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setExportOpen(false);
        setMoreOpen(false);
      }
    }
    window.addEventListener("pointerdown", closeOutside);
    window.addEventListener("keydown", closeEscape);
    return () => {
      window.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("keydown", closeEscape);
    };
  }, [exportOpen, moreOpen]);

  const handleJumpToPage = useCallback((page: number, rects?: PageRect[]) => {
    if (!Number.isSafeInteger(page) || page < 1) return;
    checking.current?.abort();
    const nonce = ++jumpNonce.current;
    setJumpTarget({ page, rects, nonce });
    setPreview((previous) => previous && { ...previous, message: t("previewTempView") });
    return nonce;
  }, [t]);
  const handleDocLoaded = useCallback((next: PDFDocumentProxy | null) => {
    checking.current?.abort();
    returnFocus.current = null;
    setJumpTarget(null);
    setPreview(null);
    setDoc(next);
    if (next) {
      const targetPage = initialTargetPageRef.current;
      initialTargetPageRef.current = null;
      if (targetPage && targetPage <= next.numPages) {
        setCurrentPage(targetPage);
        const nonce = ++jumpNonce.current;
        setJumpTarget({ page: targetPage, nonce });
      } else {
        setCurrentPage(1);
      }
    }
  }, []);

  function jumpHighlight(h: Highlight) {
    handleJumpToPage(h.page, highlightRects(h));
  }

  function zoomToClip(h: Highlight) {
    const rects = highlightRects(h);
    const [region] = rects;
    if (region) {
      const next = Math.min(
        3,
        scale * 1.6,
        (scale * 0.8) / Math.max(region.width, region.height),
      );
      if (next > scale) {
        setZoomMode("manual");
        setManualScale(next);
      }
    }
    handleJumpToPage(h.page, rects);
  }

  const [savingImportance, setSavingImportance] = useState(false);

  async function updateImportance(importance: PaperImportance) {
    if (savingImportance) return;
    setSavingImportance(true);
    try {
      const updated = await request(`/api/papers/${paperId}`, paper, "PATCH", {
        importance,
      });
      await paperRes.mutate(
        (current) => current && { ...current, importance: updated.importance },
        false,
      );
    } catch {
      toast(t("toastImportanceFailed"), true);
    } finally {
      setSavingImportance(false);
    }
  }

  const studio = useNoteDraft(
    paperId,
    noteRes.data && (noteRes.data.note ?? EMPTY_NOTE),
    noteRes.save,
    libraryScope,
    noteRes.changed,
  );

  const readStatusSeqRef = useRef(0);
  const readStatusAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      readStatusAbortRef.current?.abort();
    };
  }, []);

  async function updateReadStatus(readStatus: Paper["readStatus"]) {
    if (!paperRes.data) return;
    const seq = ++readStatusSeqRef.current;
    readStatusAbortRef.current?.abort();
    const controller = new AbortController();
    readStatusAbortRef.current = controller;
    try {
      const updated = await request(
        `/api/papers/${paperId}`,
        paper,
        "PATCH",
        { readStatus },
        { signal: controller.signal },
      );
      if (seq !== readStatusSeqRef.current) return;
      await paperRes.mutate(updated, false);
      toast(t("toastReadStatusUpdated"));
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
      if (seq !== readStatusSeqRef.current) return;
      toast(t("toastReadStatusFailed"), true);
    }
  }

  async function handleDownloadOa() {
    if (busyPdf) return;
    setBusyPdf(true);
    try {
      const result = await fetchPaperPdf(paperId);
      await paperRes.mutate(result.paper, false);
      await briefRes.mutate();
      notifyArtifactSourceChanged({ paperId, reason: "attachment_changed" });
      toast(t("toastPdfReady", { count: result.pageCount }));
    } catch (error) {
      toast(pdfDownloadError(error), true);
      await paperRes.mutate();
    } finally {
      setBusyPdf(false);
    }
  }

  async function handleUploadPdf(file: File, source?: "browser", replacePdf?: string) {
    if (busyPdf || replacement) return;
    if (replacePdf) {
      setReplacement({ file, token: replacePdf });
      return;
    }
    await uploadPdf(file, source);
  }

  async function uploadPdf(file: File, source?: "browser", replacePdf?: string) {
    if (busyPdf) return;
    setBusyPdf(true);
    try {
      const result = await fetchPaperPdf(paperId, file, source, replacePdf);
      await paperRes.mutate(result.paper, false);
      await briefRes.mutate();
      notifyArtifactSourceChanged({ paperId, reason: "attachment_changed" });
      toast(t("toastPdfReady", { count: result.pageCount }));
    } catch (error) {
      toast(pdfUploadError(error), true);
      if (error instanceof ApiFault && error.fault.status === 409)
        await Promise.all([paperRes.mutate(), briefRes.mutate()]);
    } finally {
      setBusyPdf(false);
    }
  }

  async function handleGenerateBrief(force: boolean) {
    if (generatingBrief) return;
    setGeneratingBrief(true);
    try {
      const result = await request(
        `/api/papers/${paperId}/brief`,
        briefPayloadSchema,
        "POST",
        { force },
      );
      await briefRes.mutate(result, false);
      await paperRes.mutate();
      toast(force ? t("toastBriefRegenerated") : t("toastBriefReady"));
    } catch (error) {
      toast(
        error instanceof Error ? error.message : t("toastBriefFailed"),
        true,
      );
    } finally {
      setGeneratingBrief(false);
    }
  }

  async function recordHighlight(created: Highlight) {
    await highlightsRes.mutate(
      (list) =>
        [...(list ?? []), created].sort(
          (a, b) => a.page - b.page || a.createdAt.localeCompare(b.createdAt),
        ),
      false,
    );
  }

  function annotationFailure(error: unknown, message: string): AnnotationResult {
    if (error instanceof ApiFault && error.fault.reason === "SOURCE_CHANGED") {
      toast(t("toastAnnotationSourceChanged"), true);
      return "stale";
    }
    toast(message, true);
    return "failed";
  }

  async function handleCreateHighlight(
    selection: SelectionContext,
    color: string,
    quote: boolean,
  ): Promise<AnnotationResult> {
    let created: Highlight;
    try {
      created = await request(
        `/api/papers/${paperId}/highlights`,
        highlight,
        "POST",
        {
          attachment: selection.attachment,
          page: selection.page,
          rects: selection.rects.map((rect) => scaleRect(rect, 100)),
          text: selection.text,
          color,
        },
      );
      await recordHighlight(created);
    } catch (error) {
      return annotationFailure(error, t("toastHighlightFailed"));
    }
    if (quote) {
      await insertAnnotation(created);
    } else {
      toast(t("toastHighlightAdded", { page: created.page }));
    }
    return "saved";
  }

  async function handleCreateClip(draft: ClipDraft, action: ClipAction, localLabel?: string): Promise<AnnotationResult> {
    const form = new FormData();
    if (draft.attachment) form.append("attachment", draft.attachment);
    if (localLabel !== undefined) {
      form.append("localOnly", "1");
      form.append("label", localLabel.slice(0, 240));
    }
    form.append("image", draft.image, "clip.png");
    form.append("page", String(draft.page));
    form.append("rects", JSON.stringify([draft.rect]));
    let created: Highlight;
    try {
      const response = await libraryFetch(`/api/papers/${paperId}/highlights/area`, {
        method: "POST",
        body: form,
      });
      const result = await response.json();
      if (!response.ok)
        throw new ApiFault(decodeFault(response.status, result, response.headers));
      created = highlight.parse(result);
      await recordHighlight(created);
    } catch (error) {
      return annotationFailure(
        error,
        draft.image.size > 5 * 1024 * 1024
          ? t("toastClipTooLarge")
          : t("toastClipFailed"),
      );
    }
    if (action === "note") {
      await insertAnnotation(created);
    } else if (action === "ai") {
      ask({
        page: draft.page,
        text: draft.pageText,
        question: t("promptAnalyzeClip", { page: draft.page }),
        askImmediately: true,
      });
      toast(t("toastClipSaved"));
    } else {
      toast(t("toastClipSaved"));
    }
    return "saved";
  }

  async function handleUpdateHighlightAnnotation(
    highlightId: string,
    annotation: string,
  ) {
    try {
      const updated = await request(
        `/api/papers/${paperId}/highlights/${highlightId}`,
        highlight,
        "PATCH",
        { annotation: annotation.trim() || null },
      );
      await highlightsRes.mutate(
        (list) => list?.map((h) => (h.id === highlightId ? updated : h)),
        false,
      );
      toast(t("toastAnnotationSaved"));
      return true;
    } catch {
      toast(t("toastAnnotationFailed"), true);
      return false;
    }
  }

  async function handleDeleteHighlight(highlightId: string) {
    try {
      await request(
        `/api/papers/${paperId}/highlights/${highlightId}`,
        highlight,
        "DELETE",
      );
      await highlightsRes.mutate(
        (list) => list?.filter((h) => h.id !== highlightId),
        false,
      );
      toast(t("toastAnnotationDeleted"));
    } catch {
      toast(t("toastAnnotationDeleteFailed"), true);
    }
  }

  async function insertAnnotation(created: Highlight) {
    const existing = noteRes.data ?? (await noteRes.mutate());
    if (!existing || noteRes.changed) {
      toast(t("toastNoteUnavailable"), true);
      return;
    }
    studio.setDraft(
      (draft) =>
        appendMarkdown(
          draft ?? existing.note?.markdown ?? "",
          annotationMarkdown(created, locale),
        ),
      existing.note ?? EMPTY_NOTE,
    );
    setStudioTab("notes");
    setInspectorOpen(true);
  }

  async function downloadObsidian(event: React.MouseEvent<HTMLAnchorElement>) {
    const link = event.currentTarget.href;
    setExportOpen(false);
    if (!studio.dirty) return;
    event.preventDefault();
    if (await studio.persist()) window.location.assign(link);
    else toast(t("toastSaveBeforeExport"), true);
  }

  async function copyBibtex() {
    try {
      const response = await libraryFetch(
        `/api/papers/${paperId}/export?format=bibtex`,
      );
      if (!response.ok) throw new Error("BibTeX unavailable");
      await navigator.clipboard.writeText(await response.text());
      setExportOpen(false);
      toast(t("toastBibtexCopied"));
    } catch {
      toast(t("toastBibtexFailed"), true);
    }
  }

  function ask(passage: Passage) {
    setSelectedPassage(passage);
    setActiveTab("qa");
    setStudioTab("ai");
    setInspectorOpen(true);
  }

  useEffect(() => {
    return () => {
      glanceAbortRef.current?.abort();
    };
  }, []);

  const openGlance = useCallback(
    async (req: ReaderGlanceRequestV1, label?: string) => {
      glanceAbortRef.current?.abort();
      const controller = new AbortController();
      glanceAbortRef.current = controller;
      setGlanceState({ loading: true, data: null, label });
      try {
        const res = await fetchCitationGlance(req, controller.signal);
        if (!controller.signal.aborted) {
          setGlanceState({ loading: false, data: res, label });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setGlanceState(null);
          toast(
            error instanceof LibraryChanged ? error.message : t("toastGlanceFailed"),
            true,
          );
        }
      }
    },
    [t, toast],
  );

  const enterParallel = useCallback(
    (targetId: string, echo?: ReaderEchoItemV1) => {
      if (!targetId || targetId === paperId) return;
      if (!parallelPaperId) {
        savedLayoutBeforeParallel.current = {
          left: drawerOpen,
          right: inspectorOpen,
        };
      }
      setGlanceState(null);
      setDrawerOpen(false);
      setInspectorOpen(false);
      setParallelTitle(t("comparePaperDefaultTitle"));
      setParallel((prev) => ({
        paperId: targetId, echo, visit: echo ? (prev?.visit ?? 0) + 1 : 0,
      }));
    },
    [drawerOpen, inspectorOpen, paperId, parallelPaperId, t],
  );

  function glancePaper(targetPaperId: string, title: string) {
    void openGlance({ sourcePaperId: paperId, targetPaperId }, title.slice(0, 24));
  }

  const exitParallel = useCallback(() => {
    setParallel(null);
    const saved = savedLayoutBeforeParallel.current;
    savedLayoutBeforeParallel.current = null;
    if (saved) {
      setDrawerOpen(saved.left);
      setInspectorOpen(saved.right);
    }
  }, []);

  async function appendMarkdownToNote(markdownSnippet: string, toastMessage: string) {
    const existing = noteRes.data ?? (await noteRes.mutate());
    if (!existing || noteRes.changed) {
      toast(t("toastNoteWriteFailed"), true);
      return;
    }
    studio.setDraft(
      (draft) =>
        appendMarkdown(
          draft ?? existing.note?.markdown ?? "",
          markdownSnippet,
        ),
      existing.note ?? EMPTY_NOTE,
    );
    if (await studio.persist()) {
      toast(toastMessage);
    } else {
      setStudioTab("notes");
      setInspectorOpen(true);
      toast(t("toastNoteStayedInDraft"), true);
    }
  }

  async function handleSaveQuickExplain(
    selection: SelectionContext,
    result: QuickExplainResponseV1,
  ) {
    await appendMarkdownToNote(
      formatQuickExplainNote(selection.text, selection.page, result, locale),
      t("toastQuickExplainSaved"),
    );
  }

  function handleQuoteEcho(item: ReaderEchoItemV1) {
    void appendMarkdownToNote(
      formatEchoNoteMarkdown(item, locale),
      t("toastEchoQuoted"),
    );
  }

  const jumpFromAi = async (
    source: Parameters<OpenSource>[0],
    page: number,
    citation?: Parameters<OpenSource>[2],
    region?: { rect: RegionRect; attachment: string },
  ) => {
    const paper = paperRes.data;
    if (
      !paper ||
      (region && annotationToken(paper) !== region.attachment) ||
      !currentSource(paper, source) ||
      !source.pages.includes(page) ||
      !doc ||
      page < 1 ||
      page > doc.numPages ||
      (typeof paper.metadata.pageCount === "number" &&
        paper.metadata.pageCount !== doc.numPages)
    ) {
      toast(t("toastCannotVerifyPage"), true);
      return;
    }
    const from = previewControls.current?.begin();
    if (!from) {
      toast(t("toastRestoringPosition"));
      return;
    }
    if (!preview && document.activeElement instanceof HTMLElement)
      returnFocus.current = document.activeElement;
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    const nonce = ++jumpNonce.current;
    setJumpTarget(null);
    setPreview({ from, message: t("previewChecking") });
    if (!wideRight) setInspectorOpen(false);
    try {
      const rects = region ? [region.rect] : citation?.context
        ? await doc
            .getPage(page)
            .then(readPageText)
            .then((data) => citationRects(data, citation))
            .catch(() => [])
        : [];
      controller.signal.throwIfAborted();
      const check = await libraryFetch(
        `/api/papers/${encodeURIComponent(paperId)}/pdf?v=${source.pdfSha256}`,
        {
          method: "HEAD",
          headers: { "X-Library-Session": session },
          cache: "no-store",
          signal: controller.signal,
        },
      );
      if (
        !check.ok ||
        !check.headers.get("content-type")?.startsWith("application/pdf")
      )
        throw new Error();
      if (region && !(await checkRegion({ paperId, page, attachment: region.attachment }, controller.signal)))
        throw new Error();
      if (controller.signal.aborted) return;
      setJumpTarget({ page, rects, nonce, preview: true });
      setPreview({
        from,
        message: rects.length
          ? t("previewViewingQuote")
          : citation
            ? t("previewPageFallback")
            : t("previewPageOnly"),
      });
    } catch {
      if (!controller.signal.aborted)
        setPreview({ from, message: t("previewAttachmentChanged") });
    }
  };

  const returnToReading = useCallback(() => {
    checking.current?.abort();
    setJumpTarget(null);
    previewControls.current?.restore();
    setPreview(null);
    if (!wideRight) setInspectorOpen(true);
    const trigger = returnFocus.current;
    returnFocus.current = null;
    requestAnimationFrame(() => {
      if (trigger?.isConnected && checking.current?.signal.aborted)
        trigger.focus({ preventScroll: true });
    });
  }, [wideRight]);

  useEffect(() => {
    if (!preview) return;
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing
      )
        returnToReading();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [preview, returnToReading]);

  const back = (
    <Link
      href={backTarget.href}
      replace={Boolean(returnPath)}
      aria-label={backTarget.title}
      className={styles.backLink}
      title={backTarget.title}
    >
      <ArrowLeft />
      <span className={styles.backLinkLabel}>{backTarget.label}</span>
    </Link>
  );
  if (paperRes.error) {
    if (paperRes.error instanceof ApiFault && paperRes.error.fault.status === 404) {
      return (
        <div className={styles.shell}>
          <div role="alert" className="center">
            <FileText aria-hidden="true" />
            <h2>{t("paperMissing")}</h2>
            <Link className="primary" href="/library">
              <ArrowLeft aria-hidden="true" />
              {t("backLibraryTitle")}
            </Link>
          </div>
        </div>
      );
    }
    return (
      <div className={styles.shell}>
        <header className={styles.topbar}>{back}</header>
        <LoadError retry={() => void paperRes.mutate()} />
      </div>
    );
  }
  if (!paperRes.data) {
    return (
      <div className={styles.shell}>
        <header className={styles.topbar}>{back}</header>
        <Loading />
      </div>
    );
  }
  const currentPaper = paperRes.data;
  const highlights = highlightsRes.data ?? [];
  const hasPdf = currentPaper.pdfStatus === "ready";
  const downloading = currentPaper.pdfStatus === "downloading";
  const copy = pdfCopy.safeParse(currentPaper.metadata.pdfCopy).data;
  const browserPdfMatch = currentPaper.metadata.pdfBrowserMatch;
  const canDownloadPdf = pdfAccess(currentPaper) !== null;
  const totalPages = doc?.numPages ?? 0;

  function zoom(step: number) {
    setZoomMode("manual");
    setManualScale(
      Math.min(3, Math.max(0.2, Math.round((scale + step) * 100) / 100)),
    );
  }

  return (
    <div className={styles.shell} data-paper-tone={paperTone}>
      {replacement && (
        <Dialog title={t("replacePdf")} close={() => setReplacement(null)}>
          <p>{t("replacementImpact", { name: replacement.file.name })}</p>
          <footer>
            <button type="button" className="secondary" onClick={() => setReplacement(null)}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className="danger"
              disabled={busyPdf}
              onClick={() => {
                setReplacement(null);
                void uploadPdf(replacement.file, undefined, replacement.token);
              }}
            >
              {t("replacePdf")}
            </button>
          </footer>
        </Dialog>
      )}
      {reviewing && <PaperReview paper={currentPaper} readerScope={libraryScope}
        close={() => setReviewing(false)} onChange={updated => void paperRes.mutate(updated, false)} />}
      <header className={styles.topbar}>
        {back}
        <h1 className={styles.docTitle} title={currentPaper.title}>
          {currentPaper.title}
        </h1>
        <PublicationHint paper={currentPaper} always onOpen={() => setReviewing(true)} />
        {hasPdf &&
          (browserPdfMatch === "doi" || browserPdfMatch === "title") && (
            <span
              className={styles.verifiedBadge}
              title={t("pdfVerifiedLabel")}
              aria-label={t("pdfVerifiedLabel")}
              data-pdf-verified="true"
            >
              <CheckCircle2 aria-hidden="true" />
              <span className="sr-only">{t("pdfVerifiedLabel")}</span>
            </span>
          )}
        <ImportancePicker
          className={styles.importance}
          scrollDismissal="ancestors"
          aria-label={`${PAPER_IMPORTANCE[currentPaper.importance].stars} ${importanceLabel(currentPaper.importance)}`}
          value={currentPaper.importance}
          disabled={savingImportance}
          onChoose={(value) => void updateImportance(value)}
        >
          <ImportanceStars>
            {PAPER_IMPORTANCE[currentPaper.importance].stars}
          </ImportanceStars>
        </ImportancePicker>
        <Select
          size="md"
          wrapperClassName={styles.statusSelectWrap}
          aria-label={t("readStatusAria")}
          value={currentPaper.readStatus}
          onChange={(event) =>
            void updateReadStatus(event.target.value as Paper["readStatus"])
          }
        >
          {READER_READ_STATUS_KEYS.map(([value, labelKey]) => (
            <option key={value} value={value}>
              {t(labelKey)}
            </option>
          ))}
        </Select>

        {hasPdf && (
          <>
            <SegmentedCapsule
              role="group"
              ariaLabel={t("pdfInteractionAria")}
              value={mode}
              onChange={setMode}
              items={[
                { id: "text", label: t("modeTextSelect") },
                { id: "crop", label: t("modeAreaCrop") },
              ]}
            />
            <RegionReader
              key={annotationToken(currentPaper)}
              ref={regionControls}
              doc={doc}
              paperId={paperId}
              attachment={annotationToken(currentPaper)}
              page={currentPage}
              preview={Boolean(preview)}
              onLocated={handleJumpToPage}
              onCrop={() => setMode("crop")}
              onSave={(draft, label) => handleCreateClip(draft, "save", label)}
              onSource={(mark, attachment) => {
                if (version)
                  void jumpFromAi(
                    { paperId, pdfSha256: version, pages: [mark.page] },
                    mark.page,
                    undefined,
                    { rect: mark.rect, attachment },
                  );
              }}
            />
            <div
              className={styles.pdfControls}
              aria-label={t("pdfControlsAria")}
              data-current-page={currentPage}
              data-total-pages={totalPages}
            >
              <button
                type="button"
                className={styles.zoomLabel}
                aria-label={t("zoomOutAria")}
                onClick={() => zoom(-0.15)}
              >
                −
              </button>
              <button
                type="button"
                className={styles.zoomFit}
                aria-pressed={zoomMode === "fit"}
                onClick={() => setZoomMode("fit")}
              >
                {t("zoomFitBtn")}
              </button>
              <output
                className={styles.zoomPercent}
                aria-label={t("zoomPercentAria")}
              >
                {Math.round(scale * 100)}%
              </output>
              <button
                type="button"
                className={styles.zoomLabel}
                aria-label={t("zoomInAria")}
                onClick={() => zoom(0.15)}
              >
                +
              </button>
              <span className={styles.divider} />
              <button
                type="button"
                className={styles.pageArrow}
                aria-label={t("prevPageAria")}
                disabled={currentPage <= 1}
                onClick={() => handleJumpToPage(currentPage - 1)}
              >
                <ChevronLeft />
              </button>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const parsed = Number(pageDraft ?? currentPage);
                  if (totalPages > 0 && parsed >= 1 && Number.isSafeInteger(parsed))
                    handleJumpToPage(Math.min(totalPages, parsed));
                  setPageDraft(null);
                }}
              >
                <input
                  aria-label={t("currentPageAria")}
                  inputMode="numeric"
                  disabled={!totalPages}
                  className={styles.pageInput}
                  value={pageDraft ?? String(currentPage)}
                  onChange={(event) => setPageDraft(event.target.value)}
                />
              </form>
              <span>/ {totalPages || "—"}</span>
              <button
                type="button"
                className={styles.pageArrow}
                aria-label={t("nextPageAria")}
                disabled={!totalPages || currentPage >= totalPages}
                onClick={() => handleJumpToPage(currentPage + 1)}
              >
                <ChevronRight />
              </button>
            </div>
          </>
        )}

        <div className={styles.rightTools}>
          <EchoPopover
            attachment={annotationToken(currentPaper)}
            paperId={paperId}
            currentPage={currentPage}
            onGlancePaper={(item) => glancePaper(item.paperId, item.paperTitle)}
            onParallelPaper={(item) => enterParallel(item.paperId, item)}
            onQuoteEcho={handleQuoteEcho}
          />
          <ParallelPickerPopover
            currentPaperId={paperId}
            activePaperId={parallelPaperId}
            onGlancePaper={glancePaper}
            onSelectPaper={enterParallel}
            onExitParallel={exitParallel}
          />
          <DeskButton paperId={paperId} page={version && totalPages && reading.initial
            ? { version, page: currentPage } : undefined} />
          {hasPdf && (
            <button
              type="button"
              className={styles.paperToneBtn}
              aria-pressed={paperTone === "soft"}
              data-paper-tone-toggle="true"
              title={
                paperTone === "soft"
                  ? t("paperToneSoftTitle")
                  : t("paperToneOriginalTitle")
              }
              onClick={togglePaperTone}
            >
              {paperTone === "soft" ? (
                <Moon aria-hidden="true" />
              ) : (
                <Sun aria-hidden="true" />
              )}
              <span>
                {paperTone === "soft"
                  ? t("paperToneSoft")
                  : t("paperToneOriginal")}
              </span>
            </button>
          )}
          <div className={styles.desktopInlineActions}>
            {!hasPdf && canDownloadPdf && (
              <button
                type="button"
                className="secondary"
                disabled={busyPdf || downloading}
                onClick={() => void handleDownloadOa()}
              >
                {busyPdf ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Download />
                )}
                {downloading ? t("fetchingPdf") : t("fetchPdf")}
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={addingReadingTask}
              data-reader-add-reading-list="true"
              onClick={() => void addPaperToReadingList()}
            >
              <ListPlus />
              {t("addToReadingList")}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busyPdf}
              onClick={() => fileInputRef.current?.click()}
            >
              {busyPdf ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <FileUp />
              )}
              {hasPdf ? t("replacePdf") : t("uploadPdf")}
            </button>
            <div ref={exportMenuRef} className={styles.exportWrap}>
              <button
                type="button"
                className="secondary"
                aria-expanded={exportOpen}
                onClick={() => setExportOpen((open) => !open)}
              >
                <FileDown />
                {t("exportBtn")}
              </button>
              {exportOpen && (
                <div
                  className={styles.exportMenu}
                  aria-label={t("exportMenuAria")}
                >
                  <a
                    href={`/api/papers/${paperId}/export?format=obsidian`}
                    download
                    onClick={downloadObsidian}
                  >
                    <FileText />
                    {t("exportObsidian")}
                  </a>
                  <button type="button" onClick={() => void copyBibtex()}>
                    <ClipboardCopy />
                    {t("copyBibtex")}
                  </button>
                  <a
                    href={`/api/papers/${paperId}/export?format=markdown`}
                    download
                    onClick={() => setExportOpen(false)}
                  >
                    <FileText />
                    {t("exportNotesMd")}
                  </a>
                  <a
                    href={`/api/papers/${paperId}/export?format=bibtex`}
                    download
                    onClick={() => setExportOpen(false)}
                  >
                    <Download />
                    {t("exportCitationBib")}
                  </a>
                </div>
              )}
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            aria-label={t("toolbarUploadPdfAria")}
            onClick={() => { replaceTarget.current = hasPdf ? replacementToken(currentPaper) : undefined; }}
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleUploadPdf(file, undefined, replaceTarget.current);
              replaceTarget.current = undefined;
              event.target.value = "";
            }}
          />

          <div ref={moreMenuRef} className={styles.compactMoreWrap}>
            <button
              type="button"
              className={styles.panelToggle}
              aria-label={t("moreActionsAria")}
              title={t("moreActionsTitle")}
              aria-expanded={moreOpen}
              aria-haspopup="menu"
              data-reader-more-btn="true"
              onClick={() => setMoreOpen((open) => !open)}
            >
              <MoreHorizontal />
            </button>
            {moreOpen && (
              <div
                className={styles.exportMenu}
                role="menu"
                aria-label={t("moreActionsAria")}
              >
                {!hasPdf && canDownloadPdf && (
                  <button
                    type="button"
                    disabled={busyPdf || downloading}
                    onClick={() => {
                      setMoreOpen(false);
                      void handleDownloadOa();
                    }}
                  >
                    <Download />
                    {downloading ? t("fetchingPdf") : t("fetchPdf")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={addingReadingTask}
                  onClick={() => {
                    setMoreOpen(false);
                    void addPaperToReadingList();
                  }}
                >
                  <ListPlus />
                  {t("addToReadingList")}
                </button>
                <button
                  type="button"
                  disabled={busyPdf}
                  onClick={() => {
                    setMoreOpen(false);
                    fileInputRef.current?.click();
                  }}
                >
                  <FileUp />
                  {hasPdf ? t("replacePdf") : t("uploadPdf")}
                </button>
                <div className={styles.menuDivider} />
                <a
                  href={`/api/papers/${paperId}/export?format=obsidian`}
                  download
                  onClick={(e) => {
                    setMoreOpen(false);
                    void downloadObsidian(e);
                  }}
                >
                  <FileText />
                  {t("exportObsidian")}
                </a>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    void copyBibtex();
                  }}
                >
                  <ClipboardCopy />
                  {t("copyBibtex")}
                </button>
                <a
                  href={`/api/papers/${paperId}/export?format=markdown`}
                  download
                  onClick={() => setMoreOpen(false)}
                >
                  <FileText />
                  {t("exportNotesMd")}
                </a>
                <a
                  href={`/api/papers/${paperId}/export?format=bibtex`}
                  download
                  onClick={() => setMoreOpen(false)}
                >
                  <Download />
                  {t("exportCitationBib")}
                </a>
              </div>
            )}
          </div>

          <button
            type="button"
            className={styles.panelToggle}
            aria-label={t("leftPanelLabel")}
            title={
              leftOpen ? t("leftPanelCollapseTitle") : t("leftPanelExpandTitle")
            }
            aria-expanded={leftOpen}
            onClick={() => {
              if (!leftOpen && !wideRight) setInspectorOpen(false);
              setDrawerOpen(!leftOpen);
            }}
          >
            <PanelLeft />
            <span className={styles.panelToggleLabel}>
              {t("leftPanelLabel")}
            </span>
          </button>
          <button
            type="button"
            className={styles.panelToggle}
            aria-label={t("rightPanelLabel")}
            title={
              rightOpen
                ? t("rightPanelCollapseTitle")
                : t("rightPanelExpandTitle")
            }
            aria-expanded={rightOpen}
            onClick={() => {
              if (!rightOpen && !wideRight) setDrawerOpen(false);
              setInspectorOpen(!rightOpen);
            }}
          >
            <PanelRight />
            <span className={styles.panelToggleLabel}>
              {t("rightPanelLabel")}
            </span>
          </button>
        </div>
      </header>

      {hasPdf && copy && (
        <div className={styles.copyNotice} data-pdf-copy={copy.stage}>
          <strong>{t(copy.stage === "accepted" ? "copyAccepted" :
            copy.stage === "preprint" ? "copyPreprint" :
            copy.stage === "published" ? "copyPublished" : "copyUnknown")}</strong>
          {" · "}{copy.host}{copy.arxiv && " " + copy.arxiv}{" · "}{t("copyPages")}
        </div>
      )}

      <div className={styles.split}>
        <ReaderDrawer
          open={leftOpen}
          tab={drawerTab}
          onTab={setDrawerTab}
          doc={doc}
          currentPage={currentPage}
          highlights={highlights}
          onSearchRects={setSearchRects}
          onJumpPage={handleJumpToPage}
          onJump={jumpHighlight}
          onUpdate={handleUpdateHighlightAnnotation}
          onDelete={handleDeleteHighlight}
        />
        <div className={companionStyles.parallelSplitHost}>
          <div className={`${styles.readingPane} ${companionStyles.parallelLeftWrap}`}>
            {!reading.initial ? (
              <Loading />
            ) : (
              <PanelErrorBoundary
                panelName={t("pdfViewerPanelName")}
                resetKey={paperId}
              >
                <PdfViewer
                  reading={reading}
                  previewControls={previewControls}
                  paper={currentPaper}
                  scale={scale}
                  mode={mode}
                  currentPage={currentPage}
                  highlights={highlights}
                  searchRects={searchRects}
                  jumpTarget={jumpTarget}
                  busyPdf={busyPdf}
                  onDocLoaded={handleDocLoaded}
                  regions={regionControls}
                  onFitScaleChange={setFitScale}
                  onCurrentPageChange={setCurrentPage}
                  onCreateHighlight={handleCreateHighlight}
                  onSaveClip={handleCreateClip}
                  onSaveQuickExplain={handleSaveQuickExplain}
                  onGlanceCitation={(hint) =>
                    void openGlance(
                      {
                        sourcePaperId: paperId,
                        citationText: hint.citationText,
                        doi: hint.doi,
                      },
                      hint.citationText,
                    )
                  }
                  onAskSelection={(selection, explanation) =>
                    ask({
                      page: selection.page,
                      text: selection.text,
                      question: t("promptExplainPassage"),
                      askImmediately: !explanation,
                      stewardPrompt: explanation
                        ? [
                            t("stewardContinueLine1", { page: selection.page }),
                            t("stewardContinueLine2", {
                              text: selection.text.slice(0, 550),
                            }),
                            t("stewardContinueLine3", {
                              explanation: explanation.explanation.slice(0, 330),
                            }),
                          ].join("\n")
                        : undefined,
                    })
                  }
                  onSelectHighlight={(h) => {
                    setDrawerTab("annotations");
                    setDrawerOpen(true);
                    if (!wideRight) setInspectorOpen(false);
                    jumpHighlight(h);
                  }}
                  onDownloadOa={handleDownloadOa}
                  onUploadPdf={handleUploadPdf}
                />
              </PanelErrorBoundary>
            )}
            {preview && (
              <div className={styles.previewBar} data-reader-preview>
                <span role="status">{preview.message}</span>
                <button type="button" onClick={returnToReading}>
                  <ArrowLeft size={14} aria-hidden="true" />
                  {t("previewReturnBtn", { page: preview.from })}
                </button>
              </div>
            )}
          </div>

          {parallelPaperId && (
            <>
              <ParallelCompareCapsule
                key={`brief:${paperId}:${parallelPaperId}`}
                leftPaperId={paperId}
                rightPaperId={parallelPaperId}
                leftTitle={currentPaper.title}
                rightTitle={parallelTitle}
              />
              <PanelErrorBoundary
                panelName={t("parallelPanePanelName")}
                resetKey={parallelPaperId}
                onClose={exitParallel}
              >
                <SecondaryParallelPane
                  key={`${parallelPaperId}:${parallel?.visit}`}
                  paperId={parallelPaperId}
                  echo={parallel?.echo}
                  onTitleResolved={setParallelTitle}
                  onClose={exitParallel}
                />
              </PanelErrorBoundary>
            </>
          )}

          {glanceState && (
            <CitationGlanceCard
              loading={glanceState.loading}
              data={glanceState.data}
              citationLabel={glanceState.label}
              onParallelCompare={enterParallel}
              onCopyQuery={(q) => {
                void navigator.clipboard
                  .writeText(q)
                  .then(() => toast(t("toastCopiedQuery")))
                  .catch(() => toast(t("toastCopyQueryFailed"), true));
              }}
              onClose={() => {
                glanceAbortRef.current?.abort();
                setGlanceState(null);
              }}
            />
          )}
        </div>
        <aside
          className={styles.inspectorPane}
          style={{ width: inspectorWidth }}
          aria-label={t("inspectorPaneAria")}
          hidden={!rightOpen}
        >
          <div
            role="separator"
            aria-label={t("resizeInspectorAria")}
            aria-orientation="vertical"
            aria-valuenow={inspectorWidth}
            aria-valuemin={380}
            aria-valuemax={460}
            className={styles.resizeHandle}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              resizeStart.current = inspectorWidth + event.clientX;
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                setInspectorWidth(
                  Math.max(
                    380,
                    Math.min(460, resizeStart.current - event.clientX),
                  ),
                );
            }}
          />
          <header className={styles.inspectorHeader}>
            <SegmentedCapsule
              role="tablist"
              fullWidth
              ariaLabel={t("rightWorkspaceAria")}
              value={studioTab}
              onChange={setStudioTab}
              items={[
                { id: "notes", label: t("studioNotesTab") },
                { id: "ai", label: t("studioAiTab") },
              ]}
            />
          </header>
          <div className={styles.studioPanel} hidden={studioTab !== "notes"}>
            {noteRes.error && !noteRes.changed && !noteRes.data ? (
              <LoadError retry={() => void noteRes.mutate()} />
            ) : (
              <PanelErrorBoundary
                panelName={t("studioNotesTab")}
                resetKey={paperId}
                compact
              >
                <NoteStudio
                  studio={studio}
                  currentPage={currentPage}
                  highlights={highlights}
                  brief={briefRes.data ?? null}
                  onJumpPage={handleJumpToPage}
                  onJumpHighlight={jumpHighlight}
                  onZoomClip={zoomToClip}
                />
              </PanelErrorBoundary>
            )}
          </div>
          <div className={styles.studioPanel} hidden={studioTab !== "ai"}>
            <PanelErrorBoundary
              panelName={t("studioAiTab")}
              resetKey={paperId}
              compact
            >
              <AiInspector
                paper={currentPaper}
                activeTab={activeTab}
                onTabChange={setActiveTab}
                brief={briefRes.data ?? null}
                generatingBrief={generatingBrief}
                onGenerateBrief={handleGenerateBrief}
                selectedPassage={selectedPassage}
                onClearSelectedPassage={(passage) =>
                  setSelectedPassage((current) =>
                    current === passage ? null : current,
                  )
                }
                onJumpToPage={jumpFromAi}
              />
            </PanelErrorBoundary>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function ReaderShell({ paperId, libraryScope }: ReaderProps) {
  return (
    <Feedback>
      <Suspense fallback={<Loading />}>
        <ReaderInner
          key={JSON.stringify([libraryScope, paperId])}
          paperId={paperId}
          libraryScope={libraryScope}
        />
      </Suspense>
    </Feedback>
  );
}
