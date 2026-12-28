// Public metadata identifiers from https://aclanthology.org/volumes/2024.emnlp-main/.
// Questions and all local fields, dates and fingerprints below are test inputs.
// Only the short matching anchors and physical PDF page numbers are from the papers.
import { freezeRecent } from "@/server/research/assistant/selection";

const problems: [string, number[]][] = [
  ["Which evidence should retrieval retain?", [58, 178, 321, 353, 981, 1199, 1236]],
  ["How can generation errors be measured?", [249, 347, 527, 610, 813, 740, 255, 583, 887, 1088]],
  ["How do models use knowledge?", [281, 751, 943, 993]],
  ["How much context is necessary?", [1259, 322, 552, 924, 948]],
  ["Does visual grounding reduce hallucinations?", [922, 105, 159, 439]],
];

export const groups = problems.map(([question, ids], index) => ({
  id: "q" + index,
  relation: "confirmed" as const,
  question,
  paperIds: ids.map(String),
}));
export const saved = problems
  .flatMap(([, ids]) => ids)
  .map((number, i) => ({
    id: String(number),
    title: "EMNLP 2024 · " + number,
    doi: "10.18653/v1/2024.emnlp-main." + number,
    createdAt: new Date(Date.UTC(2025, 3, 1, 0, 0, 30 - i)).toISOString(),
    stamp: number.toString(16).padStart(64, "0"),
    readStatus: "unread" as const,
  }));
export const snapshot = freezeRecent("scope", saved, Date.parse("2025-04-04T09:00Z"));

const anchors: [number, number, string][] = [
  [178, 2, "helpful in addressing the user input"],
  [527, 2, "context influence, and semantic alignment"],
  [943, 2, "changes in context affect its decisions"],
  [924, 3, "the minimal quantity of information"],
  [159, 2, "little to no effect on object"],
];
export const quotes = anchors.map(([number, page, quote]) => ({
  paperId: String(number),
  sourceKind: "pdf_quote" as const,
  page,
  quote,
  pdfSha256: number.toString(16).padStart(64, "f"),
}));
export const docs = quotes.map(({ paperId, page, quote, pdfSha256 }) => ({
  libraryScope: "scope",
  paperId,
  pdfSha256,
  abstract: "Only an abstract",
  stamp: saved.find((r) => r.id === paperId)!.stamp,
  pages: [{ page, text: "… " + quote + " …" }],
}));
