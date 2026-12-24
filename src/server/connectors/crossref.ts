import { cleanAcademicTitle, cleanAcademicAbstract } from "@/shared/abstract-structure";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { Venue } from "@/shared";
import { isFrontMatter } from "../ai/scorer";
import {
  abortable,
  normalizedPaperCandidate,
  type CandidatePaper,
} from "./types";
import { computeUniqueKey, normalizeDoi } from "./dedupe";

export const PACMHCI_ISSN = "2573-0142";

// Crossref /journals/{issn}. JEDM's registered ISSN has no Crossref feed yet.
// TASLP moved to ISSN 2998-4173 from 2025; keep the legacy print/online ISSNs.
export const journalIssns: Readonly<
  Record<string, string | readonly string[]>
> = {
  "C&E": "0360-1315",
  BJET: "0007-1013",
  TLT: "1939-1382",
  IJAIED: ["1560-4292", "1560-4306"],
  "C&E: AI": "2666-920X",
  JLA: "1929-7750",
  JEDM: "2157-2100",
  JCAL: "0266-4909",
  "L&I": "0959-4752",
  "ETR&D": "1042-1629",
  EAIT: "1360-2357",
  ILE: "1049-4820",
  CHB: ["0747-5632", "1873-7692"],
  TPAMI: "0162-8828",
  AIJ: "0004-3702",
  JMLR: "1532-4435",
  IJCV: "0920-5691",
  TKDE: "1041-4347",
  TOIS: "1046-8188",
  TOCHI: "1073-0516",
  IJHCS: "1071-5819",
  VLDBJ: "1066-8888",
  TKDD: "1556-4681",
  TWEB: "1559-1131",
  IPM: "0306-4573",
  "Inf. Sci.": "0020-0255",
  DKE: "0169-023X",
  DMKD: "1384-5810",
  KAIS: "0219-1377",
  JASIST: "2330-1635",
  JWS: "1570-8268",
  TNNLS: "2162-237X",
  TAC: "1949-3045",
  TCYB: "2168-2267",
  TFS: "1063-6706",
  TASLP: ["2329-9290", "2329-9304", "2998-4173"],
  CL: "0891-2017",
  TACL: "2307-387X",
  MLJ: "0885-6125",
  "Neural Networks": "0893-6080",
  PR: "0031-3203",
  KBS: "0950-7051",
  ESWA: "0957-4174",
  EAAI: "0952-1976",
  "Inf. Fusion": "1566-2535",
};

export function journalIssnsFor(abbr: string): string[] {
  const value = journalIssns[abbr];
  if (!value) return [];
  return typeof value === "string" ? [value] : [...value];
}

const BANNED_VENUE_PATTERN =
  /\b(?:research\s*square|researchsquare|preprints?\.org|figshare|ssrn|osf(?:\s*preprints?)?|zenodo|authorea|techrxiv|medrxiv|biorxiv|psyarxiv|edarxiv)\b/i;

const BANNED_HOSTNAMES = [
  "researchsquare.com",
  "preprints.org",
  "figshare.com",
  "ssrn.com",
  "osf.io",
  "zenodo.org",
  "authorea.com",
  "techrxiv.org",
  "medrxiv.org",
  "biorxiv.org",
  "psyarxiv.com",
  "edarxiv.org",
] as const;

const BANNED_DOI_OR_URL_PATTERN =
  /(?:10\.21203\/rs\.|10\.20944\/preprints|10\.6084\/m9\.figshare|10\.2139\/ssrn|10\.31219\/osf\.io|10\.5281\/zenodo|10\.22541\/au\.|10\.36227\/techrxiv|10\.1101\/|10\.35542\/osf\.io|10\.31234\/osf\.io)/i;

export function isBannedHostOrVenue(
  rawVenue?: string | null,
  url?: string | null,
): boolean {
  if (rawVenue && BANNED_VENUE_PATTERN.test(rawVenue)) return true;
  if (!url) return false;
  if (BANNED_DOI_OR_URL_PATTERN.test(url)) return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (
      BANNED_HOSTNAMES.some(
        (banned) => host === banned || host.endsWith("." + banned),
      )
    ) {
      return true;
    }
  } catch {
    if (BANNED_VENUE_PATTERN.test(url)) return true;
  }
  return false;
}

const mailto = process.env.CROSSREF_MAILTO?.trim();
const headers = {
  "User-Agent": mailto ? "Folio/4.0 (mailto:" + mailto + ")" : "Folio/4.0",
  Accept: "application/json",
};
// Share four polite-pool slots between patrol, backfill and enrichment to
// avoid head-of-line blocking behind slow queries while strictly honoring
// advertised rate limits via global request spacing.
const slots = Array.from({ length: 4 }, () => Promise.resolve());
let slot = 0;
let spacing = 100;
let nextStart = 0;
const CROSSREF_REQUEST_TIMEOUT_MS = 12_000;
export function crossrefRequest(
  path: string,
  params: Record<string, string>,
  signal: AbortSignal,
  onResize?: (rows: number) => void,
): Promise<unknown> {
  const url = new URL("https://api.crossref.org/" + path);
  url.search = new URLSearchParams({ ...params, ...(mailto ? { mailto } : {}) }).toString();
  const index = slot++ % slots.length;
  const run = slots[index]!.then(async () => {
    signal.throwIfAborted();
    const fast = process.env.NODE_ENV === "test" || !!process.env.VITEST;
    const backoff = [800, 2000];
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      if (!fast) {
        const start = Math.max(Date.now(), nextStart);
        nextStart = start + spacing;
        if (start > Date.now())
          await sleep(start - Date.now(), undefined, { signal });
      }
      const deadline = AbortSignal.any([
        signal,
        AbortSignal.timeout(CROSSREF_REQUEST_TIMEOUT_MS),
      ]);
      let retryable = true;
      try {
        return await abortable(deadline, async () => {
          const res = await fetch(url.toString(), {
            signal: deadline,
            headers,
          });
          const rate = Number(res.headers.get("x-rate-limit-limit"));
          if (rate > 0) spacing = Math.max(20, Math.ceil(1000 / rate));
          if (!res.ok) {
            void res.body?.cancel().catch(() => {});
            retryable = res.status === 429 || res.status >= 500;
            throw new Error("Crossref HTTP " + res.status);
          }
          return (await res.json()).message as unknown;
        });
      } catch (error) {
        signal.throwIfAborted();
        if (
          !retryable ||
          attempt >= backoff.length ||
          error instanceof SyntaxError
        )
          throw error;
        const timeout =
          deadline.aborted ||
          (error instanceof Error &&
            /time(?:d ?out|out)|abort/i.test(error.name + " " + error.message));
        if (timeout && Number(url.searchParams.get("rows")) > 25) {
          url.searchParams.set("rows", "25");
          onResize?.(25);
        }
        if (!fast) await sleep(backoff[attempt]!, undefined, { signal });
      }
    }
  });
  slots[index] = run.then(
    () => {},
    () => {},
  );
  return abortable(signal, () => run);
}

const parts = z
  .object({ "date-parts": z.array(z.array(z.number())) })
  .nullish();
const work = z.object({
  DOI: z.string(),
  URL: z.string().optional(),
  title: z.array(z.string()),
  "container-title": z.array(z.string()).default([]),
  ISSN: z.array(z.string()).default([]),
  issue: z.union([z.string(), z.int()]).transform(String).optional(),
  volume: z.union([z.string(), z.int()]).transform(String).optional(),
  publisher: z.string().optional(),
  type: z.string().optional(),
  abstract: z.string().optional(),
  "published-print": parts,
  "published-online": parts,
  issued: parts,
  "is-referenced-by-count": z.number().optional(),
  author: z
    .array(
      z.object({
        given: z.string().optional(),
        family: z.string().optional(),
        name: z.string().optional(),
        sequence: z.string().optional(),
        ORCID: z.string().optional(),
        affiliation: z
          .array(z.object({ name: z.string().optional() }))
          .optional(),
        corresponding: z.boolean().optional(),
        "is-corresponding": z.boolean().optional(),
      }),
    )
    .default([]),
});
const fields = Object.keys(work.shape).join(",");
type Work = z.infer<typeof work>;
const plain = cleanAcademicTitle;
function publication(item: Work, range?: Options) {
  let year: number | undefined;
  let hasFullDate = false;
  for (const field of [
    item["published-print"],
    item["published-online"],
    item.issued,
  ]) {
    const [y, m, d] = field?.["date-parts"][0] ?? [];
    if (!y || y < 1000 || y > 9999) continue;
    year ??= y;
    const day = [
      y,
      String(m).padStart(2, "0"),
      String(d).padStart(2, "0"),
    ].join("-");
    if (z.iso.date().safeParse(day).success) {
      hasFullDate = true;
      if (range && (day < range.fromDate || day > range.untilDate)) continue;
      return { year: y, publishedAt: day };
    }
  }
  if (hasFullDate) return {};
  return { year, publishedAt: year?.toString() };
}

export function parseCrossrefWork(raw: unknown): CandidatePaper | undefined {
  const item = work.safeParse(raw).data;
  if (!item) return;
  return candidateFromWork(item);
}

function candidateFromWork(
  item: Work,
  range?: Options,
): CandidatePaper | undefined {
  const title = plain(item.title[0] ?? "");
  const doi = normalizeDoi(item.DOI);
  if (!title || isFrontMatter(title) || !doi || !/^10\.\d{4,9}\/.+/.test(doi))
    return;
  const externalUrl = "https://doi.org/" + doi;
  const containers = item["container-title"].map(plain);
  if (
    item.type === "posted-content" ||
    isBannedHostOrVenue(containers.join(" "), externalUrl) ||
    isBannedHostOrVenue(item.publisher, item.URL)
  )
    return;
  const authorProfiles = item.author
    .map((a, i) => {
      const last = i === item.author.length - 1;
      return {
        name: plain(a.name || [a.given, a.family].filter(Boolean).join(" ")),
        orcid: a.ORCID ?? null,
        affiliation: a.affiliation?.[0]?.name ?? null,
        position: a.sequence === "first" ? "first" : last ? "last" : "middle",
        isCorresponding: a.corresponding ?? a["is-corresponding"] ?? last,
      };
    })
    .filter((a) => a.name);
  return normalizedPaperCandidate.safeParse({
    title,
    doi,
    externalUrl,
    uniqueKey: computeUniqueKey({ doi }),
    ...publication(item, range),
    authors: authorProfiles.map((a) => a.name),
    authorProfiles,
    venueFullName: containers[0],
    citationCount: item["is-referenced-by-count"],
    abstract: item.abstract ? cleanAcademicAbstract(item.abstract) : undefined,
    rawSource: "crossref",
  }).data;
}

export function venueIssns(v: VenueMeta) {
  const explicit=v.connectorConfig?.issn;
  if(typeof explicit==="string"&&/^\d{4}-\d{3}[\dX]$/.test(explicit))return [explicit];
  return v.connectorConfig?.byTitle ? [] : journalIssnsFor(v.abbr);
}

type VenueMeta = Pick<Venue, "abbr" | "fullName"> & {
  connectorConfig?: Venue["connectorConfig"];
  rankValue?: string | null;
};
type Options = {
  query?: string;
  fromDate: string;
  untilDate: string;
  rows?: number;
  offset?: number;
  maxPages?: number;
  onResize?: (rows: number) => void;
  onPage?: (scanned: number, total?: number) => void;

  sort?: "relevance" | "published" | "is-referenced-by-count";
  prefix?: string;
  preferPrefix?: boolean;
  conferenceQueryAs?: "container-title" | "bibliographic" | "both";
  signal?: AbortSignal;
};
function normalize(name: string) {
  return plain(name)
    .toLowerCase()
    .replace(/@/g, " at ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
const aliases: Record<string, string[]> = {
  IUI: [
    "International Conference on Intelligent User Interfaces",
    "ACM International Conference on Intelligent User Interfaces",
  ],
  UMAP: ["ACM Conference on User Modeling Adaptation and Personalization"],
  RecSys: ["ACM Conference on Recommender Systems"],
  IJCAI: ["International Joint Conference on Artificial Intelligence"],
  CVPR: [
    "IEEE CVF Conference on Computer Vision and Pattern Recognition",
    "IEEE Conference on Computer Vision and Pattern Recognition",
  ],
  ICDE: ["IEEE International Conference on Data Engineering"],
  ICALT: [
    "IEEE International Conference on Advanced Learning Technologies",
    "International Conference on Advanced Learning Technologies",
  ],
  AIED: [
    "International Conference on Artificial Intelligence in Education",
    "Artificial Intelligence in Education",
  ],
  AAAI: ["AAAI Conference on Artificial Intelligence", "AAAI"],
  "L@S": ["ACM Conference on Learning at Scale", "Learning at Scale"],
  "ACM MM": ["ACM International Conference on Multimedia", "ACM Multimedia"],
  CSCW: [
    "Proceedings of the ACM on Human-Computer Interaction",
    "ACM on Human Computer Interaction",
    "ACM Conference on Computer Supported Cooperative Work",
    "ACM on Human Computer Interaction CSCW",
  ],
  UIST: [
    "ACM Symposium on User Interface Software and Technology",
    "Annual ACM Symposium on User Interface Software and Technology",
  ],
  CIKM: ["ACM Conference on Information and Knowledge Management"],
  WSDM: [
    "ACM International Conference on Web Search and Data Mining",
    "International Conference on Web Search and Data Mining",
  ],
  SIGIR: [
    "ACM SIGIR Conference on Research and Development in Information Retrieval",
  ],
  ITS: [
    "International Conference on Intelligent Tutoring Systems",
    "Intelligent Tutoring Systems",
  ],
  EDM: [
    "International Conference on Educational Data Mining",
    "Educational Data Mining",
  ],
  AAMAS: [
    "International Conference on Autonomous Agents and Multiagent Systems",
    "International Joint Conference on Autonomous Agents and Multiagent Systems",
    "Adaptive Agents and Multi-Agent Systems",
  ],
  ICWSM: [
    "International AAAI Conference on Web and Social Media",
    "International Conference on Web and Social Media",
    "AAAI Conference on Web and Social Media",
  ],
  "ECML-PKDD": [
    "Machine Learning and Knowledge Discovery in Databases",
    "Machine Learning and Knowledge Discovery in Databases Research Track",
    "Machine Learning and Knowledge Discovery in Databases Applied Data Science Track",
    "ECML PKDD",
    "European Conference on Machine Learning and Knowledge Discovery in Databases",
    "European Conference on Machine Learning and Principles and Practice of Knowledge Discovery in Databases",
  ],
  ICDM: [
    "IEEE International Conference on Data Mining",
    "International Conference on Data Mining",
  ],
  ICLR: [
    "International Conference on Learning Representations",
    "International Conference on Learning Representations ICLR",
  ],
  EMNLP: [
    "Conference on Empirical Methods in Natural Language Processing",
    "Empirical Methods in Natural Language Processing",
  ],
  ACL: [
    "Annual Meeting of the Association for Computational Linguistics",
    "Association for Computational Linguistics",
  ],
  NAACL: [
    "Conference of the North American Chapter of the Association for Computational Linguistics",
    "North American Chapter of the Association for Computational Linguistics",
  ],
  COLING: ["International Conference on Computational Linguistics"],
  KDD: [
    "ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
    "ACM SIGKDD International Conference on Knowledge Discovery and Data Mining",
    "SIGKDD",
  ],
  LAK: ["Learning Analytics and Knowledge", "International Conference on Learning Analytics and Knowledge","International Learning Analytics and Knowledge Conference"],
  CHI: ["CHI Conference on Human Factors in Computing Systems"],
  WWW: [
    "ACM Web Conference",
    "The Web Conference",
    "International World Wide Web Conference",
  ],
  NeurIPS: ["Advances in Neural Information Processing Systems"],
};

type PublisherQueryConfig = {
  prefix: string;
  queries: string[];
};

const publisherQueries: Readonly<Record<string, PublisherQueryConfig>> = {
  KDD: { prefix: "10.1145", queries: ["SIGKDD", "Knowledge Discovery and Data Mining"] },
  RecSys: { prefix: "10.1145", queries: ["RecSys", "Recommender Systems"] },
  CSCW: {
    prefix: "10.1145",
    queries: [
      "CSCW",
      "Computer-Supported Cooperative Work",
      "Human-Computer Interaction",
    ],
  },
  CHI: {
    prefix: "10.1145",
    queries: [
      "CHI Conference on Human Factors in Computing Systems",
      "Human Factors in Computing Systems",
    ],
  },
  UIST: { prefix: "10.1145", queries: ["User Interface Software and Technology"] },
  IUI: { prefix: "10.1145", queries: ["Intelligent User Interfaces"] },
  UMAP: {
    prefix: "10.1145",
    queries: ["User Modeling Adaptation and Personalization"],
  },
  SIGIR: {
    prefix: "10.1145",
    queries: ["SIGIR", "Research and Development in Information Retrieval"],
  },
  CIKM: { prefix: "10.1145", queries: ["CIKM", "Information and Knowledge Management"] },
  WSDM: { prefix: "10.1145", queries: ["Web Search and Data Mining"] },
  WWW: {
    prefix: "10.1145",
    queries: ["Web Conference", "World Wide Web Conference"],
  },
  "ACM MM": {
    prefix: "10.1145",
    queries: ["ACM Multimedia", "International Conference on Multimedia"],
  },
  "L@S": { prefix: "10.1145", queries: ["Learning at Scale", "Learning @ Scale"] },
  LAK: { prefix: "10.1145", queries: ["Learning Analytics and Knowledge"] },
  AIED: { prefix: "10.1007", queries: ["Artificial Intelligence in Education"] },
  ITS: { prefix: "10.1007", queries: ["Intelligent Tutoring Systems"] },
  "ECML-PKDD": {
    prefix: "10.1007",
    queries: [
      "Machine Learning and Knowledge Discovery in Databases",
      "ECML PKDD",
    ],
  },
  ICDM: {
    prefix: "10.1109",
    queries: [
      "International Conference on Data Mining",
      "IEEE International Conference on Data Mining",
    ],
  },
  EMNLP: {
    prefix: "10.18653",
    queries: [
      "Empirical Methods in Natural Language Processing",
      "EMNLP",
    ],
  },
  ACL: {
    prefix: "10.18653",
    queries: ["Association for Computational Linguistics"],
  },
  ICDE: {
    prefix: "10.1109",
    queries: ["International Conference on Data Engineering", "Data Engineering"],
  },
  ICALT: { prefix: "10.1109", queries: ["Advanced Learning Technologies"] },
  CVPR: {
    prefix: "10.1109",
    queries: ["Computer Vision and Pattern Recognition"],
  },
};

type ConferenceVariant = {
  query: string;
  prefix?: string;
  conferenceQueryAs?: Options["conferenceQueryAs"];
};

function conferenceVariants(
  venue: VenueMeta,
  preferPrefix = false,
): ConferenceVariant[] {
  const primary = aliases[venue.abbr]?.[0] ?? venue.fullName;
  const baseVariant: ConferenceVariant = { query: primary };
  const config = publisherQueries[venue.abbr];
  if (!config) return [baseVariant];
  const prefixVariants: ConferenceVariant[] = [];
  const seen = new Set<string>();
  for (const query of config.queries) {
    const key = normalize(query);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    prefixVariants.push({
      query,
      prefix: config.prefix,
      conferenceQueryAs: "both",
    });
  }
  if (preferPrefix && prefixVariants.length > 0) {
    return [...prefixVariants, baseVariant];
  }
  return [
    baseVariant,
    ...prefixVariants.filter((v) => normalize(v.query) !== normalize(primary)),
  ];
}
function matchesConference(container: string, venue: VenueMeta) {
  const name = normalize(container);
  if (
    /\b(workshops?|companion|adjunct|posters?|journal|symposium on workshops)\b/.test(
      name,
    )
  )
    return false;
  const core = name
    .replace(/^proceedings of (?:the )?/, "")
    .replace(/^lak\d+ /, "")
    .replace(
      /\b(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety) )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth|fortieth|fiftieth|sixtieth|seventieth|eightieth|ninetieth|hundredth)\b */g,
      "",
    )
    .replace(/^(?:\d{4} |\d+(?:th|nd|st|rd) )+/, "")
    .replace(/^(acm|ieee) \d+(?:th|nd|st|rd) /, "$1 ")
    .replace(/ (?:v |vol |volume )?\d+$/, "")
    .trim();
  const names = [
    venue.fullName,
    venue.abbr,
    ...(aliases[venue.abbr] ?? []),
  ].map(normalize);
  return names.some((n) => {
    if (!n) return false;
    if (
      core === n ||
      core === n + " " + normalize(venue.abbr) ||
      core === normalize(venue.abbr) + " " + n
    ) {
      return true;
    }
    // LNCS / IEEE volumes often append a subtitle or acronym to the exact
    // conference title (e.g. "… Databases. Research Track" or "… (ICDM)").
    return n.split(" ").length >= 3 && core.startsWith(n + " ");
  });
}

function conferenceHit(item: Work, venue: VenueMeta) {
  if (venue.abbr === "EDM") {
    return item["container-title"].some(
      (container) =>
        item.type === "proceedings-article" &&
        /\beducational data mining\b/.test(normalize(container)) &&
        matchesConference(container, venue),
    );
  }
  if (venue.abbr === "CSCW") {
    if (item["container-title"].some(name => /\b(?:companion|adjunct|workshops?)\b/.test(normalize(name))))
      return false;
    const pacmhci =
      item.ISSN.includes(PACMHCI_ISSN) ||
      (!item.ISSN.length &&
        item["container-title"].some((c) =>
          /^(?:proceedings of the )?acm on human computer interaction$/.test(
            normalize(c),
          ),
        ));
    if (pacmhci) {
      if (item.type && item.type !== "journal-article") return false;
      const issue = item.issue?.trim();
      if (item.title.some(title => /^PACMHCI\b.*\beditorial\b/i.test(plain(title)))) return false;
      // The CSCW proceedings index corroborates these issue numbers.
      // https://hcirxiv.org/venues/cscw/
      // DBLP additionally lists 10(5), whose Crossref DOI set matches MobileHCI.
      // https://hcirxiv.org/volumes/2026.pacm-mhci/
      if (item.volume === "10" && /^(2|6)$/.test(issue ?? "")) return true;
      if (item.volume === "9" && /^(2|7)$/.test(issue ?? "")) return true;
      return /^cscw\d*$/i.test(issue || item.volume?.trim() || "");
    }
    // A conflicting ISSN must not fall through to the generic PACMHCI alias.
    if (
      item["container-title"].some((c) =>
        /acm on human computer interaction/.test(normalize(c)),
      )
    )
      return false;
  }
  return item["container-title"].some((container) => {
    if (!matchesConference(container, venue)) return false;
    if (
      !item.type ||
      item.type === "proceedings-article" ||
      item.type === "book-chapter"
    )
      return true;
    if (item.type !== "journal-article") return false;
    const name = normalize(container);
    return (
      (venue.abbr === "AAAI" &&
        name.includes("aaai conference on artificial intelligence")) ||
      (venue.abbr === "CSCW" &&
        name.includes("acm on human computer interaction"))
    );
  });
}

async function search(
  path: string,
  venues: VenueMeta[],
  options: Options,
  conference?: string,
  issns?: string[],
) {
  const {
    fromDate,
    untilDate,
    query,
    rows = 100,
    signal = AbortSignal.timeout(90_000),
  } = options;
  const conferenceTypes =
    conference &&
    !issns?.includes(PACMHCI_ISSN) &&
    venues.every((v) => v.abbr !== "AAAI" && v.abbr !== "CSCW")
      ? ["type:proceedings-article", "type:book-chapter"]
      : [];
  const filter = [
    ...(options.prefix ? ["prefix:" + options.prefix] : []),
    ...conferenceTypes,
    "from-pub-date:" + fromDate,
    "until-pub-date:" + untilDate,
    ...(issns ?? []).map((s) => "issn:" + s),
  ].join(",");
  const params: Record<string, string> = {
    filter,
    rows: String(rows),
    ...(options.offset ? { offset: String(options.offset) } : {}),
    select: fields,
    sort: options.sort ?? (query ? "relevance" : "published"),
  };
  if (!conference && !issns?.length && venues.length===1 && venues[0]?.connectorConfig?.byTitle)
    params["query.container-title"]=venues[0].fullName;
  if (!conference && query) {
    params["query.title"] = query;
  }
  if (conference && !issns?.includes(PACMHCI_ISSN)) {
    const mode = options.conferenceQueryAs ?? "container-title";
    if (mode === "container-title") {
      if (query) params["query.bibliographic"] = query;
      params["query.container-title"] = conference;
    } else if (mode === "bibliographic") {
      params["query.bibliographic"] = conference;
    } else {
      params["query.bibliographic"] = conference;
      params["query.container-title"] = conference;
    }
  }
  const msg = await crossrefRequest(path, params, signal, options.onResize);
  const { items, "total-results": total } = z
    .object({
      items: z.array(z.unknown()),
      "total-results": z.number().optional(),
    })
    .parse(msg);
  options.onPage?.(items.length, total);
  const results: CandidatePaper[] = [];
  for (const raw of items) {
    const item = work.safeParse(raw).data;
    if (!item || (!conference && item.type && item.type !== "journal-article"))
      continue;
    const venue = venues.find((v) =>
      conference
        ? conferenceHit(item, v)
        : venueIssns(v).some((issn) => item.ISSN.includes(issn)) ||
          ((!item.ISSN.length || v.connectorConfig?.byTitle === true) &&
            item["container-title"].some(
              (c) => normalize(c) === normalize(v.fullName),
            )),
    );
    if (!venue) continue;
    const row = candidateFromWork(item, options);
    if (!row?.year) continue;
    const date = row.publishedAt ?? String(row.year);
    if (
      date < fromDate.slice(0, date.length) ||
      date > untilDate.slice(0, date.length)
    )
      continue;
    results.push({
      ...row,
      venueAbbr: venue.abbr,
      venueFullName: venue.fullName,
      venueTier: venue.rankValue ?? null,
    });
  }
  return results;
}
export function fetchCrossrefJournalWorks(
  issn: string,
  meta: VenueMeta,
  options: Options,
) {
  return search(
    "journals/" + encodeURIComponent(issn) + "/works",
    [meta],
    options,
  );
}
export function fetchCrossrefConferenceWorks(
  venueName: string,
  meta: VenueMeta,
  options: Options & { query: string },
) {
  return search("works", [meta], options, venueName).then(async (primary) => {
    if (primary.length) return primary;
    for (const variant of conferenceVariants(meta)) {
      if (normalize(variant.query) === normalize(venueName)) continue;
      const results = await search(
        "works",
        [meta],
        {
          ...options,
          ...(variant.prefix ? { prefix: variant.prefix } : {}),
          conferenceQueryAs: variant.conferenceQueryAs ?? "both",
        },
        variant.query,
      );
      if (results.length) return results;
    }
    return primary;
  });
}
export function fetchCrossrefJournals(venues: VenueMeta[], options: Options) {
  const mapped = venues.filter((v) => venueIssns(v).length);
  if (!mapped.length) return Promise.resolve([]);
  if (mapped.length === 1) {
    const issns = venueIssns(mapped[0]!);
    if (issns.length === 1)
      return fetchCrossrefJournalWorks(issns[0]!, mapped[0]!, options);
    return search("works", [mapped[0]!], options, undefined, issns);
  }
  return search(
    "works",
    mapped,
    options,
    undefined,
    mapped.flatMap((v) => venueIssns(v)),
  );
}

export function fetchCrossrefConferences(
  venues: VenueMeta[],
  options: Options & { query: string },
) {
  if (!venues.length) return Promise.resolve([]);
  if (venues.length === 1)
    return fetchCrossrefConferenceWorks(
      aliases[venues[0]!.abbr]?.[0] ?? venues[0]!.fullName,
      venues[0]!,
      options,
    );
  return search("works", venues, options, venues.map((v) => v.abbr).join(" "));
}

/** Keep raw scan counts separate from validated container/ISSN matches. */
export async function fetchCrossrefVenueSweep(venue: Venue, options: Options) {
  const journal = venue.kind === "journal";
  const issns = venueIssns(venue);
  if (journal && !issns.length && !venue.connectorConfig?.byTitle) throw new Error("Crossref 缺少期刊 ISSN");
  let rows = options.rows ?? 100;
  const candidates: CandidatePaper[] = [];
  let scanned = 0;
  let interruption: unknown;
  let totalReported: number | undefined;
  // Crossref offsets stop at 10,000. Also bound requests if it returns tiny
  // pages, or the fuzzy conference search is mostly unrelated containers.
  const variants: ConferenceVariant[] = journal
    ? [{ query: "" }]
    : conferenceVariants(venue, Boolean(options.preferPrefix));
  const singleYear =
    options.fromDate.slice(0, 4) === options.untilDate.slice(0, 4);
  for (const variant of variants) {
    let offset = 0;
    let expected: number | undefined;
    let zeroMatchPages = 0;
    const pacmhci = venue.abbr === "CSCW" && !variant.prefix;
    const maxPages =
      options.maxPages ?? (journal || pacmhci || singleYear ? 100 : 20);
    for (let index = 0; index < maxPages; index++) {
      let count = 0;
      const page: Options = {
        ...options,
        sort: journal ? "published" : "relevance",
        rows,
        offset,
        ...(variant.prefix ? { prefix: variant.prefix } : {}),
        ...(variant.conferenceQueryAs
          ? { conferenceQueryAs: variant.conferenceQueryAs }
          : {}),
        onResize: (size) => {
          rows = size;
        },
        onPage: (n, total) => {
          count = n;
          scanned += n;
          offset += n;
          if (total !== undefined) expected = Math.max(expected ?? 0, total);
        },
      };
      try {
        const results = journal
          ? issns.length === 1
            ? await fetchCrossrefJournalWorks(issns[0]!, venue, page)
            : await search("works", [venue], page, undefined, issns)
          : await search(
              "works",
              [venue],
              page,
              variant.query,
              pacmhci ? [PACMHCI_ISSN] : undefined,
            );
        candidates.push(...results);
        if (!journal && !pacmhci) {
          if (results.length > 0) zeroMatchPages = 0;
          else if (count > 0) zeroMatchPages++;
        }
      } catch (error) {
        options.signal?.throwIfAborted();
        interruption = error;
        break;
      }
      // Only raw pagination signals can establish exhaustion. A page with
      // zero validated conference matches may still precede valid records,
      // but two consecutive irrelevant pages indicate a noisy query variant.
      if (expected === undefined ? count < rows : offset >= expected) break;
      if (!journal && !pacmhci && zeroMatchPages >= 2) break;
      if (!count || offset >= 10_000 || index + 1 === maxPages) {
        interruption = new Error(
          count ? "Crossref 分页达到上限" : "Crossref 分页提前中断",
        );
        break;
      }
    }
    totalReported = expected;
    if (
      candidates.length ||
      (interruption instanceof Error &&
        /HTTP (401|403|429)/.test(interruption.message))
    )
      break;
  }
  if (interruption && !scanned) throw interruption;
  return { candidates, scanned, totalReported, partial: !!interruption, error: interruption };
}
