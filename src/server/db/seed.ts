import { reconcilePresetScholars } from "../social/presets";
import catalog from "../seed/venue-catalog.json";
import { z } from "zod";
import {
  directionInput,
  profileInput,
  venueInput,
  type ProfileInput,
  type ResearchProfile,
} from "@/shared";
import { count } from "@/shared/domain";
import { repository, type Repository } from "./index";
import venuesSeedJson from "../../../data/presets/venues.seed.json";
import directionsSeedJson from "../../../data/presets/directions.seed.json";
import profileSeedJson from "../../../data/presets/profile.seed.json";

const venueSeedSchema = z.object({
  abbr: z.string().trim().min(1),
  fullName: z.string().trim().min(1),
  kind: z.enum(["conference", "journal", "preprint", "feed"]),
  rankSystem: z.enum(["ccf", "cas", "jcr", "other"]),
  rankValue: z.string().trim().min(1),
  connectorType: z.enum([
    "openalex",
    "dblp",
    "openreview",
    "arxiv",
    "hf_papers",
    "custom_url",
  ]),
  connectorConfig: z.record(z.string(), z.json()),
  homeUrl: z.httpUrl(),
  enabledByDefault: z.boolean(),
  notes: z.string().optional(),
});

const directionSeedSchema = z.object({
  name: z.string().trim().min(1),
  slug: z.string().trim().min(1),
  color: z.string().regex(/^#[\da-f]{6}$/i),
  keywords: z.array(z.string()),
  exclude: z.array(z.string()),
  rubricPrompt: z.string(),
  weight: z.number().finite(),
  enabled: z.boolean(),
});

const venuesSeedSchema = z.object({
  venues: z.array(venueSeedSchema).min(1),
});

const directionsSeedSchema = z.object({
  directions: z.array(directionSeedSchema).min(1),
});

export const seedResult = z.strictObject({
  ok: z.literal(true),
  venuesInserted: count,
  venuesSkipped: count,
  directionsInserted: count,
  directionsSkipped: count,
  profileSeeded: z.boolean(),
});
export type SeedResult = z.infer<typeof seedResult>;

function loadVenueSeeds() {
  const parsed = venuesSeedSchema.parse(venuesSeedJson);
  return parsed.venues.map((record) =>
    venueInput.parse({
      abbr: record.abbr,
      fullName: record.fullName,
      kind: record.kind,
      rankSystem: record.rankSystem,
      rankValue: record.rankValue,
      connectorType: record.connectorType,
      connectorConfig: record.connectorConfig,
      homeUrl: record.homeUrl,
      enabled: record.enabledByDefault,
    }),
  );
}

function loadDirectionSeeds() {
  const parsed = directionsSeedSchema.parse(directionsSeedJson);
  return parsed.directions.map((record) =>
    directionInput.parse({
      name: record.name,
      slug: record.slug,
      color: record.color,
      keywords: record.keywords,
      exclude: record.exclude,
      rubricPrompt: record.rubricPrompt,
      weight: record.weight,
      enabled: record.enabled,
    }),
  );
}

function loadProfileSeed(): ProfileInput {
  const raw = profileSeedJson as unknown;
  const wrapped = z.object({ profile: profileInput }).safeParse(raw);
  if (wrapped.success) return wrapped.data.profile;
  return profileInput.parse(raw);
}

function isProfileEmpty(current: ResearchProfile | undefined): boolean {
  if (!current) return true;
  if (current.markdown.trim().length > 0) return false;
  const details = current.details;
  return [
    details.researchLines,
    details.theories,
    details.technologies,
    details.preferences,
    details.exclusions,
  ].every((list) => !Array.isArray(list) || list.length === 0);
}

function isUniqueConstraint(error: unknown): boolean {
  const cause = error instanceof Error && error.cause ? error.cause : error;
  return (
    cause instanceof Error &&
    "code" in cause &&
    String((cause as { code?: unknown }).code).startsWith("SQLITE_CONSTRAINT")
  );
}

export function syncDirectionTerms(repo: Repository) {
  const seeds = new Map(loadDirectionSeeds().map(d => [d.slug,d]));
  for(const current of repo.listDirections()){
    const preset = seeds.get(current.slug);
    if(!preset) continue;
    const keywords=[...new Set([...current.keywords,...preset.keywords])];
    const exclude=[...new Set([...current.exclude,...preset.exclude])];
    if(keywords.length!==current.keywords.length || exclude.length!==current.exclude.length)
      repo.updateDirection(current.id,{keywords,exclude});
  }
}

/**
 * Idempotently seed the local database from `data/presets`:
 * - insert missing example sources and directions, never duplicating rows;
 * - seed the initial research profile only when the stored profile is empty.
 */
export function seedPresetData(repo: Repository = repository(), includeCatalog = false): SeedResult {
  reconcilePresetScholars(repo.db);
  const venues = loadVenueSeeds();
  if (includeCatalog) {
    const configured = new Set(venues.map(v => v.abbr));
    for (const entry of catalog) {
      if (!configured.has(entry.abbr))
        venues.push(venueInput.parse({ ...entry, enabled: false }));
    }
  }
  const existingAbbrs = new Set(repo.listVenues().map((venue) => venue.abbr));
  let venuesInserted = 0;
  let venuesSkipped = 0;
  for (const venue of venues) {
    if (existingAbbrs.has(venue.abbr)) {
      venuesSkipped++;
      continue;
    }
    try {
      repo.addVenue(venue);
      existingAbbrs.add(venue.abbr);
      venuesInserted++;
    } catch (error) {
      if (!isUniqueConstraint(error)) throw error;
      existingAbbrs.add(venue.abbr);
      venuesSkipped++;
    }
  }

  const directions = loadDirectionSeeds();
  const existingSlugs = new Set(
    repo.listDirections().map((direction) => direction.slug),
  );
  let directionsInserted = 0;
  let directionsSkipped = 0;
  for (const direction of directions) {
    if (existingSlugs.has(direction.slug)) {
      directionsSkipped++;
      continue;
    }
    try {
      repo.addDirection(direction);
      existingSlugs.add(direction.slug);
      directionsInserted++;
    } catch (error) {
      if (!isUniqueConstraint(error)) throw error;
      existingSlugs.add(direction.slug);
      directionsSkipped++;
    }
  }

  let profileSeeded = false;
  const profile = loadProfileSeed();
  if ((profile.markdown.trim() || Object.values(profile.details).some((terms) => terms.length)) && isProfileEmpty(repo.profile())) {
    repo.setProfile(profile);
    profileSeeded = true;
  }

  return seedResult.parse({
    ok: true,
    venuesInserted,
    venuesSkipped,
    directionsInserted,
    directionsSkipped,
    profileSeeded,
  });
}
