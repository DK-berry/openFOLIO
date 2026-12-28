import { afterEach, expect, it, vi } from "vitest";
import { verifyBrowserPdf } from "@/server/pipeline/pdf-identity";
import * as worker from "@/server/pipeline/pdf-worker";
import { buildFixturePdf } from "../fixtures/reader-pdf";

const title = "Language Transfer and Neural Retrieval";
const doi = "10.5555/numbered", other = "10.5555/other-work";
const paper = { title, doi, authors: ["Alice Chen"], uniqueKey: "doi:" + doi,
  externalUrl: "https://doi.org/" + doi, arxivId: null };
const url = "https://arxiv.org/pdf/2401.32003.pdf";
const source = { requested: url, actual: url };
const address = "[1] Northbridge Research, Boston, USA";
const history = "This article was accepted on May 12, 2025.";

afterEach(() => vi.restoreAllMocks());

// These layouts include non-Latin text and punctuation unsupported by the
// fixture's Helvetica font. Inject only the PDF worker's extracted text.
function verify(lines: string[], identifiers: string[] = []) {
  vi.spyOn(worker, "inspectPdf").mockResolvedValue({
    firstPageText: lines.join("\n"), identifiers, pageCount: 1,
  });
  return verifyBrowserPdf(Buffer.alloc(0), paper, source);
}

it.each([
  ["history", [history, "DOI: @"]],
  ["editor", ["We thank the associate editor for handling this submission.", "doi = @."]],
  ["multiple addresses", ["[2] Port", "Ottawa, Canada", history, "DOI:", "https://doi.org/@"]],
  ["wrapped slash", [history, "Digital Object Identifier: 10.5555/", "@suffix"]],
  ["wrapped prefix", [history, "DOI: 10.5555", "/@suffix"]],
  ["ordered fields", ["DOI: " + doi, history, "Published online 12 May 2025", "doi: @"]],
  ["reverse order", [history, "https://dx.doi.org/@", "Article DOI: " + doi]],
  ["parentheses", [history, "(DOI: @)."]],
  ["Chinese", ["本文于2025年5月12日录用。", "数字对象标识符（DOI）：@。"]],
  ["French", ["Article accepté le 12 mai 2025.", "DOI : <https://doi.org/@>"]],
  ["unheaded", [history, "DOI: @", "We investigate retrieval."]],
  ["separate field after a cited source", ["For related data see https://doi.org/10.5555/data", "DOI: @"]],
  ["two fields on one line", ["See https://doi.org/10.5555/data. DOI: @"]],
  ["citation and article", ["See Smith et al. (2022). Article DOI: @"]],
  ["wrapped resolver", [history, "doi: https://doi.org/", "@"]],
] as const)("checks each independent field in the heading (%s)", async (tag, fields) => {
  for (const value of [doi, other]) {
    const lines = fields.map(line => line.replace("@suffix", value.split("/")[1]!).replace("@", value));
    const result = verify([title, "Alice Chen [1,2]", address, ...lines, ...(tag === "unheaded" ? [] : ["Abstract"])]);
    if (value === doi) await expect(result).resolves.toMatchObject({ match: "title" });
    else await expect(result).rejects.toMatchObject({ reason: "PDF_DOI_MISMATCH" });
  }
});

it.each([
  ["numbered citation", "[1] R. Singh, Approaches to retrieval. Journal of Search 8, 2023.\nhttps://doi.org/@"],
  ["continued citation", "[1] R. Singh, Approaches to retrieval.\nJournal of Search 8, 2023.\nhttps://doi.org/@"],
  ["abbreviated citation", "[1] Singh et al. 2023. Approaches to retrieval.\nDOI: @"],
  ["numbered note", "[1] For an earlier comparison, see https://doi.org/@"],
  ["reference with label", "[1] R. Singh, Approaches to retrieval. Journal of Search 8, 2023.\nDOI: @"],
  ["open citation", "For an earlier comparison, see\nDOI: @"],
  ["inline citation", "Here we cite the previous dataset (doi: @)."],
  ["inline", "We compare our results with those reported in DOI: @."],
  ["Chinese", "其他模型详见文献 [1]，DOI：@。"],
  ["explicit section", "1. Introduction\n[1] Smith et al. 2025. Related DOI: @"],
  ["abstract", "Abstract.\nOther work\nDOI: @"],
  ["references", "参考文献\n[1] DOI: @"],
])("does not use a cited identifier as an article field (%s)", async (_, citation) => {
  for (const value of [doi, other]) {
    await expect(verify([title, "Alice Chen", citation.replace("@", value), "We revisit the approach above."]))
      .resolves.toMatchObject({ match: "title" });
  }
});

it("does not let an unmatched attribution override a conflict, even with matching XMP", async () => {
  for (const identifiers of [[], [doi]]) {
    await expect(verify([title, "Alice Chen", "This work is associated with " + other, "Abstract"], identifiers))
      .rejects.toMatchObject({ reason: "PDF_UNVERIFIED" });
  }
});

it.each([
  ["unresolved numbered address", "[2] Twin Rivers, Canada (2024)"],
  ["editorial statement", "Our report is based on the manuscript received 12 May 2025."],
  ["numbered address and date", "[2] Twin Rivers, Canada\nRevised April 8, 2024."],
])("does not treat an independent field after %s as a citation without an abstract", async (_, line) => {
  for (const value of [doi, other]) {
    const result = verify([title, "Alice Chen", line, "https://doi.org/" + value, "We investigate retrieval."]);
    if (value === doi) await expect(result).resolves.toMatchObject({ match: "title" });
    else await expect(result).rejects.toMatchObject({ reason: "PDF_DOI_MISMATCH" });
  }
});

it("keeps a short arXiv stamp visible after a declaration", async () => {
  for (const id of ["2401.32003", "1810.04805"]) {
    const result = verify([title, "Alice Chen", history, "arXiv:" + id, "Abstract"]);
    if (id === "2401.32003") await expect(result).resolves.toMatchObject({ match: "title" });
    else await expect(result).rejects.toMatchObject({ reason: "PDF_UNVERIFIED" });
  }
});

// Two layouts, five fixed cases each. Use actual page streams without XMP
// and exercise both the source-aware and the source-less verification call.
for (const [layout, abstract] of [["D", "Abstract"], ["E", "Abstract. "]]) {
  it.each([
    ["01", address, "Article DOI: " + other, false],
    ["02", address.slice(4), "Article DOI: " + other, false],
    ["03", address.replace("Research", "University"), "Article DOI: " + other, false],
    ["04", address, "Article DOI: " + doi, true],
    ["05", "Introduction", "[1] Smith et al. 2025. Related DOI: " + other, true],
  ] as const)(layout + "%s checks the printed article identity", async (_, affiliation, field, accept) => {
    const lines = ["Alice Chen [1]", affiliation, field, abstract, "Different experiment."];
    const stream = lines.map((s, i) => `BT /F1 11 Tf 50 ${697 - 22 * i} Td (${s}) Tj ET`).join("\n");
    const bytes = buildFixturePdf([title], undefined, { 1: stream });
    for (const origin of [source, undefined]) {
      const result = verifyBrowserPdf(bytes, paper, origin);
      if (accept) await expect(result).resolves.toMatchObject({ match: "title" });
      else await expect(result).rejects.toMatchObject({ reason: "PDF_DOI_MISMATCH" });
    }
  });
}
