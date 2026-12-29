"use client";

import { Fragment, useMemo } from "react";
import { splitSentenceChunks, splitWordChunks } from "./streaming-prose-split";
import styles from "./streaming-prose.module.css";

export type StreamingProseMode = "word" | "sentence";

export type StreamingProseProps = Readonly<{
  text: string;
  /** True only for live streaming or fresh generation; false renders instant static text. */
  streaming?: boolean;
  /** "word" for conversational replies; "sentence" for academic briefs & summaries. */
  mode?: StreamingProseMode;
  /** Optional stagger index offset (ms) when revealing freshly generated sentence blocks. */
  staggerBaseMs?: number;
  className?: string;
}>;

/**
 * Renders AI prose with soft blur-in / rise cadence while streaming, and zero-overhead
 * instant static text for history replay or prefers-reduced-motion.
 */
export function StreamingProse({
  text,
  streaming = false,
  mode = "word",
  staggerBaseMs = 0,
  className,
}: StreamingProseProps) {
  const wordChunks = useMemo(
    () => (streaming && mode === "word" ? splitWordChunks(text) : null),
    [streaming, mode, text],
  );

  const sentencePartition = useMemo(
    () => (streaming && mode === "sentence" ? splitSentenceChunks(text) : null),
    [streaming, mode, text],
  );

  if (!streaming) {
    return (
      <span
        className={[styles.root, className].filter(Boolean).join(" ")}
        data-streaming-prose="static"
        data-prose-mode={mode}
      >
        {text}
      </span>
    );
  }

  if (mode === "sentence" && sentencePartition) {
    return (
      <span
        className={[styles.root, className].filter(Boolean).join(" ")}
        data-streaming-prose="active"
        data-prose-mode="sentence"
      >
        {sentencePartition.settled.map((sentence, idx) => (
          <span
            key={idx}
            className={styles.sentenceUnit}
            data-prose-sentence={idx}
            style={{
              animationDelay: `${Math.min(420, staggerBaseMs + idx * 45)}ms`,
            }}
          >
            {sentence}
          </span>
        ))}
        {sentencePartition.pending && (
          <span
            className={styles.sentencePending}
            data-prose-pending="true"
          >
            {sentencePartition.pending}
          </span>
        )}
      </span>
    );
  }

  return (
    <span
      className={[styles.root, className].filter(Boolean).join(" ")}
      data-streaming-prose="active"
      data-prose-mode="word"
    >
      {(wordChunks ?? []).map((chunk, idx) =>
        chunk.isWhitespace ? (
          <Fragment key={idx}>{chunk.text}</Fragment>
        ) : (
          <span
            key={idx}
            className={styles.wordToken}
            data-prose-token={idx}
          >
            {chunk.text}
          </span>
        ),
      )}
    </span>
  );
}
