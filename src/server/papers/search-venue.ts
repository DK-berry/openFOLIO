import type { Venue } from "@/shared";
import { validIssn } from "@/shared/issn";
import { journalIssnsFor } from "@/server/connectors/crossref";
import { normalizeTitle } from "@/server/connectors/dedupe";
import { SEMANTIC_SCHOLAR_VENUE_ALIASES } from "@/server/connectors/semantic-scholar";
import catalog from "@/server/seed/venue-catalog.json";

export function venueText(value?: string) {
  return normalizeTitle(value?.replace(/&/g, " and "));
}

export function sourceIssns(...fields: unknown[]) {
  const values = fields.flat().filter((v): v is string => typeof v === "string");
  return [...new Set(values.map((v) => v.trim().toUpperCase()
    .replace(/^(\d{4})(\d{3}[X\d])$/, "$1-$2")).filter(validIssn))];
}

// Print / electronic pairs corroborated by the corresponding Crossref
// records. Keep these separate from names and local abbreviations.
const editions = [
  ["0885-6125", "1573-0565"],
  ["0002-8282", "1944-7981"],
];

export function sharesIssn(a: string[], b: string[]) {
  return a.some(id => b.includes(id) ||
    editions.some(pair => pair.includes(id) && pair.some(alias => b.includes(alias))));
}

function separate(a: string[], b: string[]) {
  return a.length > 0 && b.length > 0 && !sharesIssn(a, b);
}

type RecordName = { name: string; keys: Set<string>; ids: string[] };

function record(name: string, aliases: string[], ids: string[]): RecordName {
  return { name, keys: new Set([name, ...aliases].map(venueText)), ids };
}

// Only the curated full name owns the connector's aliases and fallback ISSNs.
// A local venue can use the same abbreviation for a completely different work.
const known = catalog.map(({ abbr, fullName, connectorConfig, kind }) => {
  const aliases = [abbr, SEMANTIC_SCHOLAR_VENUE_ALIASES[abbr] ?? fullName];
  if (abbr === "NeurIPS") aliases.push("NIPS", "Advances in Neural Information Processing Systems");
  return record(fullName, aliases, sourceIssns(connectorConfig.issn,
    kind === "journal" ? journalIssnsFor(abbr) : []));
});
for (const [abbr, full] of Object.entries(SEMANTIC_SCHOLAR_VENUE_ALIASES)) {
  if (!catalog.some((v) => v.abbr === abbr)) known.push(record(full, [abbr], []));
}

export function searchVenue(value: string, venues: Venue[]) {
  const input = venueText(value);
  const [explicit] = sourceIssns(value);
  const records = [...known, ...venues.map((v) => {
    const title = venueText(v.fullName);
    const abbr = venueText(v.abbr);
    const equivalent = known.find((r) => r.keys.has(title) && r.keys.has(abbr));
    return record(equivalent?.name ?? v.fullName, [v.abbr, v.fullName], sourceIssns(v.connectorConfig?.issn));
  })];
  const matches = records.filter(({ keys, ids }) => explicit ? sharesIssn([explicit], ids) : keys.has(input));
  const fullNames = new Set(matches.map(({ name }) => venueText(name)));
  if (!explicit && (fullNames.size > 1 || matches.some(a => matches.some(b => separate(a.ids, b.ids))))) return null;

  const name = matches[0]?.name ?? (explicit ? undefined : value);
  const ids = explicit ? [explicit] : sourceIssns(matches.flatMap((r) => r.ids));
  const aliases = new Set(matches.flatMap((r) => [...r.keys]));
  if (name) aliases.add(venueText(name));
  for (const other of records) {
    if (!fullNames.has(venueText(other.name)) || separate(ids, other.ids))
      for (const key of other.keys) aliases.delete(key);
  }
  return {
    name,
    ids,
    accepts(actual?: string, sourceIds: string[] = []) {
      if (ids.length && sourceIds.length) {
        if (!sharesIssn(ids, sourceIds)) return false;
        return !records.some(r => separate(ids, r.ids) && sharesIssn(r.ids, sourceIds));
      }
      if (explicit) return false;
      return !!actual && aliases.has(venueText(actual));
    },
  };
}
