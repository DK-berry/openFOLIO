"use client";

import {
  abstractTranslationKey,
  parseAbstractStructure,
} from "@/shared/abstract-structure";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronUp,
  Languages,
  LoaderCircle,
  RotateCcw,
} from "lucide-react";
import { z } from "zod";
import { useT } from "@/i18n/client/use-t";
import { libraryFetch } from "../api";
import {
  buildOverviewAbstractPlan,
  normalizeJatsInlineMarkup,
} from "./abstract-findings";
import { useFeedT } from "./feed-i18n";
import styles from "./editorial-abstract.module.css";

const translateResponseSchema = z.object({
  translationZh: z.string(),
  cached: z.boolean().optional(),
  mode: z.string().optional(),
  reason: z.string().optional(),
});

// Module-level translation cache so switching views or slides stays instant
const translationCache = new Map<string, string>();

export {
  cleanAcademicAbstract,
  cleanAcademicTitle,
} from "@/shared/abstract-structure";

export function parseEditorialAbstract(raw: string) {
  const { sections, cleaned } = parseAbstractStructure(
    normalizeJatsInlineMarkup(raw),
  );
  return sections.some((section) => section.label)
    ? { kind: "structured" as const, sections, cleaned }
    : {
        kind: "prose" as const,
        paragraphs: sections.flatMap((section) => section.paragraphs),
        cleaned,
      };
}

// Highlight quantitative empirical signals safely as React nodes
const QUANT_REGEX =
  /(\b[Nn]\s*=\s*\d[\d,]*(?:\.\d+)?|\bp\s*(?:<|>|<=|>=|≤|≥|=)\s*0?\.\d+\b|\b(?:AUC|AUROC|F1(?:-score)?|RMSE|MAE|MSE|BLEU|ROUGE|ACC|Accuracy|Precision|Recall|Kappa|α|η²|R²|Cohen['’]s\s+d)\s*(?:=|:|of)?\s*\d+(?:\.\d+)?%?|\b[rd]\s*=\s*-?0?\.\d+\b|[+-]?\d+(?:\.\d+)?%)/g;

function renderHighlightedText(text: string): ReactNode {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;

  for (const match of text.matchAll(QUANT_REGEX)) {
    const idx = match.index;
    const token = match[0];
    if (idx === undefined || !token) continue;
    if (idx > lastIndex) {
      nodes.push(text.slice(lastIndex, idx));
    }
    nodes.push(
      <mark key={key++} className={styles.quantSignal} data-quant-signal="true">
        {token}
      </mark>,
    );
    lastIndex = idx + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes.length > 0 ? nodes : text;
}

type ZhParsedBlock = {
  label?: string;
  body: string;
};

const ZH_SECTION_HEADERS =
  "研究背景|背景与意义|背景|研究目的|目的与目标|目的|目标|研究方法|设计\\/方法|方法|研究对象|研究结果|结果与发现|结果|主要发现|发现|研究结论|结论与启示|结论|讨论|启示|实践意义|理论意义|局限性|展望";

function splitLongZhProse(text: string): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  if (normalized.length < 130) return [normalized];

  const sentences = normalized
    .split(/(?<=[。！？])/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 2) return [normalized];

  const paragraphs: string[] = [];
  let bucket: string[] = [];
  let bucketLen = 0;

  for (let i = 0; i < sentences.length; i += 1) {
    const s = sentences[i]!;
    bucket.push(s);
    bucketLen += s.length;
    const remaining = sentences.length - 1 - i;
    if (
      (bucket.length >= 2 && bucketLen >= 88 && remaining >= 1) ||
      (bucket.length >= 3 && remaining >= 1)
    ) {
      paragraphs.push(bucket.join(""));
      bucket = [];
      bucketLen = 0;
    }
  }
  if (bucket.length > 0) {
    if (
      bucket.length === 1 &&
      bucket[0]!.length < 30 &&
      paragraphs.length > 0
    ) {
      paragraphs[paragraphs.length - 1] += bucket[0];
    } else {
      paragraphs.push(bucket.join(""));
    }
  }
  return paragraphs;
}

export function parseZhTranslation(raw: string): ZhParsedBlock[] {
  // Strip redundant leading "摘要" / "摘要：" / "中文摘要：" prefix
  let text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*(?:中文|结构化)?摘要(?:\s*[:：\-—]|\s)+/u, "")
    .trim();

  if (!text) return [];

  // Normalize markdown bold around section labels like **背景：** -> 背景：
  text = text.replace(
    new RegExp(`\\*\\*(${ZH_SECTION_HEADERS})\\s*[:：]?\\*\\*`, "g"),
    "$1：",
  );

  // Detect Chinese structured section markers at start, newline, or after Chinese sentence punctuation
  const zhHeaderRegex = new RegExp(
    `(?:^|\\n|(?<=[。！？；])\\s*)(${ZH_SECTION_HEADERS})(?:\\s*[:：]|\\s+)(?=\\S)`,
    "g",
  );

  const matches: Array<{ label: string; start: number; bodyStart: number }> =
    [];
  for (const m of text.matchAll(zhHeaderRegex)) {
    const label = m[1];
    if (!label || m.index === undefined) continue;
    matches.push({
      label,
      start: m.index,
      bodyStart: m.index + m[0].length,
    });
  }

  if (matches.length >= 2) {
    const blocks: ZhParsedBlock[] = [];
    const lead = text.slice(0, matches[0]!.start).trim();
    if (lead.length > 10) {
      blocks.push({ body: lead });
    }
    for (let i = 0; i < matches.length; i += 1) {
      const curr = matches[i]!;
      const next = matches[i + 1];
      const body = text
        .slice(curr.bodyStart, next ? next.start : text.length)
        .replace(/\s*\n+\s*/g, " ")
        .trim();
      if (body) {
        blocks.push({ label: curr.label, body });
      }
    }
    if (blocks.length > 0) return blocks;
  }

  // Fallback: respect explicit paragraphs or split long walls of Chinese text cleanly
  const explicitLines = text
    .split(/\n{1,}/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (explicitLines.length >= 2) {
    return explicitLines.map((line) => {
      const singleHeader = line.match(
        new RegExp(`^(${ZH_SECTION_HEADERS})\\s*[:：]\\s*(.+)$`),
      );
      if (singleHeader?.[1] && singleHeader[2]) {
        return { label: singleHeader[1], body: singleHeader[2].trim() };
      }
      return { body: line };
    });
  }

  return splitLongZhProse(text).map((body) => ({ body }));
}

export type EditorialAbstractProps = {
  itemId: string;
  abstract: string | null | undefined;
  defaultExpanded?: boolean;
  collapsedLines?: 4 | 9 | "none";
  prioritizeFindings?: boolean;
  layout?: "stack" | "ledger";
  headerAction?: ReactNode;
  emptyFallback?: string;
  variant?: "card" | "detail";
};

export function EditorialAbstract(props: EditorialAbstractProps) {
  const cacheKey = useMemo(
    () => abstractTranslationKey(props.itemId, props.abstract?.trim() ?? ""),
    [props.itemId, props.abstract],
  );
  return <EditorialAbstractContent key={cacheKey} cacheKey={cacheKey} {...props} />;
}

function EditorialAbstractContent({
  itemId,
  abstract,
  defaultExpanded = false,
  collapsedLines = 4,
  prioritizeFindings = false,
  layout = "stack",
  headerAction,
  emptyFallback,
  variant = "card",
  cacheKey,
}: EditorialAbstractProps & { cacheKey: string }) {
  const t = useT("triage");
  const { t: tFeed } = useFeedT();
  const trimmed = abstract?.trim() ?? "";
  const plan = useMemo(
    () => (trimmed ? buildOverviewAbstractPlan(trimmed) : null),
    [trimmed],
  );
  const parsed = useMemo(
    () => (trimmed ? parseEditorialAbstract(trimmed) : null),
    [trimmed],
  );

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [bilingual, setBilingual] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translationZh, setTranslationZh] = useState<string | null>(
    () => translationCache.get(cacheKey) ?? null,
  );
  const [notice, setNotice] = useState<
    "translateConfirm" | "translateOffline" | "translateNotReady" | "translateFailed" | "translateEmpty" | null
  >(null);
  const translationRef = useRef<HTMLDivElement>(null);
  const translateAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      translateAbortRef.current?.abort();
    };
  }, []);

  const zhBlocks = useMemo(
    () => (translationZh ? parseZhTranslation(translationZh) : []),
    [translationZh],
  );

  useEffect(() => {
    if (!bilingual) return;
    if (!translationZh && !notice) return;
    const raf = requestAnimationFrame(() => {
      translationRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [bilingual, translationZh, notice]);

  if (!parsed?.cleaned) {
    if (!emptyFallback && !headerAction) return null;
    return (
      <section
        className={styles.editorialBox}
        data-editorial-abstract="true"
        data-variant={variant}
        aria-label={t("abstractAria")}
      >
        {headerAction && (
          <div className={styles.headerRow}>
            <span className={styles.eyebrowTitle}>{t("abstractTitle")}</span>
            <div className={styles.headerControls}>{headerAction}</div>
          </div>
        )}
        {emptyFallback && (
          <p className={styles.emptyFallback}>{emptyFallback}</p>
        )}
      </section>
    );
  }

  const isUnclipped = collapsedLines === "none";
  const isGenerous = collapsedLines === 9;
  const isStructured = plan?.kind === "structured";
  const allStructuredSections = plan?.orderedSections ?? [];

  const isLong = isUnclipped
    ? false
    : isGenerous
      ? parsed.cleaned.length > 900 ||
        (isStructured && allStructuredSections.length > 5) ||
        (!isStructured && (plan?.paragraphs.length ?? 0) > 4)
      : parsed.cleaned.length > 250 ||
        (isStructured && allStructuredSections.length > 2) ||
        (!isStructured && (plan?.paragraphs.length ?? 0) > 2);

  const isCollapsed = isLong && !expanded && !bilingual;
  const hasStructuredFindings =
    prioritizeFindings &&
    !bilingual &&
    isStructured &&
    (plan?.findingSections.length ?? 0) > 0;
  const hasProseFindings =
    prioritizeFindings &&
    !bilingual &&
    !isStructured &&
    (plan?.proseFindingSentences.length ?? 0) > 0;
  const useLedgerSplit =
    layout === "ledger" &&
    !bilingual &&
    hasStructuredFindings &&
    (plan?.contextSections.length ?? 0) > 0;

  async function handleToggleBilingual(nextBilingual: boolean, confirmed = false) {
    setBilingual(nextBilingual);
    setNotice(null);
    if (!nextBilingual) {
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      setTranslating(false);
      return;
    }
    // Always expand full abstract so bilingual EN | ZH is never clipped
    setExpanded(true);
    const cached = translationCache.get(cacheKey);
    if (cached) {
      setTranslationZh(cached);
      return;
    }
    if (translating) return;
    translateAbortRef.current?.abort();
    const controller = new AbortController();
    translateAbortRef.current = controller;
    setTranslating(true);
    try {
      const library = itemId.startsWith("lib:");
      const res = await libraryFetch(
        library
          ? `/api/papers/${encodeURIComponent(itemId.slice(4))}/translate`
          : `/api/radar/${encodeURIComponent(itemId)}/translate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(library ? { abstractKey: cacheKey, confirmed } : {}),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      if ([403, 404, 409].includes(res.status)) {
        setNotice("translateNotReady");
        return;
      }
      if (!res.ok) {
        setNotice("translateFailed");
        return;
      }
      const data = translateResponseSchema.parse(await res.json());
      if (controller.signal.aborted) return;
      if (data.mode === "confirm") {
        setNotice("translateConfirm");
        return;
      }
      if (data.mode === "offline") {
        setNotice(data.reason === "unavailable" ? "translateFailed" : "translateOffline");
        return;
      }
      const cleanedZh = data.translationZh.trim();
      if (!cleanedZh) {
        setNotice("translateEmpty");
        return;
      }
      translationCache.set(cacheKey, cleanedZh);
      setTranslationZh(cleanedZh);
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
      setNotice("translateFailed");
    } finally {
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
        setTranslating(false);
      }
    }
  }

  return (
    <section
      className={styles.editorialBox}
      data-editorial-abstract="true"
      data-abstract-section="true"
      data-abstract-kind={plan?.kind ?? parsed.kind}
      data-bilingual-active={bilingual ? "true" : "false"}
      data-variant={variant}
      data-findings-first={hasStructuredFindings || hasProseFindings ? "true" : "false"}
      aria-label={t("abstractAria")}
    >
      <div className={styles.headerRow}>
        <span className={styles.eyebrowTitle}>
          {isStructured
            ? t("structuredAbstractTitle")
            : t("abstractTitle")}
        </span>

        <div className={styles.headerControls}>
          {headerAction}
          <div
            className={styles.langSwitch}
            role="group"
            aria-label={t("abstractLangAria")}
          >
            <button
              type="button"
              className={styles.langBtn}
              aria-pressed={!bilingual}
              onClick={() => void handleToggleBilingual(false)}
            >
              {t("abstractOriginal")}
            </button>
            <button
              type="button"
              className={styles.langBtn}
              aria-pressed={bilingual}
              disabled={translating}
              data-bilingual-toggle="true"
              onClick={() => void handleToggleBilingual(true)}
            >
              {translating ? (
                <LoaderCircle size={12} className="animate-spin" />
              ) : (
                <Languages size={12} />
              )}
              {t("abstractBilingual")}
            </button>
          </div>
        </div>
      </div>

      <div
        className={bilingual ? styles.bilingualGrid : undefined}
        data-bilingual-grid={bilingual ? "true" : undefined}
      >
        <div
          className={
            isCollapsed
              ? `${styles.contentWrap} ${
                  isGenerous
                    ? styles.contentCollapsedGenerous
                    : styles.contentCollapsed
                }`
              : styles.contentWrap
          }
        >
          {hasStructuredFindings && plan ? (
            <div
              className={
                useLedgerSplit ? styles.ledgerGrid : styles.findingsFlow
              }
              data-structured-sections="true"
              data-abstract-ledger={useLedgerSplit ? "true" : undefined}
            >
              <div
                className={styles.findingsSpotlight}
                data-findings-spotlight="true"
              >
                <span className={styles.spotlightEyebrow}>
                  {tFeed("overviewFindingsSpotlightLabel")} ·{" "}
                  {tFeed("provenanceOriginalText")}
                </span>
                <div className={styles.spotlightSections}>
                  {plan.findingSections.map((sec, idx) => (
                    <div
                      key={`find-${sec.label}-${idx}`}
                      className={styles.spotlightBlock}
                      data-abstract-section-label={sec.label}
                    >
                      {sec.label && (
                        <span className={styles.spotlightLabel}>
                          {sec.label}
                        </span>
                      )}
                      {sec.paragraphs.map((para, pIdx) => (
                        <p key={pIdx} className={styles.spotlightParagraph}>
                          {renderHighlightedText(para)}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              </div>

              {plan.contextSections.length > 0 && (
                <div
                  className={styles.contextColumn}
                  data-abstract-context="true"
                >
                  {useLedgerSplit && (
                    <span className={styles.contextColumnEyebrow}>
                      {tFeed("overviewContextSectionLabel")}
                    </span>
                  )}
                  <div className={styles.sectionGrid}>
                    {plan.contextSections.map((sec, idx) => (
                      <div
                        key={`ctx-${sec.label}-${idx}`}
                        className={
                          useLedgerSplit
                            ? styles.sectionBlockCompact
                            : styles.sectionBlock
                        }
                        data-abstract-section-label={sec.label}
                      >
                        {sec.label && (
                          <span className={styles.sectionLabel}>
                            {sec.label}
                          </span>
                        )}
                        {sec.paragraphs.map((para, pIdx) => (
                          <p key={pIdx} className={styles.proseParagraph}>
                            {renderHighlightedText(para)}
                          </p>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : isStructured && plan ? (
            <div className={styles.sectionGrid} data-structured-sections="true">
              {(isCollapsed
                ? allStructuredSections.slice(0, isGenerous ? 6 : 3)
                : allStructuredSections
              ).map((sec, idx) => (
                <div
                  key={`${sec.label}-${idx}`}
                  className={styles.sectionBlock}
                  data-abstract-section-label={sec.label}
                >
                  {sec.label && (
                    <span className={styles.sectionLabel}>{sec.label}</span>
                  )}
                  {sec.paragraphs.map((para, pIdx) => (
                    <p key={pIdx} className={styles.proseParagraph}>
                      {renderHighlightedText(
                        isCollapsed
                          ? para.slice(0, isGenerous ? 1400 : 650)
                          : para,
                      )}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div className={styles.proseFlow} data-prose-paragraphs="true">
              {hasProseFindings && plan && (
                <div
                  className={styles.findingsSpotlight}
                  data-findings-spotlight="true"
                >
                  <span className={styles.spotlightEyebrow}>
                    {tFeed("overviewFindingsSpotlightLabel")} ·{" "}
                    {tFeed("provenanceOriginalText")}
                  </span>
                  {plan.proseFindingSentences.map((sentence, sIdx) => (
                    <p key={sIdx} className={styles.spotlightParagraph}>
                      {renderHighlightedText(sentence)}
                    </p>
                  ))}
                </div>
              )}
              {(isCollapsed
                ? (hasProseFindings
                    ? plan?.proseContextParagraphs ?? []
                    : plan?.paragraphs ?? []
                  ).slice(0, isGenerous ? 5 : 3)
                : hasProseFindings
                  ? plan?.proseContextParagraphs ?? []
                  : plan?.paragraphs ?? []
              ).map((para, idx) => (
                <p key={idx} className={styles.proseParagraph}>
                  {renderHighlightedText(
                    isCollapsed
                      ? para.slice(0, isGenerous ? 1400 : 650)
                      : para,
                  )}
                </p>
              ))}
            </div>
          )}

          {isCollapsed && (
            <div className={styles.fadeMask} aria-hidden="true" />
          )}
        </div>

        {/* Translation panel lives OUTSIDE .contentWrap so it is NEVER clipped */}
        {bilingual && (
          <div
            ref={translationRef}
            className={styles.translationBox}
            data-abstract-translation="true"
          >
            <span className={styles.translationLabel}>
              {t("zhTranslationLabel")}
            </span>
            {translating && !translationZh ? (
              <p className={styles.translationStatus}>
                <LoaderCircle size={13} className="animate-spin" />
                {t("translatingAbstract")}
              </p>
            ) : notice ? (
              <div role={notice === "translateConfirm" ? "status" : "alert"} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <p className={notice === "translateConfirm" ? undefined : styles.translationError}>
                  {t(notice)}
                </p>
                {notice === "translateOffline" && (
                  <a className="secondary" href="/settings?tab=models">{t("translateSettings")}</a>
                )}
                <button
                  type="button"
                  className="secondary"
                  disabled={translating}
                  data-retry-translate="true"
                  onClick={() => void handleToggleBilingual(true, notice === "translateConfirm")}
                >
                  {notice === "translateConfirm" ? t("translateSend") : (
                    <><RotateCcw size={12} aria-hidden="true" />{t("retryTranslate")}</>
                  )}
                </button>
              </div>
            ) : zhBlocks.length > 0 ? (
              <div className={styles.translationBody}>
                {zhBlocks.map((block, idx) => (
                  <p key={idx} className={styles.zhParagraph}>
                    {block.label && (
                      <strong className={styles.zhSectionTag}>
                        {block.label}
                      </strong>
                    )}
                    <span>{block.body}</span>
                  </p>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {isLong && !bilingual && (
        <div className={styles.footerRow}>
          <button
            type="button"
            className={styles.expandToggle}
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            <span>{expanded ? t("collapseAbstract") : t("expandAbstract")}</span>
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      )}
    </section>
  );
}
