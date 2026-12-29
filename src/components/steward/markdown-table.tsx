"use client";

import { useStewardT } from "./messages";
import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { z } from "zod";
import { HorizontalThinScrollbar, StreamingProse } from "../ui-craft";
import styles from "./steward-v7.module.css";

const httpUrl = z.httpUrl();
const READER_LINK_RE = /^\/reader\/([A-Za-z0-9_-]{1,128})$/;

const INLINE_TOKEN =
  /(\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/reader\/[A-Za-z0-9_-]{1,128})\))|(\*\*([^*]+)\*\*)|(`([^`]+)`)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)|(\[(\d{1,2})\])|(https?:\/\/[^\s)<>]+)/g;

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const t = useStewardT();
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard permission failures gracefully
    }
  }

  return (
    <div className={styles.codeBlockWrap} data-code-block="true">
      <div className={styles.codeBlockHead}>
        <span className={styles.codeBlockLang}>{lang || "text"}</span>
        <button
          type="button"
          className={styles.codeCopyBtn}
          aria-label={t("copyCode")}
          data-code-copy-btn="true"
          onClick={() => void handleCopy()}
        >
          {copied ? (
            <>
              <Check size={12} aria-hidden="true" />
              <span>{t("copied")}</span>
            </>
          ) : (
            <>
              <Copy size={12} aria-hidden="true" />
              <span>{t("copy")}</span>
            </>
          )}
        </button>
      </div>
      <pre className={styles.mdPre}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (trimmed[i] === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = splitTableRow(trimmed);
  return (
    cells.length >= 2 &&
    cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s+/g, "")))
  );
}

function renderInline(
  t: ReturnType<typeof useStewardT>,
  text: string,
  keyPrefix: string,
  paperIds?: readonly string[],
  onOpenPaper?: (paperId: string) => void,
  streaming = false,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  const regex = new RegExp(INLINE_TOKEN.source, "g");
  let match: RegExpExecArray | null;
  const pushPlain = (slice: string, idx: number) => {
    if (!slice) return;
    if (streaming) {
      nodes.push(
        <StreamingProse
          key={`${keyPrefix}-sp-${idx}`}
          text={slice}
          streaming={true}
          mode="word"
        />,
      );
    } else {
      nodes.push(slice);
    }
  };

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      pushPlain(text.slice(lastIndex, match.index), lastIndex);
    }
    if (match[1] && match[2] && match[3]) {
      const readerMatch = READER_LINK_RE.exec(match[3]);
      if (readerMatch?.[1] && onOpenPaper) {
        const targetId = readerMatch[1];
        nodes.push(
          <button
            key={`${keyPrefix}-rp-${match.index}`}
            type="button"
            className={styles.mdPaperLink}
            data-reader-inline-link={targetId}
            onClick={() => onOpenPaper(targetId)}
          >
            {match[2]}
          </button>,
        );
      } else {
        const checked = httpUrl.safeParse(match[3]);
        if (checked.success) {
          nodes.push(
            <a
              key={`${keyPrefix}-a-${match.index}`}
              className={styles.mdLink}
              href={checked.data}
              target="_blank"
              rel="noreferrer"
            >
              {match[2]}
            </a>,
          );
        } else {
          nodes.push(match[2]);
        }
      }
    } else if (match[4] && match[5]) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${match.index}`}>{match[5]}</strong>,
      );
    } else if (match[6] && match[7]) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${match.index}`}
          className={styles.mdCodeInline}
        >
          {match[7]}
        </code>,
      );
    } else if (match[8] && match[9]) {
      nodes.push(<del key={`${keyPrefix}-s-${match.index}`}>{match[9]}</del>);
    } else if (match[10] && match[11]) {
      nodes.push(<em key={`${keyPrefix}-i-${match.index}`}>{match[11]}</em>);
    } else if (match[12] && match[13]) {
      const refNum = Number.parseInt(match[13], 10);
      const targetPaperId =
        paperIds && refNum >= 1 && refNum <= paperIds.length
          ? paperIds[refNum - 1]
          : undefined;
      if (targetPaperId && onOpenPaper) {
        nodes.push(
          <button
            key={`${keyPrefix}-ref-${match.index}`}
            type="button"
            className={styles.mdCiteBtn}
            title={t("openCitation", { value: refNum })}
            onClick={() => onOpenPaper(targetPaperId)}
          >
            [{refNum}]
          </button>,
        );
      } else {
        nodes.push(match[12]);
      }
    } else if (match[14]) {
      const rawUrl = match[14].replace(/[.,;:!?。，；：！？]+$/, "");
      const trailing = match[14].slice(rawUrl.length);
      const checked = httpUrl.safeParse(rawUrl);
      if (checked.success) {
        nodes.push(
          <a
            key={`${keyPrefix}-u-${match.index}`}
            className={styles.mdLink}
            href={checked.data}
            target="_blank"
            rel="noreferrer"
          >
            {rawUrl}
          </a>,
        );
        if (trailing) nodes.push(trailing);
      } else {
        nodes.push(match[14]);
      }
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    pushPlain(text.slice(lastIndex), lastIndex);
  }
  return nodes;
}

export function MarkdownTableView({
  content,
  compact = false,
  streaming = false,
  paperIds,
  onOpenPaper,
}: {
  content: string;
  compact?: boolean;
  streaming?: boolean;
  paperIds?: readonly string[];
  onOpenPaper?: (paperId: string) => void;
}) {
  const t = useStewardT();
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const start = i;
      const lang = trimmed
        .slice(3)
        .trim()
        .replace(/[^a-zA-Z0-9_+#.-]/g, "")
        .slice(0, 24)
        .toLowerCase();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <CodeBlock
          key={`code-${start}`}
          lang={lang}
          code={codeLines.join("\n")}
        />,
      );
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className={styles.mdHr} />);
      i += 1;
      continue;
    }

    const standaloneUrl = httpUrl.safeParse(trimmed);
    if (standaloneUrl.success) {
      blocks.push(
        <p key={`url-${i}`} className={styles.mdP}>
          <a
            className={styles.mdLink}
            href={standaloneUrl.data}
            target="_blank"
            rel="noreferrer"
          >
            {t("viewSource")}
          </a>
        </p>,
      );
      i += 1;
      continue;
    }

    // GFM Pipe Table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1]!)
    ) {
      const start = i;
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i]!.trim();
        if (!rowLine || !rowLine.includes("|")) break;
        rows.push(splitTableRow(rowLine));
        i += 1;
      }
      blocks.push(
        <HorizontalThinScrollbar
          key={`tbl-${start}`}
          scrollerClassName={styles.tableWrap}
          dataAttr={{ "data-markdown-table": "true" }}
          ariaLabel={t("tableScrollAria")}
        >
          <table className={styles.mdTable}>
            <thead>
              <tr>
                {headers.map((header, hIdx) => (
                  <th key={`th-${start}-${hIdx}`}>
                    {renderInline(
                      t,
                      header,
                      `th-${start}-${hIdx}`,
                      paperIds,
                      onOpenPaper,
                      false,
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={`tr-${start}-${rIdx}`}>
                  {headers.map((_, cIdx) => (
                    <td key={`td-${start}-${rIdx}-${cIdx}`}>
                      {renderInline(
                        t,
                        row[cIdx] ?? "",
                        `td-${start}-${rIdx}-${cIdx}`,
                        paperIds,
                        onOpenPaper,
                        false,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </HorizontalThinScrollbar>,
      );
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const cls =
        level === 1
          ? styles.mdH1
          : level === 2
            ? styles.mdH2
            : level === 3
              ? styles.mdH3
              : styles.mdH4;
      const Tag = level === 1 ? "h2" : level === 2 ? "h3" : "h4";
      blocks.push(
        <Tag key={`h-${i}`} className={cls}>
          {renderInline(t, headingMatch[2], `h-${i}`, paperIds, onOpenPaper, streaming)}
        </Tag>,
      );
      i += 1;
      continue;
    }

    if (trimmed.startsWith("> ")) {
      const start = i;
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith("> ")) {
        quoteLines.push(lines[i]!.trim().slice(2));
        i += 1;
      }
      blocks.push(
        <blockquote key={`q-${start}`} className={styles.mdQuote}>
          {quoteLines.map((qLine, qIdx) => (
            <p key={`ql-${start}-${qIdx}`} className={styles.mdP}>
              {renderInline(t,
                qLine,
                `ql-${start}-${qIdx}`,
                paperIds,
                onOpenPaper,
                streaming,
              )}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^[-*•]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^[-*•]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${start}`} className={styles.mdList}>
          {items.map((item, idx) => (
            <li key={`li-${start}-${idx}`}>
              {renderInline(t, item, `li-${start}-${idx}`, paperIds, onOpenPaper, streaming)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^\d+[.)]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${start}`} className={styles.mdOrdered}>
          {items.map((item, idx) => (
            <li key={`oli-${start}-${idx}`}>
              {renderInline(t, item, `oli-${start}-${idx}`, paperIds, onOpenPaper, streaming)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [trimmed];
    const start = i;
    i += 1;
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !lines[i]!.trim().startsWith("```") &&
      !lines[i]!.trim().startsWith("> ") &&
      !httpUrl.safeParse(lines[i]!.trim()).success &&
      !/^(?:#{1,4}\s+|[-*•]\s+|\d+[.)]\s+|[-*_]{3,}$)/.test(lines[i]!.trim()) &&
      !(
        lines[i]!.trim().includes("|") &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1]!)
      )
    ) {
      paraLines.push(lines[i]!.trim());
      i += 1;
    }

    blocks.push(
      <p key={`p-${start}`} className={styles.mdP}>
        {paraLines.map((line, lIdx) => (
          <span key={`pl-${start}-${lIdx}`}>
            {lIdx > 0 && <br />}
            {renderInline(t, line, `pl-${start}-${lIdx}`, paperIds, onOpenPaper, streaming)}
          </span>
        ))}
      </p>,
    );
  }

  return (
    <div
      className={
        compact ? `${styles.mdRoot} ${styles.mdRootCompact}` : styles.mdRoot
      }
    >
      {blocks}
    </div>
  );
}
