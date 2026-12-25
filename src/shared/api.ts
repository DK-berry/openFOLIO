import { radarFeedItem } from "./v3";
import { z } from "zod";
import {
  venue,
  direction,
  radarItem,
  arxivIdentifier,
  doiId,
  paper,
  paperImportance,
  paperCollection,
  count,
  profile,
  id,
  httpUrl,
  label,
} from "./domain";

export const health = z.strictObject({
  ok: z.literal(true),
  database: z.literal("sqlite"),
});
export const apiError = z.strictObject({
  error: z.strictObject({
    code: z.enum([
      "INVALID_INPUT",
      "NOT_FOUND",
      "CONFLICT",
      "INTERNAL_ERROR",
      "DATABASE_BUSY",
      "UNSUPPORTED_MEDIA_TYPE",
    ]),
    message: z.string(),
    issues: z.array(z.string()).optional(),
  }),
});
export const resourceId = z.strictObject({ id });
export const searchQuery = z.strictObject({
  q: z.string().trim().max(200).optional(),
});
const venueFields = venue.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  managedBy: true,
  logoPath: true,
});
export const venueInput = venueFields.extend({
  rankSystem: venue.shape.rankSystem.default("other"),
  rankValue: venue.shape.rankValue.default(null),
  connectorConfig: venue.shape.connectorConfig.default({}),
  homeUrl: venue.shape.homeUrl.default(null),
  enabled: z.boolean().default(true),
});
const directionFields = direction.omit({ id: true });
export const directionInput = directionFields.extend({
  color: direction.shape.color.default("#007aff"),
  keywords: direction.shape.keywords.default([]),
  exclude: direction.shape.exclude.default([]),
  rubricPrompt: z.string().default(""),
  weight: direction.shape.weight.default(1),
  enabled: z.boolean().default(true),
});
function nonEmpty(value: object) {
  return Object.keys(value).length > 0;
}
export const venuePatch = venueFields
  .partial()
  .refine(nonEmpty, "No changes supplied");
export const directionPatch = directionFields
  .partial()
  .refine(nonEmpty, "No changes supplied");

const publicationInput = radarItem
  .pick({ uniqueKey: true, title: true, authors: true, externalUrl: true })
  .extend({
    externalUrl: httpUrl,
    abstract: radarItem.shape.abstract.default(null),
    publishedAt: radarItem.shape.publishedAt.default(null),
    doi: radarItem.shape.doi.default(null),
    arxivId: radarItem.shape.arxivId.default(null),
    oaPdfUrl: radarItem.shape.oaPdfUrl.default(null),
    citationCount: radarItem.shape.citationCount.default(null),
  });
export const radarInput = publicationInput.extend({
  venueId: radarItem.shape.venueId.default(null),
  editionId: radarItem.shape.editionId.default(null),
  aiScore: radarItem.shape.aiScore.default(null),
  aiTldr: radarItem.shape.aiTldr.default(null),
  aiTransferNote: radarItem.shape.aiTransferNote.default(null),
  matchedDirectionIds: radarItem.shape.matchedDirectionIds.default([]),
  authorProfiles: radarItem.shape.authorProfiles.default([]),
  venueFullName: radarItem.shape.venueFullName.default(null),
  venueTier: radarItem.shape.venueTier.default(null),
});
export const radarPatch = radarItem.pick({ triageStatus: true });
export const paperInput = publicationInput.extend({
  metadata: paper.shape.metadata.default({}),
  directionIds: z.array(id).optional(),
});
export const paperImportInput = paperInput.extend({
  doi: doiId.nullable().default(null),
  arxivId: arxivIdentifier.nullable().default(null),
});
export const paperPatch = paper
  .pick({ readStatus: true, readProgress: true, title: true })
  .extend({
    directionIds: z.array(id),
    tags: z.array(label),
    importance: paperImportance,
  })
  .partial()
  .refine(nonEmpty, "No changes supplied");
export const profileInput = profile.pick({ markdown: true, details: true });

export const venueList = z.array(venue);
export const directionList = z.array(direction);
export const radarList = z.array(radarFeedItem);

export const backfillTimelineItem = z.object({
  id: z.string(),
  title: z.string(),
  authors: z.array(z.string()),
  venueId: z.string().nullable(),
  publishedAt: z.string().nullable(),
  citationCount: z.number().nullable(),
  aiScore: z.number().nullable(),
  matchedDirectionIds: z.array(z.string()),
  triageStatus: z.enum(["new", "saved", "dismissed", "snoozed"]),
  publicationDate: z.string().optional(),
  entryScore: z.number().optional(),
  matchedScholarIds: z.array(z.string()).optional(),
  classic: z.literal(true).optional(),
  externalUrl: z.string().optional(),
  venueTier: z.string().optional(),
});

export const backfillTimeline = z.object({ items: backfillTimelineItem.array() });

export const paperList = z.array(paper);
export const paperCollectionList = z.array(paperCollection);
export const paperCollectionInput = paperCollection.pick({ name: true });
const selectedPaperIds = z.array(id).min(1).transform((ids) => [...new Set(ids)]);
export const paperBatchInput = z.strictObject({
  paperIds: selectedPaperIds,
  importance: paperImportance.optional(),
  readStatus: paper.shape.readStatus.optional(),
  collection: z.strictObject({
    id,
    action: z.enum(["add", "remove"]),
  }).optional(),
}).refine(({ importance, readStatus, collection }) =>
  importance !== undefined || readStatus !== undefined || collection !== undefined,
  "请选择要更新的内容",
);
export const paperCitationInput = z.strictObject({
  paperIds: selectedPaperIds,
  format: z.enum(["bibtex", "markdown"]),
});
export const paperCitation = z.strictObject({ content: z.string() });
export type PaperBatchInput = z.infer<typeof paperBatchInput>;
export const paperCount = z.object({ total: count });
export const PAPER_COUNT_URL = "/api/papers/count";
export type ApiError = z.infer<typeof apiError>;
export type VenueInput = z.infer<typeof venueInput>;
export type VenuePatch = z.infer<typeof venuePatch>;
export type DirectionInput = z.infer<typeof directionInput>;
export type DirectionPatch = z.infer<typeof directionPatch>;
export type RadarInput = z.infer<typeof radarInput>;
export type PaperInput = z.infer<typeof paperInput>;
export type PaperPatch = z.infer<typeof paperPatch>;
export type ProfileInput = z.infer<typeof profileInput>;
