import { cleanAbstractMarkup, decodeHtmlEntities } from "./html-entities";

export type AbstractSection = { label?: string; paragraphs: string[] };

const SECTION_LABEL_MAP: Array<[RegExp, string]> = [
  [/^background(?:\s*(?:&|and|\/)\s*context)?$/i, "BACKGROUND"],
  [/^context$/i, "CONTEXT"],
  [/^introduction$/i, "INTRODUCTION"],
  [/^purpose(?:\s*(?:&|and|\/)\s*(?:aims?|objectives?))?$/i, "PURPOSE"],
  [/^objectives$/i, "OBJECTIVES"],
  [/^objective$/i, "OBJECTIVE"],
  [/^aims?$/i, "AIMS"],
  [/^research\s+questions?$/i, "RESEARCH QUESTIONS"],
  [/^design\s*\/\s*methodology\s*\/\s*approach$/i, "DESIGN / METHODOLOGY"],
  [/^methodology$/i, "METHODOLOGY"],
  [/^(?:materials?\s+and\s+)?methods?$/i, "METHODS"],
  [/^design$/i, "DESIGN"],
  [/^approach$/i, "APPROACH"],
  [/^participants?$/i, "PARTICIPANTS"],
  [/^results?(?:\s*(?:&|and|\/)\s*findings?)?$/i, "RESULTS"],
  [/^findings?$/i, "FINDINGS"],
  [/^conclusions(?:\s*(?:&|and|\/)\s*implications?)?$/i, "CONCLUSIONS"],
  [/^conclusion(?:\s*(?:&|and|\/)\s*implications?)?$/i, "CONCLUSION"],
  [/^discussion$/i, "DISCUSSION"],
  [/^(?:practical\s+|theoretical\s+)?implications?$/i, "IMPLICATIONS"],
  [/^originality\s*\/\s*value$/i, "ORIGINALITY / VALUE"],
  [/^originality$/i, "ORIGINALITY"],
  [/^contributions?$/i, "CONTRIBUTION"],
  [/^significance$/i, "SIGNIFICANCE"],
  [/^limitations?$/i, "LIMITATIONS"],
  [/^future\s+work$/i, "FUTURE WORK"],
];

const HEADER_PATTERN_SOURCE = [
  "Design\\s*\\/\\s*methodology\\s*\\/\\s*approach",
  "Originality\\s*\\/\\s*value",
  "Materials?\\s+and\\s+Methods?",
  "Research\\s+Questions?",
  "Practical\\s+implications?",
  "Theoretical\\s+implications?",
  "Future\\s+Work",
  "Background(?:\\s*(?:&|and|\\/)\\s*Context)?",
  "Context",
  "Introduction",
  "Purpose(?:\\s*(?:&|and|\\/)\\s*(?:Aims?|Objectives?))?",
  "Objectives?",
  "Aims?",
  "Methodology",
  "Methods?",
  "Design",
  "Approach",
  "Participants?",
  "Results?(?:\\s*(?:&|and|\\/)\\s*Findings?)?",
  "Findings?",
  "Conclusions?(?:\\s*(?:&|and|\\/)\\s*Implications?)?",
  "Discussion",
  "Implications?",
  "Originality",
  "Contributions?",
  "Significance",
  "Limitations?",
].join("|");

const latexSymbols: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", eta: "η",
  theta: "θ", lambda: "λ", mu: "μ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ",
  phi: "φ", omega: "ω", Delta: "Δ", Sigma: "Σ", times: "×", cdot: "·",
  pm: "±", le: "≤", leq: "≤", ge: "≥", geq: "≥", neq: "≠", approx: "≈",
  sim: "∼", to: "→", rightarrow: "→", leftarrow: "←", infty: "∞",
};
const superscripts: Record<string, string> = Object.fromEntries(
  Array.from("0123456789+-").map((char, index) => [char, Array.from("⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻")[index]!]),
);
const subscripts: Record<string, string> = Object.fromEntries(
  Array.from("0123456789+-").map((char, index) => [char, Array.from("₀₁₂₃₄₅₆₇₈₉₊₋")[index]!]),
);

function cleanMath(raw: string) {
  return raw
    .trim()
    .replace(/([\^_])(?:\{([0-9+-]+)\}|([0-9]))/g, (_, marker, group, digit) =>
      Array.from((group ?? digit) as string, (char) => (marker === "^" ? superscripts : subscripts)[char]!).join(""),
    );
}

export function cleanLatex(raw: string): string {
  let text = raw
    .replace(/\\\(([^]*?)\\\)|\\\[([^]*?)\\\]|(?<!\\)\$\$([^$]+)\$\$|(?<![\\$])\$([^$\r\n]+)\$(?![\d$])/g,
      (_, inline, display, block, dollar) => cleanMath(inline ?? display ?? block ?? dollar))
    .replace(/\\([a-z]+)\b/gi, (match, command: string) =>
      Object.hasOwn(latexSymbols, command) ? latexSymbols[command]! : match)
    // Clean escaped LaTeX punctuation commonly leaked from arXiv
    .replace(/\\%/g, "%")
    .replace(/\\&/g, "&")
    .replace(/\\\$/g, "$")
    .replace(/\\_/g, "_")
    .replace(/\\#/g, "#")
    // Strip empty custom macros such as \platformname{} or \sysname{}
    .replace(/\\[a-zA-Z]+\{\s*\}/g, "")
    // Strip standalone spacing macros like \xspace
    .replace(/\\(?:xspace|noindent|smallskip|medskip|bigskip)\b/g, "");

  // Unwrap \command{content} -> content (up to 3 passes for nested formatting macros)
  for (let pass = 0; pass < 3; pass += 1) {
    const next = text.replace(/\\[a-zA-Z]+\{([^{}]*)\}/g, "$1");
    if (next === text) break;
    text = next;
  }

  // Replace LaTeX non-breaking tilde between tokens with space
  text = text.replace(/(?<=\S)~(?=\S)/g, " ");
  return text;
}

export function cleanAcademicTitle(raw: string): string {
  return cleanLatex(cleanAbstractMarkup(raw))
    .replace(/\r\n?/g, " ")
    .replace(/(?<=\p{L}|\p{N})[ \t]*([\u2010-\u2013])[ \t]*(?=\p{L}|\p{N})/gu, "$1")
    .replace(/([A-Za-z0-9])\s+-\s*([A-Za-z])/g, "$1-$2")
    .replace(/([A-Za-z])-\s+([a-z])/g, "$1-$2")
    .replace(/[ \t]+([,.;:!?%])/g, "$1")
    .replace(/\([ \t]+/g, "(")
    .replace(/[ \t]+\)/g, ")")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanText(raw: string): string {
  return (
    cleanLatex(decodeHtmlEntities(raw))
      .replace(/\u00a0/g, " ")
      // Normalize line endings
      .replace(/\r\n?/g, "\n")
      // Fix broken PDF/Crossref hyphenation and punctuation spacing
      .replace(/([A-Za-z0-9])(https?:\/\/)/g, "$1 $2")
      .replace(/(?<=\p{L}|\p{N})[ \t]*([\u2010-\u2013])[ \t]*(?=\p{L}|\p{N})/gu, "$1")
      .replace(/([A-Za-z0-9])\s+-\s*([A-Za-z])/g, "$1-$2")
      .replace(/([A-Za-z])-\s+([a-z])/g, "$1-$2")
      .replace(/[ \t]+([,.;:!?%])/g, "$1")
      .replace(/\([ \t]+/g, "(")
      .replace(/[ \t]+\)/g, ")")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n[ \t]+\n/g, "\n\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

function normalizeSectionLabel(rawLabel: string): string {
  const cleaned = rawLabel.trim().replace(/\s+/g, " ");
  for (const [pattern, normalized] of SECTION_LABEL_MAP) {
    if (pattern.test(cleaned)) return normalized;
  }
  return cleaned.toUpperCase();
}

function buildSectionsFromMatches(
  cleaned: string,
  matches: Array<{ label: string; matchStart: number; contentStart: number }>,
): AbstractSection[] | null {
  if (!matches.length) return null;

  const sections: AbstractSection[] = [];
  const lead = cleaned.slice(0, matches[0]!.matchStart).trim();
  if (lead) sections.push({ paragraphs: splitIntoReadableParagraphs(lead) });

  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i]!;
    const next = matches[i + 1];
    const sliceEnd = next ? next.matchStart : cleaned.length;
    const body = cleaned.slice(current.contentStart, sliceEnd).trim();
    if (body) {
      sections.push({
        label: current.label,
        paragraphs: splitIntoReadableParagraphs(body),
      });
    }
  }

  return sections.some((section) => section.label) ? sections : null;
}

function parseStructuredSections(cleaned: string): AbstractSection[] | null {
  // Pass 1: Explicit delimited headers (colon, dash, period, ALL-CAPS, or newline TitleCase)
  const explicitRegex = new RegExp(
    `(?:^|[\\n]|(?<=[.!?])\\s+)(${HEADER_PATTERN_SOURCE})(?:\\s*[:：—–-]|\\s*\\.\\s+|(?<=\\b[A-Z]{4,})\\s+(?=[A-Z]))\\s*`,
    "gi",
  );

  const explicitMatches: Array<{
    label: string;
    matchStart: number;
    contentStart: number;
  }> = [];

  for (const match of cleaned.matchAll(explicitRegex)) {
    const rawHeader = match[1];
    if (!rawHeader || match.index === undefined) continue;
    const fullMatch = match[0];
    const hasExplicitDelimiter = /[:：—–-]/.test(fullMatch);
    const isAllCaps =
      rawHeader === rawHeader.toUpperCase() && rawHeader.length >= 4;
    const isTitleCaseAfterLineStart =
      (match.index === 0 || fullMatch.startsWith("\n")) &&
      /^[A-Z]/.test(rawHeader);
    if (!hasExplicitDelimiter && !isAllCaps && !isTitleCaseAfterLineStart) {
      continue;
    }

    explicitMatches.push({
      label: normalizeSectionLabel(rawHeader),
      matchStart: match.index,
      contentStart: match.index + fullMatch.length,
    });
  }

  const explicitSections = buildSectionsFromMatches(cleaned, explicitMatches);
  if (explicitSections) return explicitSections;

  // Pass 2: Colon-less academic headers (Wiley / JCAL / Elsevier style:
  // "Background The integration... Objectives This meta-analysis... Methods Web of Science... Results ... Conclusions ...")
  const colonlessRegex = new RegExp(
    `(?:^|[\\n]|(?<=[.!?])\\s+)(${HEADER_PATTERN_SOURCE})(?:\\s*[:：—–-])?[ \\t]+(?=[A-Z0-9"“'(])`,
    "g",
  );

  const colonlessMatches: Array<{
    label: string;
    matchStart: number;
    contentStart: number;
  }> = [];

  for (const match of cleaned.matchAll(colonlessRegex)) {
    const rawHeader = match[1];
    if (!rawHeader || match.index === undefined) continue;
    // Must begin with an uppercase letter (Title Case or ALL CAPS)
    if (!/^[A-Z]/.test(rawHeader)) continue;
    colonlessMatches.push({
      label: normalizeSectionLabel(rawHeader),
      matchStart: match.index,
      contentStart: match.index + match[0].length,
    });
  }

  return colonlessMatches.length >= 2
    ? buildSectionsFromMatches(cleaned, colonlessMatches)
    : null;
}

const ABBREVIATIONS =
  /(?:e\.g|i\.e|et\s+al|fig|figs|dr|prof|mr|ms|mrs|vs|no|vol|pp|ed|eds|eq|eqs|sec|ch|ref|refs|st|approx|dept|univ|inc|ltd|co)\.?$/i;

function splitSentences(text: string): string[] {
  const normalized = text.replace(/\s*\n+\s*/g, " ").trim();
  if (!normalized) return [];

  const sentences: string[] = [];
  let start = 0;
  const boundary = /([.!?])(\s+)(?=[A-Z“"'(0-9])/g;

  for (const match of normalized.matchAll(boundary)) {
    const idx = match.index;
    if (idx === undefined) continue;
    const punct = match[1];
    const candidate = normalized.slice(start, idx + 1).trim();
    if (punct === ".") {
      // Skip decimal numbers or common academic abbreviations
      const beforePunct = normalized.slice(Math.max(0, idx - 12), idx);
      if (/\d$/.test(beforePunct) && /^\s*\d/.test(normalized.slice(idx + 1))) {
        continue;
      }
      if (ABBREVIATIONS.test(candidate.slice(0, -1))) {
        continue;
      }
      if (/(?:^|\s)[A-Z]$/.test(beforePunct)) {
        continue;
      }
    }
    if (candidate.length >= 20) {
      sentences.push(candidate);
      start = idx + 1 + match[2]!.length;
    }
  }

  const tail = normalized.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

function explicitParagraphs(cleaned: string): string[] {
  return cleaned
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
}

function splitIntoReadableParagraphs(cleaned: string): string[] {
  const paragraphsFromSource = explicitParagraphs(cleaned);
  if (paragraphsFromSource.length !== 1) return paragraphsFromSource;

  const sentences = splitSentences(cleaned);
  if (sentences.length <= 2) {
    return [cleaned.replace(/\s*\n\s*/g, " ").trim()];
  }

  const paragraphs: string[] = [];
  let bucket: string[] = [];
  let bucketLen = 0;

  for (let i = 0; i < sentences.length; i += 1) {
    const s = sentences[i]!;
    bucket.push(s);
    bucketLen += s.length;
    const remaining = sentences.length - 1 - i;
    const shouldFlush =
      (bucket.length >= 2 && bucketLen >= 220 && remaining >= 1) ||
      (bucket.length >= 3 && remaining >= 1);
    if (shouldFlush) {
      paragraphs.push(bucket.join(" "));
      bucket = [];
      bucketLen = 0;
    }
  }
  if (bucket.length > 0) {
    if (
      bucket.length === 1 &&
      bucket[0]!.length < 75 &&
      paragraphs.length > 0
    ) {
      paragraphs[paragraphs.length - 1] += " " + bucket[0];
    } else {
      paragraphs.push(bucket.join(" "));
    }
  }

  return paragraphs;
}

const abstractPrefix =
  /^(?:(?:structured\s+)?abstract|summary)\s*(?:[:：\-—.]|\n)+\s*/i;
const markup =
  /<!--[^]*?-->|<(\/?)([a-z][\w:-]*)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/gi;
const paragraphTag = /^(?:abstract|article|blockquote|br|div|li|p)$/;
const headingTag = /^(?:title|h[1-6])$/;
const encodedTag =
  /&(?:amp;)?lt;\/?(?:jats:[\w-]+|abstract|article|blockquote|br|div|li|p|sec|section|title|h[1-6]|i|em|b|strong|span|sub|sup)\b(?:(?!&(?:amp;)?(?:lt|gt);)[^\n])*?&(?:amp;)?gt;/gi;

export function parseAbstractStructure(raw: string | null | undefined): {
  sections: AbstractSection[];
  cleaned: string;
} {
  if (!raw?.trim()) return { sections: [], cleaned: "" };
  // Recover escaped presentation tags while keeping escaped comparison signs
  // and other literal angle-bracket text for the final entity decoding pass.
  const source = raw.replace(encodedTag, decodeHtmlEntities);
  const sections: AbstractSection[] = [];
  let label: string | undefined;
  let body = "";
  let offset = 0;
  let inHeading = false;
  let hasStructure = false;
  const cleanBody = (text: string) => {
    const cleaned = cleanText(text);
    return sections.length || label
      ? cleaned
      : cleaned
          .replace(abstractPrefix, "")
          .replace(/^ABSTRACT(?=\s+[A-Z])\s+/, "");
  };
  const flush = () => {
    const paragraphs = explicitParagraphs(cleanBody(body));
    if (paragraphs.length) sections.push({ label, paragraphs });
    body = "";
    label = undefined;
  };
  for (const match of source.matchAll(markup)) {
    body += source.slice(offset, match.index);
    offset = match.index + match[0].length;
    const tag = match[2]?.toLowerCase().split(":").at(-1);
    if (!tag) continue;
    if (headingTag.test(tag)) {
      hasStructure = true;
      if (match[1] && inHeading) {
        const title = cleanText(body)
          .replace(/[:：]$/, "")
          .trim();
        label = /^(?:(?:structured\s+)?abstract|summary)$/i.test(title)
          ? undefined
          : normalizeSectionLabel(title) || undefined;
        body = "";
        inHeading = false;
      } else if (!match[1]) {
        flush();
        inHeading = true;
      }
    } else if ((tag === "sec" || tag === "section") && !inHeading) {
      hasStructure = true;
      flush();
    } else if (paragraphTag.test(tag) && !inHeading) {
      body += "\n\n";
    }
  }
  body += source.slice(offset);

  if (hasStructure) {
    flush();
    const cleaned = sections
      .map((section) =>
        [section.label && section.label + ":", ...section.paragraphs]
          .filter(Boolean)
          .join("\n\n"),
      )
      .join("\n\n");
    return { sections, cleaned };
  }
  const cleaned = cleanBody(body);
  if (!cleaned) return { sections: [], cleaned };
  return {
    sections: parseStructuredSections(cleaned) ?? [
      { paragraphs: splitIntoReadableParagraphs(cleaned) },
    ],
    cleaned,
  };
}

export function cleanAcademicAbstract(raw: string): string {
  return parseAbstractStructure(raw).cleaned;
}

const hashOffset = BigInt("0xcbf29ce484222325");
const hashPrime = BigInt("0x100000001b3");

export function abstractTranslationKey(
  paperId: string,
  abstract: string,
): string {
  let hash = hashOffset;
  for (let i = 0; i < abstract.length; i++) {
    hash = BigInt.asUintN(
      64,
      (hash ^ BigInt(abstract.charCodeAt(i))) * hashPrime,
    );
  }
  return paperId + ":" + hash.toString(16).padStart(16, "0");
}
