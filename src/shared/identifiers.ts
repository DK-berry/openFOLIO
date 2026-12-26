import { arxivIdentifier, doiId } from "./domain";

const doiPrefix = /^(?:doi:\s*)+/i;
const resolver = /^https?:\/\/(?:(?:dx|www)\.)?doi\.org\//i;

/** Normalize a DOI to its bare lowercase form (without URL / doi: prefix). */
export function normalizeDoi(raw?: string | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  let value = raw.trim().replace(doiPrefix, "");
  if (!value || /[\uD800-\uDFFF]/u.test(value)) return undefined;
  // Resolver query strings and fragments are not part of the DOI.
  if (resolver.test(value)) {
    try {
      const path = value.replace(resolver, "").split(/[?#]/, 1)[0]!;
      value = decodeURIComponent(path).replace(doiPrefix, "");
    } catch {
      return undefined;
    }
  }
  value = value
    .replace(/^['"<]+|['">]+$/g, "")
    .replace(/[.,;]+$/g, "")
    .toLowerCase();
  return doiId.safeParse(value).success ? value : undefined;
}

/** Normalize an arXiv identifier (without URL, arXiv: prefix or version suffix). */
export function normalizeArxivId(raw?: string | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  let value = raw.trim();
  if (!value) return undefined;
  value = value.replace(/^arxiv:\s*/i, "");
  const url = URL.parse(value);
  if (url) {
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      !["arxiv.org", "www.arxiv.org", "export.arxiv.org"].includes(url.hostname)
    )
      return undefined;
    const match = /^\/(?:abs|pdf|html)\/(.+)$/.exec(url.pathname);
    if (!match?.[1]) return undefined;
    value = match[1].replace(/\/+$/g, "").replace(/\.pdf$/i, "");
  }
  value = value.replace(/v\d+$/i, "");
  value = value.trim().toLowerCase();
  return arxivIdentifier.safeParse(value).success ? value : undefined;
}

/** Extract an arXiv id from a URL, DOI (10.48550/arXiv.*) or prefixed string. */
export function extractArxivId(raw?: string | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  const url = URL.parse(value);
  if (
    url &&
    ["arxiv.org", "www.arxiv.org", "export.arxiv.org"].includes(url.hostname)
  )
    return normalizeArxivId(value);
  const doi = normalizeDoi(value);
  const doiMatch = doi?.match(/^10\.48550\/arxiv\.(.+)$/);
  if (doiMatch?.[1]) return normalizeArxivId(doiMatch[1]);
  if (/^arxiv:/i.test(value)) return normalizeArxivId(value);
  if (
    /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?$/i.test(value)
  ) {
    return normalizeArxivId(value);
  }
  return undefined;
}

export type WorkIdentity = {
  doi?: string | null;
  arxivId?: string | null;
  uniqueKey?: string;
  url?: string | null;
  externalUrl?: string | null;
};

export function identifiers(row: WorkIdentity) {
  // The manual form has a link field. A resolver URL can stand in for a
  // missing identifier, but a landing page never overrides a supplied ID.
  const link =
    !row.doi && !row.arxivId && !/^(doi|arxiv):/.test(row.uniqueKey ?? "")
      ? (row.externalUrl ?? row.url)
      : undefined;
  const doi =
    normalizeDoi(row.doi) ??
    (link && /^https?:\/\/(?:(?:www|dx)\.)?doi\.org\//i.test(link)
      ? normalizeDoi(link)
      : undefined) ??
    (row.uniqueKey?.startsWith("doi:")
      ? normalizeDoi(row.uniqueKey)
      : undefined);
  return {
    doi,
    arxivId:
      normalizeArxivId(row.arxivId) ??
      (link && /^https?:\/\/(?:(?:www|export)\.)?arxiv\.org\//i.test(link)
        ? normalizeArxivId(link)
        : undefined) ??
      (doi?.startsWith("10.48550/arxiv.") ? extractArxivId(doi) : undefined) ??
      (row.uniqueKey?.startsWith("arxiv:")
        ? normalizeArxivId(row.uniqueKey)
        : undefined),
  };
}

// A journal article can link to a preprint without being that preprint.
export function incompatible(a: WorkIdentity, b: WorkIdentity) {
  return conflicting(identifiers(a), identifiers(b));
}

function conflicting(
  x: ReturnType<typeof identifiers>,
  y: ReturnType<typeof identifiers>,
) {
  if (x.doi && y.doi) {
    if (x.doi !== y.doi) return true;
  } else if (
    (x.doi && y.arxivId && !extractArxivId(x.doi)) ||
    (y.doi && x.arxivId && !extractArxivId(y.doi))
  )
    return true;
  return !!x.arxivId && !!y.arxivId && x.arxivId !== y.arxivId;
}

export function matchesWork(a: WorkIdentity, b: WorkIdentity) {
  const x = identifiers(a),
    y = identifiers(b);
  return (
    !conflicting(x, y) &&
    ((!!x.doi && x.doi === y.doi) || (!!x.arxivId && x.arxivId === y.arxivId))
  );
}
