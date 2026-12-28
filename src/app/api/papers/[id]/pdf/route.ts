import { checkLibraryRequest } from "@/server/library-session";
import { verifyOpenAttachment } from "@/server/db/reading-source";
import { Readable } from "node:stream";
import { failure, getId, type Context } from "@/server/http";
import { repository } from "@/server/db";
import {
  ensurePaperPdfMetadata,
  needsAttachmentBackfill,
  openPaperPdf,
  resolvePaperPdfPath,
} from "@/server/pipeline/pdf";

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || size === 0) return null;
  const [, first, last] = match;
  if (!first && !last) return null;
  if (!first) {
    const suffix = Number(last);
    if (suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last ? Math.min(size - 1, Number(last)) : size - 1;
  return start >= size || end < start ? null : { start, end };
}

export async function GET(request: Request, context: Context) {
  const scoped = request.headers.has("X-Library-Session");
  const rejected = scoped && checkLibraryRequest(request);
  if (rejected) return rejected;
  let paperId: string;
  try {
    paperId = await getId(context);
  } catch {
    return failure(400, "INVALID_INPUT", "无效的论文 ID");
  }

  const repo = repository();
  let paper = repo.getPaper(paperId);
  if (!paper) return failure(404, "NOT_FOUND", "未找到该论文");
  const version = new URL(request.url).searchParams.get("v");
  const attachmentVersion = (current: typeof paper) =>
    current?.metadata.pdfSha256 ?? current?.pdfPath;
  if (version && version !== attachmentVersion(paper)) {
    return failure(404, "NOT_FOUND", "该 PDF 版本已被替换，请重新加载");
  }
  const path = resolvePaperPdfPath(paper, false);
  if (!path) return failure(404, "NOT_FOUND", "该论文尚未下载本地 PDF");

  let file;
  try {
    file = await openPaperPdf(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // A replacement may have been committed and cleaned up during open().
      const latest = repo.getPaper(paperId);
      const replacement = latest && resolvePaperPdfPath(latest, false);
      if (
        latest &&
        replacement &&
        replacement !== path &&
        (!version || version === attachmentVersion(latest))
      ) {
        file = await openPaperPdf(replacement).catch(() => undefined);
        paper = latest;
      }
    }
    if (!file) return failure(404, "NOT_FOUND", "该论文的本地 PDF 不可用");
  }

  if (scoped && version) {
    try {
      // Verify and stream the very same owned descriptor, including range requests.
      await verifyOpenAttachment(file, version);
    } catch {
      await file.close().catch(() => undefined);
      return failure(409, "CONFLICT", "无法核对本地 PDF，请重新打开");
    }
  }
  const stats = await file.stat().catch(() => null);
  if (!stats?.isFile()) {
    await file.close().catch(() => undefined);
    return failure(404, "NOT_FOUND", "该论文的本地 PDF 不可用");
  }
  if (needsAttachmentBackfill(paper)) {
    try {
      paper = (await ensurePaperPdfMetadata(repo, paper, file)) ?? paper;
    } catch {
      // Best-effort lazy backfill must never break PDF streaming.
    }
  }

  const rangeHeader = request.headers.get("range");
  const range =
    rangeHeader === null ? null : byteRange(rangeHeader, stats.size);
  if (rangeHeader !== null && !range) {
    await file.close();
    const response = failure(416, "INVALID_INPUT", "请求的 PDF 字节范围无效");
    response.headers.set("Accept-Ranges", "bytes");
    response.headers.set("Content-Range", `bytes */${stats.size}`);
    return response;
  }

  const safeAsciiName =
    paper.title.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "paper";
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Content-Type": "application/pdf",
    "Content-Length": String(range ? range.end - range.start + 1 : stats.size),
    "Content-Disposition": `inline; filename="${safeAsciiName}.pdf"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-cache",
  });
  if (range)
    headers.set(
      "Content-Range",
      `bytes ${range.start}-${range.end}/${stats.size}`,
    );
  // A cancelled request may have finished opening and verifying the file.
  // Do not construct a Response from an already aborted stream.
  if (request.signal.aborted) {
    await file.close();
    return new Response(null, { status: 499 });
  }
  if (request.method === "HEAD") {
    await file.close();
    return new Response(null, { status: range ? 206 : 200, headers });
  }

  // Holding the descriptor keeps this version readable through a replacement.
  // The reader can navigate away before Next starts consuming the body.
  // In that case stream backpressure alone never releases the descriptor.
  const stream = file.createReadStream({
    ...(range ?? { start: 0 }),
    signal: request.signal,
  });
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    status: range ? 206 : 200,
    headers,
  });
}

export const HEAD = GET;
