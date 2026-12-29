import { z } from "zod";
import { id } from "./domain";
import { anchor } from "./desk";

export const box = anchor.shape.selection.unwrap().shape.rects.element;
export const discoverSource = z
  .strictObject({
    paperId: id,
    page: anchor.shape.page.optional(),
    attachment: z.string().min(1).max(300).optional(),
    kind: z.enum([
      "figure",
      "table",
      "formula",
      "text",
      "experiment",
      "module",
      "model",
      "selection",
      "area",
    ]),
    text: z.string().max(8192).optional(),
    caption: z.string().max(2048).optional(),
    rect: box.optional(),
    temporarySessionId: z.string().max(128).optional(),
    clipId: id.optional(),
  })
  .refine((source) => Boolean(source.attachment) === Boolean(source.page) && (!source.rect || !!source.page));
export type DiscoverSource = z.infer<typeof discoverSource>;
export const localQuery = z.strictObject({
  action: z.literal("local").optional(),
  source: discoverSource.optional(),
  query: z.string().trim().max(8192).default(""),
  mode: z.enum(["recall", "similar", "origin", "later", "transfer", "echo"]).default("recall"),
  scope: z.enum(["all", "visual", "formula", "figure", "table"]).default("all"),
});
export type LocalQuery = z.infer<typeof localQuery>;
export type Mode = LocalQuery["mode"];

export type DiscoverHit = {
  paperId: string;
  title: string;
  year?: number;
  venue?: string;
  page?: number;
  attachment?: string;
  rect?: z.infer<typeof box>;
  quote?: string;
  kind: "text" | "figure" | "table" | "formula" | "abstract";
  excerpt: string;
  terms: string[];
  clipId?: string;
  imageUrl?: string;
  clipStatus?: "manual" | "ready" | "pending" | "failed";
  layout?: boolean;
  history?: "saved" | "read" | "marked";
  relation?: "cited" | "earlier" | "later" | "different" | "similar";
  citation?: string;
  field?: string;
  definition?: string;
  preprint?: boolean;
};
export type DiscoverResponse = {
  items: DiscoverHit[];
  warming?: boolean;
  limited?: boolean;
  suggestion: string;
  source?: DiscoverSource;
  title?: string;
  year?: number;
  references?: string[];
  fieldCues?: string[];
};
