import { radarPdfCandidate } from "../papers/attachment-identity";
import { identifiers, incompatible } from "@/shared/identifiers";
import { onStop, track } from "../lifecycle";
import { recordDiagnostic } from "../diagnostics";
import { wakeWatches } from "../research/work/outbox";
import { exactTitle, resolvePaper, strong } from "../papers/identity";
import { outboundFetch, publicUrl, readBounded } from "../outbound";
import { extractBuiltinInWorker, inspectPdf, PdfInspectionError, withPdfBudget } from "./pdf-worker";
import { normalizePageText } from "./pdf-text.mjs";
import { layoutPages, numberedPages } from "./pdf-boundaries";
export { extractPagesBuiltin } from "./pdf-text.mjs";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  realpathSync,
  lstatSync,
  openSync,
  closeSync,
  fstatSync,
  createWriteStream,
  readFileSync,
  rmSync,
} from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { join, resolve, sep, isAbsolute, relative } from "node:path";
import { promisify } from "node:util";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { highlights, jobs, papers, radarItems } from "@/server/db/schema";
import type { Repository } from "@/server/db";
import {
  buildPublisherRequestHeaders,
  trustedPdfOrigin,
  downloadPublisherPdfInBrowser,
} from "@/server/publishers/session";
import type { Paper, PaperInput } from "@/shared";
import { elsevierDoi } from "@/shared/elsevier-doi";
import { copyVersion, oaLocations, pdfLocationKey, pdfRequestKey } from "../papers/oa-locations";
import { deriveOaPdfCandidates, replacementToken, type PdfFailureReason } from "@/shared/pdf-access";
export { deriveOaPdfCandidates, deriveOaPdfUrl, extractArxivIdFromUrl } from "@/shared/pdf-access";
import {
  resolveElsevierPdf,
  scienceDirectOrigin,
} from "@/server/publishers/elsevier";
import type { PublisherPdfBrowserStage } from "@/server/publishers/browser";
import { isBusy } from "../http";
import { describePdfCopy, verifyBrowserPdf } from "./pdf-identity";

const execFileAsync = promisify(execFile);

export const MAX_PDF_BYTES = 50 * 1024 * 1024;

export class PdfTooLarge extends Error {
  constructor() {
    super("PDF 文件大小不能超过 50 MiB");
  }
}

function limitPdfStream(stream: ReadableStream<Uint8Array>) {
  let bytes = 0;
  return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MAX_PDF_BYTES) throw new PdfTooLarge();
      controller.enqueue(chunk);
    },
  }));
}

const DOWNLOAD_TIMEOUT_MS = 30_000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Folio/2.0";
export const PDF_ACCESS_ERROR =
  "未获取到这篇论文的 PDF，无法判断访问权限。请在出版商网页查看或上传本地 PDF";

export const parsedPageSchema = z.strictObject({
  page: z.int().positive(),
  text: z.string(),
});

export const parsedDocumentSchema = z.strictObject({
  paperId: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  pageCount: z.int().positive(),
  parser: z.enum(["mineru", "docling", "pdftotext", "builtin"]),
  pageStatus: z.literal("needs_review").optional(),
  extractedAt: z.iso.datetime(),
  pages: z.array(parsedPageSchema).min(1),
});

export type ParsedPage = z.infer<typeof parsedPageSchema>;
export type ParsedDocument = z.infer<typeof parsedDocumentSchema>;

export function getDataDir(): string {
  const custom = process.env.FOLIO_DATA_DIR?.trim();
  return custom
    ? resolve(/*turbopackIgnore: true*/ custom)
    : join(/*turbopackIgnore: true*/ process.cwd(), "data");
}

export function getPdfsDir(): string {
  return join(getDataDir(), "pdfs");
}

export function getParsedDir(): string {
  return join(getDataDir(), "parsed");
}

export function safeFileStem(paperId: string): string {
  const cleaned = paperId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 96);
  if (!cleaned) {
    throw new PdfError("无效的论文标识");
  }
  return cleaned;
}

export function assertPathInside(rootDir: string, targetPath: string): string {
  const root = resolve(rootDir);
  const resolved = resolve(targetPath);
  if (resolved !== root && !resolved.startsWith(root + sep)) {
    throw new PdfError("非法文件路径");
  }
  return resolved;
}

export function sha256Hex(buffer: Buffer | Uint8Array): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function isValidPdfBuffer(buffer: Buffer | Uint8Array): boolean {
  if (buffer.byteLength < 8 || buffer.byteLength > MAX_PDF_BYTES) {
    return false;
  }
  const head = Buffer.from(
    buffer.subarray(0, Math.min(1024, buffer.byteLength)),
  ).toString("latin1");
  return /^\s*%PDF-\d\.\d/.test(head);
}

function ownedDirectory(dir: string) {
  const data = realpathSync(getDataDir());
  if (
    !lstatSync(dir).isDirectory() ||
    realpathSync(dir) !== join(data, relative(getDataDir(), dir))
  )
    throw new PdfError("附件目录异常");
}
function checkedAttachment(dir: string, path: string) {
  const safe = assertPathInside(dir, path);
  ownedDirectory(dir);
  const info = lstatSync(safe);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    realpathSync(safe) !== join(realpathSync(dir), relative(dir, safe))
  )
    throw new PdfError("附件路径异常");
  return info;
}
const readFlags =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
export async function openPaperPdf(path: string) {
  const expected = checkedAttachment(getPdfsDir(), path);
  const file = await open(/* turbopackIgnore: true */ path, readFlags);
  try {
    const actual = await file.stat();
    if (
      !actual.isFile() ||
      actual.nlink !== 1 ||
      expected.dev !== actual.dev ||
      expected.ino !== actual.ino
    )
      throw new PdfError("附件已更改");
    return file;
  } catch (e) {
    await file.close();
    throw e;
  }
}
export function resolvePaperPdfPath(
  paper: Pick<Paper, "pdfPath">,
  checkExists = true,
): string | null {
  if (!paper.pdfPath) return null;
  try {
    const candidate = isAbsolute(paper.pdfPath)
      ? paper.pdfPath
      : join(/*turbopackIgnore: true*/ process.cwd(), paper.pdfPath);
    const safe = assertPathInside(getPdfsDir(), candidate);
    if (checkExists) checkedAttachment(getPdfsDir(), safe);
    return safe;
  } catch {
    return null;
  }
}

export function readParsedDocument(
  paper: Pick<Paper, "parsedMdPath">,
  limit = Infinity,
): ParsedDocument | null {
  if (!paper.parsedMdPath) return null;
  try {
    const candidate = isAbsolute(paper.parsedMdPath)
      ? paper.parsedMdPath
      : join(/*turbopackIgnore: true*/ process.cwd(), paper.parsedMdPath);
    const safe = assertPathInside(getParsedDir(), candidate);
    const expected = checkedAttachment(getParsedDir(), safe);
    const fd = openSync(safe, readFlags);
    let raw: unknown;
    try {
      const actual = fstatSync(fd);
      if (
        !actual.isFile() ||
        actual.nlink !== 1 ||
        actual.dev !== expected.dev ||
        actual.ino !== expected.ino || actual.size > limit
      )
        return null;
      raw = JSON.parse(readFileSync(fd, "utf8"));
    } finally {
      closeSync(fd);
    }
    const parsed = parsedDocumentSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Page-indexed text extraction (MinerU/Docling -> pdftotext -> built-in JS)
// ---------------------------------------------------------------------------

async function tryDeepParser(
  pdfBuffer: Buffer,
  fileName: string,
  pageCount: number,
): Promise<{ parser: "mineru" | "docling"; pages: ParsedPage[] } | null> {
  const mineruUrl = process.env.MINERU_API_URL?.trim();
  const doclingUrl = process.env.DOCLING_API_URL?.trim();
  const endpoint = mineruUrl || doclingUrl;
  if (!endpoint) return null;
  const parser: "mineru" | "docling" = mineruUrl ? "mineru" : "docling";
  try {
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(pdfBuffer)], { type: "application/pdf" }),
      fileName,
    );
    const signal = AbortSignal.timeout(30_000);
    const response = await fetch(endpoint, {
      method: "POST",
      body: form,
      signal,
      redirect: "error",
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return null;
    }
    const payload = JSON.parse((await readBounded(response.body, 16 * 1024 * 1024, signal)).toString("utf8")) as {
      pages?: Array<{ page?: number; text?: string; markdown?: string }>;
      markdown?: string;
    };
    if (Array.isArray(payload.pages) && payload.pages.length > 0 && payload.pages.length <= 1000) {
      const pages = numberedPages(payload.pages, pageCount);
      if (pages) return { parser, pages };
    }
    if (pageCount === 1 && typeof payload.markdown === "string" && payload.markdown.trim()) {
      return {
        parser,
        pages: [{ page: 1, text: normalizePageText(payload.markdown) }],
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function tryPdftotext(buffer: Buffer, pageCount: number): Promise<ParsedPage[] | null> {
  const deadline = Date.now() + 20_000;
  let remaining = 25 * 1024 * 1024;
  async function read(first: number, last: number) {
    const timeout = deadline - Date.now();
    if (timeout <= 0 || remaining <= 0) throw new PdfInspectionError("processing");
    const extraction = execFileAsync(
      "pdftotext",
      ["-f", String(first), "-l", String(last), "-enc", "UTF-8", "-layout", "-", "-"],
      { maxBuffer: remaining, timeout },
    );
    // Pass exactly the bytes already read from the verified handle. Never reopen a mutable path.
    extraction.child?.stdin
      ?.on("error", () => {
        // execFile reports early parser exit on the promise below.
      })
      .end(buffer);
    const { stdout } = await extraction;
    remaining -= Buffer.byteLength(stdout);
    return stdout;
  }
  try {
    const pages = await layoutPages(pageCount, read);
    return pages?.some((p) => p.text.length > 0) ? pages : null;
  } catch {
    return null;
  }
}

export async function extractPdfPages(
  pdfBuffer: Buffer,
  paperId: string,
  { localOnly = false } = {},
): Promise<ParsedDocument> {
  return parsePhysicalPages(pdfBuffer, paperId, localOnly);
}

async function parsePhysicalPages(
  pdfBuffer: Buffer,
  paperId: string,
  localOnly: boolean,
  verifiedCount?: number,
): Promise<ParsedDocument> {
  const pageCount = verifiedCount ?? (await inspectPdf(pdfBuffer, "count")).pageCount;
  const sha256 = sha256Hex(pdfBuffer);
  const fileName = `${safeFileStem(paperId)}.pdf`;

  let parser: ParsedDocument["parser"] = "builtin";
  let pages: ParsedPage[] | null = null;

  const deep = localOnly ? null : await tryDeepParser(pdfBuffer, fileName, pageCount);
  if (deep) {
    parser = deep.parser;
    pages = deep.pages;
  }

  if (!pages) {
    const cliPages = await tryPdftotext(pdfBuffer, pageCount);
    if (cliPages) {
      parser = "pdftotext";
      pages = cliPages;
    }
  }

  if (!pages) {
    parser = "builtin";
    pages = await extractBuiltinInWorker(pdfBuffer).catch(() => null);
  }

  const review = !pages || pages.length !== pageCount || pages.some((p, i) => p.page !== i + 1);
  return parsedDocumentSchema.parse({
    paperId,
    sha256,
    pageCount,
    parser,
    extractedAt: new Date().toISOString(),
    ...(review && { pageStatus: "needs_review" }),
    pages: review ? Array.from({ length: pageCount }, (_, i) => ({ page: i + 1, text: "" })) : pages,
  });
}

type StagedPdf = { path: string; sha256: string; bytes: number };

async function stagePdf(
  input: Buffer | ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): Promise<StagedPdf> {
  const dir = getPdfsDir();
  await mkdir(dir, { recursive: true });
  ownedDirectory(dir);
  const path = join(dir, `${randomUUID()}.pdf.part`);
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    if (Buffer.isBuffer(input)) {
      if (input.byteLength > MAX_PDF_BYTES) throw new PdfTooLarge();
      await writeFile(path, input, { flag: "wx", flush: true });
      hash.update(input);
      bytes = input.byteLength;
    } else {
      await pipeline(
        Readable.fromWeb(
          limitPdfStream(input) as NodeReadableStream<Uint8Array>,
        ),
        new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            hash.update(chunk);
            bytes += chunk.byteLength;
            callback(null, chunk);
          },
        }),
        createWriteStream(path, { flags: "wx", flush: true }),
        { signal },
      );
    }
    return { path, sha256: hash.digest("hex"), bytes };
  } catch (error) {
    await discardPdfFile(path);
    throw error;
  }
}

async function discardPdfFile(path: string) {
  await rm(path, { force: true }).catch(() =>
    console.error("Folio PDF cleanup failed"),
  );
}

async function readStagedPdf(staged: StagedPdf) {
  const file = await openPaperPdf(staged.path);
  try {
    if ((await file.stat()).size !== staged.bytes) throw new PdfConflict();
    // Never allocate beyond the reservation, even if the file grows while
    // queued. The publication path also verifies the digest before rename.
    const buffer = Buffer.allocUnsafeSlow(staged.bytes);
    let at = 0;
    while (at < staged.bytes) {
      const { bytesRead } = await file.read(buffer, at, staged.bytes - at, at);
      if (!bytesRead) throw new PdfConflict();
      at += bytesRead;
    }
    if ((await file.stat()).size !== staged.bytes) throw new PdfConflict();
    return buffer;
  } finally {
    await file.close();
  }
}

export function cleanupPaperPdf(
  repo: Repository,
  attachment: Pick<Paper, "pdfPath" | "parsedMdPath">,
) {
  // Paths published by this pipeline are unique and never reused.
  setImmediate(() => {
    if (!repo.isOpen()) return;
    for (const [path, dir, column] of [
      [attachment.pdfPath, getPdfsDir(), papers.pdfPath],
      [attachment.parsedMdPath, getParsedDir(), papers.parsedMdPath],
    ] as const) {
      if (!path) continue;
      try {
        const safe = assertPathInside(dir, path);
        checkedAttachment(dir, safe);
        if (
          !repo.db
            .select({ id: papers.id })
            .from(papers)
            .where(eq(column, path))
            .get()
        ) {
          rmSync(safe, { force: true });
        }
      } catch {
        console.error("Folio PDF cleanup failed");
      }
    }
  });
}

export class PdfError extends Error {}
export class PdfVerificationError extends PdfError {
  constructor(readonly reason: "PDF_DOI_MISMATCH" | "PDF_UNVERIFIED", message: string) {
    super(message);
  }
}
export class PdfConflict extends PdfError {
  constructor() { super("PDF 版本不同，已保留原件和批注。请将不同版本单独导入。"); }
}
export class PdfDownloadInProgress extends PdfError {}
const downloadFailure = "PDF 下载与解析失败，请重试或上传本地 PDF";
class PdfSourceError extends PdfError {
  constructor(readonly reason: "PDF_DENIED" | "PDF_UNAVAILABLE" | "PDF_NOT_PDF" | "PDF_MISSING", message: string) {
    super(message);
  }
}

export function pdfFailureReason(error: unknown): PdfFailureReason {
  if (error instanceof PdfSourceError || error instanceof PdfVerificationError) return error.reason;
  if (error instanceof PdfTooLarge) return "PDF_TOO_LARGE";
  if (error instanceof PdfConflict) return "PDF_CONFLICT";
  if (error instanceof PdfInspectionError) return "PDF_NOT_PDF";
  if (error instanceof Error && (["AbortError", "TimeoutError"].includes(error.name) ||
      ("code" in error && ["ECONNRESET", "ETIMEDOUT", "EPIPE", "ERR_STREAM_PREMATURE_CLOSE"].includes(String(error.code)))))
    return "PDF_UNAVAILABLE";
  return "PDF_LOCAL";
}

export function pdfFailureMessage(error: unknown) {
  return error instanceof PdfError || error instanceof PdfTooLarge || error instanceof PdfInspectionError ? error.message : downloadFailure;
}

const PDF_SHA256_RE = /^[a-f0-9]{64}$/;

type VerifiedDiskPdf = {
  sha256: string;
  identity: string;
};

function hasPdfSha256(metadata: Paper["metadata"]): boolean {
  return typeof metadata.pdfSha256 === "string" && metadata.pdfSha256.trim().length > 0;
}

function hasExistingPdfVersion(metadata: Paper["metadata"]): boolean {
  const version = metadata.pdfVersion;
  return typeof version === "number" && Number.isFinite(version) && version >= 1;
}

function pdfVersion(paper?: Paper) {
  const version = paper?.metadata.pdfVersion;
  return typeof version === "number" && Number.isSafeInteger(version) && version >= 1 ? version : 0;
}

export function needsAttachmentBackfill(paper: Paper): boolean {
  if (paper.pdfStatus !== "ready" || !paper.pdfPath) return false;
  const missingDigest = !hasPdfSha256(paper.metadata);
  const missingVersion = !hasExistingPdfVersion(paper.metadata);
  if (!missingDigest && !missingVersion) return false;
  // Never overwrite an existing non-empty digest. If only pdfVersion is missing,
  // backfill is only valid when the existing digest is a well-formed SHA-256.
  if (
    !missingDigest &&
    (typeof paper.metadata.pdfSha256 !== "string" ||
      !PDF_SHA256_RE.test(paper.metadata.pdfSha256))
  ) {
    return false;
  }
  return true;
}

function fileStatIdentity(stat: {
  isFile(): boolean;
  nlink: bigint;
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}): string | null {
  if (
    !stat.isFile() ||
    stat.nlink !== 1n ||
    stat.size < 8n ||
    stat.size > BigInt(MAX_PDF_BYTES)
  ) {
    return null;
  }
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
}

function diskPdfIdentity(pdfPath: string | null): string | null {
  try {
    const path = resolvePaperPdfPath({ pdfPath });
    if (!path) return null;
    const stat = lstatSync(path, { bigint: true });
    return fileStatIdentity(stat);
  } catch {
    return null;
  }
}

async function inspectOpenPdfFile(
  file: Awaited<ReturnType<typeof openPaperPdf>>,
): Promise<VerifiedDiskPdf | null> {
  const before = fileStatIdentity(await file.stat({ bigint: true }));
  if (!before) return null;

  const hash = createHash("sha256");
  const headChunks: Buffer[] = [];
  let headBytes = 0;
  let totalBytes = 0;

  for await (const chunk of file.createReadStream({
    autoClose: false,
    start: 0,
    end: MAX_PDF_BYTES - 1,
  })) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_PDF_BYTES) return null;
    if (headBytes < 1024) {
      const slice = buf.subarray(0, 1024 - headBytes);
      headChunks.push(slice);
      headBytes += slice.byteLength;
    }
    hash.update(buf);
  }

  const afterStat = await file.stat({ bigint: true });
  const after = fileStatIdentity(afterStat);
  if (!after || after !== before || BigInt(totalBytes) !== afterStat.size) {
    return null;
  }
  const head = Buffer.concat(headChunks);
  if (!isValidPdfBuffer(head)) return null;

  return { sha256: hash.digest("hex"), identity: after };
}

async function inspectPdfFileAtPath(path: string): Promise<VerifiedDiskPdf | null> {
  let file: Awaited<ReturnType<typeof openPaperPdf>> | undefined;
  try {
    file = await openPaperPdf(path);
    return await inspectOpenPdfFile(file);
  } catch {
    return null;
  } finally {
    await file?.close().catch(() => undefined);
  }
}

type PaperRow = NonNullable<ReturnType<Repository["getPaper"]>>;

function applyAttachmentBackfill(
  repo: Repository,
  paper: PaperRow,
  verified: VerifiedDiskPdf,
): PaperRow | undefined {
  const current = repo.getPaper(paper.id);
  if (!current || current.pdfStatus !== "ready" || current.pdfPath !== paper.pdfPath) {
    return current;
  }
  const needDigest = !hasPdfSha256(current.metadata);
  const needVersion = !hasExistingPdfVersion(current.metadata);
  if (!needDigest && !needVersion) {
    return current;
  }
  if (!needDigest && current.metadata.pdfSha256 !== verified.sha256) {
    return current;
  }
  if (diskPdfIdentity(current.pdfPath) !== verified.identity) {
    return current;
  }
  const nextMetadata: Paper["metadata"] = {
    ...current.metadata,
    ...(needDigest ? { pdfSha256: verified.sha256 } : {}),
    ...(needVersion ? { pdfVersion: 1 } : {}),
  };
  repo.client
    .prepare("UPDATE papers SET metadata_json = ? WHERE id = ?")
    .run(JSON.stringify(nextMetadata), current.id);
  return repo.getPaper(current.id) ?? { ...current, metadata: nextMetadata };
}

// Lazily and idempotently backfill missing pdfSha256 and/or pdfVersion on legacy
// ready papers without modifying on-disk files, notes, highlights, or updated_at.
export async function ensurePaperPdfMetadata(
  repo: Repository,
  paper: PaperRow,
  openFile?: Awaited<ReturnType<typeof openPaperPdf>>,
): Promise<PaperRow | undefined> {
  if (!needsAttachmentBackfill(paper)) return paper;

  let verified: VerifiedDiskPdf | null = null;
  if (openFile) {
    try {
      verified = await inspectOpenPdfFile(openFile);
    } catch {
      return paper;
    }
  } else {
    const path = resolvePaperPdfPath(paper);
    if (!path) return paper;
    verified = await inspectPdfFileAtPath(path);
  }
  if (!verified) return paper;
  if (hasPdfSha256(paper.metadata) && paper.metadata.pdfSha256 !== verified.sha256) {
    return paper;
  }

  try {
    return repo.db.transaction(
      () => applyAttachmentBackfill(repo, paper, verified),
      { behavior: "immediate" },
    );
  } catch (error) {
    if (isBusy(error)) return repo.getPaper(paper.id) ?? paper;
    throw error;
  }
}

export function needsPageIndexBackfill(paper: Paper): boolean {
  if (paper.pdfStatus !== "ready" || !paper.pdfPath) return false;
  // Only backfill legacy records that predate pdfPageIndexVersion. Explicit
  // 0 (downgraded/untrusted) or null (failed physical alignment) stay closed.
  if (paper.metadata.pdfPageIndexVersion !== undefined) return false;
  if (
    typeof paper.metadata.pdfSha256 !== "string" ||
    !PDF_SHA256_RE.test(paper.metadata.pdfSha256)
  ) {
    return false;
  }
  return hasExistingPdfVersion(paper.metadata);
}

async function readVerifiedDiskPdf(
  path: string,
  expectedSha256: string,
): Promise<{ buffer: Buffer; identity: string } | null> {
  let file: Awaited<ReturnType<typeof openPaperPdf>> | undefined;
  try {
    file = await openPaperPdf(path);
    const beforeStat = await file.stat({ bigint: true });
    const before = fileStatIdentity(beforeStat);
    if (!before) return null;
    const size = Number(beforeStat.size);
    const buffer = Buffer.allocUnsafeSlow(size);
    let at = 0;
    while (at < size) {
      const { bytesRead } = await file.read(buffer, at, size - at, at);
      if (!bytesRead) return null;
      at += bytesRead;
    }
    const afterStat = await file.stat({ bigint: true });
    const after = fileStatIdentity(afterStat);
    if (!after || after !== before || BigInt(at) !== afterStat.size) return null;
    if (!isValidPdfBuffer(buffer) || sha256Hex(buffer) !== expectedSha256) return null;
    return { buffer, identity: after };
  } catch {
    return null;
  } finally {
    await file?.close().catch(() => undefined);
  }
}

// Safely backfill physical page index version 2 on demand for migrated legacy
// ready papers without modifying the on-disk PDF, notes, highlights, pdfVersion,
// or updated_at.
export async function ensurePaperPageIndex(
  repo: Repository,
  paper: PaperRow,
): Promise<PaperRow | undefined> {
  let current: PaperRow | undefined = paper;
  if (needsAttachmentBackfill(current)) {
    current = (await ensurePaperPdfMetadata(repo, current)) ?? current;
  }
  if (!current || !needsPageIndexBackfill(current)) return current;

  const expectedSha256 = String(current.metadata.pdfSha256);
  const path = resolvePaperPdfPath(current);
  if (!path) return current;

  const verified = await readVerifiedDiskPdf(path, expectedSha256);
  if (!verified) return current;

  const parsedMdPath = join(getParsedDir(), `${randomUUID()}.json`);
  const stagedParsedPath = parsedMdPath + ".part";
  let committed = false;
  let previousParsedPath: string | null = null;

  try {
    const parsed = await withPdfBudget(
      () => parsePhysicalPages(verified.buffer, current.id, true),
      { bytes: verified.buffer.byteLength },
    );
    if (parsed.sha256 !== expectedSha256) return current;
    const hasText = parsed.pages.some(({ text }) => Boolean(text.trim()));

    await mkdir(getParsedDir(), { recursive: true });
    ownedDirectory(getParsedDir());
    await writeFile(stagedParsedPath, JSON.stringify(parsed), { flag: "wx", flush: true });
    await rename(stagedParsedPath, parsedMdPath);

    const updated = repo.db.transaction(
      () => {
        const live = repo.getPaper(current.id);
        if (
          !live ||
          live.pdfStatus !== "ready" ||
          live.pdfPath !== current.pdfPath ||
          live.metadata.pdfSha256 !== expectedSha256 ||
          pdfVersion(live) !== pdfVersion(current) ||
          live.metadata.pdfPageIndexVersion !== undefined ||
          diskPdfIdentity(live.pdfPath) !== verified.identity
        ) {
          return live;
        }
        const nextMetadata: Paper["metadata"] = {
          ...live.metadata,
          pdfPageIndexVersion: parsed.pageStatus ? null : 2,
          pageCount: parsed.pageCount,
          parser: parsed.parser,
          parsedAt: parsed.extractedAt,
          pdfTextStatus: hasText ? "extracted" : "no_text",
        };
        previousParsedPath = live.parsedMdPath;
        repo.client
          .prepare("UPDATE papers SET parsed_md_path = ?, metadata_json = ? WHERE id = ?")
          .run(parsedMdPath, JSON.stringify(nextMetadata), live.id);
        committed = true;
        return repo.getPaper(live.id) ?? { ...live, parsedMdPath, metadata: nextMetadata };
      },
      { behavior: "immediate" },
    );

    if (committed && previousParsedPath && previousParsedPath !== parsedMdPath) {
      cleanupPaperPdf(repo, { pdfPath: null, parsedMdPath: previousParsedPath });
    }
    return updated;
  } catch (error) {
    if (isBusy(error)) return repo.getPaper(current.id) ?? current;
    return repo.getPaper(current.id) ?? current;
  } finally {
    if (!committed) {
      await Promise.all([stagedParsedPath, parsedMdPath].map(discardPdfFile));
    }
  }
}

type PdfPublication = {
  previous?: Paper;
  preservePdf?: boolean;
  replacePdf?: string;
  create?: PaperInput;
  verifyDownload?: "browser" | "publisher" | "connector" | "open";
  expectedDoi?: string;
  publicSource?: { requested: string; actual: string; version?: string };
  promoteUrl?: string;
  radarId?: string;
  downloadId?: string;
  signal?: AbortSignal;
  onPublished?: (parsed: ParsedDocument, identity?: "doi" | "title") => void;
};

async function savedPdf(repo: Repository, paper: PaperRow | undefined, sha256: string) {
  if (!paper?.parsedMdPath || paper.metadata.pdfSha256 !== sha256) return;
  const pdf = resolvePaperPdfPath(paper);
  if (!pdf) return;
  const parsedPath = resolve(/* turbopackIgnore: true */ paper.parsedMdPath);
  // Published paths are immutable. Reject a replacement during the unlocked
  // read, then compare the publication token against the row under BEGIN IMMEDIATE.
  const identity = (path: string) => {
    const stat = lstatSync(path, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) throw new PdfConflict();
    return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join("/");
  };
  try {
    checkedAttachment(getParsedDir(), parsedPath);
    const file = identity(pdf), document = identity(parsedPath);
    const parsed = readParsedDocument(paper);
    if (!parsed || parsed.sha256 !== sha256 || parsed.paperId !== paper.id ||
        file !== identity(pdf) || document !== identity(parsedPath)) return;
    let verified: VerifiedDiskPdf | null = null;
    if (needsAttachmentBackfill(paper)) {
      verified = await inspectPdfFileAtPath(pdf);
      if (!verified || verified.sha256 !== sha256) return;
    }
    return (current?: PaperRow) => {
      const versionMatches =
        pdfVersion(current) === pdfVersion(paper) ||
        (Boolean(verified) && pdfVersion(paper) === 0 && pdfVersion(current) === 1);
      if (!current || current.id !== paper.id || current.pdfPath !== paper.pdfPath ||
          current.parsedMdPath !== paper.parsedMdPath || current.metadata.pdfSha256 !== sha256 ||
          !versionMatches) throw new PdfConflict();
      if (verified && diskPdfIdentity(current.pdfPath) !== verified.identity) {
        throw new PdfConflict();
      }
      const resolved = verified
        ? applyAttachmentBackfill(repo, current, verified) ?? current
        : current;
      return { paper: resolved, parsed, identity: undefined, created: false };
    };
  } catch {
    return;
  }
}

async function publishPaperPdf(
  repo: Repository,
  paperId: string,
  staged: StagedPdf,
  options: PdfPublication,
) {
  const { path: stagedPdfPath, sha256 } = staged;
  const pdfPath = stagedPdfPath.slice(0, -".part".length);
  const parsedMdPath = join(getParsedDir(), `${randomUUID()}.json`);
  const stagedParsedPath = parsedMdPath + ".part";
  const { previous, create, verifyDownload, expectedDoi, radarId, downloadId, onPublished } = options;
  const current = () => create
    ? repo.db.select().from(papers).where(eq(papers.uniqueKey, create.uniqueKey)).get()
    : repo.getPaper(paperId);
  const checkIdentity = (paper: ReturnType<typeof current>) => {
    if (create && paper && incompatible(create, paper)) throw new PdfConflict();
  };
  // A paper id is not consent to replace its attachment. Check again in
  // the publication transaction, including changes made while parsing.
  const checkReplacement = (paper?: Paper) => {
    const token = options.replacePdf;
    if (token !== undefined && token !== (paper && replacementToken(paper))) throw new PdfConflict();
    if (paper?.pdfPath && paper.metadata.pdfSha256 !== sha256 &&
        (!token || options.preservePdf || verifyDownload || downloadId || create))
      throw new PdfConflict();
  };
  let committed = false;
  try {
    return await track(withPdfBudget(async () => {
      const reuse = await savedPdf(repo, current(), sha256);
      if (reuse) {
        return repo.db.transaction(() => {
          assertDownloadOwner(repo, downloadId);
          const latest = current();
          checkIdentity(latest);
          const result = reuse(latest);
          promoteRadar(repo, radarId);
          onPublished?.(result.parsed);
          return result;
        }, { behavior: "immediate" });
      }

      const buffer = await readStagedPdf(staged);
      if (!isValidPdfBuffer(buffer)) throw new PdfError("文件内容不是有效的 PDF 文档");
      if (!previous && !create) throw new PdfError("未找到论文记录");
      const verified = verifyDownload && previous
        ? await verifyBrowserPdf(buffer, {
          ...previous, doi: identifiers(previous).doi ?? expectedDoi ?? null,
        }, options.publicSource)
        : undefined;
      const identity = verified?.match;
      const copy = verified && options.publicSource ? describePdfCopy(options.publicSource, verified) : null;
      const pageCount = identity ? undefined : (await inspectPdf(buffer, "validate")).pageCount;
      checkReplacement(previous);
      const parsed = await parsePhysicalPages(buffer, paperId, Boolean(verifyDownload), pageCount);
      if (parsed.sha256 !== sha256)
        throw new PdfError("PDF 写入校验失败（SHA-256 不一致）");
      const hasText = parsed.pages.some(({ text }) => Boolean(text.trim()));
      if (!hasText && pageCount !== undefined) {
        parsed.pageCount = pageCount;
        parsed.pages = Array.from({ length: pageCount }, (_, index) => ({
          page: index + 1,
          text: "",
        }));
      }
      await mkdir(getParsedDir(), { recursive: true });
      ownedDirectory(getParsedDir());
      await writeFile(stagedParsedPath, JSON.stringify(parsed), { flag: "wx", flush: true });
      await rename(stagedPdfPath, pdfPath);
      await rename(stagedParsedPath, parsedMdPath);

      const concurrent = await savedPdf(repo, current(), sha256);
      const result = repo.db.transaction((tx) => {
        assertDownloadOwner(repo, downloadId);
        const latest = current();
        checkIdentity(latest);
        if (concurrent) {
          const cached = concurrent(latest);
          promoteRadar(repo, radarId);
          onPublished?.(cached.parsed);
          return cached;
        }
        if (create ? latest : !latest || latest.pdfPath !== previous?.pdfPath ||
          latest.parsedMdPath !== previous?.parsedMdPath ||
          latest.metadata.pdfSha256 !== previous?.metadata.pdfSha256 ||
          pdfVersion(latest) !== pdfVersion(previous))
          throw new PdfConflict();
        checkReplacement(latest);
        if (downloadId && previous && latest &&
            (previous.title !== latest.title || previous.doi !== latest.doi ||
             previous.arxivId !== latest.arxivId || previous.externalUrl !== latest.externalUrl ||
             previous.radarItemId !== latest.radarItemId || previous.oaPdfUrl !== latest.oaPdfUrl ||
             JSON.stringify(previous.authors) !== JSON.stringify(latest.authors)))
          throw new PdfConflict();
        options.signal?.throwIfAborted();

        // Page-coordinate annotations belong to the original bytes. Check
        // inside the write lock, including annotations added during parsing.
        if (latest?.pdfPath && latest.metadata.pdfSha256 !== sha256 &&
            tx.select({ id: highlights.id }).from(highlights).where(eq(highlights.paperId, paperId)).get())
          throw new PdfConflict();
        const fields = {
          pdfStatus: "ready" as const,
          ...(options.promoteUrl && { oaPdfUrl: options.promoteUrl }),
          pdfPath,
          parsedMdPath,
          metadata: {
            ...(latest?.metadata ?? create?.metadata),
            pdfVersion: pdfVersion(latest) + 1,
            // New evidence requires a physical page tree. Do not upgrade
            // an old same-byte cache on the publication reuse path.
            pdfPageIndexVersion: parsed.pageStatus ? null : 2,
            pdfSha256: sha256,
            pdfSizeBytes: buffer.byteLength,
            pdfTextStatus: hasText ? "extracted" : "no_text",
            pageCount: parsed.pageCount,
            parser: parsed.parser,
            parsedAt: parsed.extractedAt,
            pdfError: null,
            pdfFailure: null,
            radarPdfCandidate: false,
            pdfCopy: copy,
            pdfMatch: verifyDownload === "open" ? (identity ?? null) : null,
            pdfBrowserMatch: verifyDownload === "browser" ? (identity ?? null) : null,
          },
        };
        const paper = create
          ? tx.insert(papers).values({ ...create, id: paperId, ...fields }).returning().get()
          : tx.update(papers).set(fields).where(eq(papers.id, paperId)).returning().get();
        if (!paper) throw new PdfError("更新论文 PDF 状态失败");
        // The papers trigger records the publication in this same transaction.
        wakeWatches(repo);
        promoteRadar(repo, radarId);
        onPublished?.(parsed, identity);
        return { paper, parsed, identity, created: Boolean(create) };
      }, { behavior: "immediate" });

      committed = result.paper.pdfPath === pdfPath;
      if (committed && previous) cleanupPaperPdf(repo, previous);
      return result;
    }, { bytes: staged.bytes, signal: options.signal }));
  } finally {
    if (!committed)
      await Promise.all(
        [stagedPdfPath, stagedParsedPath, pdfPath, parsedMdPath].map(discardPdfFile),
      );
  }
}

export async function storeAndParsePaperPdf(
  repo: Repository,
  paperId: string,
  pdfBuffer: Buffer,
  options: Pick<PdfPublication, "verifyDownload" | "radarId" | "expectedDoi" | "preservePdf" | "replacePdf"> = {},
) {
  const previous = repo.getPaper(paperId);
  if (!previous) throw new PdfError("未找到论文记录");
  return publishPaperPdf(repo, paperId, await stagePdf(pdfBuffer), {
    previous,
    ...options,
  });
}

export async function importPaperPdf(
  repo: Repository,
  input: PaperInput,
  stream: ReadableStream<Uint8Array>,
  options: { radarId?: string; verifyExisting?: boolean } = {},
) {
  const staged = await stagePdf(stream);
  try {
    // Separate unrelated titles even if an upstream source supplies identical placeholder bytes.
    const draft = !strong(input) && input.metadata.source === "upload"
      ? { ...input, uniqueKey: "title:pdf-" + sha256Hex(Buffer.from(JSON.stringify([exactTitle(input.title), staged.sha256]))) }
      : input;
    const { paper, key } = resolvePaper(repo.db, draft);
    // Title-keyed uploads from earlier releases have no file hash in their key.
    const legacy = !paper && draft !== input
      ? repo.db.select().from(papers).where(eq(papers.uniqueKey, input.uniqueKey)).get()
      : undefined;
    const previous = legacy && !strong(legacy) && legacy.metadata.pdfSha256 === staged.sha256 &&
      exactTitle(legacy.title) === exactTitle(input.title) ? legacy : paper;
    return await publishPaperPdf(repo, previous?.id ?? randomUUID(), staged,
      previous
        ? { previous, preservePdf: true, expectedDoi: input.doi ?? undefined, radarId: options.radarId, verifyDownload: options.verifyExisting && previous.pdfPath ? "connector" : undefined }
        : { create: { ...draft, uniqueKey: key }, radarId: options.radarId });
  } finally {
    await discardPdfFile(staged.path);
  }
}

function isHtmlLikeResponse(
  contentType: string | null,
  buffer: Buffer,
): boolean {
  if (contentType && /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType)) {
    return true;
  }
  const head = buffer
    .subarray(0, Math.min(1024, buffer.byteLength))
    .toString("latin1")
    .trimStart()
    .toLowerCase();
  return (
    head.startsWith("<!doctype html") ||
    head.startsWith("<html") ||
    head.startsWith("<head") ||
    head.includes("<html")
  );
}

const MAX_PDF_REDIRECT_HOPS = 5;

type ElsevierDownload = {
  metadata?: Awaited<ReturnType<typeof resolveElsevierPdf>>["metadata"];
  metadataStatus?: number;
  httpStatus?: number;
  source?: "publisher" | "publisher_asset" | "institution_proxy";
  redirectRejected?: true;
  browser: PublisherPdfBrowserStage;
  identity?: "doi" | "title" | "rejected";
};

const scienceDirectAssetOrigin = "https://pdf.sciencedirectassets.com";

async function downloadPdfAttempt(
  fetchImpl: typeof fetch | undefined,
  attempt: { url: string; headers: Record<string, string> },
  baseHeaders: Record<string, string>,
  signal: AbortSignal,
  elsevier?: ElsevierDownload,
  publicAttempts?: Set<string>,
): Promise<{ staged: StagedPdf; url: string }> {
  let target = URL.parse(attempt.url);
  const initialOrigin = target?.origin;
  let headers = attempt.headers;
  for (let hop = 0; hop <= MAX_PDF_REDIRECT_HOPS; hop++) {
    if (
      !target ||
      target.username ||
      target.password ||
      (target.protocol !== "https:" && target.protocol !== "http:") ||
      (publicAttempts && (target.protocol !== "https:" || target.port)) ||
      (elsevier &&
        (target.protocol !== "https:" ||
          ![
            initialOrigin,
            scienceDirectOrigin,
            scienceDirectAssetOrigin,
          ].includes(target.origin)))
    ) {
      if (elsevier) elsevier.redirectRejected = true;
      throw new PdfSourceError("PDF_UNAVAILABLE", "PDF 来源或重定向无效");
    }
    if (elsevier) {
      elsevier.source =
        target.origin === scienceDirectOrigin
          ? "publisher"
          : target.origin === scienceDirectAssetOrigin
            ? "publisher_asset"
            : "institution_proxy";
    }
    if (publicAttempts) {
      const key = pdfRequestKey(target.href);
      if (publicAttempts.size >= 9 || publicAttempts.has(key)) throw new PdfSourceError("PDF_UNAVAILABLE", "PDF 来源重复");
      publicAttempts.add(key);
    }
    const trustedOrigin = publicAttempts ? undefined : trustedPdfOrigin(target);
    const response = await outboundFetch(target.href, {
      redirect: "manual",
      headers: target.protocol === "https:" || trustedOrigin ? headers : baseHeaders,
      signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
    }, { trustedOrigin }, fetchImpl).catch(() => {
      throw new PdfSourceError("PDF_UNAVAILABLE", "PDF 来源暂时不可用");
    });
    if (elsevier) elsevier.httpStatus = response.status;
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      target = location ? URL.parse(location, target.href) : null;
      if (!target) break;
      // Resolve credentials anew for this exact host. Signed assets do not
      // inherit ScienceDirect or institution credentials.
      headers = { ...baseHeaders };
      const allowedOrigin =
        !elsevier ||
        target.origin === initialOrigin ||
        target.origin === scienceDirectOrigin;
      if (
        !publicAttempts &&
        allowedOrigin &&
        target.protocol === "https:" &&
        !target.username &&
        !target.password
      ) {
        const access = buildPublisherRequestHeaders(target.href);
        if (!elsevier && access.proxiedUrl)
          target = URL.parse(access.proxiedUrl);
        if (target)
          headers = {
            ...headers,
            ...buildPublisherRequestHeaders(target.href).headers,
          };
      }
      continue;
    }
    const contentType = response.headers.get("content-type");
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (
        !publicAttempts && !fetchImpl &&
        response.status === 403 &&
        (!elsevier || elsevier.source !== "publisher_asset")
      ) {
        const reportStage = elsevier
          ? (stage: PublisherPdfBrowserStage) => {
              elsevier.browser = stage;
            }
          : undefined;
        const bytes = await downloadPublisherPdfInBrowser(
          target.href,
          MAX_PDF_BYTES,
          reportStage,
        ).catch(() => null);
        if (bytes && isValidPdfBuffer(bytes))
          return { staged: await stagePdf(bytes), url: target.href };
      }
      const denied = [401, 403, 451].includes(response.status);
      const html = /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType ?? "");
      throw new PdfSourceError(denied ? "PDF_DENIED" : "PDF_UNAVAILABLE",
        elsevier || (denied && html) ? PDF_ACCESS_ERROR : `下载 PDF 失败（HTTP ${response.status}）`);
    }
    if (response.status !== 200 || response.headers.has("content-range")) {
      await response.body?.cancel().catch(() => undefined);
      throw new PdfSourceError("PDF_NOT_PDF", "未获取完整的 PDF 文件");
    }

    if (
      elsevier &&
      (response.status !== 200 ||
        !/^application\/pdf(?:\s*;|$)/i.test(contentType ?? "") ||
        Number(response.headers.get("content-length")) > MAX_PDF_BYTES)
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new PdfSourceError("PDF_NOT_PDF", PDF_ACCESS_ERROR);
    }
    if (Number(response.headers.get("content-length")) > MAX_PDF_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new PdfTooLarge();
    }
    if (!response.body) throw new PdfSourceError("PDF_NOT_PDF", "远端 PDF 响应为空");
    const staged = await stagePdf(response.body, signal).catch((error) => {
      if (pdfFailureReason(error) === "PDF_UNAVAILABLE")
        throw new PdfSourceError("PDF_UNAVAILABLE", "下载 PDF 时连接中断");
      throw error;
    });
    try {
      if (!response.headers.has("content-encoding") && response.headers.has("content-length") &&
          Number(response.headers.get("content-length")) !== staged.bytes)
        throw new PdfSourceError("PDF_NOT_PDF", "未获取完整的 PDF 文件");
      // Inspect just the header here, so invalid candidates can fall through
      // to the next OA source without loading the entire response again.
      const file = await openPaperPdf(staged.path);
      const head = Buffer.alloc(1024);
      const bytesRead = await file
        .read(head, 0, head.length, 0)
        .then((result) => result.bytesRead)
        .finally(() => file.close());
      if (isHtmlLikeResponse(contentType, head.subarray(0, bytesRead))) {
        throw new PdfSourceError("PDF_NOT_PDF", PDF_ACCESS_ERROR);
      }
      if (!isValidPdfBuffer(head.subarray(0, bytesRead))) {
        throw new PdfSourceError("PDF_NOT_PDF",
          "远端返回内容不是有效的 PDF 文件，请直接点「上传 PDF」本地导入阅读",
        );
      }
      return { staged, url: target.href };
    } catch (error) {
      await discardPdfFile(staged.path);
      throw error;
    }
  }
  if (elsevier) elsevier.redirectRejected = true;
  throw new PdfSourceError("PDF_UNAVAILABLE", "PDF 重定向缺少目标或跳转次数过多");
}

function promoteRadar(repo: Repository, radarId?: string) {
  if (radarId) repo.db.update(radarItems).set({ triageStatus: "saved" })
    .where(eq(radarItems.id, radarId)).run();
}

const expiredDownload = "PDF 下载中断，请重试";
const downloadLease = 10 * 60_000;
const runningDownload = and(eq(jobs.kind, "download"), eq(jobs.status, "running"));
const downloadPaperId = sql`json_extract(${jobs.payload}, '$.paperId')`;
const expiry = sql`json_extract(${jobs.payload}, '$.leaseUntil')`;

function failDownloadPaper(repo: Repository, paperId: string, message: string, reason: PdfFailureReason = "PDF_UNAVAILABLE") {
  repo.db.update(papers).set({
    pdfStatus: "failed",
    metadata: sql`json_set(${papers.metadata}, '$.pdfError', ${message}, '$.pdfFailure', ${reason})`,
  }).where(and(eq(papers.id, paperId), eq(papers.pdfStatus, "downloading"), isNull(papers.pdfPath))).run();
}

const recoveryTimers = new WeakMap<Repository, () => void>();

export function recoverPdfDownloads(repo: Repository, now = Date.now()) {
  const next = repo.db.transaction(() => {
    const expired = repo.db.select().from(jobs)
      .where(and(runningDownload, sql`coalesce(${expiry}, 0) <= ${now}`)).all();
    for (const row of expired) repo.db.update(jobs).set({
      status: "failed", lastError: expiredDownload, payload: safeDownloadJob(row).payload,
    }).where(eq(jobs.id, row.id)).run();
    const stranded = repo.db.select({ id: papers.id }).from(papers)
      .where(and(eq(papers.pdfStatus, "downloading"), sql`not exists (
        select 1 from ${jobs} where ${runningDownload} and ${downloadPaperId} = ${papers.id}
      )`)).all();
    for (const { id } of stranded) failDownloadPaper(repo, id, expiredDownload);
    return repo.db.select({ at: sql<number | null>`min(${expiry})` })
      .from(jobs).where(runningDownload).get()?.at;
  }, { behavior: "immediate" });

  // A restart can precede the previous process's lease expiry. Respect a
  // live owner, then recheck under the same lock even if nobody retries.
  recoveryTimers.get(repo)?.();
  if (!next || !Number.isFinite(next)) return;
  const timer = setTimeout(() => {
    cancel();
    if (!repo.isOpen()) return;
    try {
      recoverPdfDownloads(repo);
    } catch {
      recordDiagnostic("background-failure", 0);
    }
  }, Math.min(downloadLease, next - now)).unref();
  const unregister = onStop(() => clearTimeout(timer), repo.client);
  function cancel() {
    clearTimeout(timer);
    unregister();
    recoveryTimers.delete(repo);
  }
  recoveryTimers.set(repo, cancel);
}

export async function cleanupPdfStaging(now = Date.now()) {
  const dirs = [getPdfsDir(), getParsedDir()];
  for (const dir of dirs) {
    try {
      ownedDirectory(dir);
    } catch {
      continue;
    }
    const entries = await readdir(/* turbopackIgnore: true */ dir, {
      withFileTypes: true,
    }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:pdf|json)\.part$/.test(entry.name))
        continue;
      const path = join(dir, entry.name);
      const info = await lstat(/* turbopackIgnore: true */ path).catch(() => null);
      if (info?.isFile() && now - info.mtimeMs > downloadLease) await discardPdfFile(path);
    }
  }
}

function claimDownload(repo: Repository, paperId: string, url?: string, elsevier?: ElsevierDownload) {
  return repo.db.transaction(() => {
    const now = Date.now();
    const active = repo.db.select().from(jobs).where(and(runningDownload, sql`${downloadPaperId} = ${paperId}`)).all();
    if (active.some(({ payload }) => Number(payload.leaseUntil) > now))
      throw new PdfDownloadInProgress("该论文正在下载 PDF");
    for (const row of active) repo.db.update(jobs).set({
      status: "failed", lastError: expiredDownload, payload: safeDownloadJob(row).payload,
    }).where(eq(jobs.id, row.id)).run();
    const cleanUrl = publicUrl(url);
    const row = repo.db.insert(jobs).values({
      kind: "download", status: "running", attempts: 1,
      payload: { paperId, leaseUntil: now + downloadLease, ...(elsevier ? { elsevier } : { url: cleanUrl! }) },
    }).returning().get();
    repo.db.update(papers).set({
      pdfStatus: "downloading",
      metadata: sql`json_remove(${papers.metadata}, '$.pdfError', '$.pdfFailure')`,
    })
      .where(and(eq(papers.id, paperId), isNull(papers.pdfPath))).run();
    return row;
  }, { behavior: "immediate" });
}

function assertDownloadOwner(repo: Repository, id?: string) {
  if (!id) return;
  const owner = repo.db.select({ id: jobs.id }).from(jobs)
    .where(and(eq(jobs.id, id), runningDownload, sql`${expiry} > ${Date.now()}`)).get();
  if (!owner) throw new PdfError(expiredDownload);
}

export function safeDownloadJob<T extends Pick<typeof jobs.$inferSelect, "payload" | "lastError">>(row: T) {
  const { paperId, url, ...other } = row.payload;
  const payload: typeof row.payload = {};
  if (typeof paperId === "string") payload.paperId = paperId;
  const cleanUrl = publicUrl(url);
  if (cleanUrl) payload.url = cleanUrl;
  for (const key of ["sha256", "pageCount", "parser"] as const) {
    if (key === "sha256" && typeof other[key] === "string" && /^[a-f\d]{64}$/.test(other[key])) payload[key] = other[key];
    if (key === "pageCount" && typeof other[key] === "number") payload[key] = other[key];
    if (key === "parser" && ["mineru", "docling", "pdftotext", "builtin"].includes(String(other[key]))) payload[key] = other[key]!;
  }
  if (other.elsevier && typeof other.elsevier === "object" && !Array.isArray(other.elsevier)) {
    const stages = {
      metadata: ["stored", "unavailable", "missing_pii", "doi_mismatch", "crossref"],
      source: ["publisher", "publisher_asset", "institution_proxy"],
      browser: ["not_attempted", "no_session", "unavailable", "launching", "started",
        "landing_blocked", "landing_unavailable", "response_rejected", "pdf_received"],
      identity: ["doi", "title", "rejected"],
    };
    const details = other.elsevier;
    const safe: typeof details = {};
    for (const [key, allowed] of Object.entries(stages)) {
      const value = details[key];
      if (typeof value === "string" && allowed.includes(value)) safe[key] = value;
    }
    for (const key of ["metadataStatus", "httpStatus"]) {
      const value = details[key];
      if (typeof value === "number") safe[key] = value;
    }
    if (details.redirectRejected === true) safe.redirectRejected = true;
    payload.elsevier = safe;
  }
  return { ...row, payload, lastError: row.lastError ? downloadFailure : null };
}

export async function downloadAndParsePaperPdf(
  repo: Repository,
  paperId: string,
  options?: { fetchImpl?: typeof fetch; overrideUrl?: string; signal?: AbortSignal },
): Promise<{ paper: Paper; parsed: ParsedDocument }> {
  const existing = repo.getPaper(paperId);
  if (!existing) {
    throw new PdfError("未找到论文记录");
  }

  const candidates = deriveOaPdfCandidates(existing, options?.overrideUrl);
  const linkedUrl = !candidates.length && existing.radarItemId
    ? radarPdfCandidate(existing, repo.getRadar(existing.radarItemId)) : undefined;
  if (linkedUrl) candidates.push(linkedUrl);
  const doi = candidates.length ? undefined : elsevierDoi(existing.doi);
  const elsevier: ElsevierDownload | undefined = doi
    ? { browser: "not_attempted" }
    : undefined;
  if (!doi && !candidates.length) {
    throw new PdfSourceError("PDF_MISSING", "该论文暂无开放获取 PDF 链接，请手动上传本地 PDF");
  }

  const jobRow = claimDownload(repo, paperId, candidates[0], elsevier);
  const publicAttempts = !elsevier && (linkedUrl || existing.metadata.source === "paper_search") ? new Set<string>() : undefined;
  const mirrors = publicAttempts
    ? oaLocations(existing.doi, candidates[0], existing.metadata.openAccessPdfAlternatives) : [];
  if (publicAttempts) {
    const choices = [candidates[0]!, ...mirrors.map((location) => location.url), ...candidates.slice(1)];
    const unique = choices.filter((url, i) => choices.findIndex((other) =>
      pdfLocationKey(other) === pdfLocationKey(url)) === i);
    candidates.splice(0, candidates.length, ...unique.slice(0, 3));
  }
  const deadline = AbortSignal.timeout(publicAttempts ? 60_000 : 4 * 60_000);
  const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;

  try {
    if (doi && elsevier) {
      const resolved = await resolveElsevierPdf(
        doi,
        existing.externalUrl,
        options?.fetchImpl ?? fetch,
      );
      elsevier.metadata = resolved.metadata;
      if ("status" in resolved && resolved.status !== undefined)
        elsevier.metadataStatus = resolved.status;
      if (!("url" in resolved) || !resolved.url)
        throw new PdfSourceError("PDF_MISSING", "未找到与 DOI 对应的 ScienceDirect 文章编号");
      candidates.push(resolved.url);
    }
    const publish = async (downloaded: { staged: StagedPdf; url: string }, candidate: string) => {
      if (elsevier) elsevier.identity = "rejected";
      const finalUrl = publicUrl(downloaded.url);
      return await publishPaperPdf(repo, paperId, downloaded.staged, {
        previous: existing,
        verifyDownload: elsevier ? "publisher" : "open",
        publicSource: {
          requested: candidate, actual: downloaded.url,
          version: existing.oaPdfUrl && pdfLocationKey(candidate) === pdfLocationKey(existing.oaPdfUrl)
            ? copyVersion(existing.metadata.openAccessPdfVersion)
            : mirrors.find(m => m.url === candidate)?.version,
        },
        promoteUrl: linkedUrl === candidate ? linkedUrl : undefined,
        downloadId: jobRow.id,
        signal,
        onPublished(parsed, identity) {
          if (elsevier && identity) elsevier.identity = identity;
          repo.db.update(jobs).set({
            status: "succeeded",
            payload: {
              paperId,
              ...(elsevier ? { elsevier } : { url: finalUrl! }),
              sha256: parsed.sha256,
              pageCount: parsed.pageCount,
              parser: parsed.parser,
            },
          }).where(eq(jobs.id, jobRow.id)).run();
        },
      });
    };
    let lastError: Error | undefined;
    for (const candidateUrl of candidates) {
      signal.throwIfAborted();
      if (publicAttempts?.has(pdfRequestKey(candidateUrl))) continue;
      const baseHeaders: Record<string, string> = {
        Accept: "application/pdf,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
        "User-Agent": USER_AGENT,
      };
      const directAccess = publicAttempts
        ? { headers: {}, proxiedUrl: null }
        : buildPublisherRequestHeaders(candidateUrl);
      const attempts: Array<{
        url: string;
        headers: Record<string, string>;
      }> = [];
      if (directAccess.proxiedUrl && directAccess.proxiedUrl !== candidateUrl) {
        const proxyAccess = buildPublisherRequestHeaders(directAccess.proxiedUrl);
        attempts.push({
          url: directAccess.proxiedUrl,
          headers: { ...baseHeaders, ...proxyAccess.headers },
        });
      }
      attempts.push({
        url: candidateUrl,
        headers: { ...baseHeaders, ...directAccess.headers },
      });

      for (const attempt of attempts) {
        try {
          const downloaded = await downloadPdfAttempt(
            options?.fetchImpl, attempt, baseHeaders,
            publicAttempts ? AbortSignal.any([signal, AbortSignal.timeout(18_000)]) : signal,
            elsevier, publicAttempts,
          );
          return await publish(downloaded, candidateUrl);
        } catch (err) {
          // A new source may fix a refused or mismatched document. It can't
          // repair a disk, a lost lease or a competing publication.
          if (signal.aborted || !(err instanceof PdfSourceError ||
              (!elsevier && (err instanceof PdfVerificationError || (err instanceof PdfInspectionError && !err.timeout))))) throw err;
          lastError = err;
        }
      }
    }
    throw lastError ?? new PdfSourceError("PDF_UNAVAILABLE", downloadFailure);
  } catch (error) {
    const message = pdfFailureMessage(error);
    repo.db.transaction(() => {
      const failed = repo.db.update(jobs).set({
        status: "failed",
        lastError: message,
        payload: { paperId, ...(elsevier ? { elsevier } : { url: publicUrl(candidates[0])! }) },
      }).where(and(eq(jobs.id, jobRow.id), eq(jobs.status, "running"))).returning().get();
      if (failed) failDownloadPaper(repo, paperId, message, pdfFailureReason(error));
    }, { behavior: "immediate" });
    throw error;
  }
}
