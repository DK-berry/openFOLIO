import { z } from "zod";
import { highlight, paper, type Highlight } from "@/shared";
import {
  readerSource,
  type Citation,
  type ReaderSource,
} from "@/shared/reader-source";
import { qaResponseSchema } from "@/shared/qa-stream";

export { qaResponseSchema };

export type PageRect = Highlight["rects"][number];
export type InteractionMode = "text" | "crop";
export type ClipAction = "note" | "ai" | "save";
export type ClipDraft = {
  page: number;
  rect: PageRect;
  image: Blob;
  pageText: string;
};
export type Passage = {
  page: number;
  text: string;
  question: string;
  askImmediately?: boolean;
  stewardPrompt?: string;
};

export const briefPayloadSchema = z.strictObject({
  briefMd: z.string().nullable(),
  transferMd: z.string().nullable(),
  mode: z.enum(["llm", "offline"]).nullable(),
  generatedAt: z.iso.datetime().nullable(),
  parsedPagesCount: z.int().nonnegative(),
  source: readerSource.nullable().optional(),
});

export const highlightListSchema = z.array(highlight);

export const downloadResponseSchema = z.strictObject({
  paper,
  pageCount: z.int().positive(),
  parser: z.enum(["mineru", "docling", "pdftotext", "builtin"]),
});

export type BriefPayload = z.infer<typeof briefPayloadSchema>;
export type OpenSource = (
  source: ReaderSource,
  page: number,
  citation?: Citation,
) => void;

export type QaTurn = Omit<z.infer<typeof qaResponseSchema>, "tokens"> & {
  id: string;
  question: string;
  selectedText?: string;
  selectedPage?: number;
  modelLabel?: string;
  ttftMs?: number;
  status?: "connecting" | "streaming" | "done" | "stopped" | "error";
  errorMessage?: string;
};

export type JumpTarget = {
  page: number;
  rects?: PageRect[];
  nonce: number;
  preview?: boolean;
};

export type SelectionContext = {
  page: number;
  text: string;
  rects: PageRect[];
};

export function scaleRect(rect: PageRect, factor: number): PageRect {
  return {
    x: rect.x * factor,
    y: rect.y * factor,
    width: rect.width * factor,
    height: rect.height * factor,
  };
}

export function highlightRects(h: Highlight) {
  return h.kind === "area"
    ? h.rects
    : h.rects.map((rect) => scaleRect(rect, 0.01));
}

export function rectStyle(rect: PageRect) {
  return {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.width * 100}%`,
    height: `${rect.height * 100}%`,
  };
}
