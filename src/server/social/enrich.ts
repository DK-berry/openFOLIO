import { eq, sql, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";
import type { RadarItem } from "@/shared/domain";
import type { HarvestedScholar } from "@/shared/v4";
import type { Repository } from "../db";
import { scholarKey, scholarLinksInput } from "@/shared/v6";
import { patchScholar } from "./profiles";
import { scholars, deletedScholars } from "../db/schema";
import {
  fetchOpenAlexAuthorProfile,
  openAlexId,
  readCachedAuthor,
} from "./openalex-authors";

const ORCID_PATTERN = /(\d{4}-\d{4}-\d{4}-\d{3}[\dXx])/;

export function orcidIdFrom(value?: string | null) {
  return value?.match(ORCID_PATTERN)?.[1]?.toUpperCase();
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function validHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:"
      ? trimmed
      : null;
  } catch {
    return null;
  }
}

function normalizeId(input: string) {
  const parsed = scholarKey.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

async function fetchJson(
  url: string,
  timeoutMs = 6000,
): Promise<unknown | undefined> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 Folio/4.0",
      },
    });
    if (!response.ok) return undefined;
    return await response.json();
  } catch {
    return undefined;
  }
}

type ProfileLinks = {
  homepageUrl: string | null;
  googleScholarUrl: string | null;
  dblpUrl: string | null;
};

async function resolveOrcidLinks(orcidId: string): Promise<ProfileLinks> {
  const raw = await fetchJson(
    "https://pub.orcid.org/v3.0/" +
      encodeURIComponent(orcidId) +
      "/researcher-urls",
  );
  const root = record(raw);
  const list = root?.["researcher-url"] ?? root?.["researcher-urls"];
  const links: ProfileLinks = {
    homepageUrl: null,
    googleScholarUrl: null,
    dblpUrl: null,
  };
  if (!Array.isArray(list)) return links;
  for (const entry of list) {
    const row = record(entry);
    if (!row) continue;
    const nested = record(row.url);
    const url =
      validHttpUrl(nested?.value) ??
      validHttpUrl(row.url) ??
      validHttpUrl(row["url-name"]);
    if (!url) continue;
    if (/scholar\.google\./i.test(url)) {
      links.googleScholarUrl ??= url;
    } else if (/dblp\.org/i.test(url)) {
      links.dblpUrl ??= url;
    } else {
      links.homepageUrl ??= url;
    }
  }
  return links;
}

function claimValues(claims: Record<string, unknown>, property: string) {
  const entries = claims[property];
  if (!Array.isArray(entries)) return [];
  const values: string[] = [];
  for (const entry of entries) {
    const mainsnak = record(record(entry)?.mainsnak);
    const datavalue = record(mainsnak?.datavalue);
    const value = datavalue?.value;
    if (typeof value === "string" && value.trim()) values.push(value.trim());
    else {
      const nested = record(value);
      if (typeof nested?.id === "string" && nested.id.trim()) {
        values.push(nested.id.trim());
      }
    }
  }
  return values;
}

function firstEntityClaims(raw: unknown) {
  const entities = record(record(raw)?.entities);
  if (!entities) return undefined;
  for (const entity of Object.values(entities)) {
    const claims = record(record(entity)?.claims);
    if (claims) return claims;
  }
  return undefined;
}

function claimsToLinks(claims: Record<string, unknown>): ProfileLinks {
  const official = claimValues(claims, "P856")
    .map(validHttpUrl)
    .find((value): value is string => Boolean(value));
  const scholarId = claimValues(claims, "P1960")[0];
  let googleScholarUrl: string | null = null;
  if (scholarId) {
    const direct = validHttpUrl(scholarId);
    googleScholarUrl =
      direct && /scholar\.google\./i.test(direct)
        ? direct
        : "https://scholar.google.com/citations?user=" +
          encodeURIComponent(scholarId);
  }
  const dblpId = claimValues(claims, "P2456")[0];
  let dblpUrl: string | null = null;
  if (dblpId) {
    const direct = validHttpUrl(dblpId);
    dblpUrl =
      direct && /dblp\.org/i.test(direct)
        ? direct
        : "https://dblp.org/pid/" +
          dblpId.replace(/^\/+|\/+$/g, "") +
          (dblpId.endsWith(".html") ? "" : ".html");
  }
  return {
    homepageUrl: official ?? null,
    googleScholarUrl,
    dblpUrl,
  };
}

async function fetchWikidataLinks(
  wikipediaUrl?: string,
  orcidId?: string,
): Promise<ProfileLinks> {
  const empty: ProfileLinks = {
    homepageUrl: null,
    googleScholarUrl: null,
    dblpUrl: null,
  };
  if (wikipediaUrl) {
    const qid = /^\/?Q\d+$/i.test(wikipediaUrl)
      ? wikipediaUrl.replace(/^\//, "").toUpperCase()
      : undefined;
    const title = qid
      ? undefined
      : wikipediaUrl.match(/\/wiki\/([^?#]+)/i)?.[1];
    if (qid || title) {
      const url = new URL("https://www.wikidata.org/w/api.php");
      url.searchParams.set("action", "wbgetentities");
      url.searchParams.set("props", "claims|sitelinks");
      url.searchParams.set("format", "json");
      if (qid) url.searchParams.set("ids", qid);
      else {
        url.searchParams.set("sites", "enwiki");
        url.searchParams.set(
          "titles",
          decodeURIComponent(title!).replace(/_/g, " "),
        );
      }
      const claims = firstEntityClaims(await fetchJson(url.toString()));
      if (claims) return claimsToLinks(claims);
    }
  }
  if (orcidId) {
    const search = new URL("https://www.wikidata.org/w/api.php");
    search.searchParams.set("action", "query");
    search.searchParams.set("list", "search");
    search.searchParams.set("srsearch", "haswbstatement:P496/" + orcidId);
    search.searchParams.set("srlimit", "1");
    search.searchParams.set("format", "json");
    const raw = await fetchJson(search.toString());
    const direct = firstEntityClaims(raw);
    if (direct) return claimsToLinks(direct);
    const hits = record(record(raw)?.query)?.search;
    const title = Array.isArray(hits) ? record(hits[0])?.title : undefined;
    const target =
      typeof title === "string" && /^Q\d+$/i.test(title)
        ? title.toUpperCase()
        : undefined;
    const urls = [
      target
        ? (() => {
            const url = new URL("https://www.wikidata.org/w/api.php");
            url.searchParams.set("action", "wbgetentities");
            url.searchParams.set("ids", target);
            url.searchParams.set("props", "claims");
            url.searchParams.set("format", "json");
            return url.toString();
          })()
        : null,
      (() => {
        const url = new URL("https://www.wikidata.org/w/api.php");
        url.searchParams.set("action", "wbgetentities");
        url.searchParams.set("sites", "enwiki");
        url.searchParams.set("titles", orcidId);
        url.searchParams.set("props", "claims");
        url.searchParams.set("format", "json");
        return url.toString();
      })(),
    ].filter((value): value is string => Boolean(value));
    for (const url of urls) {
      const claims = firstEntityClaims(await fetchJson(url));
      if (claims) return claimsToLinks(claims);
    }
  }
  return empty;
}

function prefer(found: string | null, current: string | null, force: boolean) {
  return found && (force || !current) ? found : current;
}

export async function enrichScholarLinks(
  repo: Repository,
  input: string,
  options: { force?: boolean } = {},
) {
  const id = normalizeId(input);
  if (!id) return undefined;
  const current = repo.db
    .select()
    .from(scholars)
    .where(eq(scholars.openAlexId, id))
    .get();
  if (!current) return undefined;
  // Offline mode must never throw or issue network calls.
  if (id.startsWith("manual:") || process.env.FOLIO_DISABLE_LLM === "1")
    return current;

  const force = options.force === true;
  const profile = await fetchOpenAlexAuthorProfile(id);

  let orcid = current.orcid ?? null;
  const lockedOrcid = current.manualFields.includes("orcid");
  if (!lockedOrcid && profile?.orcid && (!orcid || force))
    orcid = profile.orcid;
  const orcidId = orcidIdFrom(orcid);

  let homepageUrl = current.homepageUrl ?? null;
  let googleScholarUrl = current.googleScholarUrl ?? null;
  let dblpUrl = current.dblpUrl ?? null;

  if (orcidId) {
    const fromOrcid = await resolveOrcidLinks(orcidId);
    homepageUrl = prefer(fromOrcid.homepageUrl, homepageUrl, force);
    googleScholarUrl = prefer(
      fromOrcid.googleScholarUrl,
      googleScholarUrl,
      force,
    );
    dblpUrl = prefer(fromOrcid.dblpUrl, dblpUrl, force);
  }

  if (
    (profile?.wikipediaUrl || orcidId) &&
    (!homepageUrl || !googleScholarUrl)
  ) {
    const fromWikidata = await fetchWikidataLinks(
      profile?.wikipediaUrl,
      orcidId,
    );
    homepageUrl = prefer(fromWikidata.homepageUrl, homepageUrl, force);
    googleScholarUrl = prefer(
      fromWikidata.googleScholarUrl,
      googleScholarUrl,
      force,
    );
    dblpUrl = prefer(fromWikidata.dblpUrl, dblpUrl, force);
  }

  const now = new Date().toISOString();
  // Check locks in the UPDATE itself so a PATCH during network I/O wins.
  function unlocked(key: string, column: SQLWrapper, value: string | null) {
    return sql`case when exists (select 1 from json_each(${scholars.manualFields}) where value=${key}) then ${column} else ${value} end`;
  }
  return repo.db
    .update(scholars)
    .set({
      orcid: unlocked("orcid", scholars.orcid, orcid),
      homepageUrl: unlocked("homepageUrl", scholars.homepageUrl, homepageUrl),
      googleScholarUrl: unlocked(
        "googleScholarUrl",
        scholars.googleScholarUrl,
        googleScholarUrl,
      ),
      dblpUrl: unlocked("dblpUrl", scholars.dblpUrl, dblpUrl),
      linksCheckedAt: now,
      ...(profile?.affiliation
        ? {
            affiliation: unlocked(
              "institution",
              scholars.affiliation,
              profile.affiliation,
            ),
          }
        : {}),
      ...(profile?.hIndex != null ? { hIndex: profile.hIndex } : {}),
      ...(profile?.worksCount != null
        ? { worksCount: profile.worksCount }
        : {}),
      ...(profile?.citedByCount != null
        ? { citedByCount: profile.citedByCount }
        : {}),
    })
    .where(eq(scholars.id, current.id))
    .returning()
    .get();
}

export const linksPatchInput = scholarLinksInput;

export function updateScholarLinks(
  repo: Repository,
  input: string,
  patch: z.infer<typeof linksPatchInput>,
) {
  const id = normalizeId(input);
  if (!id) return undefined;
  if (
    !repo.db.select().from(scholars).where(eq(scholars.openAlexId, id)).get()
  ) {
    if (
      repo.db
        .select()
        .from(deletedScholars)
        .where(eq(deletedScholars.openAlexId, id))
        .get()
    )
      return;
    const cached = readCachedAuthor(repo, id);
    if (!cached) return undefined;
    repo.db
      .insert(scholars)
      .values({
        ...cached,
        openAlexId: id,
        source: "openalex",
        group: "general",
        followedAt: null,
      })
      .onConflictDoNothing()
      .run();
  }
  return patchScholar(repo, id, patch);
}

export async function harvestAuthorsOnPaperSaved(
  repo: Repository,
  item: RadarItem,
): Promise<{ addedScholars: HarvestedScholar[] }> {
  const profiles = item.authorProfiles ?? [];
  if (!profiles.length) return { addedScholars: [] };
  const seen = new Set<string>();
  const candidates = profiles.filter((author) => {
    if (author.position !== "first" && !author.isCorresponding) return false;
    const parsed = author.openAlexId
      ? openAlexId.safeParse(author.openAlexId)
      : undefined;
    if (!parsed?.success || seen.has(parsed.data)) return false;
    seen.add(parsed.data);
    return true;
  });
  if (!candidates.length) return { addedScholars: [] };

  const addedScholars: HarvestedScholar[] = [];
  repo.db.transaction(
    (tx) => {
      for (const author of candidates) {
        const parsed = openAlexId.parse(author.openAlexId ?? "");
        const existing = tx
          .select({ id: scholars.id })
          .from(scholars)
          .where(eq(scholars.openAlexId, parsed))
          .get();
        if (
          existing ||
          tx
            .select()
            .from(deletedScholars)
            .where(eq(deletedScholars.openAlexId, parsed))
            .get()
        )
          continue;
        const inserted = tx
          .insert(scholars)
          .values({
            openAlexId: parsed,
            source: "openalex",
            displayName: author.name,
            orcid: author.orcid ?? null,
            affiliation: author.affiliation ?? null,
            group: "primary",
          })
          .onConflictDoNothing({ target: scholars.openAlexId })
          .returning({
            id: scholars.id,
            openAlexId: scholars.openAlexId,
            displayName: scholars.displayName,
          })
          .get();
        if (inserted) addedScholars.push(inserted);
      }
    },
    { behavior: "immediate" },
  );

  for (const scholar of addedScholars) {
    setImmediate(() => {
      if (!repo.isOpen()) return;
      void enrichScholarLinks(repo, scholar.openAlexId).catch((error) => {
        if (repo.isOpen())
          console.error("Folio scholar link enrichment failed", error);
      });
    });
  }
  return { addedScholars };
}
