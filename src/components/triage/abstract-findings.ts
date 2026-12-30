import {
  parseAbstractStructure,
  type AbstractSection,
} from "@/shared/abstract-structure";

export type AbstractSectionRole =
  | "result"
  | "conclusion"
  | "objective"
  | "method"
  | "background"
  | "other";

export type ClassifiedAbstractSection = {
  label?: string;
  role: AbstractSectionRole;
  paragraphs: string[];
};

export type OverviewAbstractPlan = {
  kind: "structured" | "prose";
  cleaned: string;
  /** All structured sections in verbatim original author order. */
  orderedSections: ClassifiedAbstractSection[];
  /** Verbatim structured result/conclusion sections (never fabricated). */
  findingSections: ClassifiedAbstractSection[];
  /** Remaining structured sections in natural reading order (never duplicated). */
  contextSections: ClassifiedAbstractSection[];
  /** Verbatim finding/conclusion sentences extracted from unstructured prose. */
  proseFindingSentences: string[];
  /** Remaining prose paragraphs excluding already-surfaced verbatim finding sentences. */
  proseContextParagraphs: string[];
  /** All prose paragraphs (verbatim). */
  paragraphs: string[];
  /** True when the abstract is short enough to stay naturally compact. */
  isShort: boolean;
};

const JATS_SUB_MAP: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
  "+": "₊",
  "-": "₋",
};

const JATS_SUP_MAP: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
};

/**
 * Normalizes pretty-printed JATS inline subscript/superscript tags (e.g.
 * `RMSEA\n <jats:sub>2</jats:sub>` -> `RMSEA₂`, `R<jats:sup>2</jats:sup>` -> `R²`)
 * before generic HTML/XML stripping so subscripts do not split across lines.
 */
export function normalizeJatsInlineMarkup(raw: string): string {
  return raw
    .replace(
      /[ \t]*\n[ \t]*(?=<\/?(?:jats:)?(?:sub|sup)\b)/gi,
      "",
    )
    .replace(
      /(?<=<\/(?:jats:)?(?:sub|sup)>)[ \t]*\n[ \t]*(?=[=\u2009\u00a0,.;:)\]])/gi,
      "",
    )
    .replace(
      /<(?:jats:)?sub\b[^>]*>\s*([0-9+-]+)\s*<\/(?:jats:)?sub>/gi,
      (_, digits: string) =>
        Array.from(digits, (c) => JATS_SUB_MAP[c] ?? c).join(""),
    )
    .replace(
      /<(?:jats:)?sup\b[^>]*>\s*([0-9+-]+)\s*<\/(?:jats:)?sup>/gi,
      (_, digits: string) =>
        Array.from(digits, (c) => JATS_SUP_MAP[c] ?? c).join(""),
    );
}

/**
 * General longest-first structured abstract headings across academic publishers
 * (JAMA/NEJM/Lancet/BMJ/CONSORT/PLOS/Wiley/Elsevier/Emerald/APA/IEEE/ACM).
 * Compound multi-word headings MUST precede their single-word prefixes so
 * headings like "Conclusions and Relevance" or "Design, Setting, and Participants"
 * are never split mid-title.
 */
const RICH_EN_HEADER_PATTERNS: string[] = [
  "Design,\\s*Setting,?\\s*(?:&|and)\\s*Participants?",
  "Design,?\\s*Setting,?\\s*(?:&|and)\\s*Patients?",
  "Setting\\s*(?:&|and)\\s*Participants?",
  "Design\\s*\\/\\s*methodology\\s*\\/\\s*approach",
  "Main\\s+Outcomes?\\s*(?:&|and)\\s*Measures?",
  "Primary\\s+Outcomes?\\s*(?:&|and)\\s*Measures?",
  "Outcomes?\\s*(?:&|and)\\s*Measures?",
  "Main\\s+Outcome\\s+Measures?",
  "Data\\s+Extraction\\s*(?:&|and)\\s*Synthesis",
  "Study\\s+Design\\s*(?:&|and)\\s*Methods?",
  "Design\\s*(?:&|and)\\s*Methods?",
  "Materials?\\s*(?:&|and)\\s*Methods?",
  "Methods?\\s*(?:&|and)\\s*Materials?",
  "Patients?\\s*(?:&|and)\\s*Methods?",
  "Methods?\\s*(?:&|and)\\s*Findings?",
  "Conclusions?\\s*(?:&|and|\\/)\\s*Clinical\\s+Relevance",
  "Conclusions?\\s*(?:&|and|\\/)\\s*Relevance",
  "Conclusions?\\s*(?:&|and|\\/)\\s*Implications?",
  "Conclusions?\\s*(?:&|and|\\/)\\s*Interpretation",
  "Conclusions?\\s*(?:&|and|\\/)\\s*Future\\s+Work",
  "Results?\\s*(?:&|and|\\/)\\s*Findings?",
  "Results?\\s*(?:&|and|\\/)\\s*Discussion",
  "Results?\\s*(?:&|and|\\/)\\s*Conclusions?",
  "Background\\s*(?:&|and|\\/)\\s*(?:Context|Objectives?|Aims?|Purpose)",
  "Context\\s*(?:&|and|\\/)\\s*(?:Purpose|Objectives?)",
  "Purpose\\s*(?:&|and|\\/)\\s*(?:Aims?|Objectives?)",
  "Clinical\\s+Trial\\s+Registration",
  "Trial\\s+Registration",
  "Protocol\\s+Registration",
  "Availability\\s*(?:&|and)\\s*Implementation",
  "Data\\s+Availability",
  "Code\\s+Availability",
  "Conflicts?\\s+of\\s+Interest",
  "Competing\\s+Interests?",
  "Funding\\s+Sources?",
  "Financial\\s+Support",
  "Originality\\s*\\/\\s*value",
  "Practical\\s+implications?",
  "Theoretical\\s+implications?",
  "Clinical\\s+implications?",
  "Research\\s+Questions?",
  "Study\\s+Limitations?",
  "Study\\s+Selection",
  "Study\\s+Design",
  "Data\\s+Sources?",
  "Data\\s+Collection",
  "Statistical\\s+Analysis",
  "Outcome\\s+Measures?",
  "Main\\s+Results?",
  "Key\\s+Findings?",
  "Principal\\s+Findings?",
  "Future\\s+Work",
  "Key\\s+Words?",
  "Importance",
  "Rationale",
  "Background",
  "Context",
  "Introduction",
  "Objectives?",
  "Purpose",
  "Aims?",
  "Interventions?",
  "Exposures?",
  "Participants?",
  "Patients?",
  "Setting",
  "Methodology",
  "Methods?",
  "Design",
  "Approach",
  "Results?",
  "Findings?",
  "Conclusions?",
  "Interpretation",
  "Meaning",
  "Discussion",
  "Implications?",
  "Originality",
  "Contributions?",
  "Significance",
  "Limitations?",
  "Registration",
  "Funding",
  "Disclosures?",
  "Keywords?",
];

const RICH_EN_HEADER_SOURCE = RICH_EN_HEADER_PATTERNS.join("|");

const ADMIN_TAIL_HEADER_RE =
  /(?:^|\n|(?<=[.!?])\s+)(Clinical\s+Trial\s+Registration|Trial\s+Registration|Protocol\s+Registration|Funding\s+Sources?|Funding|Financial\s+Support|Data\s+Availability|Code\s+Availability|Availability\s+(?:&|and)\s+Implementation|Conflicts?\s+of\s+Interest|Competing\s+Interests?|Disclosures?|Keywords?|Key\s+Words?)\s*[:：—–-]\s*(?=\S)/gi;

const ORPHANED_COMPOUND_LEAD_RE = /^(?:(?:and|or|&|\/)\s+[A-Z]|,\s*[A-Z])/;

const ZH_HEADER_RE =
  /^(研究背景|背景与意义|背景|研究目的|目的与目标|目的|目标|研究方法|设计\/方法|方法|研究对象|研究结果|结果与发现|主要发现|结果|发现|研究结论|结论与启示|结论|讨论|启示|实践意义|理论意义|局限性|展望|不足|创新点|贡献|基金项目|资助信息|试验注册|临床试验注册|关键词)\s*[:：]\s*(.+)$/;

function normalizeRichLabel(rawLabel: string): string {
  return rawLabel
    .trim()
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(/\s+/g, " ")
    .toUpperCase();
}

function classifySectionRole(label?: string): AbstractSectionRole {
  if (!label) return "other";
  const norm = label.trim();
  // Administrative metadata, limitations, discussion, and mixed method+finding
  // headings MUST stay out of the findings spotlight.
  if (
    /^(?:LIMITATIONS?|STUDY\s+LIMITATIONS?|FUTURE\s+WORK|DISCUSSION|TRIAL\s+REGISTRATION|CLINICAL\s+TRIAL\s+REGISTRATION|PROTOCOL\s+REGISTRATION|REGISTRATION|FUNDING(?:\s+SOURCES?)?|FINANCIAL\s+SUPPORT|DATA\s+AVAILABILITY|CODE\s+AVAILABILITY|AVAILABILITY(?:\s+(?:&|AND)\s+IMPLEMENTATION)?|CONFLICTS?\s+OF\s+INTEREST|COMPETING\s+INTERESTS?|DISCLOSURES?|KEYWORDS?|KEY\s+WORDS?|METHODS?\s*(?:&|AND)\s*FINDINGS?)\b|^(?:局限性|展望|不足|讨论|基金项目|资助信息|试验注册|临床试验注册|关键词)/i.test(
      norm,
    )
  ) {
    return "other";
  }
  if (
    /^(?:MAIN\s+RESULTS?|RESULTS?|KEY\s+FINDINGS?|PRINCIPAL\s+FINDINGS?|FINDINGS?)\b|^(?:研究结果|结果与发现|主要发现|结果|发现)/i.test(
      norm,
    )
  ) {
    return "result";
  }
  if (
    /^(?:CONCLUSIONS?|INTERPRETATION|MEANING|(?:PRACTICAL|THEORETICAL|CLINICAL)\s+IMPLICATIONS?|IMPLICATIONS?|ORIGINALITY|CONTRIBUTION|SIGNIFICANCE|TAKEAWAYS?)\b|^(?:研究结论|结论与启示|结论|启示|实践意义|理论意义|创新点|贡献)/i.test(
      norm,
    )
  ) {
    return "conclusion";
  }
  if (
    /^(?:OBJECTIVES?|PURPOSE|AIMS?|RESEARCH\s+QUESTIONS?)\b|^(?:研究目的|目的与目标|目的|目标)/i.test(
      norm,
    )
  ) {
    return "objective";
  }
  if (
    /^(?:DESIGN|STUDY\s+DESIGN|SETTING|PARTICIPANTS?|PATIENTS?|INTERVENTIONS?|EXPOSURES?|(?:MAIN|PRIMARY)?\s*OUTCOMES?\s*(?:(?:&|AND)\s*)?MEASURES?|DATA\s+(?:SOURCES?|COLLECTION|EXTRACTION)|STUDY\s+SELECTION|STATISTICAL\s+ANALYSIS|MATERIALS?\s*(?:&|AND)\s*METHODS?|METHODS?|METHODOLOGY|APPROACH)\b|^(?:研究方法|设计\/方法|方法|研究对象)/i.test(
      norm,
    )
  ) {
    return "method";
  }
  if (
    /^(?:IMPORTANCE|RATIONALE|BACKGROUND|CONTEXT|INTRODUCTION)\b|^(?:研究背景|背景与意义|背景)/i.test(
      norm,
    )
  ) {
    return "background";
  }
  return "other";
}

function splitSectionBodyParagraphs(body: string): string[] {
  const explicit = body
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
  return explicit.length > 0 ? explicit : [body.replace(/\s+/g, " ").trim()].filter(Boolean);
}

function buildMatchedSections(
  cleaned: string,
  matches: Array<{ label: string; matchStart: number; contentStart: number }>,
): AbstractSection[] | null {
  if (matches.length < 2) return null;
  const sections: AbstractSection[] = [];
  const lead = cleaned.slice(0, matches[0]!.matchStart).trim();
  if (lead) {
    sections.push({ paragraphs: splitSectionBodyParagraphs(lead) });
  }
  for (let i = 0; i < matches.length; i += 1) {
    const curr = matches[i]!;
    const next = matches[i + 1];
    const body = cleaned.slice(curr.contentStart, next ? next.matchStart : cleaned.length).trim();
    if (!body) continue;
    sections.push({
      label: curr.label,
      paragraphs: splitSectionBodyParagraphs(body),
    });
  }
  const labeledCount = sections.filter((s) => Boolean(s.label)).length;
  return labeledCount >= 2 ? sections : null;
}

function hasBrokenCompoundArtifact(sections: readonly AbstractSection[]): boolean {
  return sections.some((sec) => {
    const first = sec.paragraphs[0]?.trim() ?? "";
    return Boolean(sec.label && first && ORPHANED_COMPOUND_LEAD_RE.test(first));
  });
}

/**
 * Splits standalone trailing administrative blocks (e.g. `Trial Registration: ...`,
 * `Funding: ...`, `Keywords: ...`) out of a section body so registration IDs and
 * sponsor notes are never mixed inside Conclusions or Results.
 */
function splitTrailingAdminBlocks(sections: AbstractSection[]): AbstractSection[] {
  const out: AbstractSection[] = [];
  for (const sec of sections) {
    const joined = sec.paragraphs.join("\n\n");
    const adminMatches: Array<{ label: string; matchStart: number; contentStart: number }> = [];
    for (const m of joined.matchAll(ADMIN_TAIL_HEADER_RE)) {
      if (m.index === undefined || !m[1]) continue;
      adminMatches.push({
        label: normalizeRichLabel(m[1]),
        matchStart: m.index,
        contentStart: m.index + m[0].length,
      });
    }
    if (adminMatches.length === 0) {
      out.push(sec);
      continue;
    }
    const mainBody = joined.slice(0, adminMatches[0]!.matchStart).trim();
    if (mainBody) {
      out.push({ label: sec.label, paragraphs: splitSectionBodyParagraphs(mainBody) });
    }
    for (let i = 0; i < adminMatches.length; i += 1) {
      const curr = adminMatches[i]!;
      const next = adminMatches[i + 1];
      const body = joined.slice(curr.contentStart, next ? next.matchStart : joined.length).trim();
      if (body) {
        out.push({ label: curr.label, paragraphs: splitSectionBodyParagraphs(body) });
      }
    }
  }
  return out;
}

function parseRichEnglishStructured(cleaned: string): AbstractSection[] | null {
  // Pass A: Standalone full-line headings (e.g. PubMed / JAMA copy-paste where
  // each heading occupies its own line, with or without trailing colon).
  const rawLines = cleaned.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (rawLines.length >= 4) {
    const lineHeaderRe = new RegExp(`^(${RICH_EN_HEADER_SOURCE})\\s*[:：—–-]?$`, "i");
    const lineSections: AbstractSection[] = [];
    let matchedLines = 0;
    let pendingLabel: string | undefined;
    let pendingParas: string[] = [];

    const flushLineSection = () => {
      if (pendingParas.length > 0) {
        lineSections.push({ label: pendingLabel, paragraphs: pendingParas });
      }
      pendingLabel = undefined;
      pendingParas = [];
    };

    for (const line of rawLines) {
      const m = lineHeaderRe.exec(line);
      if (m?.[1] && /^[A-Z]/.test(m[1])) {
        flushLineSection();
        matchedLines += 1;
        pendingLabel = normalizeRichLabel(m[1]);
      } else {
        pendingParas.push(line);
      }
    }
    flushLineSection();

    if (
      matchedLines >= 2 &&
      lineSections.filter((s) => Boolean(s.label)).length >= 2 &&
      !hasBrokenCompoundArtifact(lineSections)
    ) {
      return splitTrailingAdminBlocks(lineSections);
    }
  }

  // Pass B: Explicit delimited inline headings (`Heading: Body...`, longest-first
  // compound headings so `Design, Setting, and Participants:` and
  // `Conclusions and Relevance:` match intact).
  const inlineDelimitedRe = new RegExp(
    `(?:^|\\n|(?<=[.!?])\\s+)(${RICH_EN_HEADER_SOURCE})\\s*[:：—–-]\\s+(?=\\S)`,
    "gi",
  );
  const inlineMatches: Array<{ label: string; matchStart: number; contentStart: number }> = [];
  for (const m of cleaned.matchAll(inlineDelimitedRe)) {
    if (m.index === undefined || !m[1]) continue;
    if (!/^[A-Z]/.test(m[1])) continue;
    inlineMatches.push({
      label: normalizeRichLabel(m[1]),
      matchStart: m.index,
      contentStart: m.index + m[0].length,
    });
  }
  const inlineSections = buildMatchedSections(cleaned, inlineMatches);
  if (inlineSections && !hasBrokenCompoundArtifact(inlineSections)) {
    return splitTrailingAdminBlocks(inlineSections);
  }

  // Pass C: Colon-less TitleCase/ALL-CAPS headings (e.g. Wiley/Elsevier plain text),
  // strictly guarded against broken compound-heading leftovers.
  const colonlessRe = new RegExp(
    `(?:^|\\n|(?<=[.!?])\\s+)(${RICH_EN_HEADER_SOURCE})[ \\t]+(?=[A-Z0-9"“'(])`,
    "g",
  );
  const colonlessMatches: Array<{ label: string; matchStart: number; contentStart: number }> = [];
  for (const m of cleaned.matchAll(colonlessRe)) {
    if (m.index === undefined || !m[1]) continue;
    if (!/^[A-Z]/.test(m[1])) continue;
    const afterStart = m.index + m[0].length;
    if (ORPHANED_COMPOUND_LEAD_RE.test(cleaned.slice(afterStart, afterStart + 32))) {
      continue;
    }
    colonlessMatches.push({
      label: normalizeRichLabel(m[1]),
      matchStart: m.index,
      contentStart: afterStart,
    });
  }
  const colonlessSections = buildMatchedSections(cleaned, colonlessMatches);
  if (colonlessSections && !hasBrokenCompoundArtifact(colonlessSections)) {
    return splitTrailingAdminBlocks(colonlessSections);
  }

  return null;
}

function tryParseChineseStructured(
  cleaned: string,
): AbstractSection[] | null {
  const lines = cleaned
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;

  const sections: AbstractSection[] = [];
  let matchedCount = 0;
  for (const line of lines) {
    const m = ZH_HEADER_RE.exec(line);
    if (m?.[1] && m[2]) {
      matchedCount += 1;
      sections.push({ label: m[1], paragraphs: [m[2].trim()] });
    } else if (sections.length > 0) {
      sections[sections.length - 1]!.paragraphs.push(line);
    } else {
      sections.push({ paragraphs: [line] });
    }
  }
  return matchedCount >= 2 ? sections : null;
}

/**
 * Positive anchor for explicit, completed empirical findings or conclusions of
 * THIS study in unstructured prose. Intentionally conservative: omits loose
 * third-person verbs and anaphoric openers ("These findings...") unless
 * anchored explicitly to a self-contained finding statement.
 */
const VERBATIM_FINDING_RE =
  /(?:\b(?:(?:our\s+)?results?\s+(?:show|indicate|demonstrate|reveal|confirm|highlight|prove)\b|our\s+(?:[\w-]+\s+){0,2}(?:findings?|results?|experiments?|evaluation|model|method|approach|system|framework|architecture)\s+(?:shows?|demonstrates?|achieves?|reduces?|improves?|outperforms?|matches?|confirms?|reaches?)\b|we\s+(?:find|found|demonstrate|show\s+that|observe\s+that|conclude\s+that|achieve)\b|in\s+conclusion\b|ablation\s+(?:analyses?|studies?|results?)\s+(?:further\s+)?(?:demonstrate|show|reveal)\b))|(?:(?:研究|实验)?结果(?:表明|显示|证明)|本研究发现|实验(?:表明|证实)|结论(?:表明|显示)|较基线(?:模型)?(?:提升|降低|改善))/i;

/**
 * Disqualifies sentences describing prior work/citations, hypotheses, planned
 * or future studies, negations/null results, limitations, or speculative hedges
 * so background/proposals/caveats are never mislabeled as findings of this study.
 */
const PROSE_DISQUALIFY_RE =
  /(?:\b(?:previous|prior|earlier|existing|traditional|conventional|recent|past)\s+(?:studies?|research|work|methods?|models?|approaches?|literature|findings?|results?|efforts?)\b|\bliterature\s+(?:shows?|suggests?|indicates?|reports?|has)\b|\bet\s+al\.?\b|\[\s*\d+(?:\s*[-,]\s*\d+)*\s*\]|\(\s*(?:19|20)\d{2}[a-z]?\s*\)|\b(?:hypothesi[sz](?:e[ds]?|ing)|hypothesis|hypotheses|we\s+expect|expected\s+to|will\s+(?:examine|investigate|evaluate|test|assess|explore|show|demonstrate|outperform|achieve|improve|reduce|be\s+(?:tested|evaluated|conducted))|aims?\s+to|seeks?\s+to|proposes?\s+to|intended\s+to|planned\s+(?:study|trial|evaluation|experiments?)|protocol\s+(?:for|to|outlines?)|future\s+(?:work|research|studies?)\s+(?:should|will|could|may|might|needs?)|is\s+designed\s+to|remains?\s+to\s+be)\b|\b(?:did\s+not|do\s+not|does\s+not|failed?\s+to|unable\s+to|cannot|could\s+not|no\s+(?:significant\s+)?(?:evidence|difference|improvement|effect|gain)|not\s+(?:significantly\s+)?(?:outperform|improve|reduce|achieve|show|find)|little\s+is\s+known|unclear\s+whether|whether\s+[\w\s-]{1,32}\s+(?:improves?|outperforms?|reduces?|achieves?))\b|\b(?:limitations?|limited\s+by|restricted\s+to|caution\s+is\s+warranted|cannot\s+be\s+generalized|shortcomings?|drawbacks?|caveats?)\b|\b(?:may|might|could|would|should)\s+(?:outperform|improve|reduce|achieve|show|indicate|enable|offer)\b|^(?:although|though|while|whereas|despite|even\s+though|if)\b)|(?:前人|已有研究|既往研究|文献(?:表明|显示)|传统方法|假设|预期|拟(?:开展|探讨|研究|验证|评估)|旨在|计划(?:开展|评估)|未来研究|有待进一步|未(?:发现|能|见|显著)|没有(?:发现|显著)|尚不清楚|局限性|受限于|不足之处|尚存不足|谨慎解读|^(?:尽管|虽然|如果))/i;

/**
 * Sentences starting with contrastive or qualifying caveats. If such a sentence
 * immediately follows a candidate finding, we fall back to original order
 * instead of plucking the finding away from its caveat.
 */
const TRAILING_CAVEAT_RE =
  /^(?:however|yet|nevertheless|nonetheless|although|though|conversely|by\s+contrast|in\s+contrast|limitations?|note\s+that|caution)\b|^(?:但是?|然而|不过|局限|需要指出|需要注意)/i;

/**
 * Rejects promoting a leading sentence whose subject or discourse transition
 * relies on earlier context (e.g. "This result...", "These residual nets...",
 * "It achieves...", "Furthermore...", "该模型...", "这一结果..."), preventing
 * orphaned pronouns when hoisted above the body.
 */
const LEADING_ANAPHORA_RE =
  /^(?:this|these|that|those|it|its|they|their|such|here|there|thus|therefore|hence|consequently|accordingly|furthermore|moreover|additionally|also|besides|likewise|similarly|specifically|in\s+particular|in\s+addition|as\s+a\s+result|together|collectively|overall|in\s+turn|by\s+doing\s+so|in\s+doing\s+so|the\s+(?:former|latter|above|aforementioned))\b|^(?:这[一此些个项种套组类]|该|其|此[次类项种外]|上述|前述|前者|后者|此外|同时|另外|进一步|因此|由此|因而|从而|综上|并且|而且|进而|可见)/i;

const INTERNAL_DANGLING_ANAPHORA_RE =
  /\b(?:these|those|such)\s+(?:[a-z0-9-]+\s+){0,2}(?:nets?|networks?|models?|methods?|approaches?|frameworks?|systems?|architectures?|representations?|features?|results?|findings?|experiments?|datasets?|benchmarks?|tasks?|layers?|mechanisms?|strategies|algorithms?)\b|\bthis\s+(?:result|finding|method|approach|framework|model|system|architecture|representation|work|paper|study|analysis|technique|mechanism|design|pipeline|strategy)\b|\bthe\s+(?:former|latter|above|aforementioned)\b|(?:这些|该|这一|此|上述)(?:模型|方法|框架|系统|网络|架构|表征|特征|结果|发现|实验|策略|机制|算法|指标)/i;

/**
 * Detects numbered or ordered list enumerations (e.g. `① ... ② ...`, `(1) ... (2) ...`,
 * `1) ... 2) ...`, `First, ... Second, ...`, `首先... 其次...`) so an enumerated
 * result list is never severed by hoisting a single item out of order.
 */
const ENUMERATION_MARKER_RE =
  /[①-⑳⑴-⒇]|(?:^|[:：;；,，.\s])(?:\(\s*[1-9]\s*\)|（\s*[1-9一二三四五六七八九十]\s*）|[1-9]\s*[)）]|[1-9]\s*、)|(?:^|[\s:：;；])(?:First(?:ly)?|Second(?:ly)?|Third(?:ly)?|Fourth(?:ly)?|Finally|Lastly)\s*[,:]|(?:^|[，。；：\s])(?:首先|其次|再次|最后|其一|其二|其三|第一|第二|第三)[，,：:]/i;

function isMixedBilingualProse(text: string): boolean {
  const hanCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latinWords = (text.match(/\b[A-Za-z]{3,}\b/g) ?? []).length;
  return hanCount >= 60 && latinWords >= 20;
}

function hasDanglingContextReference(sentence: string): boolean {
  return (
    LEADING_ANAPHORA_RE.test(sentence) ||
    INTERNAL_DANGLING_ANAPHORA_RE.test(sentence)
  );
}

function splitAbstractSentences(text: string): string[] {
  return text
    .replace(/\s*\n+\s*/g, " ")
    .split(/(?<=[.!?。！？])\s+(?=[A-Z\u4e00-\u9fff0-9"“'(①-⑳])|(?<=[。！？])(?=\S)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 24);
}

/**
 * Extracts up to 2 trailing contiguous verbatim finding sentences from a long
 * unstructured abstract. If any ambiguity, disqualification, dangling pronoun,
 * enumeration list, bilingual mixing, or trailing caveat exists, returns [] so
 * the card falls back cleanly to original reading order.
 */
function extractSafeTrailingProseFindings(
  cleaned: string,
  sentences: string[],
): string[] {
  if (cleaned.length <= 480 || sentences.length < 4) return [];
  if (isMixedBilingualProse(cleaned)) return [];

  // Only consider a contiguous block of 1–2 verified finding sentences at the
  // very end of the abstract (latter half, index >= 2) so mid-paragraph prose
  // is never split apart and trailing caveats are never severed from results.
  const minIndex = Math.max(2, Math.floor(sentences.length / 2));
  const lastIdx = sentences.length - 1;
  const last = sentences[lastIdx]!;

  // If the abstract ends with a caveat/limitation/disqualified sentence, do not
  // promote an earlier sentence out of context.
  if (TRAILING_CAVEAT_RE.test(last) || PROSE_DISQUALIFY_RE.test(last)) {
    return [];
  }
  if (!VERBATIM_FINDING_RE.test(last)) {
    return [];
  }

  const picked = [last];
  const prevIdx = lastIdx - 1;
  if (prevIdx >= minIndex) {
    const prev = sentences[prevIdx]!;
    if (
      !PROSE_DISQUALIFY_RE.test(prev) &&
      !TRAILING_CAVEAT_RE.test(prev) &&
      VERBATIM_FINDING_RE.test(prev)
    ) {
      picked.unshift(prev);
    }
  }

  // Enumeration guard: if any promoted sentence OR any sentence in the latter
  // half of the abstract participates in a numbered/ordered list (e.g. ① ② ③ ④
  // or (1) (2) (3)), never hoist part of the list out of order.
  const checkStart = Math.max(0, lastIdx - picked.length - 1);
  for (let i = checkStart; i <= lastIdx; i += 1) {
    if (ENUMERATION_MARKER_RE.test(sentences[i]!)) {
      return [];
    }
  }

  // Anaphora / referent integrity guard: the first hoisted sentence must be
  // self-contained without unresolved backward pronouns or discourse connectors.
  if (hasDanglingContextReference(picked[0]!)) {
    return [];
  }

  return picked;
}

/**
 * Builds a verbatim, zero-fabrication presentation plan for an overview card.
 * - Promotes author-labeled structured RESULTS / CONCLUSIONS sections when present
 *   (keeping LIMITATIONS / TRIAL REGISTRATION / FUNDING / BACKGROUND / METHODS in context).
 * - Preserves compound structured headings intact (e.g. "Design, Setting, and Participants",
 *   "Main Outcomes and Measures", "Conclusions and Relevance").
 * - For long unstructured prose, promotes at most 1–2 trailing contiguous
 *   empirical finding sentences ONLY after strict guards (prior work, citations,
 *   hypotheses, proposals, negations, limitations, caveats, enumerations,
 *   mixed bilingual prose, and dangling pronoun/referent checks).
 * - Whenever ambiguous, falls back cleanly to verbatim original reading order.
 */
export function buildOverviewAbstractPlan(
  raw: string | null | undefined,
): OverviewAbstractPlan | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;

  const normalizedRaw = normalizeJatsInlineMarkup(trimmed);
  const parsed = parseAbstractStructure(normalizedRaw);
  if (!parsed.cleaned) return null;

  const hasExplicitMarkupHeadings =
    /<(?:jats:)?(?:title|h[1-6])\b/i.test(normalizedRaw) ||
    /&(?:amp;)?lt;(?:jats:)?(?:title|h[1-6])\b/i.test(normalizedRaw);

  let structuredSections: AbstractSection[] | null = null;
  if (hasExplicitMarkupHeadings && parsed.sections.some((s) => Boolean(s.label))) {
    const split = splitTrailingAdminBlocks(parsed.sections);
    structuredSections = hasBrokenCompoundArtifact(split) ? null : split;
  } else {
    const richEnglish = parseRichEnglishStructured(parsed.cleaned);
    if (richEnglish) {
      structuredSections = richEnglish;
    } else if (
      parsed.sections.some((s) => Boolean(s.label)) &&
      !hasBrokenCompoundArtifact(parsed.sections)
    ) {
      structuredSections = splitTrailingAdminBlocks(parsed.sections);
    } else {
      structuredSections = tryParseChineseStructured(parsed.cleaned);
    }
  }

  const isShort =
    parsed.cleaned.length < 360 &&
    (!structuredSections || structuredSections.length <= 2);

  if (structuredSections) {
    const classified: ClassifiedAbstractSection[] = structuredSections.map(
      (sec) => ({
        label: sec.label,
        role: classifySectionRole(sec.label),
        paragraphs: sec.paragraphs,
      }),
    );

    const findingSections = classified.filter(
      (s) => s.role === "result" || s.role === "conclusion",
    );
    const contextSections = classified.filter(
      (s) => s.role !== "result" && s.role !== "conclusion",
    );

    return {
      kind: "structured",
      cleaned: parsed.cleaned,
      orderedSections: classified,
      findingSections,
      contextSections,
      proseFindingSentences: [],
      proseContextParagraphs: [],
      paragraphs: structuredSections.flatMap((s) => s.paragraphs),
      isShort,
    };
  }

  const paragraphs = parsed.sections.flatMap((s) => s.paragraphs);
  const sentences = splitAbstractSentences(parsed.cleaned);
  const proseFindingSentences = extractSafeTrailingProseFindings(
    parsed.cleaned,
    sentences,
  );

  // Deduplicate already-promoted trailing finding sentences from remaining prose.
  // If any promoted sentence cannot be removed cleanly verbatim, fall back to
  // original reading order so zero characters or sentences are lost/corrupted.
  let proseContextParagraphs = paragraphs;
  if (proseFindingSentences.length > 0) {
    let removedCount = 0;
    const nextParas = paragraphs
      .map((para) => {
        let trimmedPara = para;
        for (const s of proseFindingSentences) {
          if (trimmedPara.includes(s)) {
            trimmedPara = trimmedPara.replace(s, "");
            removedCount += 1;
          }
        }
        return trimmedPara.replace(/\s{2,}/g, " ").trim();
      })
      .filter((p) => p.length >= 20);

    if (removedCount === proseFindingSentences.length) {
      proseContextParagraphs = nextParas;
    } else {
      return {
        kind: "prose",
        cleaned: parsed.cleaned,
        orderedSections: [],
        findingSections: [],
        contextSections: [],
        proseFindingSentences: [],
        proseContextParagraphs: paragraphs,
        paragraphs,
        isShort,
      };
    }
  }

  return {
    kind: "prose",
    cleaned: parsed.cleaned,
    orderedSections: [],
    findingSections: [],
    contextSections: [],
    proseFindingSentences,
    proseContextParagraphs,
    paragraphs,
    isShort,
  };
}
