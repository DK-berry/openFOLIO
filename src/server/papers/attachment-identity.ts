import { extractArxivId, matchesWork, normalizeDoi, type WorkIdentity } from "@/shared/identifiers";
import { deriveOaPdfUrl } from "@/shared/pdf-access";
import type { Paper, RadarItem } from "@/shared";
import { normalizeTitle } from "../connectors/dedupe";
type Source = WorkIdentity & { oaPdfUrl?: string | null };

// Check all fields, including links hidden by a higher priority identifier.
// An article DOI and a single arXiv ID can coexist. Revisions share an ID.
export function attachmentIds(...records: Source[]) {
  const dois = new Set<string>();
  const preprints = new Set<string>();
  for (const r of records) {
    for (const value of [r.doi, r.uniqueKey, r.arxivId, r.externalUrl, r.oaPdfUrl]) {
      const id = extractArxivId(value);
      const doi = normalizeDoi(value);
      if (id) preprints.add(id);
      if (doi && !id) dois.add(doi);
    }
  }
  return {
    conflict: dois.size > 1 || preprints.size > 1,
    preprint: [...preprints][0],
    // Keep all strong aliases for library-wide de-duplication. Title
    // keys and ordinary landing pages are never identifiers.
    dois: [...dois],
    preprints: [...preprints],
  };
}

export function sameRadarTitle(a: string, b: string) {
  return normalizeTitle(a) === normalizeTitle(b);
}

// A radar URL is a candidate until the actual bytes pass verification.
export function radarPdfCandidate(paper: Paper, item?: RadarItem | null) {
  if (!item || paper.pdfPath || deriveOaPdfUrl(paper) || attachmentIds(paper, item).conflict ||
      !sameRadarTitle(paper.title, item.title)) return;
  const legacy = paper.uniqueKey === item.uniqueKey && paper.externalUrl === item.externalUrl;
  if (!matchesWork(paper, item) && !legacy) return;
  return deriveOaPdfUrl(item) ?? undefined;
}
