import { createHash } from "node:crypto";
import type { Repository } from "@/server/db";
import { changed, checkSource, sourceIdentity, verifyAttachment } from "@/server/db/reading-source";
import { InvalidInput } from "@/server/http";
import { MAX_PDF_BYTES, openPaperPdf } from "@/server/pipeline/pdf";
import { regionLayoutInWorker, withPdfBudget } from "@/server/pipeline/pdf-worker";
import { annotationToken } from "@/shared/pdf-access";
import { regionRequest, type RegionRequest, type RegionPage } from "@/shared/reader-regions";
import { extractRegions } from "./extract";
import type { PhysicalLayout } from "./layout";

// Bound by repository lifetime, physical identity and generation (including
// A -> B -> A). No raster, model response, or user correction in this cache.
const layouts = new WeakMap<Repository, Map<string, PhysicalLayout>>();
function current(repo: Repository, q: RegionRequest) {
  const paper = repo.isOpen() && repo.getPaper(q.paperId);
  if (!paper || annotationToken(paper) !== q.attachment) changed();
  const digest = String(paper.metadata.pdfSha256);
  const path = checkSource(paper, digest, q.page);
  const identity = sourceIdentity(paper.pdfPath);
  if (!identity) changed();
  return { paper, digest, path, key: [q.attachment, q.page, identity].join("/") };
}

export async function verifyRegion(repo: Repository, q: RegionRequest) {
  const { paper, digest, key } = current(repo, q);
  await verifyAttachment(paper, digest, q.page);
  if (key !== current(repo, q).key) changed();
  return { verified: true };
}

export async function readRegions(
  repo: Repository,
  input: RegionRequest,
  signal?: AbortSignal,
): Promise<RegionPage> {
  const q = regionRequest.parse(input);
  const { paperId, page, attachment } = q;
  const { paper, digest, key, path } = current(repo, q);
  const cache = layouts.get(repo) ?? new Map<string, PhysicalLayout>();
  layouts.set(repo, cache);
  const layout =
    cache.get(key) ??
    (await withPdfBudget(
      async () => {
        if (key !== current(repo, q).key) changed();
        const file = await openPaperPdf(path).catch(changed);
        try {
          const size = (await file.stat()).size;
          if (size < 8 || size > MAX_PDF_BYTES) changed();
          const bytes = Buffer.alloc(size);
          for (let position = 0; position < size;) {
            signal?.throwIfAborted();
            const { bytesRead } = await file.read(bytes, position, size - position, position);
            if (!bytesRead) changed();
            position += bytesRead;
          }
          if (createHash("sha256").update(bytes).digest("hex") !== digest) changed();
          const count = paper.metadata.pageCount;
          return await regionLayoutInWorker(
            bytes,
            page,
            typeof count === "number" ? count : undefined,
            signal,
          ).catch(() => {
            signal?.throwIfAborted();
            throw new InvalidInput("本页超出解析限制或无法读取", undefined, 422);
          });
        } finally {
          await file.close();
        }
      },
      { bytes: MAX_PDF_BYTES, signal },
    ));
  signal?.throwIfAborted();
  if (key !== current(repo, q).key) changed();
  if (!cache.has(key)) {
    if (cache.size >= 4) cache.delete(cache.keys().next().value!);
    cache.set(key, layout);
  }
  const regions = extractRegions(layout, q);
  return { paperId, page, attachment, regions };
}
