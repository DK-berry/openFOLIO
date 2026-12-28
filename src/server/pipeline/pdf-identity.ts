import { extractPageInWorker, inspectPdf } from "./pdf-worker";
import { PdfVerificationError } from "./pdf";
import { normalizeArxivId, normalizeDoi } from "@/server/connectors/dedupe";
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
  publicSource?: string,
): Promise<"doi" | "title"> {
  const { firstPageText, identifiers, pageCount } = await inspectPdf(bytes, "identity");
  const documentDois = identifiers.flatMap((value) => normalizeDoi(value) ?? []);

  const expectedDoi = normalizeDoi(paper.doi);
  if (expectedDoi && documentDois.length) {
    if (
      documentDois.every((doi) => doi === expectedDoi) &&
      firstPageText.trim()
    )
      return "doi";
    throw new PdfVerificationError(
      "PDF_DOI_MISMATCH",
      "PDF 内的 DOI 与这篇论文不匹配，或文件没有可读取的首页正文",
    );
  }

  // Match a full title in the first-page heading, including titles wrapped
  // over multiple lines. A mention in the abstract or references is not proof.
  const expectedTitle = normalizeTitle(paper.title);
  let page = firstPageText;
  let cover = false;
  if (publicSource) {
    // PDF.js may join the vertical arXiv stamp to the first title line.
    const arxivId = normalizeArxivId(publicSource);
    const stamp = /^\s*arXiv:(\S+)\s+\[[^\]\n]+\]\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+/i.exec(page);
    if (arxivId && stamp && normalizeArxivId(stamp[1]) === arxivId)
      page = page.slice(stamp[0].length);
    // Repository cover sheets cite the deposited article. The citation
    // alone is insufficient: require its DOI and the next page's title.
    const front = page.slice(0, 1200);
    if (expectedDoi && pageCount > 1 && /Version:\s*Accepted\s+Version/i.test(front)) {
      const links = front.match(/https?:\/\/(?:dx\.)?doi\.org\/\S+/gi) ?? [];
      if (links.length !== 1 || normalizeDoi(links[0]) !== expectedDoi)
        throw new PdfVerificationError("PDF_UNVERIFIED", "未能核对机构封面的 DOI");
      page = await extractPageInWorker(bytes, 2);
      cover = true;
    }
  }
  const heading =
    page
      .slice(0, 2000)
      .split(/^\s*a\s*b\s*s\s*t\s*r\s*a\s*c\s*t\b/im)[0] ?? "";
  const lines = heading.split("\n").map(normalizeTitle).filter(Boolean);
  if (
    expectedTitle.length >= 12 &&
    lines.some((_, index) => {
      let candidate = "";
      for (const line of lines.slice(index)) {
        candidate += line;
        if (candidate === expectedTitle) return true;
        if (!expectedTitle.startsWith(candidate)) break;
      }
      return false;
    })
  )
    return cover ? "doi" : "title";

  throw new PdfVerificationError(
    "PDF_UNVERIFIED",
    "无法从 PDF 的 DOI 或首页标题核对这篇论文，请选择对应的论文 PDF",
  );
}
