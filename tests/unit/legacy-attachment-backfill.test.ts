import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { GET as getPaperRoute } from "@/app/api/papers/[id]/route";
import { POST as downloadPdfRoute } from "@/app/api/papers/[id]/download/route";
import { GET as streamPdfRoute } from "@/app/api/papers/[id]/pdf/route";
import {
  GET as getHighlightsRoute,
  POST as postHighlightRoute,
} from "@/app/api/papers/[id]/highlights/route";
import { POST as postAreaRoute } from "@/app/api/papers/[id]/highlights/area/route";
import { POST as createWorkItemRoute } from "@/app/api/work-items/route";
import { GET as getWorkItemRoute } from "@/app/api/work-items/[id]/route";
import { repository } from "@/server/db";
import { noteScope } from "@/server/db/note-scope";
import * as readingSource from "@/server/db/reading-source";
import { highlights, notes, papers } from "@/server/db/schema";
import * as clipStorage from "@/server/clips/storage";
import {
  ensurePaperPageIndex,
  ensurePaperPdfMetadata,
  openPaperPdf,
  PdfConflict,
  sha256Hex,
  storeAndParsePaperPdf,
} from "@/server/pipeline/pdf";
import * as pdfWorker from "@/server/pipeline/pdf-worker";
import { plans } from "@/server/research/assistant/plan-service";
import { drainWork } from "@/server/research/work/runner";
import { librarySession } from "@/server/library-session";
import { paperInput, type Paper } from "@/shared";
import { annotationToken, replacementToken } from "@/shared/pdf-access";
import { buildFixturePdf } from "../fixtures/reader-pdf";

const webpBytes = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64",
);
const pngBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZEAAAAASUVORK5CYII=",
  "base64",
);
const pdfV1 = buildFixturePdf(["Legacy edition page one", "Legacy edition page two"]);
const pdfV2 = buildFixturePdf(["Updated edition page one", "Updated edition page two"]);
const shaV1 = sha256Hex(pdfV1);
const shaV2 = sha256Hex(pdfV2);

let tempRoot: string;
let tempDataDir: string;

beforeAll(() => {
  tempRoot = mkdtempSync(join(tmpdir(), "folio-legacy-backfill-"));
  tempDataDir = join(tempRoot, "data");
  mkdirSync(tempDataDir, { recursive: true });
  vi.stubEnv("FOLIO_DATA_DIR", tempDataDir);
  vi.stubEnv("FOLIO_DB_PATH", join(tempRoot, "test.sqlite"));
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  repository().close();
  vi.unstubAllEnvs();
  rmSync(tempRoot, { recursive: true, force: true });
});

function ctxFor(id: string) {
  return { params: Promise.resolve({ id }) };
}

function jsonPost(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function createTextHighlight(id: string, attachment?: string, page = 1) {
  return postHighlightRoute(
    jsonPost(`http://localhost/api/papers/${id}/highlights`, {
      attachment,
      page,
      rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
      text: "Legacy passage",
    }),
    ctxFor(id),
  );
}

function createAreaClip(
  id: string,
  attachment?: string,
  page = 1,
  bytes: Buffer = webpBytes,
) {
  const form = new FormData();
  if (attachment !== undefined) form.set("attachment", attachment);
  form.set("page", String(page));
  form.set("rects", JSON.stringify([{ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }]));
  form.set("image", new Blob([new Uint8Array(bytes)], { type: "image/webp" }), "clip.webp");
  return postAreaRoute(
    new Request(`http://localhost/api/papers/${id}/highlights/area`, {
      method: "POST",
      body: form,
    }),
    ctxFor(id),
  );
}

function seedLegacyPaper(opts: {
  pdfBytes?: Buffer | null;
  metadata?: Paper["metadata"];
  withParsed?: boolean;
  pdfStatus?: "ready" | "none" | "failed";
  filename?: string;
}) {
  const repo = repository();
  const { id } = repo.addPaper(
    paperInput.parse({
      uniqueKey: `title:legacy-${randomUUID()}`,
      title: `Legacy Paper ${randomUUID().slice(0, 8)}`,
      authors: ["A. Researcher"],
      externalUrl: "https://example.org/legacy",
    }),
  );
  const pdfsDir = join(tempDataDir, "pdfs");
  mkdirSync(pdfsDir, { recursive: true });
  const pdfPath = join(pdfsDir, opts.filename ?? `${randomUUID()}.pdf`);
  if (opts.pdfBytes !== null && opts.pdfBytes !== undefined) {
    writeFileSync(pdfPath, opts.pdfBytes);
  }
  let parsedMdPath: string | null = null;
  if (opts.withParsed && opts.pdfBytes) {
    const parsedDir = join(tempDataDir, "parsed");
    mkdirSync(parsedDir, { recursive: true });
    parsedMdPath = join(parsedDir, `${randomUUID()}.json`);
    writeFileSync(
      parsedMdPath,
      JSON.stringify({
        paperId: id,
        sha256: sha256Hex(opts.pdfBytes),
        pageCount: 2,
        parser: "builtin",
        extractedAt: new Date().toISOString(),
        pages: [
          { page: 1, text: "Legacy edition page one" },
          { page: 2, text: "Legacy edition page two" },
        ],
      }),
    );
  }
  const updatedAt = "2024-06-01T00:00:00.000Z";
  repo.db
    .update(papers)
    .set({
      pdfStatus: opts.pdfStatus ?? "ready",
      pdfPath,
      parsedMdPath,
      metadata: opts.metadata ?? {},
      updatedAt,
    })
    .where(eq(papers.id, id))
    .run();
  return { repo, id, pdfPath, parsedMdPath, updatedAt };
}

it("L1: lazily backfills missing pdfSha256 and pdfVersion on GET paper, enables highlights/clips, and enforces later replacement", async () => {
  const { repo, id, pdfPath, updatedAt } = seedLegacyPaper({
    pdfBytes: pdfV1,
    metadata: { venueAbbr: "SIGMOD", tags: ["legacy"] },
  });

  // Strict writeAnnotation still rejects un-backfilled writes without a token.
  const preReject = await createTextHighlight(id);
  expect(preReject.status).toBe(409);
  expect(preReject.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");

  // Opening paper metadata triggers idempotent lazy backfill.
  const getRes = await getPaperRoute(
    new Request(`http://localhost/api/papers/${id}`),
    ctxFor(id),
  );
  expect(getRes.status).toBe(200);
  const fetched = await getRes.json();
  expect(fetched.metadata.pdfSha256).toBe(shaV1);
  expect(fetched.metadata.pdfVersion).toBe(1);
  expect(fetched.metadata.venueAbbr).toBe("SIGMOD");
  expect(fetched.metadata.tags).toEqual(["legacy"]);
  expect(fetched.pdfPath).toBe(pdfPath);
  expect(fetched.updatedAt).toBe(updatedAt);

  const token = annotationToken(fetched);
  expect(token).toBe(`${id}:1:${shaV1}`);

  // Text highlight and area clip succeed after backfill.
  const hlRes = await createTextHighlight(id, token, 1);
  expect(hlRes.status).toBe(201);
  const clipRes = await createAreaClip(id, token, 2, pngBytes);
  expect(clipRes.status).toBe(201);

  // Clean up annotations, replace A -> B -> A, and confirm stale v1 token is strictly rejected.
  repo.db.delete(highlights).where(eq(highlights.paperId, id)).run();
  const { paper: v2 } = await storeAndParsePaperPdf(repo, id, pdfV2, {
    replacePdf: replacementToken(fetched),
  });
  expect(v2.metadata.pdfVersion).toBe(2);
  expect(v2.metadata.pdfSha256).toBe(shaV2);

  const { paper: v3 } = await storeAndParsePaperPdf(repo, id, pdfV1, {
    replacePdf: replacementToken(v2),
  });
  expect(v3.metadata.pdfVersion).toBe(3);
  expect(v3.metadata.pdfSha256).toBe(shaV1);

  const staleText = await createTextHighlight(id, token, 1);
  expect(staleText.status).toBe(409);
  expect(staleText.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");

  const staleClip = await createAreaClip(id, token, 1);
  expect(staleClip.status).toBe(409);
  expect(staleClip.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");

  // Fresh v3 token succeeds.
  const freshText = await createTextHighlight(id, annotationToken(v3), 1);
  expect(freshText.status).toBe(201);
});

it("L1 via PDF stream entry: backfills missing metadata and streams full PDF bytes", async () => {
  const { repo, id } = seedLegacyPaper({ pdfBytes: pdfV1, metadata: {} });

  const pdfRes = await streamPdfRoute(
    new Request(`http://localhost/api/papers/${id}/pdf`, {
      headers: { "X-Library-Session": librarySession },
    }),
    ctxFor(id),
  );
  expect(pdfRes.status).toBe(200);
  const streamed = Buffer.from(await pdfRes.arrayBuffer());
  expect(sha256Hex(streamed)).toBe(shaV1);

  const stored = repo.getPaper(id)!;
  expect(stored.metadata.pdfSha256).toBe(shaV1);
  expect(stored.metadata.pdfVersion).toBe(1);
  const token = annotationToken(stored);
  expect(token).toBe(`${id}:1:${shaV1}`);
  expect((await createTextHighlight(id, token)).status).toBe(201);
});

it("L2: resolves deadlock when historical highlights exist, preserves history, and blocks replacement with a different PDF", async () => {
  const { repo, id, pdfPath } = seedLegacyPaper({ pdfBytes: pdfV1, metadata: {} });
  const existingHl = repo.db
    .insert(highlights)
    .values({
      paperId: id,
      page: 1,
      rects: [{ x: 10, y: 20, width: 30, height: 5 }],
      text: "Historical highlight from pre-v0.6",
      color: "#facc15",
      kind: "text",
    })
    .returning()
    .get();
  repo.db
    .insert(notes)
    .values({
      paperId: id,
      title: "Historical Note",
      markdown: "Keep this note intact.",
    })
    .run();

  const getRes = await getPaperRoute(
    new Request(`http://localhost/api/papers/${id}`),
    ctxFor(id),
  );
  expect(getRes.status).toBe(200);
  const fetched = await getRes.json();
  expect(fetched.metadata.pdfSha256).toBe(shaV1);
  expect(fetched.metadata.pdfVersion).toBe(1);

  const token = annotationToken(fetched)!;
  expect((await createTextHighlight(id, token, 2)).status).toBe(201);
  expect((await createAreaClip(id, token, 1)).status).toBe(201);

  const allHighlights = await (
    await getHighlightsRoute(new Request(`http://localhost/api/papers/${id}/highlights`), ctxFor(id))
  ).json();
  expect(allHighlights).toHaveLength(3);
  expect(allHighlights.some((h: { id: string }) => h.id === existingHl.id)).toBe(true);

  // Attempting to replace with a different PDF must fail with 409 PDF_CONFLICT.
  const replaceForm = new FormData();
  replaceForm.set("replacePdf", replacementToken(fetched)!);
  replaceForm.set("file", new File([new Uint8Array(pdfV2)], "different.pdf", { type: "application/pdf" }));
  const replaceRes = await downloadPdfRoute(
    new Request(`http://localhost/api/papers/${id}/download`, {
      method: "POST",
      body: replaceForm,
    }),
    ctxFor(id),
  );
  expect(replaceRes.status).toBe(409);

  const after = repo.getPaper(id)!;
  expect(after.pdfPath).toBe(pdfPath);
  expect(after.metadata.pdfSha256).toBe(shaV1);
  expect(after.metadata.pdfVersion).toBe(1);
  expect(
    repo.db.select().from(notes).where(eq(notes.paperId, id)).get()?.markdown,
  ).toBe("Keep this note intact.");
});

it.each([undefined, null, 0, -1])(
  "L3: backfills pdfVersion=1 when pdfSha256 exists with missing/invalid pdfVersion (%s) on GET and savedPdf reuse",
  async (badVersion) => {
    // Path 1: GET /api/papers/[id]
    const first = seedLegacyPaper({
      pdfBytes: pdfV1,
      withParsed: true,
      metadata:
        badVersion === undefined
          ? { pdfSha256: shaV1 }
          : { pdfSha256: shaV1, pdfVersion: badVersion },
    });
    const getRes = await getPaperRoute(
      new Request(`http://localhost/api/papers/${first.id}`),
      ctxFor(first.id),
    );
    expect(getRes.status).toBe(200);
    const fetched = await getRes.json();
    expect(fetched.metadata.pdfSha256).toBe(shaV1);
    expect(fetched.metadata.pdfVersion).toBe(1);
    expect((await createTextHighlight(first.id, annotationToken(fetched))).status).toBe(201);

    // Path 2: same-file reuse via savedPdf() without opening GET paper first
    const second = seedLegacyPaper({
      pdfBytes: pdfV1,
      withParsed: true,
      metadata:
        badVersion === undefined
          ? { pdfSha256: shaV1 }
          : { pdfSha256: shaV1, pdfVersion: badVersion },
    });
    const form = new FormData();
    form.set("replacePdf", replacementToken(second.repo.getPaper(second.id)!)!);
    form.set("file", new File([new Uint8Array(pdfV1)], "same.pdf", { type: "application/pdf" }));
    const reuseRes = await downloadPdfRoute(
      new Request(`http://localhost/api/papers/${second.id}/download`, {
        method: "POST",
        body: form,
      }),
      ctxFor(second.id),
    );
    expect(reuseRes.status).toBe(200);
    const reused = await reuseRes.json();
    expect(reused.paper.pdfPath).toBe(second.pdfPath);
    expect(reused.paper.metadata.pdfSha256).toBe(shaV1);
    expect(reused.paper.metadata.pdfVersion).toBe(1);
    expect(
      (await createTextHighlight(second.id, annotationToken(reused.paper))).status,
    ).toBe(201);
  },
);

it("never overwrites existing pdfSha256 or pdfVersion>=1, and refuses to fabricate metadata when disk PDF is missing, corrupted, or tampered", async () => {
  // 1. Existing pdfVersion >= 1 with missing pdfSha256 -> preserves existing pdfVersion.
  const keepVer = seedLegacyPaper({
    pdfBytes: pdfV1,
    metadata: { pdfVersion: 4 },
  });
  const keepVerRes = await (
    await getPaperRoute(new Request(`http://localhost/api/papers/${keepVer.id}`), ctxFor(keepVer.id))
  ).json();
  expect(keepVerRes.metadata.pdfVersion).toBe(4);
  expect(keepVerRes.metadata.pdfSha256).toBe(shaV1);

  // 2. Missing disk PDF -> GET still 200, no backfill, annotation still 409.
  const missing = seedLegacyPaper({ pdfBytes: null, metadata: {} });
  const missingRes = await getPaperRoute(
    new Request(`http://localhost/api/papers/${missing.id}`),
    ctxFor(missing.id),
  );
  expect(missingRes.status).toBe(200);
  const missingPaper = await missingRes.json();
  expect(missingPaper.metadata.pdfSha256).toBeUndefined();
  expect(missingPaper.metadata.pdfVersion).toBeUndefined();
  expect((await createTextHighlight(missing.id, `${missing.id}:1:${shaV1}`)).status).toBe(409);

  // 3. Corrupted (non-PDF) disk file -> no backfill, annotation still 409.
  const corrupt = seedLegacyPaper({
    pdfBytes: Buffer.from("<html>corrupted</html>"),
    metadata: {},
  });
  const corruptPaper = await (
    await getPaperRoute(new Request(`http://localhost/api/papers/${corrupt.id}`), ctxFor(corrupt.id))
  ).json();
  expect(corruptPaper.metadata.pdfSha256).toBeUndefined();
  expect(corruptPaper.metadata.pdfVersion).toBeUndefined();
  expect((await createAreaClip(corrupt.id, `${corrupt.id}:1:${shaV1}`)).status).toBe(409);
  expect(existsSync(join(tempDataDir, "clips", corrupt.id))).toBe(false);

  // 4. L3 with tampered disk bytes (disk bytes != stored pdfSha256) -> never overwrites sha256 or sets pdfVersion.
  const tampered = seedLegacyPaper({
    pdfBytes: pdfV2,
    withParsed: false,
    metadata: { pdfSha256: shaV1 },
  });
  const tamperedPaper = await (
    await getPaperRoute(new Request(`http://localhost/api/papers/${tampered.id}`), ctxFor(tampered.id))
  ).json();
  expect(tamperedPaper.metadata.pdfSha256).toBe(shaV1);
  expect(tamperedPaper.metadata.pdfVersion).toBeUndefined();
  expect((await createTextHighlight(tampered.id, `${tampered.id}:1:${shaV1}`)).status).toBe(409);

  // 5. Symlinked PDF path -> refused, no backfill.
  const sym = seedLegacyPaper({ pdfBytes: null, metadata: {} });
  const realTarget = join(tempDataDir, "pdfs", `${randomUUID()}-real.pdf`);
  writeFileSync(realTarget, pdfV1);
  symlinkSync(realTarget, sym.pdfPath);
  const symPaper = await (
    await getPaperRoute(new Request(`http://localhost/api/papers/${sym.id}`), ctxFor(sym.id))
  ).json();
  expect(symPaper.metadata.pdfSha256).toBeUndefined();
  expect(symPaper.metadata.pdfVersion).toBeUndefined();
  unlinkSync(sym.pdfPath);

  // 6. Existing non-empty non-hex pdfSha256 -> never overwritten, pdfVersion not fabricated.
  const malformedDigest = seedLegacyPaper({
    pdfBytes: pdfV1,
    metadata: { pdfSha256: "legacy-custom-tag" },
  });
  const malformedPaper = await (
    await getPaperRoute(
      new Request(`http://localhost/api/papers/${malformedDigest.id}`),
      ctxFor(malformedDigest.id),
    )
  ).json();
  expect(malformedPaper.metadata.pdfSha256).toBe("legacy-custom-tag");
  expect(malformedPaper.metadata.pdfVersion).toBeUndefined();
});

it("L3 via PDF stream entry backfills pdfVersion=1 and never backfills when disk bytes are tampered", async () => {
  const valid = seedLegacyPaper({
    pdfBytes: pdfV1,
    withParsed: true,
    metadata: { pdfSha256: shaV1 },
  });
  const pdfRes = await streamPdfRoute(
    new Request(`http://localhost/api/papers/${valid.id}/pdf?v=${shaV1}`, {
      headers: { "X-Library-Session": librarySession },
    }),
    ctxFor(valid.id),
  );
  expect(pdfRes.status).toBe(200);
  expect(sha256Hex(Buffer.from(await pdfRes.arrayBuffer()))).toBe(shaV1);
  expect(valid.repo.getPaper(valid.id)?.metadata.pdfVersion).toBe(1);

  // Tampered disk bytes with existing pdfSha256 must fail verification and not backfill.
  const tampered = seedLegacyPaper({
    pdfBytes: pdfV2,
    withParsed: false,
    metadata: { pdfSha256: shaV1 },
  });
  const badRes = await streamPdfRoute(
    new Request(`http://localhost/api/papers/${tampered.id}/pdf?v=${shaV1}`, {
      headers: { "X-Library-Session": librarySession },
    }),
    ctxFor(tampered.id),
  );
  expect(badRes.status).toBe(409);
  expect(tampered.repo.getPaper(tampered.id)?.metadata.pdfVersion).toBeUndefined();
  expect(tampered.repo.getPaper(tampered.id)?.metadata.pdfSha256).toBe(shaV1);
});

it("handles concurrent metadata updates, replacements, disk swaps, and parallel reads safely during lazy backfill", async () => {
  // 1. Concurrent metadata update during backfill -> no lost update.
  const patchRace = seedLegacyPaper({
    pdfBytes: pdfV1,
    metadata: { venueAbbr: "ICML" },
  });
  const initialPatchPaper = patchRace.repo.getPaper(patchRace.id)!;
  const fh1 = await openPaperPdf(patchRace.pdfPath);
  try {
    let statCalls = 0;
    const wrapped = Object.create(fh1) as typeof fh1;
    wrapped.stat = (async (...args: Parameters<typeof fh1.stat>) => {
      const result = await fh1.stat(...args);
      statCalls += 1;
      if (statCalls === 2) {
        patchRace.repo.updatePaper(patchRace.id, { tags: ["concurrent-tag"] });
      }
      return result;
    }) as typeof fh1.stat;
    const resolved = await ensurePaperPdfMetadata(patchRace.repo, initialPatchPaper, wrapped);
    expect(resolved?.metadata.pdfSha256).toBe(shaV1);
    expect(resolved?.metadata.pdfVersion).toBe(1);
    expect(resolved?.metadata.tags).toEqual(["concurrent-tag"]);
    expect(resolved?.metadata.venueAbbr).toBe("ICML");
  } finally {
    await fh1.close();
  }

  // 2. Concurrent PDF replacement during backfill -> newer PDF metadata is never overwritten.
  const replaceRace = seedLegacyPaper({ pdfBytes: pdfV1, metadata: {} });
  const initialReplacePaper = replaceRace.repo.getPaper(replaceRace.id)!;
  const fh2 = await openPaperPdf(replaceRace.pdfPath);
  try {
    let statCalls = 0;
    const wrapped = Object.create(fh2) as typeof fh2;
    wrapped.stat = (async (...args: Parameters<typeof fh2.stat>) => {
      const result = await fh2.stat(...args);
      statCalls += 1;
      if (statCalls === 2) {
        await storeAndParsePaperPdf(replaceRace.repo, replaceRace.id, pdfV2, {
          replacePdf: replacementToken(initialReplacePaper),
        });
      }
      return result;
    }) as typeof fh2.stat;
    const resolved = await ensurePaperPdfMetadata(replaceRace.repo, initialReplacePaper, wrapped);
    expect(resolved?.metadata.pdfSha256).toBe(shaV2);
    expect(resolved?.metadata.pdfVersion).toBe(1);
    expect(replaceRace.repo.getPaper(replaceRace.id)?.metadata.pdfSha256).toBe(shaV2);
  } finally {
    await fh2.close();
  }

  // 3. Out-of-band disk swap right before BEGIN IMMEDIATE -> stale digest is not written.
  const swapRace = seedLegacyPaper({ pdfBytes: pdfV1, metadata: {} });
  const initialSwapPaper = swapRace.repo.getPaper(swapRace.id)!;
  const fh3 = await openPaperPdf(swapRace.pdfPath);
  try {
    let statCalls = 0;
    const wrapped = Object.create(fh3) as typeof fh3;
    wrapped.stat = (async (...args: Parameters<typeof fh3.stat>) => {
      const result = await fh3.stat(...args);
      statCalls += 1;
      if (statCalls === 2) {
        writeFileSync(swapRace.pdfPath, pdfV2);
      }
      return result;
    }) as typeof fh3.stat;
    const resolved = await ensurePaperPdfMetadata(swapRace.repo, initialSwapPaper, wrapped);
    expect(resolved?.metadata.pdfSha256).toBeUndefined();
    expect(resolved?.metadata.pdfVersion).toBeUndefined();
  } finally {
    await fh3.close();
  }

  // 4. Parallel GET paper + GET pdf + savedPdf reuse on L3 all succeed cleanly.
  const parallel = seedLegacyPaper({
    pdfBytes: pdfV1,
    withParsed: true,
    metadata: { pdfSha256: shaV1 },
  });
  const form = new FormData();
  form.set("replacePdf", replacementToken(parallel.repo.getPaper(parallel.id)!)!);
  form.set("file", new File([new Uint8Array(pdfV1)], "same.pdf", { type: "application/pdf" }));
  const [p1, p2, p3] = await Promise.all([
    getPaperRoute(new Request(`http://localhost/api/papers/${parallel.id}`), ctxFor(parallel.id)),
    streamPdfRoute(
      new Request(`http://localhost/api/papers/${parallel.id}/pdf?v=${shaV1}`, {
        headers: { "X-Library-Session": librarySession },
      }),
      ctxFor(parallel.id),
    ),
    downloadPdfRoute(
      new Request(`http://localhost/api/papers/${parallel.id}/download`, {
        method: "POST",
        body: form,
      }),
      ctxFor(parallel.id),
    ),
  ]);
  expect(p1.status).toBe(200);
  expect(p2.status).toBe(200);
  expect(p3.status).toBe(200);
  expect((await p1.json()).metadata.pdfVersion).toBe(1);
  expect((await p3.json()).paper.metadata.pdfVersion).toBe(1);
});

it("prechecks area clips before prepareClip/storeClip so rejected clips never encode or create an empty data/clips/<paperId>/ directory", async () => {
  const repo = repository();
  const { id } = repo.addPaper(
    paperInput.parse({
      uniqueKey: `title:area-precheck-${randomUUID()}`,
      title: "Area Precheck Paper",
      authors: [],
      externalUrl: "https://example.org/area-precheck",
    }),
  );
  const { paper: first } = await storeAndParsePaperPdf(repo, id, pdfV1);
  const staleToken = annotationToken(first)!;
  const { paper: second } = await storeAndParsePaperPdf(repo, id, pdfV2, {
    replacePdf: replacementToken(first),
  });
  const currentToken = annotationToken(second)!;

  const prepareSpy = vi.spyOn(clipStorage, "prepareClip");
  const storeSpy = vi.spyOn(clipStorage, "storeClip");

  // 1. Stale token after replacement -> 409, no prepareClip, no storeClip, no clips/<id> dir.
  const staleRes = await createAreaClip(id, staleToken, 1, pngBytes);
  expect(staleRes.status).toBe(409);
  expect(staleRes.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");

  // 2. Missing attachment token -> 409, no prepareClip, no storeClip, no clips/<id> dir.
  const missingRes = await createAreaClip(id, undefined, 1, pngBytes);
  expect(missingRes.status).toBe(409);
  expect(missingRes.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");

  // 3. Page out of range -> 409, no prepareClip, no storeClip, no clips/<id> dir.
  const pageRes = await createAreaClip(id, currentToken, 99, pngBytes);
  expect(pageRes.status).toBe(409);
  expect(pageRes.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");

  expect(prepareSpy).not.toHaveBeenCalled();
  expect(storeSpy).not.toHaveBeenCalled();
  expect(existsSync(join(tempDataDir, "clips", id))).toBe(false);

  // 4. Out-of-band disk tampering -> 409, no prepareClip, no storeClip, no clips/<id> dir.
  const tamperedId = repo.addPaper(
    paperInput.parse({
      uniqueKey: `title:area-tamper-${randomUUID()}`,
      title: "Area Tamper Paper",
      authors: [],
      externalUrl: "https://example.org/area-tamper",
    }),
  ).id;
  const { paper: tamperedPaper } = await storeAndParsePaperPdf(repo, tamperedId, pdfV1);
  writeFileSync(tamperedPaper.pdfPath!, pdfV2);
  const tamperRes = await createAreaClip(tamperedId, annotationToken(tamperedPaper), 1, pngBytes);
  expect(tamperRes.status).toBe(409);
  expect(tamperRes.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");
  expect(prepareSpy).not.toHaveBeenCalled();
  expect(storeSpy).not.toHaveBeenCalled();
  expect(existsSync(join(tempDataDir, "clips", tamperedId))).toBe(false);

  // 5. Mid-flight replacement right after verifyAttachment -> still 409, no storeClip, no clips/<id> dir.
  const origVerify = readingSource.verifyAttachment;
  const verifySpy = vi
    .spyOn(readingSource, "verifyAttachment")
    .mockImplementationOnce(async (...args) => {
      await origVerify(...args);
      await storeAndParsePaperPdf(repo, id, pdfV1, {
        replacePdf: replacementToken(second),
      });
    });
  const racedRes = await createAreaClip(id, currentToken, 1, pngBytes);
  expect(racedRes.status).toBe(409);
  expect(racedRes.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");
  expect(verifySpy).toHaveBeenCalledOnce();
  expect(storeSpy).not.toHaveBeenCalled();
  expect(existsSync(join(tempDataDir, "clips", id))).toBe(false);

  // 6. Replacement during prepareClip encoding -> still 409, no storeClip, no clips/<id> dir.
  const currentThird = repo.getPaper(id)!;
  const origPrepare = clipStorage.prepareClip;
  prepareSpy.mockImplementationOnce(async (raw) => {
    const out = await origPrepare(raw);
    await storeAndParsePaperPdf(repo, id, pdfV2, {
      replacePdf: replacementToken(currentThird),
    });
    return out;
  });
  const encodeRaceRes = await createAreaClip(id, annotationToken(currentThird), 1, pngBytes);
  expect(encodeRaceRes.status).toBe(409);
  expect(encodeRaceRes.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");
  expect(storeSpy).not.toHaveBeenCalled();
  expect(existsSync(join(tempDataDir, "clips", id))).toBe(false);
  expect(
    repo.db.select().from(highlights).where(eq(highlights.paperId, id)).all(),
  ).toEqual([]);
});

it("maintains write-vs-replace lock ordering after lazy backfill", async () => {
  const { repo, id } = seedLegacyPaper({ pdfBytes: pdfV1, metadata: {} });
  const backfilled = await (
    await getPaperRoute(new Request(`http://localhost/api/papers/${id}`), ctxFor(id))
  ).json();
  const token = annotationToken(backfilled)!;

  // Direction A: annotation commits while replacement is mid-parse -> annotation wins 201, replace throws PdfConflict.
  const origInspect = pdfWorker.inspectPdf;
  const inspectSpy = vi
    .spyOn(pdfWorker, "inspectPdf")
    .mockImplementationOnce(async (...args) => {
      const inspected = await origInspect(...args);
      const created = await createAreaClip(id, token, 1, pngBytes);
      expect(created.status).toBe(201);
      return inspected;
    });

  await expect(
    storeAndParsePaperPdf(repo, id, pdfV2, {
      replacePdf: replacementToken(backfilled),
    }),
  ).rejects.toBeInstanceOf(PdfConflict);
  expect(inspectSpy).toHaveBeenCalledOnce();
  expect(repo.getPaper(id)?.metadata.pdfSha256).toBe(shaV1);
  expect(repo.getPaper(id)?.metadata.pdfVersion).toBe(1);
  expect(readdirSync(join(tempDataDir, "clips", id))).toHaveLength(1);
});

it("records pdfPageIndexVersion=2 on new uploads and safely backfills migrated legacy PDFs for reading plans and work items without altering pdfVersion, disk PDF, notes, or highlights", async () => {
  const repo = repository();
  const indexedTitle = "Fresh Physical Page Indexed Study";
  const fresh = repo.addPaper(
    paperInput.parse({
      uniqueKey: `title:fresh-v2-${randomUUID()}`,
      title: indexedTitle,
      authors: ["A. Researcher"],
      externalUrl: "https://example.org/fresh-v2",
    }),
  );
  const { paper: storedFresh } = await storeAndParsePaperPdf(
    repo,
    fresh.id,
    buildFixturePdf([indexedTitle, "We verify fresh physical pages cleanly."]),
  );
  expect(storedFresh.metadata.pdfPageIndexVersion).toBe(2);

  // Migrated v0.14/v0.15 paper: intact disk PDF, pdfSha256 + pdfVersion=1, historical highlight & note, NO pdfPageIndexVersion.
  const migratedTitle = "Migrated Valve Stability Investigation";
  const migratedPdf = buildFixturePdf([
    migratedTitle,
    "We confirm that material ZIRCON41 maintains stable pressure.",
  ]);
  const migratedSha = sha256Hex(migratedPdf);
  const migrated = seedLegacyPaper({
    pdfBytes: migratedPdf,
    withParsed: true,
    metadata: { pdfSha256: migratedSha, pdfVersion: 1, pageCount: 2, venueAbbr: "SIGMOD" },
  });
  repo.db
    .update(papers)
    .set({ title: migratedTitle, authors: ["A. Researcher"], updatedAt: migrated.updatedAt })
    .where(eq(papers.id, migrated.id))
    .run();
  const pdfStatBefore = lstatSync(migrated.pdfPath);
  const pdfBytesBefore = readFileSync(migrated.pdfPath);
  const tokenBefore = annotationToken(repo.getPaper(migrated.id)!)!;
  const hl = repo.db
    .insert(highlights)
    .values({
      paperId: migrated.id,
      page: 2,
      rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.05 }],
      text: "Historical highlight preserved",
      color: "#facc15",
      kind: "text",
    })
    .returning()
    .get();
  repo.db
    .insert(notes)
    .values({
      paperId: migrated.id,
      title: "Historical Note",
      markdown: "Original historical note text.",
    })
    .run();

  // 1. Work item (panel-unindexed scenario) lazily backfills pdfPageIndexVersion=2 and verifies quote.
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubEnv("FOLIO_DISABLE_SCHEDULERS", "1");
  const createRes = await createWorkItemRoute(
    new Request("http://localhost/api/work-items", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Library-Session": librarySession,
      },
      body: JSON.stringify({
        requestId: `unindexed-${randomUUID()}`,
        template: "evidence_table",
        title: "Unindexed Evidence Check",
        intent: "material ZIRCON41 pressure",
        paperIds: [migrated.id],
        doneCriteria: { requirePdfQuotePerPaper: true },
      }),
    }),
  );
  expect(createRes.status).toBe(201);
  const workId = (await createRes.json()).item.id as string;
  await drainWork(repo);
  const workView = await (
    await getWorkItemRoute(
      new Request(`http://localhost/api/work-items/${workId}`, {
        headers: { "X-Library-Session": librarySession },
      }),
      ctxFor(workId),
    )
  ).json();
  expect(workView.item.state).toBe("delivered");
  expect(workView.artifact.sources[0]).toMatchObject({
    paperId: migrated.id,
    page: 2,
    status: "verified",
  });
  expect(workView.artifact.sources[0].quote).toContain("ZIRCON41");

  const afterWork = repo.getPaper(migrated.id)!;
  expect(afterWork.metadata.pdfPageIndexVersion).toBe(2);
  expect(afterWork.metadata.pdfVersion).toBe(1);
  expect(afterWork.metadata.pdfSha256).toBe(migratedSha);
  expect(afterWork.metadata.venueAbbr).toBe("SIGMOD");
  expect(afterWork.pdfPath).toBe(migrated.pdfPath);
  expect(afterWork.updatedAt).toBe(migrated.updatedAt);
  expect(annotationToken(afterWork)).toBe(tokenBefore);
  expect(lstatSync(migrated.pdfPath).ino).toBe(pdfStatBefore.ino);
  expect(readFileSync(migrated.pdfPath)).toEqual(pdfBytesBefore);
  expect(repo.db.select().from(notes).where(eq(notes.paperId, migrated.id)).get()?.markdown).toBe(
    "Original historical note text.",
  );
  expect(repo.db.select().from(highlights).where(eq(highlights.paperId, migrated.id)).all()).toHaveLength(1);
  expect(repo.db.select().from(highlights).where(eq(highlights.paperId, migrated.id)).get()?.id).toBe(hl.id);

  // 2. Reading plan lazily backfills another migrated paper that lacks pdfVersion, pdfSha256, and pdfPageIndexVersion.
  const planTitle = "Legacy Pre-V15 Plan Paper";
  const planPdf = buildFixturePdf([
    planTitle,
    "We measure legacy valve dynamics across three test benches.",
  ]);
  const legacyForPlan = seedLegacyPaper({
    pdfBytes: planPdf,
    withParsed: false,
    metadata: {},
  });
  repo.db
    .update(papers)
    .set({
      title: planTitle,
      authors: ["A. Researcher"],
      createdAt: new Date().toISOString(),
      updatedAt: legacyForPlan.updatedAt,
    })
    .where(eq(papers.id, legacyForPlan.id))
    .run();

  const service = plans(repo, noteScope(repo), () => repo);
  const planId = await service.create({
    v: 2,
    template: "reading_plan",
    requestId: randomUUID(),
    spec: { limit: 30, order: "saved_desc", groupBy: "question", recommendCount: 5 },
  });
  const planView = await service.read(planId);
  expect(planView.cards.some((c) => c.paperId === legacyForPlan.id)).toBe(true);
  const afterPlan = repo.getPaper(legacyForPlan.id)!;
  expect(afterPlan.metadata.pdfPageIndexVersion).toBe(2);
  expect(afterPlan.metadata.pdfVersion).toBe(1);
  expect(afterPlan.metadata.pdfSha256).toBe(sha256Hex(planPdf));
  expect(afterPlan.updatedAt).toBe(legacyForPlan.updatedAt);

  // 3. Explicit pdfPageIndexVersion=0 or null, or tampered disk bytes, must NOT be backfilled.
  for (const explicitVersion of [0, null] as const) {
    const blocked = seedLegacyPaper({
      pdfBytes: migratedPdf,
      withParsed: true,
      metadata: {
        pdfSha256: migratedSha,
        pdfVersion: 1,
        pageCount: 2,
        pdfPageIndexVersion: explicitVersion,
      },
    });
    const out = await ensurePaperPageIndex(repo, repo.getPaper(blocked.id)!);
    expect(out?.metadata.pdfPageIndexVersion).toBe(explicitVersion);
  }
  const tampered = seedLegacyPaper({
    pdfBytes: pdfV2,
    withParsed: true,
    metadata: { pdfSha256: shaV1, pdfVersion: 1, pageCount: 2 },
  });
  const tamperedOut = await ensurePaperPageIndex(repo, repo.getPaper(tampered.id)!);
  expect(tamperedOut?.metadata.pdfPageIndexVersion).toBeUndefined();
}, 20_000);
