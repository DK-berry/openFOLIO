import { z } from "zod";
import { id } from "./domain";
import type { ModelEndpointRef } from "./model-routing";
import type { ModelCapabilities } from "./model-capabilities";

const unit = z.number().min(0).max(1);
export const regionRect = z
  .strictObject({ x: unit, y: unit, width: unit.min(0.00001), height: unit.min(0.00001) })
  .refine((r) => r.x + r.width <= 1.000001 && r.y + r.height <= 1.000001);
export const regionKind = z.enum(["figure", "table", "formula"]);
export const regionRequest = z.strictObject({
  paperId: id,
  page: z.int().positive().max(1000),
  attachment: z.string().min(1).max(240),
  rect: regionRect.optional(),
  kind: regionKind.optional(),
});
export type RegionRequest = z.infer<typeof regionRequest>;
export type RegionRect = z.infer<typeof regionRect>;
export type RegionKind = z.infer<typeof regionKind>;
export type SourceMark = { text: string; rect: RegionRect };
export type RegionEvidence = SourceMark & { page: number };
export type TableCell = { text: string; value: number | null; rect?: RegionRect; shared?: boolean };
export type ReadingTable = { headers: TableCell[]; rows: TableCell[][]; categorical?: boolean };
export type FormulaSymbol = SourceMark & {
  mentions: RegionEvidence[];
  part?: "numerator" | "denominator";
  row?: number;
};
export type FlowNode = SourceMark & {
  evidence?: RegionEvidence;
  input?: string;
  output?: string;
  meaning?: string;
};
export type FlowEdge = {
  pdfPath?: boolean;
  from: number;
  to: number;
  dashed?: boolean;
  parallel?: { points: [number, number][]; dashed?: boolean }[];
  points?: [number, number][];
  evidence?: RegionEvidence;
};
// PDF text lines typically place a raised glyph before the lowered one.
export function sourceSpelling(label: string) {
  return label.replace(/_(\p{L}+)\^(\p{L}+)/gu, "$2$1").replace(/[_^]/g, "");
}
export type FlowGraph = {
  arrows?: { points: [number, number][]; dashed?: boolean }[];
  nodes: FlowNode[];
  edges: FlowEdge[];
  transition?: RegionEvidence;
  constant?: RegionEvidence;
};
export type ReadingRegion = {
  id: string;
  kind: RegionKind;
  rect: RegionRect;
  caption: string;
  text: string;
  evidence: RegionEvidence[];
  table?: ReadingTable;
  symbols?: FormulaSymbol[];
  uncertainGlyphs?: boolean;
  matrix?: boolean;
  graph?: FlowGraph;
  rasterFigure?: boolean;
};
export type RegionPage = Pick<RegionRequest, "paperId" | "page" | "attachment"> & {
  regions: ReadingRegion[];
};
export type RegionMode = "image" | "text";
export type RegionRecipient = Pick<ModelCapabilities, "image" | "text" | "checkedAt" | "reason" | "model"> & {
  id: string;
  target: string;
  endpoint: ModelEndpointRef;
  host?: string;
  label: string;
};
export type InterpretationResult = {
  unavailable?: true;
  reason?: "changed" | "unverified" | "unsupported" | "empty" | "timeout" | "invalid" | "request";
  insight?: RegionInsight;
};
export type RegionInsight = {
  mode?: RegionMode;
  reading?: string;
  intuition: string;
  steps: { expression: string; reason: string }[];
  symbols: { label: string; meaning: string; dimension: string; purpose: string; rect?: RegionRect }[];
  graph?: FlowGraph;
  uncertainEdges?: number;
  transcription?: ReadingTable;
};
