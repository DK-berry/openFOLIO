import { z } from "zod";
import { date, label, type Paper } from "./domain";

export const reviewFields = [
  "title",
  "authors",
  "publishedAt",
  "abstract",
] as const;
export const fieldLabels = {
  title: "题名",
  authors: "作者",
  publishedAt: "发表日期",
  abstract: "摘要",
};
export const fieldName = z.enum(reviewFields);
export type Field = z.infer<typeof fieldName>;
export const valueSchemas = {
  title: label.max(4096),
  authors: z.array(label).min(1).max(300),
  publishedAt: date,
  abstract: z.string().trim().min(1).max(80000),
};
const origin = z.enum([
  "手动",
  "导入",
  "检索",
  "巡检",
  "Crossref",
  "arXiv",
  "OpenAlex",
]);
export type Origin = z.infer<typeof origin>;
const value = z.union([z.string(), z.array(z.string()), z.null()]);
const entry = z.object({
  source: origin.optional(),
  offer: z.object({ source: origin, value, kept: z.boolean() }).optional(),
});
const fieldState = entry.extend({
  undo: z.object({ prior: entry, value, applied: value }).optional(),
});
export const reviewSchema = z.object({
  revision: z.uuid().optional(),
  fields: z.partialRecord(fieldName, fieldState),
  check: z
    .object({
      at: z.iso.datetime(),
      result: z.enum(["received", "empty", "failed"]),
    })
    .optional(),
});
export type Review = z.infer<typeof reviewSchema>;
export function getReview(paper: Pick<Paper, "metadata">): Review {
  if (!paper.metadata.sourceReview) return { fields: {} };
  return (
    reviewSchema.safeParse(paper.metadata.sourceReview).data ?? { fields: {} }
  );
}

// The storage schema uses a full date even when an importer only knows
// the year. A later accepted or manually supplied date takes precedence.
export function publicationYearOnly(paper: Pick<Paper, "metadata" | "publishedAt">) {
  const { metadata, publishedAt } = paper;
  if (!publishedAt?.endsWith("-01-01")) return;
  const year = publishedAt.slice(0, 4);
  const fromYear =
    metadata.source === "paper_search" ||
    metadata.source === "serendipity" ||
    (metadata.source === "manual_import" && metadata.publicationYear === Number(year));
  if (fromYear && !getReview(paper).fields.publishedAt?.source) return year;
}

export const reviewAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("check"), doi: z.string().max(508) }),
  z.strictObject({ action: z.literal("edit"), field: fieldName, value }),
  z.strictObject({
    action: z.enum(["accept", "keep", "undo"]),
    field: fieldName,
  }),
]);
export const reviewRequest = z.strictObject({
  revision: z.uuid().nullable(),
  readerScope: z.uuid().optional(),
  change: reviewAction,
});
export type ReviewAction = z.infer<typeof reviewAction>;
export function pendingCount(paper: Pick<Paper, "metadata">) {
  return Object.values(getReview(paper).fields).filter(
    (f) => f?.offer && !f.offer.kept,
  ).length;
}
