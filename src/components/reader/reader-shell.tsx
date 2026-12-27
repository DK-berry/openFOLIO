"use client";

import Link from "next/link";
import { PaperReview, PublicationHint } from "../library/paper-review";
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
import {
  apiError,
  highlight,
  paper,
  type Highlight,
  type Paper,
  PAPER_IMPORTANCE,
  type PaperImportance,
} from "@/shared";
import { EMPTY_NOTE, useLibraryNote } from "./library-note";
import { elsevierDoi } from "@/shared/elsevier-doi";
import { ImportancePicker, ImportanceStars } from "../ui/importance-picker";
import { LibraryChanged, libraryFetch, request, useResource } from "../api";
import { Feedback, LoadError, Loading, useToast } from "../ui/feedback";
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
  READER_READ_STATUS_OPTIONS,
  resolveReaderBackTarget,
} from "./reader-utils";
import {
  briefPayloadSchema,
  downloadResponseSchema,
  highlightListSchema,
  highlightRects,
  scaleRect,
  type ClipAction,
  type ClipDraft,
  type InteractionMode,
  type JumpTarget,
  type PageRect,
  type OpenSource,
  type Passage,
  type SelectionContext,
} from "./types";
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

function friendlyReaderPdfError(raw?: string): string {
  if (!raw) return "自动下载没成功，可以点「上传 PDF」手动添加";
  if (/未获取到这篇论文的 PDF/.test(raw)) {
    return raw;
  }
  if (/文库已切换|PDF 版本不同/.test(raw)) return raw;
  if (/SHA-256|校验/i.test(raw)) {
    return "PDF 文件处理失败，请重试或换一个文件";
  }
  if (/暂无开放获取/i.test(raw)) {
    return "暂未找到开放获取的 PDF，可以手动上传";
  }
  return "自动下载没成功，可以点「上传 PDF」手动添加";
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
  const toast = useToast();
  const { session } = useDesk();
  const searchParams = useSearchParams();
  const fromParam = searchParams.get("from");
  const initialPageParam = Number.parseInt(searchParams.get("page") ?? "", 10);
  const initialTargetPageRef = useRef<number | null>(
    Number.isSafeInteger(initialPageParam) && initialPageParam >= 1
      ? initialPageParam
      : null,
  );
  const glanceAbortRef = useRef<AbortController | null>(null);
  const [glanceState, setGlanceState] = useState<{
    loading: boolean;
    data: ReaderGlanceResponseV1 | null;
    label?: string;
  } | null>(null);
  const [parallelPaperId, setParallelPaperId] = useState<string | null>(null);
  const [parallelTitle, setParallelTitle] = useState<string>("对照论文");
  const savedLayoutBeforeParallel = useRef<{
    left: boolean | null;
    right: boolean | null;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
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
  );

  const [reviewing, setReviewing] = useState(false);
  const paperRes = useResource(`/api/papers/${paperId}`, paper, session);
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
      toast("已加入精读清单");
    } catch {
      toast("加入精读清单失败，请重试", true);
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
    setPreview((previous) => previous && { ...previous, message: "临时查看" });
    return nonce;
  }, []);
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
      toast("未能更新重要度，请重试", true);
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
      toast("阅读状态已更新");
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
      if (seq !== readStatusSeqRef.current) return;
      toast("更新状态失败，请重试", true);
    }
  }

  async function handleDownloadOa() {
    if (busyPdf) return;
    setBusyPdf(true);
    try {
      const result = await request(
        `/api/papers/${paperId}/download`,
        downloadResponseSchema,
        "POST",
        {},
      );
      await paperRes.mutate(result.paper, false);
      await briefRes.mutate();
      toast(`PDF 已就绪（共 ${result.pageCount} 页）`);
    } catch (error) {
      toast(
        friendlyReaderPdfError(
          error instanceof Error ? error.message : undefined,
        ),
        true,
      );
      await paperRes.mutate();
    } finally {
      setBusyPdf(false);
    }
  }

  async function handleUploadPdf(file: File, source?: "browser") {
    if (busyPdf) return;
    setBusyPdf(true);
    try {
      const form = new FormData();
      form.append("file", file);
      if (source) form.append("source", source);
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
      const result = downloadResponseSchema.parse(json);
      await paperRes.mutate(result.paper, false);
      await briefRes.mutate();
      toast(`PDF 已就绪（共 ${result.pageCount} 页）`);
    } catch (error) {
      toast(
        source === "browser" && error instanceof Error
          ? error.message
          : friendlyReaderPdfError(
              error instanceof Error ? error.message : undefined,
            ),
        true,
      );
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
      toast(force ? "已重新生成 AI 摘要与研究启发" : "AI 摘要与研究启发已就绪");
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "生成 AI 摘要失败，请重试",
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

  async function handleCreateHighlight(
    selection: SelectionContext,
    color: string,
    quote: boolean,
  ) {
    let created: Highlight;
    try {
      created = await request(
        `/api/papers/${paperId}/highlights`,
        highlight,
        "POST",
        {
          page: selection.page,
          rects: selection.rects.map((rect) => scaleRect(rect, 100)),
          text: selection.text,
          color,
        },
      );
      await recordHighlight(created);
    } catch {
      toast("创建高亮失败，请重试", true);
      return false;
    }
    if (quote) {
      await insertAnnotation(created);
    } else {
      toast(`已添加第 ${created.page} 页高亮`);
    }
    return true;
  }

  async function handleCreateClip(draft: ClipDraft, action: ClipAction) {
    const form = new FormData();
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
        throw new Error(apiError.safeParse(result).data?.error.message);
      created = highlight.parse(result);
      await recordHighlight(created);
    } catch {
      toast(
        draft.image.size > 5 * 1024 * 1024
          ? "图片超过 5 MB，请缩小框选范围"
          : "保存剪藏失败，请重试",
        true,
      );
      return false;
    }
    if (action === "note") {
      await insertAnnotation(created);
    } else if (action === "ai") {
      ask({
        page: draft.page,
        text: draft.pageText,
        question: `请根据论文第 ${draft.page} 页的原文解释我框选的图表或公式，优先引用相关图注和公式说明。说明它要回答的问题、变量含义和作者据此得出的结论。原文信息不足时请明确指出。`,
        askImmediately: true,
      });
      toast("剪藏已保存");
    } else {
      toast("剪藏已保存");
    }
    return true;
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
      toast("批注已保存");
      return true;
    } catch {
      toast("保存批注失败，请重试", true);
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
      toast("标注已删除");
    } catch {
      toast("删除标注失败，请重试", true);
    }
  }

  async function insertAnnotation(created: Highlight) {
    const existing = noteRes.data ?? (await noteRes.mutate());
    if (!existing || noteRes.changed) {
      toast("标注已保存，笔记暂时无法打开", true);
      return;
    }
    studio.setDraft(
      (draft) =>
        appendMarkdown(
          draft ?? existing.note?.markdown ?? "",
          annotationMarkdown(created),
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
    else toast("笔记保存失败，请重试后再导出", true);
  }

  async function copyBibtex() {
    try {
      const response = await libraryFetch(
        `/api/papers/${paperId}/export?format=bibtex`,
      );
      if (!response.ok) throw new Error("BibTeX unavailable");
      await navigator.clipboard.writeText(await response.text());
      setExportOpen(false);
      toast("BibTeX 已复制");
    } catch {
      toast("复制 BibTeX 失败，请重试", true);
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
          toast(error instanceof LibraryChanged ? error.message : "暂时无法查询库内引文，请重试", true);
        }
      }
    },
    [toast],
  );

  const enterParallel = useCallback(
    (targetId: string) => {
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
      setParallelTitle("对照论文");
      setParallelPaperId(targetId);
    },
    [drawerOpen, inspectorOpen, paperId, parallelPaperId],
  );

  function glancePaper(targetPaperId: string, title: string) {
    void openGlance({ sourcePaperId: paperId, targetPaperId }, title.slice(0, 24));
  }

  const exitParallel = useCallback(() => {
    setParallelPaperId(null);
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
      toast("暂时无法写入笔记，请稍后重试", true);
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
      toast("内容已留在笔记草稿中，请核对保存状态", true);
    }
  }

  async function handleSaveQuickExplain(
    selection: SelectionContext,
    result: QuickExplainResponseV1,
  ) {
    await appendMarkdownToNote(
      formatQuickExplainNote(selection.text, selection.page, result),
      "速解已记入笔记",
    );
  }

  function handleQuoteEcho(item: ReaderEchoItemV1) {
    void appendMarkdownToNote(formatEchoNoteMarkdown(item), "库内回响已摘入笔记");
  }

  const jumpFromAi: OpenSource = async (source, page, citation) => {
    const paper = paperRes.data;
    if (
      !paper ||
      !currentSource(paper, source) ||
      !source.pages.includes(page) ||
      !doc ||
      page < 1 ||
      page > doc.numPages ||
      (typeof paper.metadata.pageCount === "number" &&
        paper.metadata.pageCount !== doc.numPages)
    ) {
      toast("无法在当前 PDF 核对该页，请重新打开论文", true);
      return;
    }
    const from = previewControls.current?.begin();
    if (!from) {
      toast("正在恢复阅读位置，请稍后重试");
      return;
    }
    if (!preview && document.activeElement instanceof HTMLElement)
      returnFocus.current = document.activeElement;
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    const nonce = ++jumpNonce.current;
    setJumpTarget(null);
    setPreview({ from, message: "核对引文中…" });
    if (!wideRight) setInspectorOpen(false);
    try {
      const rects = citation?.context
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
      if (controller.signal.aborted) return;
      setJumpTarget({ page, rects, nonce, preview: true });
      setPreview({
        from,
        message: rects.length
          ? "查看原句"
          : citation
            ? "原句无法唯一定位，仅显示该页"
            : "仅定位到页",
      });
    } catch {
      if (!controller.signal.aborted)
        setPreview({ from, message: "附件已变更或不可用，请重新打开" });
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
  const browserPdfMatch = currentPaper.metadata.pdfBrowserMatch;
  const canDownloadPdf = Boolean(
    currentPaper.oaPdfUrl ||
    currentPaper.arxivId ||
    elsevierDoi(currentPaper.doi) ||
    /arxiv\.org\/(?:abs|pdf|html)\//i.test(currentPaper.externalUrl ?? ""),
  );
  const totalPages = doc?.numPages ?? 0;

  function zoom(step: number) {
    setZoomMode("manual");
    setManualScale(
      Math.min(3, Math.max(0.2, Math.round((scale + step) * 100) / 100)),
    );
  }

  return (
    <div className={styles.shell} data-paper-tone={paperTone}>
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
              title="本篇 PDF 已核对"
              aria-label="本篇 PDF 已核对"
              data-pdf-verified="true"
            >
              <CheckCircle2 aria-hidden="true" />
              <span className="sr-only">本篇 PDF 已核对</span>
            </span>
          )}
        <ImportancePicker
          className={styles.importance}
          aria-label={`${PAPER_IMPORTANCE[currentPaper.importance].stars} ${PAPER_IMPORTANCE[currentPaper.importance].label}`}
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
          aria-label="阅读状态"
          value={currentPaper.readStatus}
          onChange={(event) =>
            void updateReadStatus(event.target.value as Paper["readStatus"])
          }
        >
          {READER_READ_STATUS_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>

        {hasPdf && (
          <>
            <div
              className={styles.segmented}
              role="group"
              aria-label="PDF 交互方式"
            >
              <button
                type="button"
                aria-pressed={mode === "text"}
                onClick={() => setMode("text")}
              >
                文本划词
              </button>
              <button
                type="button"
                aria-pressed={mode === "crop"}
                onClick={() => setMode("crop")}
              >
                框选截图
              </button>
            </div>
            <div
              className={styles.pdfControls}
              aria-label="PDF 页面与缩放控制"
              data-current-page={currentPage}
              data-total-pages={totalPages}
            >
              <button
                type="button"
                className={styles.zoomLabel}
                aria-label="缩小"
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
                适应宽度
              </button>
              <output className={styles.zoomPercent} aria-label="当前缩放比例">
                {Math.round(scale * 100)}%
              </output>
              <button
                type="button"
                className={styles.zoomLabel}
                aria-label="放大"
                onClick={() => zoom(0.15)}
              >
                +
              </button>
              <span className={styles.divider} />
              <button
                type="button"
                className={styles.pageArrow}
                aria-label="上一页"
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
                  aria-label="当前页码"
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
                aria-label="下一页"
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
            paperId={paperId}
            currentPage={currentPage}
            onGlancePaper={(item) => glancePaper(item.paperId, item.paperTitle)}
            onParallelPaper={enterParallel}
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
                  ? "当前：深色柔光护眼纸面（点击切换为原色）"
                  : "当前：PDF 原色纸面（点击切换为柔光护眼）"
              }
              onClick={togglePaperTone}
            >
              {paperTone === "soft" ? (
                <Moon aria-hidden="true" />
              ) : (
                <Sun aria-hidden="true" />
              )}
              <span>{paperTone === "soft" ? "柔光" : "原色"}</span>
            </button>
          )}
          <div className={styles.desktopInlineActions}>
            {!hasPdf && canDownloadPdf && (
              <button
                type="button"
                className="secondary"
                disabled={busyPdf}
                onClick={() => void handleDownloadOa()}
              >
                {busyPdf ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Download />
                )}
                获取 PDF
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
              加入精读清单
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
              {hasPdf ? "替换 PDF" : "上传 PDF"}
            </button>
            <div ref={exportMenuRef} className={styles.exportWrap}>
              <button
                type="button"
                className="secondary"
                aria-expanded={exportOpen}
                onClick={() => setExportOpen((open) => !open)}
              >
                <FileDown />
                导出
              </button>
              {exportOpen && (
                <div className={styles.exportMenu} aria-label="导出格式">
                  <a
                    href={`/api/papers/${paperId}/export?format=obsidian`}
                    download
                    onClick={downloadObsidian}
                  >
                    <FileText />
                    导出 Obsidian .md
                  </a>
                  <button type="button" onClick={() => void copyBibtex()}>
                    <ClipboardCopy />
                    复制 BibTeX
                  </button>
                  <a
                    href={`/api/papers/${paperId}/export?format=markdown`}
                    download
                    onClick={() => setExportOpen(false)}
                  >
                    <FileText />
                    导出笔记 (.md)
                  </a>
                  <a
                    href={`/api/papers/${paperId}/export?format=bibtex`}
                    download
                    onClick={() => setExportOpen(false)}
                  >
                    <Download />
                    导出引用 (.bib)
                  </a>
                </div>
              )}
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            aria-label="工具栏上传 PDF"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleUploadPdf(file);
              event.target.value = "";
            }}
          />

          <div ref={moreMenuRef} className={styles.compactMoreWrap}>
            <button
              type="button"
              className={styles.panelToggle}
              aria-label="更多操作"
              title="PDF 与导出操作"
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
                aria-label="更多操作"
              >
                {!hasPdf && canDownloadPdf && (
                  <button
                    type="button"
                    disabled={busyPdf}
                    onClick={() => {
                      setMoreOpen(false);
                      void handleDownloadOa();
                    }}
                  >
                    <Download />
                    获取 PDF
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
                  加入精读清单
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
                  {hasPdf ? "替换 PDF" : "上传 PDF"}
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
                  导出 Obsidian .md
                </a>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    void copyBibtex();
                  }}
                >
                  <ClipboardCopy />
                  复制 BibTeX
                </button>
                <a
                  href={`/api/papers/${paperId}/export?format=markdown`}
                  download
                  onClick={() => setMoreOpen(false)}
                >
                  <FileText />
                  导出笔记 (.md)
                </a>
                <a
                  href={`/api/papers/${paperId}/export?format=bibtex`}
                  download
                  onClick={() => setMoreOpen(false)}
                >
                  <Download />
                  导出引用 (.bib)
                </a>
              </div>
            )}
          </div>

          <button
            type="button"
            className={styles.panelToggle}
            aria-label="左栏"
            title={leftOpen ? "收起左栏目录" : "展开左栏目录"}
            aria-expanded={leftOpen}
            onClick={() => {
              if (!leftOpen && !wideRight) setInspectorOpen(false);
              setDrawerOpen(!leftOpen);
            }}
          >
            <PanelLeft />
            <span className={styles.panelToggleLabel}>左栏</span>
          </button>
          <button
            type="button"
            className={styles.panelToggle}
            aria-label="右栏"
            title={rightOpen ? "收起右栏工作区" : "展开右栏工作区"}
            aria-expanded={rightOpen}
            onClick={() => {
              if (!rightOpen && !wideRight) setDrawerOpen(false);
              setInspectorOpen(!rightOpen);
            }}
          >
            <PanelRight />
            <span className={styles.panelToggleLabel}>右栏</span>
          </button>
        </div>
      </header>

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
              <PanelErrorBoundary panelName="PDF 阅读器" resetKey={paperId}>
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
                      question:
                        "请结合论文上下文解释这段原文，并说明它在方法或结论中的作用。",
                      askImmediately: !explanation,
                      stewardPrompt: explanation
                        ? [
                            `请结合第 ${selection.page} 页的上下文，继续解释这段原文。`,
                            `原文摘录：「${selection.text.slice(0, 550)}」`,
                            `速解参考：${explanation.explanation.slice(0, 330)}`,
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
              <div className={styles.previewBar}>
                <span role="status">{preview.message}</span>
                <button type="button" onClick={returnToReading}>
                  <ArrowLeft size={14} aria-hidden="true" />
                  返回阅读 · 第 {preview.from} 页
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
                panelName="双文并排副窗"
                resetKey={parallelPaperId}
                onClose={exitParallel}
              >
                <SecondaryParallelPane
                  key={parallelPaperId}
                  paperId={parallelPaperId}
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
                  .then(() => toast("已复制检索词"))
                  .catch(() => toast("复制失败，请手动复制", true));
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
          aria-label="笔记与 AI 助手"
          hidden={!rightOpen}
        >
          <div
            role="separator"
            aria-label="调整右栏宽度"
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
            <div
              className={styles.studioTabs}
              role="tablist"
              aria-label="右栏工作区"
            >
              <button
                type="button"
                role="tab"
                aria-selected={studioTab === "notes"}
                onClick={() => setStudioTab("notes")}
              >
                结构化笔记
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={studioTab === "ai"}
                onClick={() => setStudioTab("ai")}
              >
                AI 精读助手
              </button>
            </div>
          </header>
          <div className={styles.studioPanel} hidden={studioTab !== "notes"}>
            {noteRes.error && !noteRes.changed && !noteRes.data ? (
              <LoadError retry={() => void noteRes.mutate()} />
            ) : (
              <PanelErrorBoundary panelName="结构化笔记" resetKey={paperId} compact>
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
            <PanelErrorBoundary panelName="AI 精读助手" resetKey={paperId} compact>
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
