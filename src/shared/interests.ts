import { z } from "zod";

export const INTEREST_FACETS = [
  "problem",
  "model",
  "data",
  "experiment",
  "formula",
  "finding",
] as const;

export const interestFacet = z.enum(INTEREST_FACETS);
export type InterestFacet = z.infer<typeof interestFacet>;

export const INTEREST_SIGNAL_KINDS = [
  "save_reason",
  "save_paper",
  "dismiss_paper",
  "desk_collect",
  "manual_boost",
  "manual_mute",
  "figure_zoom",
  "formula_revisit",
  "passage_select",
  "view_dwell",
] as const;

export const interestSignalKind = z.enum(INTEREST_SIGNAL_KINDS);
export type InterestSignalKind = z.infer<typeof interestSignalKind>;

export const EXPLICIT_SIGNAL_KINDS = new Set<InterestSignalKind>([
  "save_reason",
  "save_paper",
  "dismiss_paper",
  "desk_collect",
  "manual_boost",
  "manual_mute",
]);

export const interestStrength = z.enum(["explicit", "weak"]);
export type InterestStrength = z.infer<typeof interestStrength>;

export const interestAnchorKind = z.enum([
  "figure",
  "table",
  "formula",
  "text",
  "experiment",
  "module",
  "model",
  "selection",
  "area",
  "paper",
]);
export type InterestAnchorKind = z.infer<typeof interestAnchorKind>;

export const feedViewMode = z.enum([
  "overview",
  "model",
  "experiment",
  "formula",
  "inspiration",
]);
export type FeedViewMode = z.infer<typeof feedViewMode>;

export const interestSourceSurface = z.enum([
  "triage",
  "feed_card",
  "reader",
  "parallel_reread",
  "desk",
  "library",
  "explore",
  "settings",
]);
export type InterestSourceSurface = z.infer<typeof interestSourceSurface>;

export const interestOverrideAction = z.enum(["pin", "boost", "weaken", "mute"]);
export type InterestOverrideAction = z.infer<typeof interestOverrideAction>;

export const normalizedRect = z.strictObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

export const interestSignalInput = z.strictObject({
  signalKind: interestSignalKind,
  paperId: z.string().trim().min(1).max(128).optional(),
  radarItemId: z.string().trim().min(1).max(128).optional(),
  page: z.int().min(1).max(100000).optional(),
  kind: interestAnchorKind.optional(),
  view: feedViewMode.optional(),
  facets: z.array(interestFacet).max(6).optional(),
  concepts: z.array(z.string().trim().min(1).max(80)).max(6).optional(),
  // Optional short local hint (e.g. figure caption / formula label / selection clue).
  // Privacy contract: NEVER persisted raw, NEVER logged, NEVER sent outbound.
  hintText: z.string().max(600).optional(),
  attachment: z.string().trim().min(1).max(256).optional(),
  anchorId: z.string().trim().min(1).max(128).optional(),
  rect: normalizedRect.optional(),
  revisitCount: z.int().min(1).max(100).optional(),
  dwellMs: z.int().min(0).max(3_600_000).optional(),
  importance: z.literal([1, 2, 3]).optional(),
  sourceSurface: interestSourceSurface.optional(),
  temporarySessionId: z.string().trim().min(1).max(128).optional(),
  occurredAt: z.int().positive().optional(),
  learningEpoch: z.int().nonnegative().optional(),
});
export type InterestSignalInput = z.infer<typeof interestSignalInput>;

export const interestSignalIgnoredReason = z.enum([
  "temporary_session",
  "learning_paused",
  "stale_before_resume",
  "stale_epoch",
  "stale_attachment",
  "unconfirmed_write",
  "below_threshold",
  "missing_subject",
  "privacy_empty",
]);
export type InterestSignalIgnoredReason = z.infer<typeof interestSignalIgnoredReason>;

export const interestSignalReceipt = z.strictObject({
  ok: z.literal(true),
  recorded: z.boolean(),
  ignoredReason: interestSignalIgnoredReason.optional(),
  signalIds: z.array(z.string()).default([]),
  learningPaused: z.boolean(),
  learningEpoch: z.int().nonnegative(),
});
export type InterestSignalReceipt = z.infer<typeof interestSignalReceipt>;

export const interestSettingsSchema = z.strictObject({
  learningPaused: z.boolean(),
  pausedAt: z.int().positive().nullable(),
  resumedAt: z.int().positive().nullable(),
  learningEpoch: z.int().nonnegative(),
  updatedAt: z.string(),
});
export type InterestSettings = z.infer<typeof interestSettingsSchema>;

export const interestSourceEvidence = z.strictObject({
  signalId: z.string(),
  paperId: z.string().nullable(),
  radarItemId: z.string().nullable(),
  subjectTitle: z.string(),
  signalKind: interestSignalKind,
  strength: interestStrength,
  polarity: z.literal([-1, 1]),
  page: z.int().positive().nullable(),
  anchorKind: interestAnchorKind.nullable(),
  sourceSurface: interestSourceSurface,
  eventCount: z.int().positive(),
  effectiveWeight: z.number(),
  decayFactor: z.number().min(0).max(1),
  occurredAt: z.int().positive(),
  hasAttachment: z.boolean(),
});
export type InterestSourceEvidence = z.infer<typeof interestSourceEvidence>;

export const interestProfileEntry = z.strictObject({
  id: z.string(),
  key: z.string(),
  facet: interestFacet,
  conceptKey: z.string(),
  conceptLabel: z.string(),
  conceptLabelEn: z.string().optional(),
  explicitWeight: z.number(),
  weakWeight: z.number(),
  effectiveWeight: z.number(),
  strength: z.enum(["explicit", "weak", "mixed"]),
  overrideId: z.string().nullable(),
  overrideAction: interestOverrideAction.nullable(),
  note: z.string().nullable(),
  signalCount: z.int().nonnegative(),
  lastOccurredAt: z.int().nonnegative(),
  sources: z.array(interestSourceEvidence),
});
export type InterestProfileEntry = z.infer<typeof interestProfileEntry>;

export const interestProfileResponse = z.strictObject({
  settings: interestSettingsSchema,
  facets: z.record(
    interestFacet,
    z.strictObject({
      explicitWeight: z.number(),
      weakWeight: z.number(),
      effectiveWeight: z.number(),
      signalCount: z.int().nonnegative(),
    }),
  ),
  entries: z.array(interestProfileEntry),
  summary: z.strictObject({
    totalSignals: z.int().nonnegative(),
    explicitSignals: z.int().nonnegative(),
    weakSignals: z.int().nonnegative(),
    activeEntries: z.int().nonnegative(),
    mutedEntries: z.int().nonnegative(),
    coldStart: z.boolean(),
  }),
});
export type InterestProfileResponse = z.infer<typeof interestProfileResponse>;

export const interestManualCreateInput = z.strictObject({
  facet: interestFacet,
  concept: z.string().trim().min(1).max(80).optional(),
  action: interestOverrideAction.default("pin"),
  note: z.string().trim().max(120).optional(),
});
export type InterestManualCreateInput = z.infer<typeof interestManualCreateInput>;

export const interestPatchInput = z
  .strictObject({
    facet: interestFacet.optional(),
    conceptLabel: z.string().trim().min(1).max(80).optional(),
    action: interestOverrideAction.nullable().optional(),
    note: z.string().trim().max(120).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "No changes supplied");
export type InterestPatchInput = z.infer<typeof interestPatchInput>;

export const interestRestoreInput = z.strictObject({
  kind: z.enum(["signal", "override", "entry"]),
  id: z.string().trim().min(1).max(256),
});
export type InterestRestoreInput = z.infer<typeof interestRestoreInput>;

export const interestExplanationReason = z.strictObject({
  interestKey: z.string(),
  facet: interestFacet,
  conceptKey: z.string(),
  conceptLabel: z.string(),
  conceptLabelEn: z.string().optional(),
  contribution: z.number(),
  strength: z.enum(["explicit", "weak", "mixed"]),
  crossDiscipline: z.boolean(),
  matchedTerms: z.array(z.string()),
  sourcePapers: z.array(
    z.strictObject({
      signalId: z.string(),
      paperId: z.string().nullable(),
      radarItemId: z.string().nullable(),
      title: z.string(),
      signalKind: interestSignalKind,
      page: z.int().positive().nullable(),
    }),
  ),
});
export type InterestExplanationReason = z.infer<typeof interestExplanationReason>;

export const interestExplanation = z.strictObject({
  radarItemId: z.string().nullable(),
  paperId: z.string().nullable(),
  delta: z.number(),
  explicitDelta: z.number(),
  weakDelta: z.number(),
  mode: z.enum(["personalized", "cold_start", "paused"]),
  summaryZh: z.string(),
  summaryEn: z.string(),
  reasons: z.array(interestExplanationReason),
  paperSignals: z.array(
    z.strictObject({
      signalId: z.string(),
      facet: interestFacet,
      conceptKey: z.string(),
      conceptLabel: z.string(),
      signalKind: interestSignalKind,
      strength: interestStrength,
      polarity: z.literal([-1, 1]),
    }),
  ),
});
export type InterestExplanation = z.infer<typeof interestExplanation>;

export const interestExplainBatchResponse = z.strictObject({
  settings: interestSettingsSchema,
  items: z.record(z.string(), interestExplanation),
});
export type InterestExplainBatchResponse = z.infer<
  typeof interestExplainBatchResponse
>;

export const INTEREST_SIGNAL_EVENT = "folio:interest-signal";
export const INTEREST_TEMP_SESSION_EVENT = "folio:temporary-session";
export const INTEREST_UPDATED_EVENT = "folio:interests-updated";
export const TEMPORARY_SESSION_HEADER = "X-Folio-Temporary-Session";
