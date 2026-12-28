import { z } from "zod";
import { arxivIdentifier, doiId, id, label, paper } from "./domain";
import { patrolTime } from "./v4";
import type { CreateWorkItemRequestV1 } from "./work-items-v1";

// Offsets cannot describe a recurring wall clock. Keep the captured IANA zone.
export const timeZone = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => {
    if (/^[+-]/.test(value)) return false;
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });

export const fieldWatchSpec = z
  .strictObject({
    topic: label.optional(),
    directionId: id.optional(),
    zone: timeZone,
    localTime: patrolTime.default("17:00"),
    weekday: z.literal(5).default(5),
    // Both choices must be resolved explicitly before a watch can be proposed.
    termMonths: z.literal(6).nullable(),
    publicationWindow: z.enum(["last_6_months", "any"]),
    includeExisting: z.boolean().default(false),
    skipRead: z.literal(true).default(true),
    sourceMode: z.literal("local").default("local"),
  })
  .refine((s) => Boolean(s.topic) !== Boolean(s.directionId));

export const readingPlanSpec = z.strictObject({
  limit: z.literal(30),
  order: z.literal("saved_desc"),
  groupBy: z.literal("question"),
  recommendCount: z.literal(5),
});

const request = z.strictObject({ v: z.literal(2), requestId: id });
export const researchRequestV2 = z.discriminatedUnion("template", [
  request.extend({ template: z.literal("field_watch"), spec: fieldWatchSpec }),
  request.extend({ template: z.literal("reading_plan"), spec: readingPlanSpec }),
]);

export type FieldWatchSpec = z.infer<typeof fieldWatchSpec>;
export type ResearchRequestV2 = z.infer<typeof researchRequestV2>;
export type CreateResearchWork = CreateWorkItemRequestV1 | z.input<typeof researchRequestV2>;

export const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const subject = z.strictObject({ kind: z.enum(["paper", "radar"]), id });
export const scopePreview = z
  .strictObject({
    zone: timeZone,
    localTime: patrolTime,
    scheduledDay: z.iso.date(),
    coverage: z.enum(["complete", "partial", "failed"]),
    matched: z.int().nonnegative(),
    excluded: z.strictObject({
      identity: z.int().nonnegative(),
      read: z.int().nonnegative(),
      archived: z.int().nonnegative(),
      duplicate: z.int().nonnegative(),
      delivered: z.int().nonnegative(),
      baseline: z.int().nonnegative(),
      outside: z.int().nonnegative(),
      unknown: z.int().nonnegative(),
    }),
    items: z.array(subject),
    scopeDigest: fingerprint,
    previewDigest: fingerprint,
  })
  .refine(
    (s) => s.items.length + Object.values(s.excluded).reduce((sum, n) => sum + n, 0) === s.matched,
  );
export type ScopePreview = z.infer<typeof scopePreview>;

const frozenPaper = z
  .strictObject({
    kind: z.literal("paper"),
    id,
    title: paper.shape.title,
    readStatus: paper.shape.readStatus,
    createdAt: paper.shape.createdAt,
    doi: doiId.optional(),
    arxivId: arxivIdentifier.optional(),
    stamp: fingerprint,
  })
  .readonly();

export const recentSelection = z
  .strictObject({
    libraryScope: id,
    asOf: z.iso.datetime(),
    papers: z
      .array(frozenPaper)
      .max(30)
      .refine((rows) => new Set(rows.map((p) => p.id)).size === rows.length)
      .readonly(),
    selectionDigest: fingerprint,
  })
  .readonly();
export type RecentSelection = z.infer<typeof recentSelection>;

const quote = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/[\p{L}\p{N}]/u);
export const evidenceRef = z.discriminatedUnion("sourceKind", [
  z.strictObject({
    sourceKind: z.literal("pdf_quote"),
    paperId: id,
    pdfSha256: fingerprint,
    page: z.int().positive(),
    quote,
  }),
  z.strictObject({ sourceKind: z.literal("abstract"), paperId: id, quote }),
]);
export type EvidenceRef = z.infer<typeof evidenceRef>;

export const questionGroups = z
  .array(
    z.strictObject({
      id,
      question: label,
      // Absent on legacy proposals. Never infer consent from a label.
      relation: z
        .enum(["related", "candidate", "needs_review", "confirmed", "independent"])
        .optional(),
      paperIds: z.array(id).min(1).max(30),
    }),
  )
  .max(30)
  .refine((groups) => {
    const ids = groups.flatMap((g) => g.paperIds);
    return (
      ids.length <= 30 &&
      new Set(ids).size === ids.length &&
      new Set(groups.map((g) => g.id)).size === groups.length
    );
  });
export type QuestionGroups = z.infer<typeof questionGroups>;

const readingRow = z.strictObject({
  rowId: id,
  source: evidenceRef,
  goal: label,
  dueDate: z.iso.date().nullable(),
  note: z.string().max(4000),
});
export const readingDraft = z
  .strictObject({
    v: z.literal(2),
    selectionDigest: fingerprint,
    planRev: z.int().positive(),
    draftRev: z.int().positive(),
    groups: questionGroups,
    rows: z.array(readingRow).max(5),
  })
  .refine((d) => {
    const members = new Set(d.groups.flatMap((g) => g.paperIds));
    return (
      new Set(d.rows.map((r) => r.rowId)).size === d.rows.length &&
      new Set(d.rows.map((r) => r.source.paperId)).size === d.rows.length &&
      d.rows.every((r) => members.has(r.source.paperId))
    );
  });
export type ReadingDraft = z.infer<typeof readingDraft>;

const row = z.strictObject({ rowId: id });
export const draftCommand = z.strictObject({
  requestId: id,
  planRev: z.int().positive(),
  expectedDraftRev: z.int().positive(),
  ops: z
    .array(
      z.discriminatedUnion("op", [
        row.extend({ op: z.literal("move"), to: z.int().min(0).max(4) }),
        row.extend({ op: z.literal("replace"), paperId: id }),
        readingRow
          .omit({ source: true })
          .partial({ goal: true, dueDate: true, note: true })
          .extend({ op: z.literal("update") })
          .refine((o) => o.goal !== undefined || o.dueDate !== undefined || o.note !== undefined),
        z.strictObject({ op: z.literal("rename"), groupId: id, question: label }),
        z.strictObject({ op: z.literal("regroup"), paperId: id, groupId: id }),
      ]),
    )
    .min(1)
    .max(60),
});
export type DraftCommand = z.infer<typeof draftCommand>;
