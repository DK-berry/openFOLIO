import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { failure, getId, InvalidInput, multipartBody, optionalJson, type Context } from "@/server/http";
import { repository } from "@/server/db";
import {
  downloadAndParsePaperPdf,
  isValidPdfBuffer,
  MAX_PDF_BYTES,
  PdfDownloadInProgress,
  PdfConflict,
  PdfTooLarge,
  PdfVerificationError,
  pdfFailureMessage,
  pdfFailureReason,
  storeAndParsePaperPdf,
} from "@/server/pipeline/pdf";
import { httpUrl } from "@/shared";
import { storedPaper } from "@/server/db/publication-links";

const downloadBodySchema = z.strictObject({
  oaPdfUrl: httpUrl.optional(),
});

const downloadResponseSchema = z.strictObject({
  paper: storedPaper,
  pageCount: z.int().positive(),
  parser: z.enum(["mineru", "docling", "pdftotext", "builtin"]),
});

export async function POST(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  let paperId: string;
  try {
    paperId = await getId(context);
  } catch {
    return failure(400, "INVALID_INPUT", "无效的论文 ID");
  }

  const repo = repository();
  const existing = repo.getPaper(paperId);
  if (!existing) {
    return failure(404, "NOT_FOUND", "未找到该论文");
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim();

  try {
    if (contentType === "multipart/form-data") {
      const form = await multipartBody(request, MAX_PDF_BYTES + 256 * 1024);
      const fileEntry = form.get("file");
      if (!(fileEntry instanceof File)) {
        return failure(400, "INVALID_INPUT", "请选择有效的 PDF 文件");
      }
      if (fileEntry.size > MAX_PDF_BYTES) {
        throw new PdfTooLarge();
      }
      const buffer = Buffer.from(await fileEntry.arrayBuffer());
      if (!isValidPdfBuffer(buffer)) {
        return failure(400, "INVALID_INPUT", "上传的文件不是有效的 PDF 文档");
      }
      const replacement = form.get("replacePdf");
      const { paper: updated, parsed } = await storeAndParsePaperPdf(
        repo,
        paperId,
        buffer,
        {
          // Only a local, explicit replace action can authorize a write.
          replacePdf: !form.has("source") && typeof replacement === "string"
            ? replacement : undefined,
          verifyDownload:
            form.get("source") === "browser" ? "browser" : undefined,
        },
      );
      return Response.json(
        downloadResponseSchema.parse({
          paper: updated,
          pageCount: parsed.pageCount,
          parser: parsed.parser,
        }),
      );
    }

    let overrideUrl: string | undefined;
    if (contentType === "application/json") {
      overrideUrl = (await optionalJson(request, downloadBodySchema))?.oaPdfUrl;
    }

    const { paper: updated, parsed } = await downloadAndParsePaperPdf(
      repo,
      paperId,
      { overrideUrl, signal: request.signal },
    );

    return Response.json(
      downloadResponseSchema.parse({
        paper: updated,
        pageCount: parsed.pageCount,
        parser: parsed.parser,
      }),
    );
  } catch (error) {
    if (error instanceof InvalidInput)
      return failure(error.status, "INVALID_INPUT", error.message, error.issues);
    if (error instanceof PdfTooLarge) return failure(413, "INVALID_INPUT", error.message);
    if (error instanceof PdfVerificationError)
      return failure(400, "INVALID_INPUT", error.message, undefined, error.reason);
    if (error instanceof PdfConflict || error instanceof PdfDownloadInProgress) return failure(409, "CONFLICT", error.message);
    return failure(400, "INVALID_INPUT", pdfFailureMessage(error), undefined,
      contentType === "multipart/form-data" ? "INVALID_INPUT" : pdfFailureReason(error));
  }
}
