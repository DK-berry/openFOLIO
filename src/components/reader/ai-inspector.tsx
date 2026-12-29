"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Compass,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { z } from "zod";
import type { Locale } from "@/i18n/core/locale";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { currentSource, withoutVerdict } from "@/shared/reader-source";
import { type Paper } from "@/shared";
import { PublicationHint } from "../library/paper-review";
import { modelRoutingStatus } from "@/shared/model-routing";
import {
  qaResponseSchema,
  qaStreamEventSchema,
  type QaStreamEvent,
} from "@/shared/qa-stream";
import {
  effectiveRoleEndpoint,
  formatEndpointLabel,
} from "../settings/model-routing-utils";
import { stewardModelsResponse } from "../steward/chat-contract";
import { useStewardClient } from "../steward/session";
import { useToast } from "../ui/feedback";
import {
  isNearScrollBottom,
  ModelPillSwitcher,
  resolveActiveModel,
  StewardPanel,
} from "../steward/panel";
import { MarkdownView } from "./markdown-view";
import {
  type BriefPayload,
  type OpenSource,
  type Passage,
  type QaTurn,
} from "./types";
import { libraryFetch, request, useResource } from "../api";
import {
  AgentCurveLoader,
  SegmentedCapsule,
  TurnScrollbar,
  extractAnswerLead,
  hideNativeScrollbarClass,
  type TurnScrollbarItem,
} from "../ui-craft";
import craftTactile from "../ui-craft/craft-tactile.module.css";
import styles from "./reader.module.css";

const qaHistorySchema = z.object({
  turns: z.array(
    z.object({
      id: z.string(),
      question: z.string(),
      selectedText: z.string().nullable().optional(),
      selectedPage: z.number().int().positive().nullable().optional(),
      createdAt: z.string().optional(),
      result: qaResponseSchema,
    }),
  ),
});

const qaClearSchema = z.object({ deleted: z.number().int().nonnegative() });

export function sanitizeReaderError(
  error: unknown,
  locale: Locale = "zh-CN",
): string {
  const raw = error instanceof Error ? error.message : "";
  if (
    !raw ||
    raw.startsWith("[") ||
    /invalid_type|ZodError|Expected\s+/i.test(raw)
  ) {
    return locale === "en-US"
      ? "Unexpected AI response format. Try again later."
      : "AI 响应格式异常，请稍后重试";
  }
  return raw;
}

/**
 * Incrementally parse SSE frames from a text buffer, returning parsed events and remaining tail.
 */
export function drainQaSseBuffer(buffer: string): {
  events: QaStreamEvent[];
  rest: string;
} {
  const events: QaStreamEvent[] = [];
  const normalized = buffer.replace(/\r\n/g, "\n");
  const frames = normalized.split("\n\n");
  const rest = frames.pop() ?? "";
  for (const frame of frames) {
    if (!frame.trim()) continue;
    let dataText = "";
    for (const line of frame.split("\n")) {
      if (line.startsWith("data:")) {
        dataText += (dataText ? "\n" : "") + line.slice(5).trim();
      }
    }
    if (!dataText) continue;
    try {
      const parsed = qaStreamEventSchema.safeParse(JSON.parse(dataText));
      if (parsed.success) events.push(parsed.data);
    } catch {
      // Ignore malformed SSE comments or non-JSON keep-alive frames
    }
  }
  return { events, rest };
}

async function streamPaperQa(
  paperId: string,
  payload: {
    question: string;
    selectedText?: string;
    selectedPage?: number;
    pdfSha256?: string;
  },
  signal: AbortSignal,
  onEvent: (event: QaStreamEvent) => void,
  streamBrokenMessage: string,
  locale: Locale,
): Promise<{
  completed: boolean;
  fallbackResult?: z.infer<typeof qaResponseSchema>;
  errorMessage?: string;
}> {
  const response = await libraryFetch(`/api/papers/${encodeURIComponent(paperId)}/qa`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({ ...payload, stream: true }),
    signal,
  });

  if (!response.ok) {
    let message =
      locale === "en-US"
        ? `Request failed (${response.status})`
        : `请求失败 (${response.status})`;
    try {
      const json = (await response.json()) as {
        error?: { message?: string };
        message?: string;
      };
      message = json?.error?.message || json?.message || message;
    } catch {
      // Fall back to HTTP status message
    }
    throw new Error(message);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    const parsed = qaResponseSchema.parse(await response.json());
    return { completed: true, fallbackResult: parsed };
  }
  if (!response.body) {
    throw new Error(streamBrokenMessage);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;
  let errorMessage: string | undefined;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const drained = drainQaSseBuffer(buffer);
      buffer = drained.rest;
      for (const ev of drained.events) {
        if (ev.type === "done") sawDone = true;
        if (ev.type === "error") errorMessage = ev.message;
        onEvent(ev);
      }
    }
    // Drain any final complete frame without trailing blank line
    if (buffer.trim()) {
      const drained = drainQaSseBuffer(buffer + "\n\n");
      for (const ev of drained.events) {
        if (ev.type === "done") sawDone = true;
        if (ev.type === "error") errorMessage = ev.message;
        onEvent(ev);
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  return { completed: sawDone, errorMessage };
}

export type InspectorTab = "brief" | "transfer" | "qa";

const QUICK_QUESTION_KEYS = ["quickQ1", "quickQ2", "quickQ3"] as const;

export function AiInspector({
  paper,
  activeTab,
  onTabChange,
  brief,
  generatingBrief,
  onGenerateBrief,
  selectedPassage,
  onClearSelectedPassage,
  onJumpToPage,
}: {
  paper: Paper;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  brief: BriefPayload | null;
  generatingBrief: boolean;
  onGenerateBrief: (force: boolean) => Promise<void>;
  selectedPassage: Passage | null;
  onClearSelectedPassage: (passage: Passage) => void;
  onJumpToPage: OpenSource;
}) {
  const t = useT("reader");
  const { locale } = useLocale();
  const toast = useToast();
  const router = useRouter();
  const [stewardOpen, setStewardOpen] = useState(false);
  const steward = useStewardClient();
  const modelsRes = useResource("/api/models", stewardModelsResponse);
  const routingRes = useResource("/api/models/routing", modelRoutingStatus);
  const activeReaderModel = resolveActiveModel("reader", modelsRes.data);
  const activeDeepEndpoint = effectiveRoleEndpoint(routingRes.data, "deep");
  const activeModelLabel = activeDeepEndpoint
    ? formatEndpointLabel(activeDeepEndpoint, locale)
    : activeReaderModel.label;

  function formatTtft(ms?: number): string {
    if (ms === undefined || ms < 0) return "";
    if (ms < 950) return t("ttftMs", { ms: Math.max(50, Math.round(ms)) });
    return t("ttftSec", { sec: (ms / 1000).toFixed(1) });
  }

  const [turnsState, setTurnsState] = useState<{
    paperId: string;
    items: QaTurn[];
  }>({ paperId: paper.id, items: [] });
  const turns = useMemo(
    () => (turnsState.paperId === paper.id ? turnsState.items : []),
    [turnsState, paper.id],
  );
  function setTurns(updater: QaTurn[] | ((prev: QaTurn[]) => QaTurn[])) {
    setTurnsState((curr) => {
      const base = curr.paperId === paper.id ? curr.items : [];
      const next = typeof updater === "function" ? updater(base) : updater;
      return { paperId: paper.id, items: next };
    });
  }

  const [clearingQa, setClearingQa] = useState(false);
  const [draft, setDraft] = useState<{
    passage: Passage | null;
    value: string;
  } | null>(null);
  const [asking, setAsking] = useState(false);
  const [waitingMs, setWaitingMs] = useState(0);
  const [scrollPaused, setScrollPaused] = useState(false);
  const [freshBriefPaperId, setFreshBriefPaperId] = useState<string | null>(null);

  async function triggerGenerateBrief(force: boolean) {
    setFreshBriefPaperId(paper.id);
    await onGenerateBrief(force);
  }

  const qaTurnItems = useMemo<TurnScrollbarItem[]>(
    () =>
      turns.map((turn, idx) => ({
        id: turn.id,
        index: idx + 1,
        prompt: turn.question,
        answerLead: extractAnswerLead(turn.answer) || undefined,
        groupLabel: turn.selectedPage ? `p.${turn.selectedPage}` : undefined,
        targetSelector: `[data-turn-id="${turn.id}"]`,
      })),
    [turns],
  );

  const historyGeneration = useRef(0);
  const automaticallyAsked = useRef<Passage | null>(null);
  const qaAbortRef = useRef<AbortController | null>(null);
  const qaFeedRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const lastTouchYRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const generation = historyGeneration.current;
    request(
      `/api/papers/${encodeURIComponent(paper.id)}/qa`,
      qaHistorySchema,
      "GET",
    )
      .then((res) => {
        if (cancelled || generation !== historyGeneration.current) return;
        setTurnsState((current) => {
          const live = current.paperId === paper.id ? current.items : [];
          const ids = new Set(live.map((turn) => turn.id));
          const history = res.turns
            .filter((row) => !ids.has(row.id))
            .map(
              (row): QaTurn => ({
                id: row.id,
                question: row.question,
                selectedText: row.selectedText ?? undefined,
                selectedPage: row.selectedPage ?? undefined,
                ...row.result,
                status: "done",
              }),
            );
          return { paperId: paper.id, items: [...history, ...live] };
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [paper.id]);

  useEffect(() => {
    return () => {
      qaAbortRef.current?.abort();
    };
  }, []);

  const hasConnectingTurn = turns.some((t) => t.status === "connecting");
  useEffect(() => {
    if (!hasConnectingTurn) return;
    const started = performance.now();
    const timer = window.setInterval(() => {
      setWaitingMs(Math.round(performance.now() - started));
    }, 200);
    return () => {
      window.clearInterval(timer);
      setWaitingMs(0);
    };
  }, [hasConnectingTurn]);

  // Follow streaming output ONLY when user has not scrolled up
  const lastTurn = turns[turns.length - 1];
  const lastAnswerLen = lastTurn?.answer.length ?? 0;
  const lastTurnStatus = lastTurn?.status;
  useEffect(() => {
    const el = qaFeedRef.current;
    if (!el || activeTab !== "qa" || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [turns.length, lastAnswerLen, lastTurnStatus, activeTab]);

  async function clearQaHistory() {
    if (clearingQa || asking) return;
    setClearingQa(true);
    try {
      await request(
        `/api/papers/${encodeURIComponent(paper.id)}/qa`,
        qaClearSchema,
        "DELETE",
      );
      historyGeneration.current++;
      setTurns([]);
      toast(t("toastQaCleared"));
    } catch {
      toast(t("toastQaClearFailed"), true);
    } finally {
      setClearingQa(false);
    }
  }

  const question =
    draft?.passage === selectedPassage
      ? draft.value
      : (selectedPassage?.question ?? "");

  function stopQuestion() {
    qaAbortRef.current?.abort();
  }

  function removeDraftTurn(turnId: string) {
    setTurns((prev) => prev.filter((item) => item.id !== turnId));
  }

  async function submitQuestion(
    override?: string,
    overridePassage?: { text: string; page: number } | null,
  ) {
    const promptText = (override ?? question).trim();
    if (!promptText || asking || clearingQa) return;
    setAsking(true);
    setWaitingMs(0);
    stickToBottomRef.current = true;
    setScrollPaused(false);

    const passage =
      overridePassage !== undefined ? overridePassage : selectedPassage;
    const tempTurnId = `draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const startedAtMs = performance.now();
    let firstDeltaRecorded = false;

    qaAbortRef.current?.abort();
    const controller = new AbortController();
    qaAbortRef.current = controller;

    setTurns((prev) => [
      ...prev,
      {
        id: tempTurnId,
        question: promptText,
        selectedText: passage?.text.slice(0, 4000),
        selectedPage: passage?.page,
        answer: "",
        citations: [],
        mode: "llm",
        status: "connecting",
      },
    ]);
    setDraft((current) =>
      current?.passage === selectedPassage ? null : current,
    );
    if (selectedPassage) {
      onClearSelectedPassage(selectedPassage);
    }
    requestAnimationFrame(() => {
      qaFeedRef.current?.scrollTo({
        top: qaFeedRef.current.scrollHeight,
        behavior: "smooth",
      });
    });

    try {
      const outcome = await streamPaperQa(
        paper.id,
        {
          question: promptText,
          ...(paper.pdfStatus === "ready" &&
          typeof paper.metadata.pdfSha256 === "string"
            ? { pdfSha256: paper.metadata.pdfSha256 }
            : {}),
          ...(passage
            ? {
                selectedText: passage.text.slice(0, 4000),
                selectedPage: passage.page,
              }
            : {}),
        },
        controller.signal,
        (event) => {
          if (controller.signal.aborted) return;
          if (event.type === "meta") {
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === tempTurnId
                  ? {
                      ...turn,
                      mode: event.mode,
                      modelLabel: event.modelLabel,
                    }
                  : turn,
              ),
            );
          } else if (event.type === "delta") {
            const ttft = !firstDeltaRecorded
              ? Math.round(performance.now() - startedAtMs)
              : undefined;
            if (!firstDeltaRecorded) firstDeltaRecorded = true;
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === tempTurnId
                  ? {
                      ...turn,
                      status: "streaming",
                      ttftMs: turn.ttftMs ?? ttft,
                      answer: event.reset ? event.text : turn.answer + event.text,
                    }
                  : turn,
              ),
            );
          } else if (event.type === "citation") {
            setTurns((prev) =>
              prev.map((turn) => {
                if (turn.id !== tempTurnId) return turn;
                const duplicate = turn.citations.some(
                  (c) =>
                    c.page === event.citation.page &&
                    c.quote === event.citation.quote,
                );
                if (duplicate) return turn;
                return {
                  ...turn,
                  citations: [...turn.citations, event.citation],
                };
              }),
            );
          } else if (event.type === "done") {
            setTurns((prev) =>
              prev
                .filter((turn) => turn.id !== event.turnId)
                .map((turn) =>
                  turn.id === tempTurnId
                    ? {
                        ...turn,
                        id: event.turnId || turn.id,
                        ...event.result,
                        status: "done",
                      }
                    : turn,
                ),
            );
          } else if (event.type === "error") {
            const msg = sanitizeReaderError(new Error(event.message), locale);
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === tempTurnId
                  ? { ...turn, status: "error", errorMessage: msg }
                  : turn,
              ),
            );
          }
        },
        t("qaStreamBroken"),
        locale,
      );

      if (controller.signal.aborted) {
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === tempTurnId &&
            (turn.status === "connecting" || turn.status === "streaming")
              ? { ...turn, status: "stopped" }
              : turn,
          ),
        );
        return;
      }

      if (outcome.fallbackResult) {
        const res = outcome.fallbackResult;
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === tempTurnId
              ? {
                  ...turn,
                  ...res,
                  ttftMs: Math.round(performance.now() - startedAtMs),
                  status: "done",
                }
              : turn,
          ),
        );
      } else if (outcome.errorMessage) {
        toast(sanitizeReaderError(new Error(outcome.errorMessage), locale), true);
      } else if (!outcome.completed) {
        const msg = t("qaStreamDisconnected");
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === tempTurnId
              ? { ...turn, status: "error", errorMessage: msg }
              : turn,
          ),
        );
        toast(msg, true);
      }
    } catch (error) {
      const aborted =
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError");
      if (aborted) {
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === tempTurnId ? { ...turn, status: "stopped" } : turn,
          ),
        );
      } else {
        const message = sanitizeReaderError(error, locale);
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === tempTurnId
              ? { ...turn, status: "error", errorMessage: message }
              : turn,
          ),
        );
        toast(message, true);
      }
    } finally {
      if (qaAbortRef.current === controller) {
        qaAbortRef.current = null;
      }
      setAsking(false);
    }
  }

  const askAboutPassage = useEffectEvent((passage: Passage) => {
    if (automaticallyAsked.current === passage) return;
    automaticallyAsked.current = passage;
    void submitQuestion(passage.question, {
      text: passage.text,
      page: passage.page,
    });
  });

  useEffect(() => {
    if (selectedPassage?.askImmediately && !asking && !clearingQa) {
      askAboutPassage(selectedPassage);
    }
  }, [asking, selectedPassage, clearingQa]);

  function disengageAutoScroll() {
    if (!stickToBottomRef.current) return;
    stickToBottomRef.current = false;
    setScrollPaused(true);
  }

  function jumpToFeedBottom() {
    stickToBottomRef.current = true;
    setScrollPaused(false);
    qaFeedRef.current?.scrollTo({
      top: qaFeedRef.current.scrollHeight,
      behavior: "smooth",
    });
  }

  if (stewardOpen || selectedPassage?.stewardPrompt) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <StewardPanel
          client={steward}
          initial={selectedPassage?.stewardPrompt ?? ""}
          focusedPaper={{
            id: paper.id,
            title: paper.title,
            venue:
              typeof paper.metadata.venue === "string"
                ? paper.metadata.venue
                : undefined,
            year: paper.publishedAt?.slice(0, 4) || undefined,
            abstract: paper.abstract || undefined,
          }}
          close={() => {
            setStewardOpen(false);
            if (selectedPassage?.stewardPrompt) onClearSelectedPassage(selectedPassage);
          }}
          go={(path) => router.push(path)}
        />
      </div>
    );
  }

  const briefSource = currentSource(paper, brief?.source);
  const briefLinks = {
    allowedPages: briefSource?.pages ?? [],
    onJumpToPage: (page: number) =>
      briefSource && onJumpToPage(briefSource, page),
  };
  const briefHint = briefSource
    ? t("briefEvidenceHint")
    : t("briefNoSourceHint");
  const persistedCount = turns.filter((t) => t.status === "done").length;

  return (
    <>
      <div className={styles.aiModelBar} data-reader-model-bar="true">
        <div className={styles.aiModelPillWrap}>
          <ModelPillSwitcher
            role="reader"
            align="left"
            dataBtnAttr="reader"
            dataMenuAttr="reader"
          />
        </div>
        <button
          type="button"
          className="secondary whitespace-nowrap shrink-0"
          onClick={() => setStewardOpen(true)}
        >
          <Sparkles size={13} aria-hidden="true" />
          {t("aiAssistantBtn")}
        </button>
      </div>

      <div className={styles.aiTabs}>
        <SegmentedCapsule
          role="tablist"
          fullWidth
          ariaLabel={t("aiTabsAria")}
          value={activeTab}
          onChange={onTabChange}
          items={[
            { id: "brief", label: t("aiTabBrief") },
            { id: "transfer", label: t("aiTabTransfer") },
            { id: "qa", label: t("aiTabQa") },
          ]}
        />
      </div>

      {activeTab === "brief" && (
        <div className={styles.inspectorBody}>
          {brief?.briefMd ? (
            <>
              <div className={styles.sectionHeader}>
                <div>
                  <strong>{t("aiTabBrief")}</strong>
                  <small>
                    {brief.mode === "llm"
                      ? activeModelLabel
                      : t("briefOfflineSource")}
                  </small>
                </div>
                <button
                  type="button"
                  className={`secondary ${craftTactile.tactilePress}`}
                  disabled={generatingBrief}
                  onClick={() => void triggerGenerateBrief(true)}
                >
                  {generatingBrief ? (
                    <AgentCurveLoader state="working" size={16} tone="accent" />
                  ) : (
                    <RefreshCw />
                  )}
                  {t("regenerate")}
                </button>
              </div>
              <p className={styles.evidenceHint}>{briefHint}</p>
              <MarkdownView
                markdown={withoutVerdict(brief.briefMd)}
                streaming={freshBriefPaperId === paper.id && !generatingBrief}
                cadence="sentence"
                {...briefLinks}
              />
            </>
          ) : (
            <div className="center">
              <Sparkles size={32} className="accent" />
              <h2>{t("noBriefTitle")}</h2>
              <p className="muted">
                {t("noBriefDesc", { model: activeModelLabel })}
              </p>
              <button
                type="button"
                className={`primary ${craftTactile.tactilePress}`}
                disabled={generatingBrief}
                onClick={() => void triggerGenerateBrief(false)}
              >
                {generatingBrief ? (
                  <AgentCurveLoader state="working" size={16} tone="ink" />
                ) : (
                  <Sparkles />
                )}
                {t("generateBriefBtn")}
              </button>
            </div>
          )}
        </div>
      )}

      {activeTab === "transfer" && (
        <div className={styles.inspectorBody}>
          {brief?.transferMd ? (
            <>
              <div className={styles.sectionHeader}>
                <div>
                  <strong>{t("aiTabTransfer")}</strong>
                  <small>{t("transferSubtitle")}</small>
                </div>
                <button
                  type="button"
                  className={`secondary ${craftTactile.tactilePress}`}
                  disabled={generatingBrief}
                  onClick={() => void triggerGenerateBrief(true)}
                >
                  {generatingBrief ? (
                    <AgentCurveLoader state="working" size={16} tone="accent" />
                  ) : (
                    <RefreshCw />
                  )}
                  {t("regenerate")}
                </button>
              </div>
              <p className={styles.evidenceHint}>{briefHint}</p>
              <MarkdownView
                markdown={withoutVerdict(brief.transferMd)}
                streaming={freshBriefPaperId === paper.id && !generatingBrief}
                cadence="sentence"
                {...briefLinks}
              />
            </>
          ) : (
            <div className="center">
              <Compass size={32} className="accent" />
              <h2>{t("noTransferTitle")}</h2>
              <p className="muted">{t("noTransferDesc")}</p>
              <button
                type="button"
                className={`primary ${craftTactile.tactilePress}`}
                disabled={generatingBrief}
                onClick={() => void triggerGenerateBrief(false)}
              >
                {generatingBrief ? (
                  <AgentCurveLoader state="working" size={16} tone="ink" />
                ) : (
                  <Sparkles />
                )}
                {t("generateNowBtn")}
              </button>
            </div>
          )}
        </div>
      )}

      {activeTab === "qa" && (
        <>
          <div className={styles.qaBodyWrap}>
            <div
              ref={qaFeedRef}
              className={`${styles.inspectorBody} ${hideNativeScrollbarClass}`}
              onWheel={(e) => {
                if (e.deltaY < 0) disengageAutoScroll();
              }}
              onTouchStart={(e) => {
                lastTouchYRef.current = e.touches[0]?.clientY ?? null;
              }}
              onTouchMove={(e) => {
                const y = e.touches[0]?.clientY;
                if (
                  y !== undefined &&
                  lastTouchYRef.current !== null &&
                  y > lastTouchYRef.current + 6
                ) {
                  disengageAutoScroll();
                }
                lastTouchYRef.current = y ?? null;
              }}
              onScroll={(e) => {
                const nearBottom = isNearScrollBottom(e.currentTarget, 24);
                if (nearBottom) {
                  stickToBottomRef.current = true;
                  setScrollPaused(false);
                } else if (
                  e.currentTarget.scrollHeight -
                    e.currentTarget.scrollTop -
                    e.currentTarget.clientHeight >
                  120
                ) {
                  setScrollPaused(true);
                }
              }}
            >
              {turns.length === 0 ? (
                <div className="center" style={{ paddingBottom: 16 }}>
                  <Sparkles size={28} className="accent" />
                  <h2>{t("askPaperTitle")}</h2>
                  <p className="muted">{t("askPaperDesc")}</p>
                  <div className={styles.quickPrompts}>
                    {QUICK_QUESTION_KEYS.map((qk) => {
                      const q = t(qk);
                      return (
                        <button
                          key={qk}
                          type="button"
                          className={styles.quickChip}
                          onClick={() => void submitQuestion(q)}
                        >
                          {q}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className={styles.qaFeed} data-qa-feed="true">
                  <div className={styles.qaFeedHeader}>
                    <span className="muted text-[11.5px]">
                      {t("qaSavedCount", { count: persistedCount })}
                    </span>
                    {persistedCount > 0 && (
                      <button
                        type="button"
                        className={styles.qaClearBtn}
                        disabled={clearingQa || asking}
                        data-qa-clear-btn="true"
                        onClick={() => void clearQaHistory()}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        {t("clearQaBtn")}
                      </button>
                    )}
                  </div>
                  {turns.map((turn) => {
                    const isStreaming = turn.status === "streaming";
                    const isConnecting = turn.status === "connecting";
                    const isStopped = turn.status === "stopped";
                    const isError = turn.status === "error";
                    const hasPartialAnswer = turn.answer.trim().length > 0;
                    const ttftText = formatTtft(turn.ttftMs);
                    const source =
                      turn.status === "done"
                        ? currentSource(paper, turn.source)
                        : null;
                    const checked = turn.citations.filter((cite) =>
                      source?.pages.includes(cite.page),
                    );
                    const selection =
                      turn.selection &&
                      turn.selection.page === turn.selectedPage &&
                      source?.pages.includes(turn.selection.page)
                        ? turn.selection
                        : undefined;

                    return (
                      <div
                        key={turn.id}
                        className={styles.qaCard}
                        data-turn-id={turn.id}
                        data-qa-status={turn.status ?? "done"}
                      >
                        <div className={styles.qaQuestion}>{turn.question}</div>
                        {turn.selectedText && (
                          <button
                            type="button"
                            className={styles.qaSelectedQuote}
                            disabled={!source || !selection}
                            onClick={() =>
                              source &&
                              selection &&
                              onJumpToPage(source, selection.page, selection)
                            }
                          >
                            {selection
                              ? t("qaSelectionPage", { page: selection.page })
                              : t("qaSelectionFallback")}
                            {locale === "en-US" ? ": " : "："}
                            {selection?.quote ??
                              turn.selectedText.slice(0, 220)}
                          </button>
                        )}

                        {isConnecting && (
                          <div className={styles.qaPendingRow} role="status">
                            <AgentCurveLoader
                              state="thinking"
                              size={18}
                              tone="accent"
                            />
                            <span>
                              {turn.selectedPage
                                ? t("qaConnectingPage", {
                                    page: turn.selectedPage,
                                  })
                                : t("qaConnectingGeneric")}
                              {waitingMs >= 1200
                                ? ` (${(waitingMs / 1000).toFixed(1)}s)`
                                : ""}
                            </span>
                            <button
                              type="button"
                              className={styles.qaCancelBtn}
                              onClick={stopQuestion}
                            >
                              {t("stop")}
                            </button>
                          </div>
                        )}

                        {(hasPartialAnswer || turn.status === "done") && (
                          <>
                            <div className={styles.qaMetaRow}>
                              {turn.mode === "offline" ? (
                                <span className={styles.qaOfflineBadge}>
                                  {t("qaOfflineModeBadge")}
                                </span>
                              ) : turn.modelLabel ? (
                                <span className={styles.qaMetaBadge}>
                                  {turn.modelLabel}
                                </span>
                              ) : null}
                              {ttftText && (
                                <span
                                  className={styles.qaMetaBadge}
                                  data-qa-ttft="true"
                                >
                                  {ttftText}
                                </span>
                              )}
                            </div>
                            <MarkdownView
                              markdown={withoutVerdict(turn.answer)}
                              streaming={isStreaming}
                              cadence="word"
                              allowedPages={checked.map((cite) => cite.page)}
                              onJumpToPage={(page) => {
                                const matches = checked.filter(
                                  (cite) => cite.page === page,
                                );
                                if (source)
                                  onJumpToPage(
                                    source,
                                    page,
                                    matches.length === 1
                                      ? matches[0]
                                      : undefined,
                                  );
                              }}
                            />
                          </>
                        )}

                        {isStopped && (
                          <div
                            className={styles.qaStoppedBar}
                            role="status"
                            data-qa-stopped-bar="true"
                          >
                            <span>{t("qaStoppedNotice")}</span>
                            <div className={styles.qaStoppedActions}>
                              <button
                                type="button"
                                className={styles.qaRetryBtn}
                                disabled={asking}
                                onClick={() => {
                                  removeDraftTurn(turn.id);
                                  void submitQuestion(
                                    turn.question,
                                    turn.selectedText && turn.selectedPage
                                      ? {
                                          text: turn.selectedText,
                                          page: turn.selectedPage,
                                        }
                                      : null,
                                  );
                                }}
                              >
                                {t("askAgain")}
                              </button>
                              <button
                                type="button"
                                className={styles.qaCancelBtn}
                                onClick={() => removeDraftTurn(turn.id)}
                              >
                                {t("removeDraft")}
                              </button>
                            </div>
                          </div>
                        )}

                        {isError && (
                          <div className={styles.qaErrorRow} role="alert">
                            <span>
                              {turn.errorMessage ?? t("qaErrorFallback")}
                            </span>
                            <button
                              type="button"
                              className={styles.qaRetryBtn}
                              disabled={asking}
                              onClick={() => {
                                removeDraftTurn(turn.id);
                                void submitQuestion(
                                  turn.question,
                                  turn.selectedText && turn.selectedPage
                                    ? {
                                        text: turn.selectedText,
                                        page: turn.selectedPage,
                                      }
                                    : null,
                                );
                              }}
                            >
                              {t("retry")}
                            </button>
                          </div>
                        )}

                        {turn.status === "done" && (
                          <div className={styles.citationList}>
                            {checked.length > 0 && <PublicationHint paper={paper} />}
                            <p className={styles.evidenceHint}>
                              {checked.length
                                ? t("qaEvidenceVerified")
                                : turn.source && !source
                                  ? t("qaEvidenceStale")
                                  : t("qaEvidenceNone")}
                              {!!turn.omittedCitations &&
                                t("qaOmittedCitations", {
                                  count: turn.omittedCitations,
                                })}
                            </p>
                            {checked.map((cite, idx) => (
                              <div key={idx}>
                                <button
                                  type="button"
                                  className={styles.citationRow}
                                  onClick={() =>
                                    source &&
                                    onJumpToPage(source, cite.page, cite)
                                  }
                                >
                                  <span className={styles.citePill}>
                                    p.{cite.page}
                                  </span>
                                  <span>
                                    {cite.quote}
                                    {!cite.context && t("qaPageOnlySuffix")}
                                  </span>
                                </button>
                                {cite.context &&
                                  (cite.context.before ||
                                    cite.context.after) && (
                                    <details className={styles.citationContext}>
                                      <summary>{t("viewContext")}</summary>
                                      {cite.context.before}
                                      <strong>{cite.quote}</strong>
                                      {cite.context.after}
                                    </details>
                                  )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <TurnScrollbar
              scrollRef={qaFeedRef}
              turns={qaTurnItems}
              recomputeKey={`${turns.length}:${lastAnswerLen}`}
              ariaLabel={t("qaTurnNavAria")}
              turnBadgeLabel={(idx) => t("qaTurnBadge", { value: idx })}
              jumpToTurnLabel={(idx, text) =>
                t("qaJumpToTurn", { value: idx, text: text.slice(0, 48) })
              }
              onJumpToTurn={() => disengageAutoScroll()}
            />

            {scrollPaused && turns.length > 0 && (
              <button
                type="button"
                className={styles.qaScrollBottomBtn}
                data-qa-scroll-bottom="true"
                onClick={jumpToFeedBottom}
              >
                <ArrowDown size={13} aria-hidden="true" />
                <span>
                  {asking
                    ? t("qaScrollBottomStreaming")
                    : t("qaScrollBottomIdle")}
                </span>
              </button>
            )}
          </div>

          <div className={styles.qaComposerBox}>
            {selectedPassage && (
              <div className={styles.contextBanner}>
                <span>
                  {t("selectedContextPrefix", {
                    page: selectedPassage.page,
                    text: selectedPassage.text,
                  })}
                </span>
                <button
                  type="button"
                  className="icon"
                  aria-label={t("clearContextAria")}
                  onClick={() => onClearSelectedPassage(selectedPassage)}
                >
                  <X />
                </button>
              </div>
            )}

            <form
              className={styles.qaForm}
              onSubmit={(e) => {
                e.preventDefault();
                void submitQuestion();
              }}
            >
              <textarea
                aria-label={t("qaInputAria")}
                className={styles.qaTextarea}
                rows={2}
                placeholder={
                  selectedPassage
                    ? t("qaInputPlaceholderPassage")
                    : t("qaInputPlaceholderDefault")
                }
                value={question}
                maxLength={2000}
                onChange={(e) =>
                  setDraft({ passage: selectedPassage, value: e.target.value })
                }
              />
              {asking ? (
                <button
                  type="button"
                  aria-label={t("stopGeneratingAria")}
                  title={t("stopGeneratingAria")}
                  className={`${styles.qaStopFab} ${craftTactile.tactilePress}`}
                  data-qa-stop-btn="true"
                  onClick={stopQuestion}
                >
                  <Square size={12} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="submit"
                  aria-label={t("sendQuestionAria")}
                  className={`send ${craftTactile.tactilePress}`}
                  disabled={!question.trim()}
                >
                  <ArrowUp />
                </button>
              )}
            </form>
          </div>
        </>
      )}
    </>
  );
}
