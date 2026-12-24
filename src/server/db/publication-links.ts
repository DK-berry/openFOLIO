import { z } from "zod";
import { date, httpUrl, paper, radarFeedItem, radarItem } from "@/shared";

const cvfOrigin = "https://openaccess.thecvf.com";
const cvfPaperPath = /^\/content\/CVPR\d{4}\/html\/[\w-]+_paper\.html$/;
const cvfPdfPath = /^\/content\/CVPR\d{4}\/papers\/[\w-]+_paper\.pdf$/;

function legacyLink(value: unknown, cvfPath: RegExp) {
  if (typeof value !== "string") return value;
  // Historical audit imports stored CVF paths without the proceedings origin.
  const url = cvfPath.test(value) ? cvfOrigin + value : value;
  const parsed = httpUrl.safeParse(url);
  return parsed.success ? parsed.data : null;
}

// Historical audit imports stored month-precision dates (for example
// "2025-12") or year-only item timestamps. Normalize them before validation so
// year-filtered feeds keep loading instead of rejecting the whole response.
function storedPublishedAt(value: unknown) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (date.safeParse(trimmed).success) return trimmed;
  if (/^\d{4}$/.test(trimmed)) return null;
  const partial = /^(\d{4})-(\d{1,2})$/.exec(trimmed);
  if (partial) {
    const candidate = `${partial[1]}-${String(Number(partial[2])).padStart(2, "0")}-01`;
    return date.safeParse(candidate).success ? candidate : null;
  }
  const prefix = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(trimmed);
  if (!prefix) return null;
  const candidate = `${prefix[1]}-${String(Number(prefix[2])).padStart(2, "0")}-${String(Number(prefix[3])).padStart(2, "0")}`;
  return date.safeParse(candidate).success ? candidate : null;
}

const publicationDateSchema = z
  .union([z.iso.date(), z.string().regex(/^\d{4}$/)])
  .nullable();
function storedPublicationDate(value: unknown) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (/^\d{4}$/.test(trimmed)) return trimmed;
  return storedPublishedAt(trimmed);
}

// Project stored links before validating the full response. Write schemas still
// require an absolute HTTP(S) publication URL.
const links = {
  externalUrl: z.preprocess(
    (value) => legacyLink(value, cvfPaperPath),
    httpUrl.nullable(),
  ),
  oaPdfUrl: z.preprocess(
    (value) => legacyLink(value, cvfPdfPath),
    httpUrl.nullable(),
  ),
};

// Legacy connector imports could persist identifiers beyond the write limit.
const storedIdentifiers = {
  uniqueKey: z.string().min(1).max(8192).regex(/^(doi|arxiv|title):\S+$/),
  doi: z.string().max(8192).nullable(),
  arxivId: z.string().max(8192).nullable(),
};
const storedDates = {
  publishedAt: z.preprocess(storedPublishedAt, date.nullable()),
};

export const storedRadarItem = radarItem.extend({ ...links, ...storedDates });
export const storedRadarList = z.array(
  radarFeedItem.extend({
    ...links,
    ...storedDates,
    publicationDate: z.preprocess(
      storedPublicationDate,
      publicationDateSchema.optional(),
    ),
  }),
);
export const storedPaper = paper.extend({
  ...storedIdentifiers,
  ...links,
  ...storedDates,
  metadata: paper.shape.metadata.transform((metadata) => ({
    ...metadata,
    ...(typeof metadata.pdfError === "string" && { pdfError: "PDF 下载与解析失败，请重试" }),
  })),
});
export const storedPaperList = z.array(storedPaper);
