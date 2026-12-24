"use client";

import type { ReactNode } from "react";
import styles from "./reader.module.css";

const INLINE_TOKEN = /(\[p\.(\d+)(?: ↗)?\])|(\*\*([^*]+)\*\*)|(`([^`]+)`)/g;

function renderInline(
  text: string,
  onJump: (page: number, quote?: string) => void,
  keyPrefix: string,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const regex = new RegExp(INLINE_TOKEN.source, "g");

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    if (match[1] && match[2]) {
      const pageNum = Number.parseInt(match[2], 10);
      nodes.push(
        <button
          key={`${keyPrefix}-p-${match.index}`}
          type="button"
          className={styles.citePill}
          onClick={() => onJump(pageNum, text.slice(0, 140))}
          title={`跳转到第 ${pageNum} 页`}
        >
          [p.{pageNum} ↗]
        </button>,
      );
    } else if (match[3] && match[4]) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${match.index}`}>{match[4]}</strong>,
      );
    } else if (match[5] && match[6]) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${match.index}`}
          className={styles.inlineCode}
        >
          {match[6]}
        </code>,
      );
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function MarkdownView({
  markdown,
  onJumpToPage,
}: {
  markdown: string;
  onJumpToPage: (page: number, quote?: string) => void;
}) {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i]!;
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith("### ")) {
      blocks.push(
        <h4 key={`h4-${i}`} className={styles.mdH4}>
          {renderInline(trimmed.slice(4), onJumpToPage, `h4-${i}`)}
        </h4>,
      );
      i++;
      continue;
    }

    if (trimmed.startsWith("## ")) {
      blocks.push(
        <h3 key={`h3-${i}`} className={styles.mdH3}>
          {renderInline(trimmed.slice(3), onJumpToPage, `h3-${i}`)}
        </h3>,
      );
      i++;
      continue;
    }

    if (trimmed.startsWith("# ")) {
      blocks.push(
        <h2 key={`h2-${i}`} className={styles.mdH2}>
          {renderInline(trimmed.slice(2), onJumpToPage, `h2-${i}`)}
        </h2>,
      );
      i++;
      continue;
    }

    if (trimmed.startsWith("> ")) {
      const quoteLines: string[] = [];
      const start = i;
      while (i < lines.length && lines[i]!.trim().startsWith("> ")) {
        quoteLines.push(lines[i]!.trim().slice(2));
        i++;
      }
      blocks.push(
        <blockquote key={`bq-${start}`} className={styles.mdQuote}>
          {renderInline(quoteLines.join(" "), onJumpToPage, `bq-${start}`)}
        </blockquote>,
      );
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^[-*]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^[-*]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={`ul-${start}`} className={styles.mdList}>
          {items.map((item, idx) => (
            <li key={`li-${start}-${idx}`}>
              {renderInline(item, onJumpToPage, `li-${start}-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^\d+\.\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={`ol-${start}`} className={styles.mdOrdered}>
          {items.map((item, idx) => (
            <li key={`oli-${start}-${idx}`}>
              {renderInline(item, onJumpToPage, `oli-${start}-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    if (trimmed === "---") {
      blocks.push(<hr key={`separator-${i}`} />);
      i++;
      continue;
    }

    const paraLines: string[] = [trimmed];
    const start = i;
    i++;
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^(#{1,3}\s|> |[-*]\s|\d+\.\s)/.test(lines[i]!.trim())
    ) {
      paraLines.push(lines[i]!.trim());
      i++;
    }
    blocks.push(
      <p key={`p-${start}`} className={styles.mdP}>
        {renderInline(paraLines.join(" "), onJumpToPage, `p-${start}`)}
      </p>,
    );
  }

  return <div className={styles.markdown}>{blocks}</div>;
}
