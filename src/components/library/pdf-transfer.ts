import { z } from "zod";
import { paper } from "@/shared";
import { pdfFailureReasons } from "@/shared/pdf-access";
import { ApiFault, decodeFault, errors, LibraryChanged, libraryFetch, request } from "../api";

const downloadResult = z.strictObject({
  paper,
  pageCount: z.int().positive(),
  parser: z.enum(["mineru", "docling", "pdftotext", "builtin"]),
});

export async function fetchPaperPdf(
  id: string,
  file?: File,
  source?: "browser" | "triage",
  replacePdf?: string,
) {
  const path = "/api/papers/" + encodeURIComponent(id) + "/download";
  if (!file) return request(path, downloadResult, "POST", {});
  const form = new FormData();
  form.set("file", file);
  if (source) form.set("source", source);
  else if (replacePdf) form.set("replacePdf", replacePdf);
  const response = await libraryFetch(path, { method: "POST", body: form });
  if (!response.ok) throw new ApiFault(decodeFault(response.status, null, response.headers));
  return downloadResult.parse(await response.json());
}

export function pdfDownloadError(error: unknown) {
  if (error instanceof LibraryChanged) return error.message;
  if (error instanceof ApiFault && pdfFailureReasons.some((reason) => reason === error.fault.reason))
    return error.message;
  return errors()("PDF_UNAVAILABLE");
}

export function pdfUploadError(error: unknown) {
  if (error instanceof LibraryChanged) return error.message;
  if (error instanceof ApiFault) {
    const { status, reason } = error.fault;
    if (status === 409) return errors()("PDF_CONFLICT");
    if (status === 413) return errors()("PDF_TOO_LARGE");
    if (status !== 400 || (reason && reason !== "INVALID_INPUT")) return error.message;
  }
  return errors()("PDF_INVALID");
}
