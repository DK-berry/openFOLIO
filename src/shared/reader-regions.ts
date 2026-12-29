import { z } from "zod";
import { id } from "./domain";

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
export type FormulaSymbol = SourceMark & { mentions: RegionEvidence[] };
export type FlowNode = SourceMark & {
  evidence?: RegionEvidence;
  input?: string;
  output?: string;
  meaning?: string;
};
export type FlowEdge = { from: number; to: number; points?: [number, number][]; evidence?: RegionEvidence };
export type FlowGraph = {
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
  graph?: FlowGraph;
};
export type RegionPage = Pick<RegionRequest, "paperId" | "page" | "attachment"> & {
  regions: ReadingRegion[];
};
export type RegionInsight = {
  intuition: string;
  steps: { expression: string; reason: string }[];
  symbols: { label: string; meaning: string; dimension: string; purpose: string }[];
  graph?: FlowGraph;
  transcription?: ReadingTable;
};
