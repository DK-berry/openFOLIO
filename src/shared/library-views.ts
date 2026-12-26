import { z } from "zod";
import { archiveYear } from "./backfill-range";
import { count, id, paper, paperImportance } from "./domain";

export const importanceFilter = paperImportance.or(z.literal(["all", "2+"]));
export type ImportanceFilter = z.infer<typeof importanceFilter>;
const text = z.string().regex(/^[^\p{Cc}\p{Cs}]*$/u);
// References are opaque. Trimming a damaged ID can select a different group.
const reference = text.refine((value) => value.trim() === value).pipe(id.or(z.literal("")));
const year = z
  .string()
  .regex(/^\d{4}$/)
  .refine((value) => archiveYear.safeParse(Number(value)).success);

// Persist complete, validated conditions. A missing constraint in a damaged
// record must never silently become "all".
export const libraryCriteria = z.strictObject({
  collectionFilter: reference,
  statusFilter: paper.shape.readStatus.or(z.literal("all")),
  directionFilter: reference,
  importanceFilter,
  yearFilter: year.or(z.literal("all")),
  pdfFilter: z.enum(["all", "ready", "none"]),
  sortField: z.enum(["saved", "importance", "year", "direction", "title"]),
  sortDir: z.enum(["asc", "desc"]),
  query: text.max(200).trim(),
});
export type LibraryCriteria = z.infer<typeof libraryCriteria>;
export const defaultCriteria: LibraryCriteria = {
  collectionFilter: "",
  statusFilter: "all",
  directionFilter: "",
  importanceFilter: "all",
  yearFilter: "all",
  pdfFilter: "all",
  sortField: "saved",
  sortDir: "desc",
  query: "",
};
export function sameCriteria(a: LibraryCriteria, b: LibraryCriteria) {
  return libraryCriteria.keyof().options.every((key) => a[key] === b[key]);
}

const conditions = libraryCriteria.refine(
  (value) => !sameCriteria(value, defaultCriteria),
  "请先选择筛选或排序条件",
);
export const viewInput = z.strictObject({
  name: text.trim().min(1).max(60),
  criteria: conditions,
});
export const viewPatch = viewInput
  .partial()
  .refine((value) => value.name !== undefined || value.criteria !== undefined);
export const viewId = z.uuidv4();
export const savedView = viewInput.extend({
  id: viewId,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const countedView = savedView.extend({ matchCount: count });
export type SavedView = z.infer<typeof savedView>;
export const viewFacets = z.strictObject({
  years: z.array(z.strictObject({ year: z.string(), count })),
  stars: z.strictObject({ 1: count, 2: count, 3: count }),
  directions: z.array(z.tuple([id, count])),
});
export const viewResult = z.strictObject({
  revision: z.string(),
  view: savedView,
  papers: paper.array(),
  facets: viewFacets,
});
export type ViewResult = z.infer<typeof viewResult>;
