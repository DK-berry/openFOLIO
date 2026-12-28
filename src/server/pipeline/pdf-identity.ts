import { inspectPdf } from "./pdf-worker";
import { PdfError } from "./pdf";
import { normalizeDoi } from "@/server/connectors/dedupe";
import type { Paper } from "@/shared";

function normalizeTitle(title: string) {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export async function verifyBrowserPdf(
  bytes: Buffer,
  paper: Pick<Paper, "doi" | "title">,
): Promise<"doi" | "title"> {
  return verifyIdentity(bytes, paper, "identity");
}

export async function verifyResearchPdf(bytes: Buffer, paper: Pick<Paper, "doi" | "title">) {
  return verifyIdentity(bytes, paper, "source-identity");
}

async function verifyIdentity(
  bytes: Buffer,
  paper: Pick<Paper, "doi" | "title">,
  mode: "identity" | "source-identity",
): Promise<"doi" | "title"> {
  const { firstPageText, identifiers } = await inspectPdf(bytes, mode);
  const documentDois = identifiers.flatMap((value) => normalizeDoi(value) ?? []);

  const expectedDoi = normalizeDoi(paper.doi);
  if (expectedDoi && documentDois.length) {
    if (documentDois.some((doi) => doi !== expectedDoi) || !firstPageText.trim())
      throw new PdfError(
        "PDF 内的 DOI 与这篇论文不匹配，或文件没有可读取的首页正文",
      );
    if (mode === "identity") return "doi";
  }

  // Match a full title in the first-page heading, including titles wrapped
  // over multiple lines. A mention in the abstract or references is not proof.
  const expectedTitle = normalizeTitle(paper.title);
  const heading =
    firstPageText.slice(0, 2000).split(/^\s*a\s*b\s*s\s*t\s*r\s*a\s*c\s*t\b/im)[0] ?? "";
  const lines = heading.split("\n").map(normalizeTitle).filter(Boolean);
  if (
    expectedTitle.length >= 12 &&
    lines.some((_, index) => {
      // A cited title under another document's heading is not authorship.
      if (mode === "source-identity" && index !== 0) return false;
      let candidate = "";
      for (const line of lines.slice(index)) {
        candidate += line;
        if (candidate === expectedTitle) return true;
        if (!expectedTitle.startsWith(candidate)) break;
      }
      return false;
    })
  )
    return "title";

  throw new PdfError("无法从 PDF 的 DOI 或首页标题核对这篇论文，请选择对应的论文 PDF");
}
