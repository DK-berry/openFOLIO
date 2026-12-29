"use client";

import type { ReactNode } from "react";
import { useT } from "@/i18n/client/use-t";
import {
  HorizontalThinScrollbar,
  StreamingProse,
  type StreamingProseMode,
} from "../ui-craft";
import styles from "./reader.module.css";

const INLINE_TOKEN =
  /(\[(?:p\.|P)(\d+)(?: ↗)?\])|(\*\*([^*]+)\*\*)|(`([^`]+)`)|(\*([^*\n]+)\*)/g;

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
  text: string,
  link: (page: number) => (() => void) | undefined,
  keyPrefix: string,
  jumpTitle: (page: number) => string,
  noSourceTitle: string,
  streaming = false,
  cadence: StreamingProseMode = "word",
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const regex = new RegExp(INLINE_TOKEN.source, "g");
  const pushPlain = (slice: string, idx: number) => {
    if (!slice) return;
    if (streaming) {
      nodes.push(
        <StreamingProse
          key={`${keyPrefix}-sp-${idx}`}
          text={slice}
          streaming={true}
          mode={cadence}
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
    if (match[1] && match[2]) {
      const pageNum = Number(match[2]);
      const open =
        Number.isSafeInteger(pageNum) && /^[1-9]/.test(match[2])
          ? link(pageNum)
          : undefined;
      nodes.push(
        <button
          key={`${keyPrefix}-p-${match.index}`}
          type="button"
          className={styles.citePill}
          disabled={!open}
          onClick={open}
          title={open ? jumpTitle(pageNum) : noSourceTitle}
        >
          {open ? `[p.${pageNum} ↗]` : `[p.${match[2]}]`}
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
    } else if (match[7] && match[8]) {
      nodes.push(<em key={`${keyPrefix}-i-${match.index}`}>{match[8]}</em>);
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    pushPlain(text.slice(lastIndex), lastIndex);
  }
  return nodes;
}

export function MarkdownView({
  markdown,
  onJumpToPage: jump,
  allowedPages,
  streaming = false,
  cadence = "word",
}: {
  markdown: string;
  onJumpToPage: (page: number) => void;
  allowedPages?: number[];
  streaming?: boolean;
  cadence?: StreamingProseMode;
}) {
  const t = useT("reader");
  const onJumpToPage = (page: number) =>
    allowedPages && !allowedPages.includes(page) ? undefined : () => jump(page);
  const inline = (text: string, prefix: string, allowStream = streaming) =>
    renderInline(
      text,
      onJumpToPage,
      prefix,
      (page) => t("jumpToPageTitle", { page }),
      t("noVerifiableSourceTitle"),
      allowStream,
      cadence,
    );
  const normalized = streaming
    ? markdown.replace(/\[(?:p\.?|P)\d*$/, "")
    : markdown;
  const lines = normalized.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i]!;
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const start = i;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre key={`code-${start}`} className={styles.mdPre}>
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    if (trimmed.startsWith("### ")) {
      blocks.push(
        <h4 key={`h4-${i}`} className={styles.mdH4}>
          {inline(trimmed.slice(4), `h4-${i}`)}
        </h4>,
      );
      i++;
      continue;
    }

    if (trimmed.startsWith("## ")) {
      blocks.push(
        <h3 key={`h3-${i}`} className={styles.mdH3}>
          {inline(trimmed.slice(3), `h3-${i}`)}
        </h3>,
      );
      i++;
      continue;
    }

    if (trimmed.startsWith("# ")) {
      blocks.push(
        <h2 key={`h2-${i}`} className={styles.mdH2}>
          {inline(trimmed.slice(2), `h2-${i}`)}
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
          {inline(quoteLines.join(" "), `bq-${start}`)}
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
              {inline(item, `li-${start}-${idx}`)}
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
              {inline(item, `oli-${start}-${idx}`)}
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
          scrollerClassName={styles.mdTableWrap}
          dataAttr={{ "data-reader-markdown-table": "true" }}
          ariaLabel={t("tableScrollAria")}
        >
          <table className={styles.mdTable}>
            <thead>
              <tr>
                {headers.map((header, hIdx) => (
                  <th key={`th-${start}-${hIdx}`}>
                    {inline(header, `th-${start}-${hIdx}`, false)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={`tr-${start}-${rIdx}`}>
                  {headers.map((_, cIdx) => (
                    <td key={`td-${start}-${rIdx}-${cIdx}`}>
                      {inline(row[cIdx] ?? "", `td-${start}-${rIdx}-${cIdx}`, false)}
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

    const paraLines: string[] = [trimmed];
    const start = i;
    i++;
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !lines[i]!.trim().startsWith("```") &&
      !/^(#{1,3}\s|> |[-*]\s|\d+\.\s)/.test(lines[i]!.trim()) &&
      !(
        lines[i]!.includes("|") &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1]!)
      )
    ) {
      paraLines.push(lines[i]!.trim());
      i++;
    }
    blocks.push(
      <p key={`p-${start}`} className={styles.mdP}>
        {inline(paraLines.join(" "), `p-${start}`)}
      </p>,
    );
  }

  return (
    <div
      className={styles.markdown}
      data-markdown-streaming={streaming ? "true" : undefined}
    >
      {blocks}
      {streaming && (
        <span className={styles.qaStreamingCaret} aria-hidden="true" />
      )}
    </div>
  );
}
