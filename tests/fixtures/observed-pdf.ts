import type { Paper } from "@/shared";

// Fixture for newly published, hashed PDFs. b466f8a consumes this option,
// v0.14 ignores it. On integration import replacementToken from pdf-access
// and rerun the missing/stale-token tests against the protected writer.
export function observedOptions(paper: Paper) {
  if (!paper.pdfPath) return { preservePdf: false };
  const { pdfVersion, pdfSha256 } = paper.metadata;
  if (typeof pdfVersion !== "number" || typeof pdfSha256 !== "string")
    throw Error("Unversioned test attachment");
  return { preservePdf: false, replacePdf: [paper.id, pdfVersion, pdfSha256].join(":") };
}
