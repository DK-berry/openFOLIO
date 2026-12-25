import {sources as adapters} from "../connectors/source-capabilities";
import { cleanAcademicTitle, cleanAcademicAbstract } from "@/shared/abstract-structure";
import { z } from "zod";
import { coarseFilter } from "../ai/scorer";
import type { Direction } from "@/shared";
import { computeUniqueKey, normalizeDoi, normalizeTitle } from "./dedupe";
import { editionProceedingsProvider, isAnthologyPaper } from "./venue-scope";
import {
  abortable,
  normalizedPaperCandidate,
  type CandidatePaper,
} from "./types";

const acl = "https://aclanthology.org/";
const pmlr = "https://proceedings.mlr.press/";
const jmlr = "https://jmlr.org/";
const oaj = adapters.journalUrl;
const oajOai = oaj + "oai";
const oajArchive = oaj + "issue/archive";
const cvf = "https://openaccess.thecvf.com/";
const neurips = "https://proceedings.neurips.cc/";
const archive = adapters.archiveUrl;
const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…",
};

const cleanedProceedingsCandidate = normalizedPaperCandidate.transform((paper) => ({
  ...paper,
  title: cleanAcademicTitle(paper.title),
  ...(paper.abstract && { abstract: cleanAcademicAbstract(paper.abstract) }),
}));

function plain(html: string) {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, key: string) => {
      if (!key.startsWith("#")) return entities[key] ?? whole;
      const code = Number(key.slice(1).replace(/^x/i, "0x"));
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function xmlPlain(value: string) {
  return plain(value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
}

function hrefFrom(attrs: string): string | undefined {
  const match = attrs.match(
    /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
  );
  const value = (match?.[1] ?? match?.[2] ?? match?.[3])?.trim();
  return value || undefined;
}

function resolveUrl(href: string, base: string): string | undefined {
  try {
    const url = new URL(href.trim(), base);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

class HttpStatusError extends Error {
  readonly status: number;
  constructor(status: number, label: string) {
    super(label + " HTTP " + status);
    this.name = "HttpStatusError";
    this.status = status;
  }
}

async function readText(
  url: string,
  parent: AbortSignal,
  options: { timeoutMs?: number; accept?: string; label?: string } = {},
) {
  const label = options.label ?? "Proceedings";
  const signal = AbortSignal.any([
    parent,
    AbortSignal.timeout(options.timeoutMs ?? 30_000),
  ]);
  return abortable(signal, async () => {
    const response = await fetch(url, {
      signal,
      headers: { Accept: options.accept ?? "text/html" },
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new HttpStatusError(response.status, label);
    }
    return response.text();
  });
}

const legacyCodes: Record<string, string> = {
  ACL: "P",
  EMNLP: "D",
  NAACL: "N",
  COLING: "C",
  TACL: "Q",
};

export function parseAclAnthology(html: string, abbr: string, year: number) {
  // ACL uses unquoted attributes and nested fixed-case spans. Delimit each
  // record by the next paper link, even when that paper belongs to a workshop.
  const links = [
    ...html.matchAll(
      /<a\b[^>]*\bhref=["']?(?:https:\/\/aclanthology\.org)?\/(\d{4}\.[\w.-]+\.\d+|[A-Z]\d\d-\d+)\/?["']?(?:\s[^>]*)?>([\s\S]*?)<\/a>/gi,
    ),
  ];
  const rows: CandidatePaper[] = [];
  for (const [index, link] of links.entries()) {
    const id = link[1]!;
    if (!isAnthologyPaper(id, abbr, year)) continue;
    const title = plain(link[2]!);
    const detail = html.slice(
      link.index + link[0].length,
      links[index + 1]?.index,
    );
    const authors = [
      ...detail.matchAll(
        /<a\b[^>]*href=["']?(?:https:\/\/aclanthology\.org)?\/(?:people|authors)\/[^>]*>([\s\S]*?)<\/a>/gi,
      ),
    ]
      .map((a) => plain(a[1]!))
      .filter(Boolean);
    const abstract = detail.match(
      /<div\b[^>]*class=["'][^"']*(?:acl-markup-paragraphs|card-body)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
    )?.[1];
    if (!title || /^proceedings of /i.test(title)) continue;
    const item = cleanedProceedingsCandidate.safeParse({
      title,
      authors,
      abstract: abstract ? plain(abstract) : undefined,
      year,
      publishedAt: String(year),
      venueAbbr: abbr,
      uniqueKey: computeUniqueKey({ title }),
      externalUrl: acl + id + "/",
      oaPdfUrl: acl + id + ".pdf",
      rawSource: "acl_anthology",
    }).data;
    if (item) rows.push(item);
  }
  return [...new Map(rows.map((row) => [row.externalUrl, row])).values()];
}

function anthologyVolumes(abbr: string, year: number) {
  if (abbr === "TACL")
    return [year >= 2020 ? `${year}.tacl-1` : `Q${year % 100}-1`];
  if (abbr === "EMNLP" && year >= 2020)
    return [`${year}.emnlp-main`, `${year}.findings-emnlp`];
  if (abbr === "ACL" && year >= 2021)
    return [`${year}.acl-long`, `${year}.acl-short`, `${year}.findings-acl`];
  if (abbr === "COLING" && year === 2024) return ["2024.lrec-main"];
  return [];
}

export function parseAnthologyVolume(
  xml: string,
  abbr: string,
  year: number,
  volume: string,
) {
  const rows: CandidatePaper[] = [];
  let rejected = 0;
  for (const [, block] of xml.matchAll(/<mods\b[^>]*>([\s\S]*?)<\/mods>/gi)) {
    const prefix = /^Q\d{2}-1$/.test(volume)
      ? "/" + volume
      : "/" + volume + ".";
    const id = xmlTagValues(block!, "url")
      .map((value) => URL.parse(value))
      .find(
        (url) =>
          url?.hostname === "aclanthology.org" &&
          url.pathname.startsWith(prefix),
      )
      ?.pathname.replace(/^\/|\/$/g, "");
    if (id === volume + ".0" || id === volume + "000") continue;
    const title = xmlPlain(xmlTagValues(block!, "title")[0] ?? "");
    if (!id || !isAnthologyPaper(id, abbr, year) || !title) {
      rejected++;
      continue;
    }
    const authors = [...block!.matchAll(/<name\b[^>]*>([\s\S]*?)<\/name>/gi)]
      .filter((match) => /<roleTerm\b[^>]*>author<\/roleTerm>/i.test(match[1]!))
      .map((match) =>
        xmlTagValues(match[1]!, "namePart").map(xmlPlain).join(" "),
      )
      .filter(Boolean);
    const doi = normalizeDoi(
      block!.match(
        /<identifier\b[^>]*type=["']doi["'][^>]*>([^<]+)<\/identifier>/i,
      )?.[1],
    );
    const item = cleanedProceedingsCandidate.safeParse({
      title,
      authors,
      abstract:
        xmlPlain(xmlTagValues(block!, "abstract")[0] ?? "") || undefined,
      doi,
      year,
      publishedAt: String(year),
      venueAbbr: abbr,
      uniqueKey: computeUniqueKey({ title, doi }),
      externalUrl: acl + id + "/",
      oaPdfUrl: acl + id + ".pdf",
      rawSource: "acl_anthology",
    }).data;
    if (item) rows.push(item);
    else rejected++;
  }
  return { rows, partial: !!rejected || !/<\/modsCollection>\s*$/i.test(xml) };
}

export function parseArchiveProceedings(html: string, year: number, url: string) {
  const rows: CandidatePaper[] = [];
  const push = (
    title: string,
    authors: string[],
    externalUrl: string,
    doi?: string,
  ) => {
    if (!title) return;
    const candidate = cleanedProceedingsCandidate.safeParse({
      title,
      authors,
      doi,
      year,
      publishedAt: String(year),
      venueAbbr: adapters.archiveKey,
      uniqueKey: computeUniqueKey({ title, doi }),
      externalUrl,
      rawSource: "archive",
    }).data;
    if (candidate) rows.push(candidate);
  };
  if (year === 2018) {
    // Historical ARCH 2018 page lists PDF links followed by <i>/<em> authors.
    for (const match of html.matchAll(
      /<a\b[^>]*href=["']([^"']+?\.pdf)["'][^>]*>([\s\S]*?)<\/a>\s*<br\s*\/?>\s*<(?:i|em)>([\s\S]*?)<\/(?:i|em)>/gi,
    )) {
      const href = match[1]!;
      const title = plain(match[2] ?? "");
      if (/program|preface/i.test(href) || /preface|program/i.test(title)) continue;
      push(
        title,
        plain(match[3] ?? "")
          .split(/\s*,\s*|\s+and\s+/)
          .map((name) => name.trim())
          .filter(Boolean),
        href,
      );
    }
    return rows;
  }
  if (year === 2019) {
    // 2019 uses numbered <tr><td>N</td><td>Authors. <a>Title</a></td></tr>.
    for (const match of html.matchAll(
      /<tr\b[^>]*>\s*<td[^>]*>\s*\d+\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/gi,
    )) {
      const cell = match[1] ?? "";
      const link = cell.match(
        /<a\b([^>]*\bhref=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/i,
      );
      const href = link?.[2];
      if (!link || !href) continue;
      const title = plain(link[3] ?? "");
      const before = plain(cell.slice(0, link.index).replace(/^[^<]*>/, ""))
        .replace(/^[^<]*\bAuthors?\b[^<]*/i, "");
      const rawBefore = plain(cell.slice(0, link.index));
      const authors = rawBefore
        .replace(/^\d+\s*/, "")
        .replace(/\.\s*$/, "")
        .split(/\s*,\s*|\s+and\s+/)
        .map((name) => name.trim())
        .filter((name) => name && !/^\d+$/.test(name));
      void before;
      push(title, authors, href);
    }
    return rows;
  }
  if (year === 2020 || year === 2021) {
    // 2020–2021 use <h3> track sections and <td> cells with <b>/<strong>
    // titles; OAJ journal articles are excluded.
    let excluded = false;
    for (const chunk of html.split(/(?=<h3\b[^>]*>)/i)) {
      const heading = chunk.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
      if (heading) {
        const label = plain(heading[1] ?? "").toLowerCase();
        excluded = !!adapters.journalKey&&label.includes(adapters.journalKey.toLowerCase());
      }
      if (excluded) continue;
      for (const cellMatch of chunk.matchAll(
        /<td\b[^>]*>([\s\S]*?)<\/td>/gi,
      )) {
        const cell = cellMatch[1] ?? "";
        const titleMatch = cell.match(
          /<(?:b|strong)>([\s\S]*?)<\/(?:b|strong)>/i,
        );
        if (!titleMatch) continue;
        const title = plain(titleMatch[1] ?? "");
        const rest = cell.slice(titleMatch.index! + titleMatch[0].length);
        const authorsPart = rest.match(
          /<br\s*\/?>\s*([\s\S]*?)(?:<\/p>|<\/td>|<a\b)/i,
        )?.[1];
        const authors = plain(authorsPart ?? "")
          .split(/\s*,\s*|\s+and\s+/)
          .map((name) => name.trim())
          .filter(Boolean);
        const pdf = cell.match(/href=["']([^"']+\.pdf)["']/i)?.[1];
        push(title, authors, pdf ?? url);
      }
    }
    return rows;
  }

  const articleId = new RegExp(
    `^${year}\\.${adapters.archiveKey}[.-](?:full-papers|long-papers|short-papers|posters?[\\w-]*|demos?[\\w-]*|doctoral-consortium[\\w-]*|industry[\\w-]*)\\.\\d+$`,
    "i",
  );
  for (const [block] of html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/gi)) {
    const link = block.match(
      /<a\b([^>]*\bclass=["']title-link["'][^>]*)>([\s\S]*?)<\/a>/i,
    );
    const href = link && hrefFrom(link[1]!);
    const landing = href && URL.parse(href, url);
    const id = landing && landing.pathname.split("/").at(-2);
    if (
      !landing ||
      landing.origin !== new URL(archive).origin ||
      !id ||
      !articleId.test(id)
    )
      continue;
    const title = plain(link?.[2] ?? "");
    const doi = normalizeDoi(
      block.match(/href=["']https:\/\/doi\.org\/(10\.[^"']+)["']/i)?.[1],
    );
    const authors = (block.split('class="author-list">')[1] ?? "")
      .split("|")
      .map((author) => plain(author).replace(/^([^,]+),\s*(.+)$/, "$2 $1"))
      .filter(Boolean);
    push(title, authors, landing.href, doi);
  }
  return rows;
}

export function discoverPmlrVolumes(html: string, abbr: string) {
  const volumes = new Map<number, string>();
  for (const [entry] of html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/gi)) {
    const path = entry.match(
      /href=["']?(?:https:\/\/proceedings\.mlr\.press)?\/?(v\d+)\/?["'\s>]/i,
    )?.[1];
    const name = plain(entry).replace(/^Volume \d+\s*/i, "");
    const match = name.match(
      /^(?:Proceedings of (?:the )?(?:\d+\w+ )?)?(ICML|COLT|International Conference on Machine Learning|Conference on Learning Theory)\s*(?:\((?:ICML|COLT)\s*)?(\d{4})\)?(?: Proceedings)?$/i,
    );
    if (!path || !match) continue;
    const venue = /^I/i.test(match[1]!) ? "ICML" : "COLT";
    if (venue === abbr) volumes.set(Number(match[2]), pmlr + path + "/");
  }
  return volumes;
}

export function parsePmlrVolume(
  html: string,
  abbr: string,
  year: number,
  url: string,
) {
  const rows: CandidatePaper[] = [];
  for (const block of html
    .split(/<div\b[^>]*class=["']?paper["']?[\s>]/i)
    .slice(1)) {
    const title = plain(
      block.match(
        /<p\b[^>]*class=["']?title["']?[^>]*>([\s\S]*?)<\/p>/i,
      )?.[1] ?? "",
    );
    const authors = plain(
      block.match(
        /<span\b[^>]*class=["']?authors["']?[^>]*>([\s\S]*?)<\/span>/i,
      )?.[1] ?? "",
    )
      .split(/\s*,\s*/)
      .filter(Boolean);
    const links = [
      ...block.matchAll(/<a\b[^>]*href=["']?([^"'\s>]+)/gi),
    ].flatMap((m) => URL.parse(m[1]!, url) ?? []);
    const landing = links.find(
      (l) => l.origin === new URL(pmlr).origin && l.pathname.endsWith(".html"),
    );
    const pdf = links.find(
      (l) =>
        l.protocol === "https:" &&
        l.pathname.endsWith(".pdf") &&
        (l.hostname === "proceedings.mlr.press" ||
          (l.hostname === "raw.githubusercontent.com" &&
            l.pathname.startsWith("/mlresearch/"))),
    );
    if (!title || !landing) continue;
    const item = cleanedProceedingsCandidate.safeParse({
      title,
      authors,
      year,
      publishedAt: String(year),
      venueAbbr: abbr,
      uniqueKey: computeUniqueKey({ title }),
      externalUrl: landing.href,
      oaPdfUrl: pdf?.href,
      rawSource: "pmlr",
    }).data;
    if (item) rows.push(item);
  }
  return rows;
}

export function jmlrVolumeForYear(year: number) {
  return year - 1999;
}

export function parseJmlrVolume(
  html: string,
  year: number,
  url = jmlr + "papers/v" + jmlrVolumeForYear(year) + "/",
) {
  const rows: CandidatePaper[] = [];
  const fallback = resolveUrl(
    `/papers/v${jmlrVolumeForYear(year)}/`,
    jmlr,
  );
  for (const match of html.matchAll(
    /<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)(?:<\/dd>|(?=<\/dl>|<dt\b))/gi,
  )) {
    const title = plain(match[1] ?? "");
    const detail = match[2] ?? "";
    if (!title) continue;
    const authorsRaw = detail.match(/<b\b[^>]*>([\s\S]*?)<\/b>/i)?.[1];
    const authors = authorsRaw
      ? plain(authorsRaw)
          .split(/\s*,\s*/)
          .map((name) => name.trim())
          .filter(Boolean)
      : [];
    let landing: string | undefined;
    let pdf: string | undefined;
    for (const link of detail.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const href = hrefFrom(link[1] ?? "");
      if (!href) continue;
      const resolved = resolveUrl(href, url);
      if (!resolved) continue;
      const label = plain(link[2] ?? "").toLowerCase();
      if (label === "pdf" || /\.pdf(?:$|[?#])/i.test(href)) {
        pdf ??= resolved;
      } else if (
        label === "abs" ||
        /\.html?(?:$|[?#])/i.test(href)
      ) {
        landing ??= resolved;
      }
    }
    const externalUrl = landing ?? pdf ?? fallback;
    if (!externalUrl) continue;
    const item = cleanedProceedingsCandidate.safeParse({
      title,
      authors,
      year,
      publishedAt: String(year),
      venueAbbr: "JMLR",
      venueFullName: "Journal of Machine Learning Research",
      uniqueKey: computeUniqueKey({ title }),
      externalUrl,
      ...(pdf ? { oaPdfUrl: pdf } : {}),
      rawSource: "jmlr",
    }).data;
    if (item) rows.push(item);
  }
  return rows;
}

function xmlTagValues(xml: string, tag: string) {
  const pattern = new RegExp(
    `<(?:[\\w.-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`,
    "gi",
  );
  return [...xml.matchAll(pattern)].map((match) => match[1] ?? "");
}

function parseOaiJournalRecord(
  xml: string,
  yearFrom?: number,
  yearTo?: number,
): CandidatePaper | undefined {
  const title = xmlPlain(xmlTagValues(xml, "title")[0] ?? "");
  if (!title) return;
  const creators = xmlTagValues(xml, "creator")
    .map((value) => xmlPlain(value))
    .filter(Boolean);
  const descriptions = xmlTagValues(xml, "description")
    .map((value) => xmlPlain(value))
    .filter(Boolean);
  const dateText = xmlPlain(xmlTagValues(xml, "date")[0] ?? "");
  const yearMatch = dateText.match(/\b(?:19|20)\d{2}\b/);
  const year = yearMatch ? Number(yearMatch[0]) : undefined;
  if (!year) return;
  if (yearFrom !== undefined && year < yearFrom) return;
  if (yearTo !== undefined && year > yearTo) return;
  const identifiers = [
    ...xmlTagValues(xml, "identifier"),
    ...xmlTagValues(xml, "relation"),
  ]
    .map((value) => xmlPlain(value))
    .filter(Boolean);
  let doi: string | undefined;
  let landing: string | undefined;
  let pdf: string | undefined;
  for (const raw of identifiers) {
    const value = raw.trim();
    if (!value) continue;
    const candidateDoi = normalizeDoi(value);
    if (
      !doi &&
      candidateDoi &&
      /^10\.\d{4,9}\/\S+$/.test(candidateDoi)
    ) {
      doi = candidateDoi;
    }
    if (/^https?:\/\//i.test(value)) {
      const resolved = resolveUrl(value, oaj);
      if (!resolved) continue;
      if (/\/pdf(?:[?#]|$)|\.pdf(?:[?#]|$)|download/i.test(resolved)) {
        pdf ??= resolved;
      } else if (!landing && /article\/view/i.test(resolved)) {
        landing = resolved;
      } else if (!landing) {
        landing = resolved;
      }
    }
  }
  const externalUrl = landing ?? (doi ? `https://doi.org/${doi}` : undefined);
  if (!externalUrl) return;
  const publishedAt = /^\d{4}-\d{2}-\d{2}$/.test(dateText)
    ? dateText
    : String(year);
  const item = cleanedProceedingsCandidate.safeParse({
    title,
    authors: creators,
    ...(descriptions[0] ? { abstract: descriptions[0] } : {}),
    year,
    publishedAt,
    venueAbbr: adapters.journalKey,
    venueFullName: adapters.journalName,
    uniqueKey: computeUniqueKey({ doi, title }),
    externalUrl,
    ...(doi ? { doi } : {}),
    ...(pdf ? { oaPdfUrl: pdf } : {}),
    rawSource: "oaj",
  }).data;
  return item;
}

export function parseOaiJournalOai(
  xml: string,
  yearFrom?: number,
  yearTo?: number,
) {
  return parseOaiJournalOaiPage(xml, yearFrom, yearTo).rows;
}

export function parseOaiJournalOaiPage(
  xml: string,
  yearFrom?: number,
  yearTo?: number,
) {
  const rows: CandidatePaper[] = [];
  for (const match of xml.matchAll(
    /<record\b[^>]*>([\s\S]*?)<\/record>/gi,
  )) {
    const item = parseOaiJournalRecord(match[1] ?? "", yearFrom, yearTo);
    if (item) rows.push(item);
  }
  const tokenMatch = xml.match(
    /<resumptionToken\b[^>]*>([\s\S]*?)<\/resumptionToken>/i,
  );
  const resumptionToken = tokenMatch?.[1]?.trim() || undefined;
  return { rows, resumptionToken };
}

export function parseOaiJournalArchiveIssues(
  html: string,
  yearFrom: number,
  yearTo: number,
) {
  const issues: Array<{ url: string; year: number }> = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(
    /<a\b([^>]*href=["'][^"']*issue\/view\/\d+[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi,
  )) {
    const href = hrefFrom(match[1] ?? "");
    const url = href ? resolveUrl(href, oajArchive) : undefined;
    if (!url || seen.has(url)) continue;
    const start = match.index ?? 0;
    const contextStart = Math.max(0, start - 200);
    const context = html.slice(contextStart, start + match[0].length + 1000);
    const after = html.slice(start, start + match[0].length + 1000);
    const yearMatch =
      after.match(/\((20\d{2})\)/) ??
      context.match(/\((20\d{2})\)/) ??
      after.match(/\b(20\d{2})\b/) ??
      context.match(/\b(20\d{2})\b/);
    if (!yearMatch) continue;
    const year = Number(yearMatch[1]);
    if (year < yearFrom || year > yearTo) continue;
    seen.add(url);
    issues.push({ url, year });
  }
  return issues;
}

export function parseOaiJournalIssueArticles(
  html: string,
  year: number,
  url: string,
) {
  const rows: CandidatePaper[] = [];
  const seen = new Set<string>();
  const anchors = [
    ...html.matchAll(
      /<h3\b[^>]*class=["'][^"']*media-heading[^"']*["'][^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
    ),
  ];
  for (const [index, match] of anchors.entries()) {
    const href = hrefFrom(match[1] ?? "");
    const externalUrl = href ? resolveUrl(href, url) : undefined;
    const title = plain(match[2] ?? "");
    if (!externalUrl || !title || seen.has(externalUrl)) continue;
    seen.add(externalUrl);
    const start = match.index ?? 0;
    const next = anchors[index + 1]?.index;
    const sectionEnd = html.indexOf("</section>", start);
    const end =
      next !== undefined && next > start
        ? next
        : sectionEnd > start
          ? sectionEnd
          : start + 4000;
    const block = html.slice(start, end);
    const authors = plain(
      block.match(
        /<div\b[^>]*class=["'][^"']*\bauthors\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
      )?.[1] ?? "",
    )
      .split(/\s*,\s*/)
      .map((name) => name.trim())
      .filter(Boolean);
    const abstract = plain(
      block.match(
        /<div\b[^>]*class=["'][^"']*(?:item\s+abstract|abstract)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
      )?.[1] ?? "",
    );
    const pdfAnchor = [...block.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].find(
      (anchor) => {
        const attrs = anchor[1] ?? "";
        const linkHref = hrefFrom(attrs) ?? "";
        return (
          /\.pdf(?:[?#]|$)/i.test(linkHref) ||
          /article\/download/i.test(linkHref) ||
          /\bpdf\b/i.test(plain(anchor[2] ?? "")) ||
          /obj_galley_link[^>]*\bpdf\b/i.test(attrs)
        );
      },
    );
    const pdfHref = pdfAnchor ? hrefFrom(pdfAnchor[1] ?? "") : undefined;
    const pdf = pdfHref ? resolveUrl(pdfHref, url) : undefined;
    const item = cleanedProceedingsCandidate.safeParse({
      title,
      authors,
      ...(abstract ? { abstract } : {}),
      year,
      publishedAt: String(year),
      venueAbbr: adapters.journalKey,
      venueFullName: adapters.journalName,
      uniqueKey: computeUniqueKey({ title }),
      externalUrl,
      ...(pdf ? { oaPdfUrl: pdf } : {}),
      rawSource: "oaj",
    }).data;
    if (item) rows.push(item);
  }
  return rows;
}

export function parseCvfProceedings(
  html: string,
  year: number,
  url = cvf + `CVPR${year}?day=all`,
) {
  const rows: CandidatePaper[] = [];
  const base = url || cvf;
  const starts = [
    ...html.matchAll(
      /<dt\b[^>]*class=["'][^"']*\bptitle\b[^"']*["'][^>]*>([\s\S]*?)<\/dt>/gi,
    ),
  ];
  for (const [index, match] of starts.entries()) {
    const start = match.index ?? 0;
    const end = starts[index + 1]?.index ?? html.length;
    const block = html.slice(start, end);
    const titleAnchor = match[1]?.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    const href = titleAnchor ? hrefFrom(titleAnchor[1] ?? "") : undefined;
    const externalUrl = href ? resolveUrl(href, base) : undefined;
    const title = plain(titleAnchor?.[2] ?? match[1] ?? "");
    if (!externalUrl || !title) continue;
    const authors: string[] = [];
    for (const input of block.matchAll(/<input\b([^>]*)>/gi)) {
      const attrs = input[1] ?? "";
      if (!/\bname\s*=\s*["']query_author["']/i.test(attrs)) continue;
      const value = attrs.match(
        /\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')/i,
      );
      const name = plain(value?.[1] ?? value?.[2] ?? "");
      if (name) authors.push(name);
    }
    if (!authors.length) {
      for (const form of block.matchAll(
        /<form\b[^>]*class=["'][^"']*authsearch[^"']*["'][^>]*>([\s\S]*?)<\/form>/gi,
      )) {
        for (const link of (form[1] ?? "").matchAll(
          /<a\b[^>]*>([\s\S]*?)<\/a>/gi,
        )) {
          const name = plain(link[1] ?? "");
          if (name) authors.push(name);
        }
      }
    }
    if (!authors.length) {
      for (const dd of block.matchAll(/<dd\b[^>]*>([\s\S]*?)<\/dd>/gi)) {
        const content = dd[1] ?? "";
        if (/\.pdf(?:[?#]|$)|bibtex|bibref/i.test(content)) continue;
        const value = plain(content);
        if (!value || value.startsWith("[")) continue;
        const parts = value.includes(";")
          ? value.split(/\s*;\s*/)
          : value.split(/\s*,\s*/);
        for (const part of parts) {
          const name = part.trim();
          if (name) authors.push(name);
        }
        if (authors.length) break;
      }
    }
    let pdf: string | undefined;
    for (const link of block.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const linkHref = hrefFrom(link[1] ?? "");
      if (!linkHref) continue;
      const label = plain(link[2] ?? "").toLowerCase();
      if (label === "pdf" || /\.pdf(?:[?#]|$)/i.test(linkHref)) {
        const resolved = resolveUrl(linkHref, base);
        if (resolved) {
          pdf = resolved;
          break;
        }
      }
    }
    const item = cleanedProceedingsCandidate.safeParse({
      title,
      authors,
      year,
      publishedAt: String(year),
      venueAbbr: "CVPR",
      venueFullName:
        "IEEE/CVF Conference on Computer Vision and Pattern Recognition",
      uniqueKey: computeUniqueKey({ title }),
      externalUrl,
      ...(pdf ? { oaPdfUrl: pdf } : {}),
      rawSource: "cvf",
    }).data;
    if (item) rows.push(item);
  }
  return rows;
}

const neuripsProceedingsTracks = new Set([
  "conference",
  // Pre-2022 proceedings pages mark every main-conference paper with
  // data-track="none"; 2022–2023 used the unprefixed Datasets & Benchmarks
  // track name before the *_track suffix.
  "none",
  "datasets_and_benchmarks",
  "datasets_and_benchmarks_track",
  "evaluations_and_datasets_track",
  "position_paper_track",
]);

export function parseNeuripsProceedings(
  html: string,
  year: number,
  url = neurips + `paper_files/paper/${year}`,
) {
  const rows: CandidatePaper[] = [];
  const base = url || neurips;
  for (const match of html.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)) {
    const attrs = match[1] ?? "";
    const classMatch = attrs.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const trackMatch = attrs.match(
      /\bdata-track\s*=\s*(?:"([^"]*)"|'([^']*)')/i,
    );
    const track = trackMatch?.[1] ?? trackMatch?.[2];
    const classes = (classMatch?.[1] ?? classMatch?.[2] ?? "").toLowerCase();
    if (
      track !== undefined
        ? !neuripsProceedingsTracks.has(track.toLowerCase())
        : !classes
            .split(/\s+/)
            .some((name) => neuripsProceedingsTracks.has(name))
    )
      continue;
    const block = match[2] ?? "";
    const anchor = block.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    const href = anchor ? hrefFrom(anchor[1] ?? "") : undefined;
    const externalUrl = href ? resolveUrl(href, base) : undefined;
    const title = plain(anchor?.[2] ?? "");
    if (!externalUrl || !title) continue;
    const authorsRaw =
      block.match(
        /<span\b[^>]*class=["'][^"']*paper-authors[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
      )?.[1] ??
      block.match(/<i\b[^>]*>([\s\S]*?)<\/i>/i)?.[1] ??
      "";
    const authors = plain(authorsRaw)
      .split(/\s*,\s*/)
      .map((name) => name.trim())
      .filter(Boolean);
    let pdf: string | undefined;
    for (const link of block.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const linkHref = hrefFrom(link[1] ?? "");
      if (!linkHref) continue;
      const label = plain(link[2] ?? "").toLowerCase();
      if (label === "pdf" || /\.pdf(?:[?#]|$)/i.test(linkHref)) {
        const resolved = resolveUrl(linkHref, base);
        if (resolved) {
          pdf = resolved;
          break;
        }
      }
    }
    const item = cleanedProceedingsCandidate.safeParse({
      title,
      authors,
      year,
      publishedAt: String(year),
      venueAbbr: "NeurIPS",
      venueFullName: "Advances in Neural Information Processing Systems",
      uniqueKey: computeUniqueKey({ title }),
      externalUrl,
      ...(pdf ? { oaPdfUrl: pdf } : {}),
      rawSource: "neurips",
    }).data;
    if (item) rows.push(item);
  }
  return rows;
}

const virtualPaper = z.object({
  name: z.string().trim().min(1),
  authors: z.array(z.object({ fullname: z.string() })),
  sourceurl: z.string(),
  virtualsite_url: z.string(),
  decision: z.string().regex(/^Accept(?: \((?:poster|oral|spotlight)\))?$/i),
  visible: z.boolean().optional(),
});

// Accepted Evaluations & Datasets and Position Papers appear in the proceedings.
// Journal and auxiliary events share the schedule but are outside that scope.
export function parseNeuripsVirtual(payload: unknown, year: number) {
  const { results } = z
    .object({ results: z.array(z.unknown()) })
    .parse(payload);
  const rows = new Map<string, CandidatePaper>();
  const groupPrefix = `https://openreview.net/group?id=NeurIPS.cc/${year}/`;
  const proceedingsGroups = new Set(
    [
      "Conference",
      "Evaluations_and_Datasets_Track",
      "Position_Paper_Track",
    ].map((track) => groupPrefix + track),
  );
  const eventPath = new RegExp(`^/virtual/${year}/(?:poster|oral)/[0-9]+$`);
  for (const raw of results) {
    const paper = virtualPaper.safeParse(raw).data;
    if (
      !paper ||
      paper.visible === false ||
      !proceedingsGroups.has(paper.sourceurl) ||
      !eventPath.test(paper.virtualsite_url) ||
      !normalizeTitle(paper.name)
    )
      continue;
    const uniqueKey = computeUniqueKey({ title: paper.name });
    if (rows.has(uniqueKey)) continue;
    const item = cleanedProceedingsCandidate.safeParse({
      title: paper.name,
      authors: paper.authors.map((a) => a.fullname.trim()).filter(Boolean),
      year,
      publishedAt: String(year),
      venueAbbr: "NeurIPS",
      venueFullName: "Advances in Neural Information Processing Systems",
      uniqueKey,
      externalUrl: "https://neurips.cc" + paper.virtualsite_url,
      rawSource: "neurips",
    }).data;
    if (item) rows.set(uniqueKey, item);
  }
  return [...rows.values()];
}

async function fetchNeuripsVirtual(year: number, signal: AbortSignal) {
  const site = "https://neurips.cc";
  const html = await readText(site + `/virtual/${year}/papers.html`, signal);
  const path = `/static/virtual/data/neurips-${year}-orals-posters.json`;
  if (!html.includes(path)) return [];
  const json = await readText(site + path, signal, {
    accept: "application/json",
    timeoutMs: 360_000,
  });
  return parseNeuripsVirtual(JSON.parse(json), year);
}

export function proceedingsProvider(abbr: string) {
  if (Object.hasOwn(legacyCodes, abbr)) return "acl_anthology";
  if (abbr === "ICML" || abbr === "COLT") return "pmlr";
  if (abbr === "JMLR") return "jmlr";
  if (abbr && abbr === adapters.journalKey) return "oaj";
  if (abbr === "CVPR") return "cvf";
  if (abbr === "NeurIPS") return "neurips";
  if (abbr && abbr === adapters.archiveKey) return "archive";
}

const icwsmIssue = "https://ojs.aaai.org/index.php/ICWSM/issue/view/735";
const volumeIsbns = adapters.volumeIsbns;
const springer = "https://link.springer.com";

function paperRowsByDoi(
  rows: CandidatePaper[],
  prefix: string,
  start: number,
  count: number,
) {
  const byDoi = new Map(rows.map((row) => [row.doi, row]));
  const verified = Array.from({ length: count }, (_, i) =>
    byDoi.get(prefix + (start + i)),
  ).filter((row) => row !== undefined);
  return {
    rows: verified,
    complete: rows.length === count && verified.length === count,
  };
}

async function readIcwsm(signal: AbortSignal) {
  const html = await readText(icwsmIssue, signal);
  const toc =
    html.match(
      /<div class="obj_issue_toc">([\s\S]*?)(?:<!-- \.sections -->|$)/i,
    )?.[1] ?? "";
  const rows: CandidatePaper[] = [];
  for (const block of toc
    .split(/<div class="obj_article_summary">/i)
    .slice(1)) {
    const article = block.match(
      /<h3 class="title">\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i,
    );
    const href = article && hrefFrom(article[1]!);
    const url = href && URL.parse(href, icwsmIssue);
    const id =
      url &&
      /^\/index\.php\/ICWSM\/article\/view\/(\d+)$/.exec(url.pathname)?.[1];
    if (!id || !url || url.origin !== new URL(icwsmIssue).origin) continue;
    const title = plain(article?.[2] ?? "");
    const authors = plain(
      block.match(/<div class="authors">([\s\S]*?)<\/div>/i)?.[1] ?? "",
    )
      .split(/\s*,\s*/)
      .filter(Boolean);
    const pdf = block.match(
      /<a\b([^>]*\bclass="obj_galley_link pdf"[^>]*)>/i,
    )?.[1];
    const pdfHref = pdf && hrefFrom(pdf);
    const pdfUrl = pdfHref && URL.parse(pdfHref, url);
    const doi = "10.1609/icwsm.v20i1." + id;
    const row = cleanedProceedingsCandidate.safeParse({
      title,
      authors,
      year: 2026,
      publishedAt: "2026-05-25",
      venueAbbr: "ICWSM",
      uniqueKey: computeUniqueKey({ doi, title }),
      externalUrl: url.href,
      doi,
      oaPdfUrl:
        pdfUrl &&
        pdfUrl.origin === url.origin &&
        pdfUrl.pathname.startsWith(url.pathname + "/") &&
        /^\d+$/.test(pdfUrl.pathname.slice(url.pathname.length + 1))
          ? pdfUrl.href
          : undefined,
      rawSource: "aaai_icwsm",
    }).data;
    if (row) rows.push(row);
  }
  // The full issue and Crossref's 25 May AAAI deposit have the same 186 DOIs.
  const verified = paperRowsByDoi(rows, "10.1609/icwsm.v20i1.", 42622, 186);
  return {
    rows: verified.rows,
    problems:
      verified.complete &&
      html.includes("<!-- .sections -->") &&
      /<\/html>\s*$/i.test(html)
        ? []
        : ["ICWSM 2026 AAAI 第 20 卷第 1 期目录未核齐"],
  };
}

async function readBookVolume(isbn: string, signal: AbortSignal) {
  const book = springer + "/book/10.1007/" + isbn;
  const rows: CandidatePaper[] = [];
  let next: string | undefined = book;
  const visited = new Set<string>();
  while (next && visited.size < 6 && !visited.has(next)) {
    visited.add(next);
    try {
      const html = await readText(next, signal);
      const edition =
        html.match(
          /class="app-book-conference-proceedings">([\s\S]*?)<\/p>/i,
        )?.[1] ?? "";
      const toc = html.match(
        /<section data-title="Table of contents">([\s\S]*?)<\/section>/i,
      )?.[1];
      if (!toc || !plain(edition).includes(adapters.bookKey+" 2026")) break;
      for (const block of toc.split(/<li data-test="chapter">/i).slice(1)) {
        const link = block.match(/<h4\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i);
        const href = link && hrefFrom(link[1]!);
        const url = href && URL.parse(href, book);
        const prefix = "/chapter/10.1007/" + isbn + "_";
        if (!url || url.origin !== springer || !url.pathname.startsWith(prefix))
          continue;
        const title = plain(link?.[2] ?? "");
        const authors = plain(
          block.match(
            /<ul class="app-author-list[^"]*">([\s\S]*?)<\/ul>/i,
          )?.[1] ?? "",
        )
          .split(/\s*,\s*/)
          .filter(Boolean);
        const doi = url.pathname.slice("/chapter/".length);
        const row = cleanedProceedingsCandidate.safeParse({
          title,
          authors,
          doi,
          year: 2026,
          publishedAt: "2026",
          venueAbbr: adapters.bookKey,
          uniqueKey: computeUniqueKey({ doi, title }),
          externalUrl: url.href,
          rawSource: "springer_volume",
        }).data;
        if (row) rows.push(row);
      }
      const page = toc.match(/<a\b([^>]*\brel="next"[^>]*)>/i)?.[1];
      if (!page) {
        next = undefined;
        break;
      }
      const href = hrefFrom(page);
      const url = href && URL.parse(href, book);
      if (
        !url ||
        url.origin + url.pathname !== book ||
        !/^\?page=[1-9]\d*$/.test(url.search)
      )
        break;
      next = book + url.search;
    } catch (error) {
      signal.throwIfAborted();
      if (!rows.length) throw error;
      break;
    }
  }
  // The two publisher volumes each list chapters 1–36 for the 2026 edition.
  const verified = paperRowsByDoi(rows, "10.1007/" + isbn + "_", 1, 36);
  return { rows: verified.rows, complete: !next && verified.complete };
}

async function readIts(signal: AbortSignal) {
  const volumes = await Promise.allSettled(
    volumeIsbns.map((isbn) => readBookVolume(isbn, signal)),
  );
  signal.throwIfAborted();
  return {
    rows: volumes.flatMap((result) =>
      result.status === "fulfilled" ? result.value.rows : [],
    ),
    problems: volumes.flatMap((result, index) =>
      result.status === "fulfilled" && result.value.complete
        ? []
        : ["Springer 卷 " + volumeIsbns[index] + " 目录未核齐"],
    ),
  };
}

async function readIcdmProgram(signal: AbortSignal) {
  const icdmProgram = process.env.FOLIO_ICDM_2026_PROGRAM_URL?.trim();
  if (!icdmProgram || !URL.canParse(icdmProgram) || !icdmProgram.startsWith("https://"))
    return { rows: [], problems: ["尚未配置 ICDM 2026 官方议程地址"] };
  const html = await readText(icdmProgram, signal);
  const rows = new Map<string, CandidatePaper>();
  if (/\bdatetime="2026-11-(?:13|14|15)"/i.test(html)) {
    for (const [, id, block] of html.matchAll(
      /<tr\b[^>]*data-paper-id="(DM\d+)"[^>]*>([\s\S]*?)<\/tr>/gi,
    )) {
      const title = plain(
        block!.match(/<td class="sd-paper-title">([\s\S]*?)<\/td>/i)?.[1] ?? "",
      );
      const authors = plain(
        block!.match(/<td class="sd-authors">([\s\S]*?)<\/td>/i)?.[1] ?? "",
      )
        .split(/\s*;\s*/)
        .filter(Boolean);
      const row = cleanedProceedingsCandidate.safeParse({
        title,
        authors,
        year: 2026,
        publishedAt: "2026",
        venueAbbr: "ICDM",
        uniqueKey: computeUniqueKey({ title }),
        rawSource: "icdm_program",
        externalUrl: icdmProgram + "#paper-" + id,
      }).data;
      if (row && id) rows.set(id, row);
    }
  }
  const problems = ["ICDM 2026 仅核实官方现场议程，正式论文集尚未核对"];
  if (rows.size !== 324 || !/<\/html>/i.test(html))
    problems.push("ICDM 2026 现场议程未核齐");
  return { rows: [...rows.values()], problems };
}

async function readEditionAbstracts(
  rows: CandidatePaper[],
  directions: Direction[],
  signal: AbortSignal,
) {
  const selected = rows
    .map((row) => ({
      row,
      score: coarseFilter(row, directions)?.matches[0]?.strength ?? 0,
    }))
    .filter(({ score }) => score >= 45)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
  await Promise.all(
    selected.map(async ({ row }) => {
      try {
        const html = await readText(row.externalUrl, deadline);
        const section = html.match(
          /<section\b[^>]*(?:class="item abstract"|data-title="Abstract")[^>]*>([\s\S]*?)<\/section>/i,
        )?.[1];
        if (section)
          row.abstract =
            plain(
              section
                .replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/gi, "")
                .replace(/<\/p>/gi, " "),
            ) || undefined;
      } catch {
        signal.throwIfAborted();
      }
    }),
  );
}

async function readIndex(url: string, parent: AbortSignal) {
  return readText(url, parent, { timeoutMs: 90_000, label: "Proceedings" });
}

async function fetchOaiJournalArchive(
  yearFrom: number,
  yearTo: number,
  parent: AbortSignal,
) {
  const html = await readText(oajArchive, parent, {
    timeoutMs: 15_000,
    label: adapters.journalKey,
  });
  const issues = parseOaiJournalArchiveIssues(html, yearFrom, yearTo);
  let partial = issues.length > 8;
  const rows: CandidatePaper[] = [];
  for (const issue of issues.slice(0, 8)) {
    if (parent.aborted) break;
    try {
      const page = await readText(issue.url, parent, {
        timeoutMs: 10_000,
        label: adapters.journalKey,
      });
      const articles = parseOaiJournalIssueArticles(page, issue.year, issue.url);
      if (!articles.length) partial = true;
      rows.push(...articles);
    } catch (error) {
      if (parent.aborted) throw error;
      partial = true;
    }
  }
  return {
    rows,
    error: partial ? new Error("开放期刊目录未读完") : undefined,
  };
}

async function fetchOaiJournalRecords(
  yearFrom: number,
  yearTo: number,
  parent: AbortSignal,
) {
  const rows: CandidatePaper[] = [];
  let token: string | undefined;
  let oaiError: unknown;
  const seenTokens = new Set<string>();
  for (let page = 0; page < 5; page++) {
    const url = new URL(oajOai);
    url.searchParams.set("verb", "ListRecords");
    if (token) {
      url.searchParams.set("resumptionToken", token);
    } else {
      url.searchParams.set("metadataPrefix", "oai_dc");
      url.searchParams.set("from", `${yearFrom}-01-01`);
      url.searchParams.set("until", `${yearTo}-12-31`);
    }
    try {
      const xml = await readText(url.href, parent, {
        timeoutMs: 15_000,
        accept: "application/xml, text/xml, */*",
        label: adapters.journalKey,
      });
      const parsed = parseOaiJournalOaiPage(xml, yearFrom, yearTo);
      rows.push(...parsed.rows);
      token = parsed.resumptionToken;
      if (!token) break;
      if (seenTokens.has(token)) throw new Error("开放期刊分页游标重复");
      seenTokens.add(token);
    } catch (error) {
      if (parent.aborted) throw error;
      oaiError = error;
      break;
    }
  }
  if (rows.length)
    return {
      rows,
      error: oaiError ?? (token ? new Error("开放期刊分页达到上限") : undefined),
    };
  try {
    const archiveRows = await fetchOaiJournalArchive(yearFrom, yearTo, parent);
    if (archiveRows.rows.length) return archiveRows;
  } catch (error) {
    if (parent.aborted) throw error;
    if (!oaiError) oaiError = error;
  }
  return { rows: [], error: oaiError };
}

// Positive, edition-specific evidence only. Never infer a schedule from
// archive gaps or a presumed biennial cadence.
export function noEditionEvidence(abbr: string, year: number) {
  if (year !== 2026) return;
  if (abbr === "COLING")
    return "2026 无独立届次 · 第 31 届 https://coling2025.org/ · 第 32 届 https://2027.coling-iccl.org/";
  if (abbr === "NAACL")
    return "2026 无独立届次 · ACL 年度会议清单仅列 EACL、ACL、EMNLP、AACL-IJCNLP · https://2026.aclweb.org/assets/Sponsorship%20brochure%20for%20ACL%202026%20Conferences%20-%202026-04-23.pdf";
}

export async function fetchProceedings(
  abbr: string,
  yearFrom: number,
  yearTo: number,
  signal: AbortSignal,
  directions: Direction[] = [],
  followed: ReadonlySet<string> = new Set(),
) {
  const edition =
    yearFrom === 2026 && yearTo === 2026 && editionProceedingsProvider(abbr);
  if (edition) {
    const page = await (edition === "aaai_icwsm"
      ? readIcwsm(signal)
      : edition === "springer_volume"
        ? readIts(signal)
        : readIcdmProgram(signal));
    if (edition !== "icdm_program")
      await readEditionAbstracts(page.rows, directions, signal);
    return {
      provider: edition,
      candidates: page.rows,
      missing: page.rows.length ? [] : [2026],
      problems: page.problems,
      virtualYears: [],
    };
  }
  const provider = proceedingsProvider(abbr);
  if (!provider) throw new Error("无官方论文集");
  const years: number[] = [];
  for (let year = yearTo; year >= yearFrom; year--) {
    if (!noEditionEvidence(abbr, year)) years.push(year);
  }
  const candidates: CandidatePaper[] = [];
  const missing: number[] = [];
  const problems: string[] = [];
  const virtualYears: number[] = [];
  const volumes =
    provider === "pmlr"
      ? discoverPmlrVolumes(await readIndex(pmlr, signal), abbr)
      : undefined;

  const readYear = async (year: number) => {
    if (provider === "acl_anthology") {
      const volumes = anthologyVolumes(abbr, year);
      if (volumes.length) {
        const pages = await Promise.allSettled(
          volumes.map(async (volume) => {
            const url = acl + "volumes/" + volume + ".xml";
            const options = { timeoutMs: 90_000, accept: "application/xml" };
            const xml = await readText(url, signal, options);
            const page = parseAnthologyVolume(xml, abbr, year, volume);
            if (!page.partial) return page;
            // The same export can be served from a truncated cached response.
            try {
              const retryXml = await readText(url + "?download=1", signal, options);
              const retry = parseAnthologyVolume(retryXml, abbr, year, volume);
              if ((!retry.partial && retry.rows.length) || retry.rows.length > page.rows.length) return retry;
            } catch {
              signal.throwIfAborted();
            }
            return page;
          }),
        );
        signal.throwIfAborted();
        return pages.flatMap((page, index) => {
          if (
            page.status === "fulfilled" &&
            page.value.rows.length &&
            !page.value.partial
          )
            return page.value.rows;
          problems.push(volumes[index] + " 目录未核实或读取不完整");
          return page.status === "fulfilled" ? page.value.rows : [];
        });
      }
      const url =
        abbr === "TACL"
          ? acl + "volumes/" + year + ".tacl-1/"
          : acl + "events/" + abbr.toLowerCase() + "-" + year + "/";
      const html = await readIndex(url, signal);
      if (!/<\/html>\s*$/i.test(html))
        problems.push(`${abbr} ${year} 官方页未读完`);
      return parseAclAnthology(html, abbr, year);
    }
    if (provider === "archive") {
      const url = archive + `archive${year}/proceedings/`;
      const html = await readIndex(url, signal);
      if (!/<\/html>\s*$/i.test(html))
        problems.push(`档案 ${year} 官方页未读完`);
      return parseArchiveProceedings(html, year, url);
    }
    if (provider === "pmlr") {
      const url = volumes?.get(year);
      return url
        ? parsePmlrVolume(await readIndex(url, signal), abbr, year, url)
        : [];
    }
    if (provider === "jmlr") {
      const url = jmlr + "papers/v" + jmlrVolumeForYear(year) + "/";
      return parseJmlrVolume(await readText(url, signal), year, url);
    }
    if (provider === "cvf") {
      const url = cvf + `CVPR${year}?day=all`;
      return parseCvfProceedings(await readText(url, signal), year, url);
    }
    const url = neurips + `paper_files/paper/${year}`;
    const html = await readText(url, signal);
    const rows = parseNeuripsProceedings(html, year, url);
    if (rows.length) return rows;
    const href = html.match(
      /href=["']([^"']*\bmain-conference[^"']*)["']/i,
    )?.[1];
    const main = href && resolveUrl(href, url);
    return main && main.startsWith(neurips)
      ? parseNeuripsProceedings(await readText(main, signal), year, main)
      : [];
  };

  if (provider === "oaj") {
    const page = await fetchOaiJournalRecords(yearFrom, yearTo, signal);
    candidates.push(...page.rows);
    if (!candidates.length && page.error) throw page.error;
    if (page.error)
      problems.push(
        page.error instanceof Error && page.error.message.startsWith("开放期刊")
          ? page.error.message
          : "开放期刊分页未完成",
      );
    const covered = new Set(candidates.map((row) => row.year));
    missing.push(...years.filter((year) => !covered.has(year)));
  } else {
    for (const year of years) {
      signal.throwIfAborted();
      try {
        const rows = await readYear(year);
        if (rows.length) {
          candidates.push(...rows);
          continue;
        }
        problems.push(`${abbr} ${year} 官方页未解析到论文`);
      } catch (error) {
        signal.throwIfAborted();
        const reason =
          error instanceof HttpStatusError
            ? "HTTP " + error.status
            : "读取失败";
        problems.push(`${abbr} ${year} 官方页${reason}`);
      }
      if (provider === "neurips" && year === 2026) {
        try {
          const rows = await fetchNeuripsVirtual(year, signal);
          if (rows.length) {
            virtualYears.push(year);
            candidates.push(...rows);
            problems.push(
              `仅核验虚拟会场论文集候选 https://neurips.cc/virtual/${year}/papers.html`,
            );
            continue;
          }
          problems.push("虚拟会场未解析到论文集候选");
        } catch {
          signal.throwIfAborted();
          problems.push("虚拟会场读取失败");
        }
      }
      missing.push(year);
    }
  }

  if (volumes) {
    // One shared time budget, including failed landing pages. Only visit PMLR links.
    const priority: { row: CandidatePaper; score: number }[] = [];
    for (const [index, row] of candidates.entries()) {
      if (index % 500 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        signal.throwIfAborted();
      }
      const score = coarseFilter(row, directions)?.matches[0]?.strength ?? 0;
      const author = row.authors.some((name) =>
        followed.has(name.toLowerCase()),
      )
        ? 100
        : 0;
      if (score >= 45 || author) priority.push({ row, score: score + author });
    }
    priority.sort((a, b) => b.score - a.score);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    for (const { row } of priority.slice(0, 6)) {
      if (deadline.aborted) break;
      try {
        const landing = await readIndex(row.externalUrl, deadline);
        const abstract = landing.match(
          /<div\b[^>]*\bid=["']abstract["'][^>]*>([\s\S]*?)<\/div>/i,
        )?.[1];
        if (abstract) row.abstract = plain(abstract);
      } catch {
        signal.throwIfAborted();
      }
    }
    signal.throwIfAborted();
  }
  return { candidates, missing, provider, problems, virtualYears };
}
