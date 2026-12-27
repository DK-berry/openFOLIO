import type { Locale } from "@/i18n/core/locale";
import type { AuthorProfile, RadarItem } from "@/shared";
import { isDegenerateRadarCopy } from "@/shared/radar-copy";
import { cleanAcademicAbstract } from "./editorial-abstract";

export type StructuredAuthor = {
  name: string;
  affiliation: string | null;
  openAlexId: string | null;
  role: "first" | "corresponding" | "first_corresponding" | "last" | "coauthor";
};

export type AuthorLayout = {
  featured: StructuredAuthor[];
  coauthors: StructuredAuthor[];
};

export type PaperStory = {
  /** Crisp Chinese hook headline if available; otherwise falls back to item.title */
  headline: string;
  /** True when headline is distinct from item.title */
  hasChineseHeadline: boolean;
  /** Clean 1-sentence Chinese summary for "一句话看懂" (null when not yet AI-enriched) */
  oneLineZh: string | null;
  /** Core method parsed from "做法：..." */
  method: string | null;
  /** Key finding parsed from "发现：..." */
  finding: string | null;
  /** Personalized transfer insight from aiTransferNote */
  transfer: string | null;
  /** Fallback concise takeaway when neither structured method nor finding is present */
  summary: string | null;
  /** Concise author display string (e.g. "Chen Wei 等 5 人") */
  authorsSummary: string;
};

const HEADLINE_PREFIX =
  /^(?:[-•*]\s*)?(?:\d+[.)、]\s*)?(?:标题|钩子|一句话|核心结论|核心贡献|TL;?\s*DR|Headline|Hook|Takeaway|Summary)\s*[：:]\s*/i;
const METHOD_PREFIX =
  /^(?:[-•*]\s*)?(?:\d+[.)、]\s*)?(?:(?:核心)?(?:做法|方法|思路|设计)|Method|Approach|Design)\s*[：:]\s*/i;
const FINDING_PREFIX =
  /^(?:[-•*]\s*)?(?:\d+[.)、]\s*)?(?:(?:关键)?(?:发现|结论|结果|亮点)|Key\s+finding|Finding|Result|Conclusion)\s*[：:]\s*/i;

function cleanLine(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function formatAuthorsSummary(
  authors: string[],
  locale: Locale = "zh-CN",
): string {
  const cleaned = authors.map((a) => a.trim()).filter(Boolean);
  if (cleaned.length === 0) return "";
  if (cleaned.length === 1) return cleaned[0]!;
  if (locale === "en-US") {
    if (cleaned.length === 2) return `${cleaned[0]} & ${cleaned[1]}`;
    return `${cleaned[0]} et al. (${cleaned.length})`;
  }
  if (cleaned.length === 2) return `${cleaned[0]}、${cleaned[1]}`;
  return `${cleaned[0]} 等 ${cleaned.length} 人`;
}

export function formatAuthorRoleLabel(
  role: StructuredAuthor["role"],
  locale: Locale = "zh-CN",
): string {
  if (locale === "en-US") {
    switch (role) {
      case "first":
        return "First";
      case "corresponding":
        return "Corr.";
      case "first_corresponding":
        return "First · Corr.";
      case "last":
        return "Last";
      default:
        return "";
    }
  }
  switch (role) {
    case "first":
      return "一作";
    case "corresponding":
      return "通讯";
    case "first_corresponding":
      return "一作·通讯";
    case "last":
      return "末作";
    default:
      return "";
  }
}

function toStructured(
  profile: AuthorProfile,
  role: StructuredAuthor["role"],
): StructuredAuthor {
  return {
    name: profile.name.trim(),
    affiliation: profile.affiliation?.trim() || null,
    openAlexId: profile.openAlexId?.trim() || null,
    role,
  };
}

export function extractStructuredAuthors(item: RadarItem): AuthorLayout {
  const profiles = (item.authorProfiles ?? []).filter((a) => a.name.trim());
  if (profiles.length > 0) {
    const firstIdx = Math.max(
      0,
      profiles.findIndex((p) => p.position === "first"),
    );
    const correspondingIndices = profiles
      .map((p, i) => (p.isCorresponding ? i : -1))
      .filter((i) => i >= 0);

    const featuredIndices = new Set<number>([firstIdx]);
    const featured: StructuredAuthor[] = [];

    const firstProfile = profiles[firstIdx]!;
    featured.push(
      toStructured(
        firstProfile,
        firstProfile.isCorresponding ? "first_corresponding" : "first",
      ),
    );

    if (correspondingIndices.length > 0) {
      for (const idx of correspondingIndices) {
        if (idx === firstIdx) continue;
        featuredIndices.add(idx);
        featured.push(toStructured(profiles[idx]!, "corresponding"));
      }
    } else if (profiles.length >= 2) {
      const explicitLast = profiles.findIndex(
        (p, i) => i !== firstIdx && p.position === "last",
      );
      const lastIdx = explicitLast >= 0 ? explicitLast : profiles.length - 1;
      if (lastIdx !== firstIdx) {
        featuredIndices.add(lastIdx);
        featured.push(toStructured(profiles[lastIdx]!, "last"));
      }
    }

    const coauthors: StructuredAuthor[] = [];
    for (let i = 0; i < profiles.length; i++) {
      if (!featuredIndices.has(i)) {
        coauthors.push(toStructured(profiles[i]!, "coauthor"));
      }
    }

    return { featured, coauthors };
  }

  // Graceful fallback for legacy items with plain string authors[]
  const names = item.authors.map((a) => a.trim()).filter(Boolean);
  if (names.length === 0) return { featured: [], coauthors: [] };
  if (names.length === 1) {
    return {
      featured: [
        {
          name: names[0]!,
          affiliation: null,
          openAlexId: null,
          role: "first",
        },
      ],
      coauthors: [],
    };
  }
  const featured: StructuredAuthor[] = [
    { name: names[0]!, affiliation: null, openAlexId: null, role: "first" },
    {
      name: names[names.length - 1]!,
      affiliation: null,
      openAlexId: null,
      role: "last",
    },
  ];
  const coauthors: StructuredAuthor[] = names.slice(1, -1).map((name) => ({
    name,
    affiliation: null,
    openAlexId: null,
    role: "coauthor",
  }));
  return { featured, coauthors };
}

function summarizeAbstract(abstract: string | null): string | null {
  const cleaned =
    abstract && cleanAcademicAbstract(abstract).replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  const sentences = cleaned.match(/[^.!?。！？]+[.!?。！？]?/g) ?? [cleaned];
  let result = "";
  for (const sentence of sentences) {
    const part = sentence.trim();
    if (!part) continue;
    if (!result) {
      result = part;
    } else if ((result + " " + part).length <= 210) {
      result += " " + part;
      break;
    } else {
      break;
    }
  }
  if (result.length > 220) {
    return result.slice(0, 217).trimEnd() + "…";
  }
  return result || null;
}

export function parsePaperStory(
  item: RadarItem,
  locale: Locale = "zh-CN",
): PaperStory {
  const rawTldr = item.aiTldr?.trim() ?? "";
  const rawTransfer = item.aiTransferNote?.trim() ?? "";

  let headlineCandidate: string | null = null;
  let method: string | null = null;
  let finding: string | null = null;
  const looseLines: string[] = [];

  if (rawTldr && !isDegenerateRadarCopy(rawTldr)) {
    const lines = rawTldr
      .split(/\r?\n/)
      .map(cleanLine)
      .filter((line) => line.length > 0 && !isDegenerateRadarCopy(line));

    for (const line of lines) {
      if (!method && METHOD_PREFIX.test(line)) {
        const value = line.replace(METHOD_PREFIX, "").trim();
        if (value && !isDegenerateRadarCopy(value)) method = value;
        continue;
      }
      if (!finding && FINDING_PREFIX.test(line)) {
        const value = line.replace(FINDING_PREFIX, "").trim();
        if (value && !isDegenerateRadarCopy(value)) finding = value;
        continue;
      }
      if (!headlineCandidate) {
        const cleaned = line.replace(HEADLINE_PREFIX, "").trim();
        if (cleaned && !isDegenerateRadarCopy(cleaned)) {
          headlineCandidate = cleaned;
          continue;
        }
      }
      looseLines.push(line);
    }

    if (!method && !finding && headlineCandidate) {
      const inlineMatch = headlineCandidate.match(
        /^(.*?)(?:\s*[；;。]?\s*)(?:核心)?(?:做法|方法)\s*[：:]\s*(.+?)(?:\s*[；;。]?\s*)(?:关键)?(?:发现|结论|结果)\s*[：:]\s*(.+)$/,
      );
      if (inlineMatch) {
        const [, maybeHead, maybeMethod, maybeFinding] = inlineMatch;
        headlineCandidate = maybeHead?.trim() || null;
        method = maybeMethod?.trim() || null;
        finding = maybeFinding?.trim() || null;
      }
    }

    if (looseLines.length > 0) {
      if (!method) {
        method = looseLines.shift() ?? null;
      }
      if (!finding && looseLines.length > 0) {
        finding = looseLines.join(" ");
      }
    }
  }

  const transfer =
    rawTransfer && !isDegenerateRadarCopy(rawTransfer) ? rawTransfer : null;

  const hasChineseHeadline = Boolean(
    headlineCandidate &&
    headlineCandidate.toLowerCase() !== item.title.trim().toLowerCase(),
  );
  const headline = hasChineseHeadline ? headlineCandidate! : item.title;

  const oneLineZh = hasChineseHeadline
    ? headlineCandidate!
    : method && finding
      ? `${method} ${finding}`
      : method || finding || null;

  const summary =
    !method && !finding && !transfer ? summarizeAbstract(item.abstract) : null;

  return {
    headline,
    hasChineseHeadline,
    oneLineZh,
    method,
    finding,
    transfer,
    summary,
    authorsSummary: formatAuthorsSummary(item.authors, locale),
  };
}
