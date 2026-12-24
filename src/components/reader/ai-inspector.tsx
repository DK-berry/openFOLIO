"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowUp,
  Compass,
  LoaderCircle,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { type Paper } from "@/shared";
import { stewardModelsResponse } from "../steward/chat-contract";
import { useToast } from "../ui/feedback";
import {
  ModelPillSwitcher,
  resolveActiveModel,
  StewardPanel,
} from "../steward/panel";
import { MarkdownView } from "./markdown-view";
import {
  qaResponseSchema,
  type BriefPayload,
  type Passage,
  type QaTurn,
} from "./types";
import { request, useResource } from "../api";
import styles from "./reader.module.css";

export type InspectorTab = "brief" | "transfer" | "qa";

const QUICK_QUESTIONS = [
  "核心建模假设与方法是什么？",
  "实验证据最薄弱或可疑之处在哪？",
  "这个方法可以怎样用到我的研究中？",
];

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
  onJumpToPage: (page: number, quote?: string) => void;
}) {
  const toast = useToast();
  const router = useRouter();
  const [stewardOpen, setStewardOpen] = useState(false);
  const modelsRes = useResource("/api/models", stewardModelsResponse);
  const activeReaderModel = resolveActiveModel("reader", modelsRes.data);
  const [turns, setTurns] = useState<QaTurn[]>([]);
  const [draft, setDraft] = useState<{
    passage: Passage | null;
    value: string;
  } | null>(null);
  const [asking, setAsking] = useState(false);
  const automaticallyAsked = useRef<Passage | null>(null);
  const qaAbortRef = useRef<AbortController | null>(null);
  const qaFeedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      qaAbortRef.current?.abort();
    };
  }, []);

  const question =
    draft?.passage === selectedPassage
      ? draft.value
      : (selectedPassage?.question ?? "");

  function cancelQuestion() {
    qaAbortRef.current?.abort();
  }

  async function submitQuestion(
    override?: string,
    overridePassage?: { text: string; page: number } | null,
  ) {
    const promptText = (override ?? question).trim();
    if (!promptText || asking) return;
    setAsking(true);
    const passage = overridePassage !== undefined ? overridePassage : selectedPassage;
    const turnId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    qaAbortRef.current?.abort();
    const controller = new AbortController();
    qaAbortRef.current = controller;

    // Immediately show the user's question & cancelable loading card (never blank-screen for 90s)
    setTurns((prev) => [
      ...prev,
      {
        id: turnId,
        question: promptText,
        selectedText: passage?.text.slice(0, 200),
        selectedPage: passage?.page,
        answer: "",
        citations: [],
        mode: "llm",
        status: "pending",
      },
    ]);
    setDraft((current) => (current?.passage === selectedPassage ? null : current));
    if (selectedPassage && overridePassage === undefined) {
      onClearSelectedPassage(selectedPassage);
    }
    requestAnimationFrame(() => {
      qaFeedRef.current?.scrollTo({
        top: qaFeedRef.current.scrollHeight,
        behavior: "smooth",
      });
    });

    try {
      const result = await request(
        `/api/papers/${paper.id}/qa`,
        qaResponseSchema,
        "POST",
        {
          question: promptText,
          ...(passage
            ? {
                selectedText: passage.text.slice(0, 4000),
                selectedPage: passage.page,
              }
            : {}),
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === turnId
            ? {
                ...turn,
                answer: result.answer,
                citations: result.citations,
                mode: result.mode,
                status: "done",
              }
            : turn,
        ),
      );
    } catch (error) {
      const aborted =
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError");
      if (aborted) {
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === turnId ? { ...turn, status: "cancelled" } : turn,
          ),
        );
      } else {
        const message =
          error instanceof Error ? error.message : "追问失败，请重试";
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === turnId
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

  const askAboutClip = useEffectEvent((passage: Passage) => {
    if (automaticallyAsked.current === passage) return;
    automaticallyAsked.current = passage;
    void submitQuestion(passage.question);
  });
  useEffect(() => {
    if (selectedPassage?.askImmediately && !asking)
      askAboutClip(selectedPassage);
  }, [asking, selectedPassage]);

  if (stewardOpen) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <StewardPanel initial="" close={() => setStewardOpen(false)} go={(path) => router.push(path)} />
      </div>
    );
  }

  return (
    <>
      <div className={`${styles.aiModelBar} flex-wrap`} data-reader-model-bar="true">
        <span className={styles.aiModelLabel}>当前精读模型</span>
        <ModelPillSwitcher
          role="reader"
          align="right"
          dataBtnAttr="reader"
          dataMenuAttr="reader"
        />
        <button type="button" className="secondary ml-auto whitespace-nowrap" onClick={() => setStewardOpen(true)}>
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
                      ? `${activeReaderModel.label} · 点击页码跳到原文`
                      : "离线生成（未连接 AI） · 点击页码跳到原文"}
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
              <MarkdownView
                markdown={brief.briefMd}
                onJumpToPage={onJumpToPage}
              />
            </>
          ) : (
            <div className="center">
              <Sparkles size={32} className="accent" />
              <h2>还没有 AI 摘要</h2>
              <p className="muted">
                将使用 {activeReaderModel.label} 结合你的科研画像生成精读摘要：这篇做了什么、核心贡献是什么、证据是否可靠。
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
              <MarkdownView
                markdown={brief.transferMd}
                onJumpToPage={onJumpToPage}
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
          <div ref={qaFeedRef} className={styles.inspectorBody}>
            {turns.length === 0 ? (
              <div className="center" style={{ paddingBottom: 16 }}>
                <Sparkles size={28} className="accent" />
                <h2>问问这篇论文</h2>
                <p className="muted">
                  直接提问或在 PDF 中划选句子点击「问
                  AI」，回答中的每个页码都可以点击跳到原文。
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
              <div className={styles.qaFeed}>
                {turns.map((turn) => (
                  <div
                    key={turn.id}
                    className={styles.qaCard}
                    data-qa-status={turn.status ?? "done"}
                  >
                    <div className={styles.qaQuestion}>{turn.question}</div>
                    {turn.selectedText && (
                      <div className={styles.qaSelectedQuote}>
                        引用第 {turn.selectedPage ?? 1} 页：{turn.selectedText}
                      </div>
                    )}
                    {turn.status === "pending" ? (
                      <div className={styles.qaPendingRow} role="status">
                        <LoaderCircle className="animate-spin" size={14} />
                        <span>正在检索原文并生成回答…</span>
                        <button
                          type="button"
                          className={styles.qaCancelBtn}
                          onClick={cancelQuestion}
                        >
                          取消
                        </button>
                      </div>
                    ) : turn.status === "cancelled" ? (
                      <div className={styles.qaErrorRow}>
                        <span>已取消本次提问</span>
                        <button
                          type="button"
                          className={styles.qaRetryBtn}
                          disabled={asking}
                          onClick={() =>
                            void submitQuestion(
                              turn.question,
                              turn.selectedText
                                ? {
                                    text: turn.selectedText,
                                    page: turn.selectedPage ?? 1,
                                  }
                                : null,
                            )
                          }
                        >
                          重新提问
                        </button>
                      </div>
                    ) : turn.status === "error" ? (
                      <div className={styles.qaErrorRow} role="alert">
                        <span>{turn.errorMessage ?? "追问失败，请重试"}</span>
                        <button
                          type="button"
                          className={styles.qaRetryBtn}
                          disabled={asking}
                          onClick={() =>
                            void submitQuestion(
                              turn.question,
                              turn.selectedText
                                ? {
                                    text: turn.selectedText,
                                    page: turn.selectedPage ?? 1,
                                  }
                                : null,
                            )
                          }
                        >
                          重试
                        </button>
                      </div>
                    ) : (
                      <>
                        {turn.mode === "offline" && (
                          <div className={styles.qaOfflineBadge}>
                            离线检索模式（未连接在线 AI）
                          </div>
                        )}
                        <MarkdownView
                          markdown={turn.answer}
                          onJumpToPage={onJumpToPage}
                        />
                        {turn.citations.length > 0 && (
                          <div className={styles.citationList}>
                            {turn.citations.map((cite, idx) => (
                              <button
                                key={`${turn.id}-cite-${idx}`}
                                type="button"
                                className={styles.citationRow}
                                onClick={() =>
                                  onJumpToPage(cite.page, cite.quote)
                                }
                              >
                                <span className={styles.citePill}>
                                  p.{cite.page}
                                </span>
                                <span>{cite.quote}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>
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
              />
              <button
                type="submit"
                aria-label="发送追问"
                className="send"
                disabled={asking || !question.trim()}
              >
                {asking ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <ArrowUp />
                )}
              </button>
            </form>
          </div>
        </>
      )}
    </>
  );
}
