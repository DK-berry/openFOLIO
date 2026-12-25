import {sources as adapters} from "../connectors/source-capabilities";
import type { NormalizedPaperCandidate } from "./types";

const anthologySeries: Record<string, RegExp> = {
  ACL: /^(?:acl-(?:long|short|main|[12])|findings-acl)$/,
  EMNLP: /^(?:emnlp-(?:main|long|short|[12])|findings-emnlp)$/,
  NAACL: /^(?:naacl-(?:long|short|main|[12])|findings-naacl)$/,
  COLING: /^(?:coling-(?:main|long|short|[12])|lrec-(?:main|coling))$/,
  TACL: /^tacl-1$/,
};

const legacyPrefix: Record<string, string> = {
  ACL: "P",
  EMNLP: "D",
  NAACL: "N",
  COLING: "C",
  TACL: "Q",
};

export function editionProceedingsProvider(abbr: string) {
  if (abbr === "ICWSM") return "aaai_icwsm";
  if (abbr && abbr === adapters.bookKey) return "springer_volume";
  if (abbr === "ICDM") return "icdm_program";
}

export function isAnthologyPaper(id: string, abbr: string, year?: number) {
  const modern = /^(\d{4})\.([\w-]+)\.([1-9]\d*)$/.exec(id);
  if (modern) {
    return (
      (!year || Number(modern[1]) === year) &&
      (modern[2] !== "lrec-main" || modern[1] === "2024") &&
      !!anthologySeries[abbr]?.test(modern[2]!)
    );
  }
  const legacy = /^([A-Z])(\d{2})-(\d+)$/i.exec(id);
  if (
    !legacy ||
    legacy[1]?.toUpperCase() !== legacyPrefix[abbr] ||
    (year && Number(legacy[2]) !== year % 100)
  )
    return false;
  const paper = legacy[3]!;
  if (paper.endsWith("000")) return false;
  // Historical ACL short papers share Volume 2. EMNLP's main volume is 1.
  if (abbr === "ACL") return /^[12]\d{3}$/.test(paper);
  if (abbr === "EMNLP") return /^1\d{3}$/.test(paper);
  return true;
}

export function hasVerifiedVenueScope(
  row: NormalizedPaperCandidate,
  abbr: string,
) {
  if (
    abbr === "ACL" ||
    abbr === "EMNLP" ||
    abbr === "NAACL" ||
    abbr === "COLING"
  ) {
    const url = URL.parse(row.externalUrl);
    const id =
      url?.hostname === "aclanthology.org"
        ? url.pathname.replace(/^\/|\/$|\.pdf$/g, "")
        : /^10\.18653\/v1\/(.+)$/i.exec(row.doi ?? "")?.[1];
    return !!id && isAnthologyPaper(id, abbr, row.year);
  }
  if (abbr === "CSCW")
    return row.rawSource === "crossref" && row.venueAbbr === abbr;
  if (abbr && abbr === adapters.archiveKey)
    return (
      row.rawSource === "archive" ||
      (row.rawSource === "dblp" && row.venueAbbr === adapters.archiveKey) ||
      (row.rawSource === "openalex" && !!row.venueSourceId)
    );
  return true;
}
