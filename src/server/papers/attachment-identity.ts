import { extractArxivId, normalizeDoi, type WorkIdentity } from "@/shared/identifiers";

// Reading-line attachment identity primitive (83dfec7). Keep the shared
// definition when bringing in the radar and download adapters.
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
