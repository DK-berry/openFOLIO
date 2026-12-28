import { expect, it } from "vitest";
import { verifyEvidence } from "@/server/research/assistant/evidence";
import { snapshot, docs, quotes } from "./sample";

it("checks five short source anchors against the same library, paper, version, and physical page", () => {
  for (const [i, quote] of quotes.entries()) {
    const doc = docs[i];
    expect(verifyEvidence(snapshot, doc, quote)).toEqual(quote);
    for (const bad of [
      { page: 1 },
      { page: 0 },
      { paperId: "foreign" },
      { pdfSha256: "1".repeat(64) },
      { quote: "invented" },
      { quote: "" },
      { approved: true },
    ]) {
      expect(verifyEvidence(snapshot, doc, { ...quote, ...bad })).toBeNull();
    }
    for (const change of [
      { libraryScope: "foreign" },
      { stamp: "0".repeat(64) },
      { pages: [] },
      { paperId: "other" },
    ]) {
      expect(verifyEvidence(snapshot, { ...doc, ...change }, quote)).toBeNull();
    }
    expect(verifyEvidence(snapshot, undefined, quote)).toBeNull();
  }
});

it("never borrows a page number for an abstract or matches a substring in a negated result", () => {
  const abstract = { sourceKind: "abstract", paperId: "178", quote: "Only an abstract" };
  expect(verifyEvidence(snapshot, docs[0], abstract)).toEqual(abstract);
  expect(verifyEvidence(snapshot, docs[0], { ...abstract, page: 1 })).toBeNull();
  expect(
    verifyEvidence(
      snapshot,
      { ...docs[0], abstract: "ineffective" },
      { ...abstract, quote: "effective" },
    ),
  ).toBeNull();
  expect(
    verifyEvidence(
      snapshot,
      { ...docs[0], abstract: "observed −4.3%" },
      { ...abstract, quote: "4.3" },
    ),
  ).toBeNull();
});
