import type { OutputContext } from "@/i18n/core/locale";
import type { Paper } from "@/shared";
import { currentSource } from "@/shared/reader-source";
import { briefProjection, readPaperBrief } from "@/server/ai/paper-brief";
import { readerPages } from "@/server/ai/reader";
import type { Repository } from "@/server/db";
import { sourceIdentity } from "@/server/db/reading-source";
import { readParsedDocument } from "@/server/pipeline/pdf";

export function parsedPages(paper: Paper) {
  return readerPages(paper, readParsedDocument(paper, 8 * 1024 * 1024));
}

export function paperDetails(repo: Repository, paper: Paper) {
  const { venueAbbr, venue, venueId } = paper.metadata;
  const year = Number(paper.publishedAt?.slice(0, 4) ?? paper.metadata.year);
  return {
    venue: [venueAbbr, venue].find((s): s is string => typeof s === "string" && !!s.trim())
      ?? (typeof venueId === "string" ? repo.getVenue(venueId)?.abbr : undefined),
    year: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : undefined,
    hasLocalPdf: paper.pdfStatus === "ready" && !!sourceIdentity(paper.pdfPath),
  };
}

// A replacement attachment invalidates a generated brief's evidence.
export function usableBrief(paper: Paper, output?: OutputContext) {
  const brief = output ? briefProjection(paper, output) : readPaperBrief(paper, null);
  if (!brief?.briefMd) return "";
  const { source } = brief;
  if (source && !currentSource(paper, source)) return "";
  return brief.briefMd;
}

export function firstSentence(text?: string | null, limit = 180) {
  return text?.trim().split(/(?<=[。！？])|(?<=[.!?])\s+|\n/, 1)[0]?.slice(0, limit) || undefined;
}

export function section(brief: string, heading: RegExp) {
  const lines = brief.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const start = lines.findIndex((line) => heading.test(line.replace(/^#+\s*/, "")));
  const line = start >= 0 ? lines[start + 1] : undefined;
  return line && !line.startsWith("#") ? line.replace(/^[-*]\s+/, "") : undefined;
}

export function savedOneLiner(paper: Paper) {
  const { aiTldr, tldrZh } = paper.metadata;
  return [aiTldr, tldrZh].find((s): s is string => typeof s === "string" && !!s.trim());
}

export function shortRead(paper: Paper, output?: OutputContext) {
  const brief = usableBrief(paper, output);
  const tldr = section(brief, /^(?:Key takeaway|One-line conclusion|一句话结论|关键结论|主要发现|结论|速读)$/)
    ?? (!/^(?:#|>)/.test(brief.trim()) ? brief.trim() : "");
  return firstSentence(tldr) ?? (output?.locale === "en-US" ? undefined : firstSentence(savedOneLiner(paper)));
}
