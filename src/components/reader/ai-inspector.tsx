"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Compass,
  LoaderCircle,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { z } from "zod";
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

export function sanitizeReaderError(error: unknown): string {
  const raw = error instanceof Error ? error.message : "";
  if (
    !raw ||
    raw.startsWith("[") ||
    /invalid_type|ZodError|Expected\s+/i.test(raw)
  ) {
    return "AI 响应格式异常，请稍后重试";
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
    let message = `请求失败 (${response.status})`;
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
    throw new Error("问答流连接中断，请重试");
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

const QUICK_QUESTIONS = [
  "核心建模假设与方法是什么？",
  "实验证据最薄弱或可疑之处在哪？",
  "这个方法可以怎样用到我的研究中？",
];

function formatTtft(ms?: number): string {
  if (ms === undefined || ms < 0) return "";
  if (ms < 950) return `首字 ${Math.max(50, Math.round(ms))}ms`;
  return `首字 ${(ms / 1000).toFixed(1)}s`;
}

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
  const toast = useToast();
  const router = useRouter();
  const [stewardOpen, setStewardOpen] = useState(false);
  const steward = useStewardClient();
  const modelsRes = useResource("/api/models", stewardModelsResponse);
  const routingRes = useResource("/api/models/routing", modelRoutingStatus);
  const activeReaderModel = resolveActiveModel("reader", modelsRes.data);
  const activeDeepEndpoint = effectiveRoleEndpoint(routingRes.data, "deep");
  const activeModelLabel = activeDeepEndpoint
    ? formatEndpointLabel(activeDeepEndpoint)
    : activeReaderModel.label;

  const [turnsState, setTurnsState] = useState<{
    paperId: string;
    items: QaTurn[];
  }>({ paperId: paper.id, items: [] });
  const turns = turnsState.paperId === paper.id ? turnsState.items : [];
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
      toast("已清空本篇论文的问答记录");
    } catch {
      toast("清空问答失败，请重试", true);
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
            const msg = sanitizeReaderError(new Error(event.message));
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === tempTurnId
                  ? { ...turn, status: "error", errorMessage: msg }
                  : turn,
              ),
            );
          }
        },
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
        toast(sanitizeReaderError(new Error(outcome.errorMessage)), true);
      } else if (!outcome.completed) {
        const msg = "流式连接意外中断，回答未完成，请重试";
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
        const message = sanitizeReaderError(error);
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

  if (stewardOpen) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <StewardPanel
          client={steward}
          initial=""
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
          close={() => setStewardOpen(false)}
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
    ? "页码只定位取材页，结论请对照原文判断。"
    : "无当前版本的来源，页码仅作文本展示。";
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
          openFOLIO 助手
        </button>
      </div>

      <div className={styles.aiTabs} role="tablist" aria-label="AI 精读功能">
        {(
          [
            ["brief", "AI 摘要"],
            ["transfer", "对研究的启发"],
            ["qa", "问论文"],
          ] as const
        ).map(([tabKey, label]) => (
          <button
            key={tabKey}
            type="button"
            role="tab"
            aria-selected={activeTab === tabKey}
            onClick={() => onTabChange(tabKey)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === "brief" && (
        <div className={styles.inspectorBody}>
          {brief?.briefMd ? (
            <>
              <div className={styles.sectionHeader}>
                <div>
                  <strong>AI 摘要</strong>
                  <small>
                    {brief.mode === "llm"
                      ? activeModelLabel
                      : "离线生成（未连接 AI）"}
                  </small>
                </div>
                <button
                  type="button"
                  className="secondary"
                  disabled={generatingBrief}
                  onClick={() => void onGenerateBrief(true)}
                >
                  {generatingBrief ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <RefreshCw />
                  )}
                  重新生成
                </button>
              </div>
              <p className={styles.evidenceHint}>{briefHint}</p>
              <MarkdownView
                markdown={withoutVerdict(brief.briefMd)}
                {...briefLinks}
              />
            </>
          ) : (
            <div className="center">
              <Sparkles size={32} className="accent" />
              <h2>还没有 AI 摘要</h2>
              <p className="muted">
                将使用 {activeModelLabel} 结合你的科研画像生成精读摘要：这篇做了什么、核心贡献是什么、证据是否可靠。
              </p>
              <button
                type="button"
                className="primary"
                disabled={generatingBrief}
                onClick={() => void onGenerateBrief(false)}
              >
                {generatingBrief ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Sparkles />
                )}
                生成 AI 摘要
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
                  <strong>对研究的启发</strong>
                  <small>这篇论文能怎么用到你的研究里</small>
                </div>
                <button
                  type="button"
                  className="secondary"
                  disabled={generatingBrief}
                  onClick={() => void onGenerateBrief(true)}
                >
                  {generatingBrief ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <RefreshCw />
                  )}
                  重新生成
                </button>
              </div>
              <p className={styles.evidenceHint}>{briefHint}</p>
              <MarkdownView
                markdown={withoutVerdict(brief.transferMd)}
                {...briefLinks}
              />
            </>
          ) : (
            <div className="center">
              <Compass size={32} className="accent" />
              <h2>还没有研究启发</h2>
              <p className="muted">
                结合你的科研画像，梳理这篇论文的方法和思路可以如何借鉴到你的研究中。
              </p>
              <button
                type="button"
                className="primary"
                disabled={generatingBrief}
                onClick={() => void onGenerateBrief(false)}
              >
                {generatingBrief ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Sparkles />
                )}
                立即生成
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
              className={styles.inspectorBody}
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
                  <h2>问问这篇论文</h2>
                  <p className="muted">
                    直接提问或在 PDF 中划选句子点「问 AI
                    这段话」，回答实时呈现，完成后可查看有出处的引文。
                  </p>
                  <div className={styles.quickPrompts}>
                    {QUICK_QUESTIONS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        className={styles.quickChip}
                        onClick={() => void submitQuestion(q)}
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className={styles.qaFeed} data-qa-feed="true">
                  <div className={styles.qaFeedHeader}>
                    <span className="muted text-[11.5px]">
                      已保存 {persistedCount} 条问答记录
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
                        清空问答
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
                              ? `选区 · 第 ${selection.page} 页`
                              : "提问时的选区"}
                            ：
                            {selection?.quote ??
                              turn.selectedText.slice(0, 220)}
                          </button>
                        )}

                        {isConnecting && (
                          <div className={styles.qaPendingRow} role="status">
                            <LoaderCircle
                              className="animate-spin shrink-0"
                              size={14}
                            />
                            <span>
                              {turn.selectedPage
                                ? `正在检索第 ${turn.selectedPage} 页与上下文…`
                                : "正在检索原文并生成回答…"}
                              {waitingMs >= 1200
                                ? ` (${(waitingMs / 1000).toFixed(1)}s)`
                                : ""}
                            </span>
                            <button
                              type="button"
                              className={styles.qaCancelBtn}
                              onClick={stopQuestion}
                            >
                              停止
                            </button>
                          </div>
                        )}

                        {(hasPartialAnswer || turn.status === "done") && (
                          <>
                            <div className={styles.qaMetaRow}>
                              {turn.mode === "offline" ? (
                                <span className={styles.qaOfflineBadge}>
                                  离线检索模式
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
                            <span>已停止生成（未写入问答历史）</span>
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
                                重新提问
                              </button>
                              <button
                                type="button"
                                className={styles.qaCancelBtn}
                                onClick={() => removeDraftTurn(turn.id)}
                              >
                                移除草稿
                              </button>
                            </div>
                          </div>
                        )}

                        {isError && (
                          <div className={styles.qaErrorRow} role="alert">
                            <span>{turn.errorMessage ?? "追问失败，请重试"}</span>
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
                              重试
                            </button>
                          </div>
                        )}

                        {turn.status === "done" && (
                          <div className={styles.citationList}>
                            {checked.length > 0 && <PublicationHint paper={paper} />}
                            <p className={styles.evidenceHint}>
                              {checked.length
                                ? "仅核对引文位置，回答是否符合原文需另行判断。"
                                : turn.source && !source
                                  ? "附件版本不符，原引文已停用。"
                                  : "无可核对的原文引文。"}
                              {!!turn.omittedCitations &&
                                ` 已略去 ${turn.omittedCitations} 条无法核对或重复的引用。`}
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
                                    {!cite.context && "（仅定位到页）"}
                                  </span>
                                </button>
                                {cite.context &&
                                  (cite.context.before ||
                                    cite.context.after) && (
                                    <details className={styles.citationContext}>
                                      <summary>查看上下文</summary>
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

            {scrollPaused && turns.length > 0 && (
              <button
                type="button"
                className={styles.qaScrollBottomBtn}
                data-qa-scroll-bottom="true"
                onClick={jumpToFeedBottom}
              >
                <ArrowDown size={13} aria-hidden="true" />
                <span>{asking ? "正在生成 · 回到最新" : "回到最新回答"}</span>
              </button>
            )}
          </div>

          <div className={styles.qaComposerBox}>
            {selectedPassage && (
              <div className={styles.contextBanner}>
                <span>
                  已选片段 [p.{selectedPassage.page}]：{selectedPassage.text}
                </span>
                <button
                  type="button"
                  className="icon"
                  aria-label="清除划词上下文"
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
                aria-label="向论文提问"
                className={styles.qaTextarea}
                rows={2}
                placeholder={
                  selectedPassage
                    ? "针对选中片段继续追问…"
                    : "输入关于论文方法、实验或迁移的问题…"
                }
                value={question}
                maxLength={2000}
                onChange={(e) =>
                  setDraft({ passage: selectedPassage, value: e.target.value })
                }
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    void submitQuestion();
                  }
                }}
              />
              {asking ? (
                <button
                  type="button"
                  aria-label="停止生成"
                  title="停止生成"
                  className={styles.qaStopFab}
                  data-qa-stop-btn="true"
                  onClick={stopQuestion}
                >
                  <Square size={12} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="submit"
                  aria-label="发送追问"
                  className="send"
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
