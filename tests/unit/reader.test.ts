import { annotationToken, replacementToken } from "@/shared/pdf-access";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { repository } from "@/server/db";
import * as readingSource from "@/server/db/reading-source";
import { jobs } from "@/server/db/schema";
import { saveManualPublisherSession } from "@/server/publishers/session";
import * as pdfPipeline from "@/server/pipeline/pdf";
import { buildFixturePdf as illustratedPdf } from "../fixtures/reader-pdf";
import {
  assertPathInside,
  deriveOaPdfCandidates,
  deriveOaPdfUrl,
  downloadAndParsePaperPdf,
  extractPagesBuiltin,
  isValidPdfBuffer,
  PDF_ACCESS_ERROR,
  PdfConflict,
  readParsedDocument,
  sha256Hex,
  storeAndParsePaperPdf,
} from "@/server/pipeline/pdf";
import { getOrGeneratePaperBrief, readPaperBrief } from "@/server/ai/paper-brief";
import { currentSource } from "@/shared/reader-source";
import { pdfAccess } from "@/shared/pdf-access";
import { getAiConfig } from "@/server/ai/provider";
import { configuredStewardModel } from "@/server/ai/steward";
import {
  answerPaperQuestion,
  buildBibtex,
  buildMarkdownExport,
  generatePaperBrief,
} from "@/server/ai/reader";
import {
  DELETE as deleteImport,
  POST as importPaper,
} from "@/app/api/papers/import/route";
import { POST as downloadPdfRoute } from "@/app/api/papers/[id]/download/route";
import { GET as streamPdfRoute } from "@/app/api/papers/[id]/pdf/route";
import { POST as postAreaRoute } from "@/app/api/papers/[id]/highlights/area/route";
import {
  GET as getBriefRoute,
  POST as postBriefRoute,
} from "@/app/api/papers/[id]/brief/route";
import { POST as postQaRoute } from "@/app/api/papers/[id]/qa/route";
import {
  GET as getHighlightsRoute,
  POST as postHighlightRoute,
} from "@/app/api/papers/[id]/highlights/route";
import {
  DELETE as deleteHighlightRoute,
  PATCH as patchHighlightRoute,
} from "@/app/api/papers/[id]/highlights/[highlightId]/route";
import {
  GET as getNotesRoute,
  PUT as putNotesRoute,
} from "@/app/api/papers/[id]/notes/route";
import { GET as exportPaperRoute } from "@/app/api/papers/[id]/export/route";
import { paperInput } from "@/shared";

/** Build a minimal, spec-valid multi-page PDF with wrapped selectable Helvetica text. */
function buildFixturePdf(pages: string[], doi?: string): Buffer {
  const objects: string[] = [];
  const pageObjNums: number[] = [];
  const fontObjNum = 3 + pages.length * 2;

  const metadata = doi ? ` /Metadata ${fontObjNum + 1} 0 R` : "";
  objects.push(
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R${metadata} >>\nendobj\n`,
  );
  objects.push(""); // placeholder for Pages object 2

  for (let i = 0; i < pages.length; i++) {
    const pageObjNum = 3 + i * 2;
    const contentObjNum = 4 + i * 2;
    pageObjNums.push(pageObjNum);

    const words = pages[i]!.split(/(\n)|[^\S\n]+/).filter(Boolean);
    const wrapped: string[] = [];
    let current = "";
    for (const word of words) {
      if (word === "\n") { wrapped.push(current); current = ""; continue; }
      if (current && current.length + 1 + word.length > 62) {
        wrapped.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) wrapped.push(current);

    const commands = wrapped.map((line, idx) => {
      const escaped = line
        .replace(/\\/g, "\\\\")
        .replace(/\(/g, "\\(")
        .replace(/\)/g, "\\)");
      return idx === 0
        ? `50 720 Td\n(${escaped}) Tj`
        : `0 -22 Td\n(${escaped}) Tj`;
    });
    const stream = `BT\n/F1 13 Tf\n${commands.join("\n")}\nET\n`;

    objects.push(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjNum} 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`,
    );
  }

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`;
  objects.push(
    `${fontObjNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
  );
  if (doi) {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/"><prism:doi>${doi}</prism:doi></rdf:Description></rdf:RDF>`;
    objects.push(
      `${fontObjNum + 1} 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${Buffer.byteLength(xml)} >>\nstream\n${xml}\nendstream\nendobj\n`,
    );
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

const samplePdf = buildFixturePdf([
  "Index Construction under AI Interventions. We disentangle retrieval latency from indexing costs via controlled experiments.",
  "Experiments and Ablations. Cross-domain evaluation results confirm that index size and document length predict retrieval latency on multilingual text collections.",
]);

let tempDataDir = "";

beforeAll(() => {
  process.env.FOLIO_DB_PATH = ":memory:";
  tempDataDir = mkdtempSync(join(tmpdir(), "folio-reader-unit-"));
  process.env.FOLIO_DATA_DIR = tempDataDir;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  process.env.FOLIO_DB_PATH = ":memory:";
  process.env.FOLIO_DATA_DIR = tempDataDir;
});

afterAll(async () => {
  // Let deferred attachment cleanup inspect the test library before removal.
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (tempDataDir) {
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

function jsonReq(url: string, body: unknown, method = "POST") {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

it("validates PDF buffers, extracts page-indexed text, and blocks path traversal", () => {
  expect(isValidPdfBuffer(samplePdf)).toBe(true);
  expect(isValidPdfBuffer(Buffer.from("<html>not a pdf</html>"))).toBe(false);
  expect(isValidPdfBuffer(Buffer.from("<html>Download %PDF-1.4</html>"))).toBe(false);
  expect(sha256Hex(samplePdf)).toMatch(/^[0-9a-f]{64}$/);

  const pages = extractPagesBuiltin(samplePdf);
  expect(pages).toHaveLength(2);
  expect(pages[0]!.page).toBe(1);
  expect(pages[0]!.text).toContain("Index Construction");
  expect(pages[1]!.page).toBe(2);
  expect(pages[1]!.text).toContain("Cross-domain evaluation");

  expect(() => assertPathInside(tempDataDir, join(tempDataDir, "../etc/passwd"))).toThrow();
});

it("refuses a cached publication when its version changes during the unlocked read", async () => {
  const repo = repository();
  const paper = repo.addPaper(paperInput.parse({
    uniqueKey: "title:publication-race", title: "Publication race", authors: [],
    externalUrl: "https://example.org/race",
  }));
  const { paper: original } = await storeAndParsePaperPdf(repo, paper.id, samplePdf);
  const parse = JSON.parse;
  const spy = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
    if (text.includes("Cross-domain evaluation"))
      repo.client.prepare("UPDATE papers SET metadata_json=json_set(metadata_json,'$.pdfVersion',77) WHERE id=?")
        .run(paper.id);
    return parse(text, reviver);
  });
  try {
    await expect(storeAndParsePaperPdf(repo, paper.id, samplePdf)).rejects.toBeInstanceOf(PdfConflict);
    expect(repo.getPaper(paper.id)).toMatchObject({
      pdfPath: original.pdfPath, metadata: { pdfVersion: 77 },
    });
  } finally {
    spy.mockRestore();
  }
});

it.each([false, true])("rejects a highlight when the PDF changes during upload (bound: %s)", async (bound) => {
  const repo = repository();
  const { id } = repo.addPaper(paperInput.parse({
    uniqueKey: "title:late-highlight-" + bound, title: "Late highlight", authors: [],
    externalUrl: "https://example.org/late-highlight",
  }));
  const { paper: original } = await storeAndParsePaperPdf(repo, id, samplePdf);
  const ctx = { params: Promise.resolve({ id }) };
  const url = `http://localhost/api/papers/${id}/highlights`;
  const selection = {
    attachment: bound ? replacementToken(original) : undefined, page: 1, text: "Index Construction",
    rects: [{ x: 10, y: 20, width: 45, height: 4 }],
  };
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const request = new Request(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    duplex: "half",
    body: new ReadableStream({
      async pull(controller) {
        started.resolve();
        await release.promise;
        controller.enqueue(new TextEncoder().encode(JSON.stringify(selection)));
        controller.close();
      },
    }, { highWaterMark: 0 }),
  } as RequestInit);
  const pending = postHighlightRoute(request, ctx);
  await started.promise;
  await storeAndParsePaperPdf(repo, id, buildFixturePdf(["New cover", "Index Construction"]), {
    replacePdf: replacementToken(original),
  });
  release.resolve();
  const response = await pending;
  expect(response.status).toBe(409);
  expect(response.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");
  expect(await (await getHighlightsRoute(new Request(url), ctx)).json()).toEqual([]);
});

it.each(["text", "area"])("binds %s annotations to the displayed generation, even after A → B → A", async (kind) => {
  const repo = repository();
  const { id } = repo.addPaper(paperInput.parse({
    uniqueKey: "title:annotation-" + kind, title: "Annotation", authors: [],
    externalUrl: "https://example.org/annotation",
  }));
  const ctx = { params: Promise.resolve({ id }) };
  const url = `http://localhost/api/papers/${id}/highlights`;
  const create = (attachment?: string, page = 1) => {
    const rects = [{ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }];
    if (kind === "text")
      return postHighlightRoute(jsonReq(url, { attachment, page, rects, text: "Index Construction" }), ctx);
    const form = new FormData();
    if (attachment) form.set("attachment", attachment);
    form.set("page", String(page));
    form.set("rects", JSON.stringify(rects));
    form.set("image", new Blob([Uint8Array.from(Buffer.from(
      "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64",
    ))]), "clip.webp");
    return postAreaRoute(new Request(url + "/area", { method: "POST", body: form }), ctx);
  };
  const rejected = async (attachment?: string, page?: number) => {
    const response = await create(attachment, page);
    expect(response.status).toBe(409);
    expect(response.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");
  };
  await rejected();
  const { paper: first } = await storeAndParsePaperPdf(repo, id, samplePdf);
  const original = replacementToken(first)!;
  expect(annotationToken({ ...first, metadata: { pdfVersion: 1 } })).toBeUndefined();
  expect(annotationToken({ ...first, metadata: { pdfSha256: sha256Hex(samplePdf) } })).toBeUndefined();
  const other = buildFixturePdf(["Cover", "Index Construction"]);
  // Commit a real replacement after the file check but before the insert.
  const verify = readingSource.verifyAttachment;
  const race = vi.spyOn(readingSource, "verifyAttachment").mockImplementationOnce(async (...args) => {
    await verify(...args);
    await storeAndParsePaperPdf(repo, id, other, { replacePdf: original });
  });
  try {
    await rejected(original);
    expect(race).toHaveBeenCalledOnce();
  } finally {
    race.mockRestore();
  }
  const second = repo.getPaper(id)!;
  expect(second.metadata.pdfSha256).toBe(sha256Hex(other));
  const { paper: third } = await storeAndParsePaperPdf(repo, id, samplePdf, {
    replacePdf: replacementToken(second),
  });
  const current = replacementToken(third)!;
  expect(third.metadata.pdfSha256).toBe(first.metadata.pdfSha256);
  expect(current).not.toBe(original);
  await rejected(original);
  await rejected();
  await rejected(replacementToken({ ...third, id: "other" }));
  await rejected(replacementToken({ ...third, metadata: { ...third.metadata, pdfSha256: sha256Hex(other) } }));
  await rejected(current, 3);
  expect(await (await getHighlightsRoute(new Request(url), ctx)).json()).toEqual([]);
  expect(repo.client.prepare(
    "SELECT count(*) FROM figure_clip_meta JOIN highlights ON highlights.id=highlight_id WHERE paper_id=?",
  ).pluck().get(id)).toBe(0);
  const clips = join(tempDataDir, "clips", id);
  if (existsSync(clips)) expect(readdirSync(clips)).toEqual([]);

  const saved = await create(current);
  expect(saved.status).toBe(201);
  expect(await saved.json()).toMatchObject({ kind, page: 1, paperId: id });
  await expect(storeAndParsePaperPdf(repo, id, other, { replacePdf: current })).rejects.toBeInstanceOf(PdfConflict);
  expect(repo.getPaper(id)?.pdfPath).toBe(third.pdfPath);
  expect(await (await getHighlightsRoute(new Request(url), ctx)).json()).toHaveLength(1);
}, 15_000);

it("closes the PDF descriptor if a reader disappears before consuming the response", async () => {
  const repo = repository();
  const { id } = repo.addPaper(paperInput.parse({
    uniqueKey: "title:interrupted-read", title: "Interrupted read", authors: [],
    externalUrl: "https://example.org/interrupted",
  }));
  const bytes = illustratedPdf(["Large attachment", "Results"], undefined, {
    1: " ".repeat(2 * 1024 * 1024),
  });
  await storeAndParsePaperPdf(repo, id, bytes);
  const open = vi.spyOn(pdfPipeline, "openPaperPdf");
  const controller = new AbortController();
  try {
    const response = await streamPdfRoute(
      new Request("http://localhost/pdf", { signal: controller.signal }),
      { params: Promise.resolve({ id }) },
    );
    expect(response.status).toBe(200);
    const file = await open.mock.results[0]!.value;
    try {
      controller.abort();
      await vi.waitFor(() => expect(file.fd).toBe(-1));
    } finally {
      await response.body?.cancel().catch(() => undefined);
    }
    // A navigation can also win the race with opening or verifying the file.
    // Passing an already aborted signal to createReadStream disturbs its body.
    const abandoned = await streamPdfRoute(
      new Request("http://localhost/pdf", { signal: controller.signal }),
      { params: Promise.resolve({ id }) },
    );
    expect(abandoned.status).toBe(499);
    expect(abandoned.body).toBeNull();
    expect((await open.mock.results.at(-1)!.value).fd).toBe(-1);
  } finally {
    open.mockRestore();
  }
});

it("downloads OA PDF with SHA-256 verification and records failures cleanly", async () => {
  const repo = repository();
  const created = repo.addPaper(
    paperInput.parse({
      uniqueKey: "arxiv:2601.00001",
      title: "Model Calibration on Synthetic Data",
      authors: ["Sample Author One", "Sample Author Two"],
      abstract: "We model retrieval performance under AI assistance.",
      publishedAt: "2026-03-01",
      arxivId: "2601.00001",
      externalUrl: "https://arxiv.org/abs/2601.00001",
      oaPdfUrl: "https://example.org/disentangle.pdf",
    }),
  );

  const samplePdf = buildFixturePdf([created.title + "\nSample Author One, Sample Author Two", "Cross-domain evaluation"]);
  const okFetch = vi.fn().mockResolvedValue(
    new Response(new Uint8Array(samplePdf), {
      status: 200,
      headers: { "content-type": "application/pdf" },
    }),
  );

  const { paper: ready, parsed } = await downloadAndParsePaperPdf(
    repo,
    created.id,
    { fetchImpl: okFetch },
  );

  expect(ready.pdfStatus).toBe("ready");
  expect(ready.metadata.pdfSha256).toBe(sha256Hex(samplePdf));
  expect(parsed.pageCount).toBe(2);
  expect(readParsedDocument(ready)?.pages[1]?.text).toContain("Cross-domain evaluation");

  const reads: boolean[] = [];
  const parse = JSON.parse;
  const spy = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
    if (text.includes("Cross-domain evaluation")) reads.push(repo.client.inTransaction);
    return parse(text, reviver);
  });
  try {
    const hit = await storeAndParsePaperPdf(repo, ready.id, samplePdf);
    expect(hit.paper.pdfPath).toBe(ready.pdfPath);
    expect(reads).toEqual([false]);
  } finally {
    spy.mockRestore();
  }

  const failFetch = vi.fn().mockResolvedValue(
    new Response("Forbidden", { status: 403 }),
  );
  await expect(
    downloadAndParsePaperPdf(repo, created.id, { fetchImpl: failFetch }),
  ).rejects.toThrow("HTTP 403");
  expect(repo.getPaper(created.id)?.pdfStatus).toBe("ready");
});

it("distinguishes supported open-access links from conditional publisher access and unrelated pages", () => {
  const fields = { oaPdfUrl: null, arxivId: null, doi: null, externalUrl: null };
  expect(pdfAccess({ ...fields, externalUrl: "https://arxiv.org/abs/1706.03762v7" })).toBe("open");
  expect(pdfAccess({ ...fields, externalUrl: "https://openreview.net/forum?id=abc" })).toBe("open");
  expect(pdfAccess({ ...fields, doi: "10.1016/j.example.paper" })).toBe("publisher");
  expect(pdfAccess({ ...fields, externalUrl: "https://example.org/arxiv.org/pdf/1706.03762" })).toBeNull();
  expect(pdfAccess({ ...fields, externalUrl: "https://arxiv.org/abs/invalid" })).toBeNull();
});

it("derives arXiv PDF URLs from abs links, falls back across candidates, and reports HTML paywalls in plain Chinese", async () => {
  expect(
    deriveOaPdfUrl({
      oaPdfUrl: "https://arxiv.org/abs/2503.12345v2",
      arxivId: null,
      externalUrl: "https://arxiv.org/abs/2503.12345v2",
    }),
  ).toBe("https://arxiv.org/pdf/2503.12345v2.pdf");

  expect(
    deriveOaPdfUrl({
      oaPdfUrl: null,
      arxivId: null,
      externalUrl: "https://arxiv.org/abs/2504.54321",
    }),
  ).toBe("https://arxiv.org/pdf/2504.54321.pdf");

  expect(
    deriveOaPdfCandidates({
      oaPdfUrl: "https://publisher.example.org/paywalled.pdf",
      arxivId: "arXiv:2504.99999",
      externalUrl: "https://publisher.example.org/article",
    }),
  ).toEqual([
    "https://publisher.example.org/paywalled.pdf",
    "https://arxiv.org/pdf/2504.99999.pdf",
  ]);

  const repo = repository();

  // Case 1: oaPdfUrl returns HTML paywall, automatically falls back to arXiv PDF URL derived from externalUrl
  const fallbackPaper = repo.addPaper(
    paperInput.parse({
      uniqueKey: "arxiv:2603.11111",
      title: "ArXiv Fallback Verification Paper",
      authors: ["Lin Mei"],
      externalUrl: "https://arxiv.org/abs/2603.11111",
      oaPdfUrl: "https://publisher.example.org/article/2603.11111",
    }),
  );

  const fallbackFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response("<!DOCTYPE html><html><body>Sign in to read</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    )
    .mockResolvedValueOnce(
      new Response(new Uint8Array(buildFixturePdf([fallbackPaper.title + "\nLin Mei"])), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );

  const recovered = await downloadAndParsePaperPdf(repo, fallbackPaper.id, {
    fetchImpl: fallbackFetch,
  });
  expect(recovered.paper.pdfStatus).toBe("ready");
  expect(fallbackFetch).toHaveBeenCalledTimes(2);
  expect(fallbackFetch.mock.calls[0]?.[0]).toBe(
    "https://publisher.example.org/article/2603.11111",
  );
  expect(fallbackFetch.mock.calls[1]?.[0]).toBe(
    "https://arxiv.org/pdf/2603.11111.pdf",
  );
  expect(fallbackFetch.mock.calls[1]?.[1]).toMatchObject({
    redirect: "manual",
    headers: expect.objectContaining({
      Accept: "application/pdf,*/*;q=0.8",
    }),
  });

  // Case 2: Publisher HTML paywall without arXiv fallback returns friendly Chinese error
  const paywalledPaper = repo.addPaper(
    paperInput.parse({
      uniqueKey: "doi:10.1000/paywall-only",
      title: "Paywalled Journal Article",
      authors: ["Chen Bo"],
      doi: "10.1000/paywall-only",
      externalUrl: "https://journal.example.org/doi/10.1000/paywall-only",
      oaPdfUrl: "https://journal.example.org/pdf/10.1000/paywall-only",
    }),
  );

  const htmlPaywallFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
    new Response("<!DOCTYPE html><html><body>Institutional login required</body></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
  );

  await expect(
    downloadAndParsePaperPdf(repo, paywalledPaper.id, {
      fetchImpl: htmlPaywallFetch,
    }),
  ).rejects.toThrow(PDF_ACCESS_ERROR);

  const failedPaper = repo.getPaper(paywalledPaper.id);
  expect(failedPaper?.pdfStatus).toBe("failed");
  expect(failedPaper?.metadata.pdfError).toBe(PDF_ACCESS_ERROR);
  expect(PDF_ACCESS_ERROR).toContain("无法判断访问权限");

  const retry = downloadAndParsePaperPdf(repo, paywalledPaper.id, {
    fetchImpl: async () => new Response(new Uint8Array(buildFixturePdf([paywalledPaper.title], paywalledPaper.doi!)), {
      headers: { "content-type": "application/pdf" },
    }),
  });
  const retrying = repo.getPaper(paywalledPaper.id);
  expect((await retry).paper.pdfStatus).toBe("ready");
  expect(retrying?.pdfStatus).toBe("downloading");
  expect(retrying?.metadata.pdfError).toBeFalsy();
});

it("generates offline and mocked LLM briefs, transfer lenses, and page-cited Q&A", async () => {
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");

  const repo = repository();
  const created = repo.addPaper(
    paperInput.parse({
      uniqueKey: "doi:10.1000/replication-genai",
      title: "Diffusion Cognitive Structure Generation and Dynamic Causal Inference",
      authors: ["Alice Chen", "Bob Lin"],
      abstract:
        "We combine cognitive structure generation with causal intervention analysis to separate retrieval quality from ranking quality.",
      publishedAt: "2026-04-12",
      doi: "10.1000/replication-genai",
      externalUrl: "https://doi.org/10.1000/replication-genai",
    }),
  );

  const { paper: ready, parsed } = await storeAndParsePaperPdf(
    repo,
    created.id,
    samplePdf,
  );

  const offlineBrief = await generatePaperBrief({
    paper: ready,
    parsed,
    profile: repo.profile(),
    useLlm: false,
  });

  expect(offlineBrief.mode).toBe("offline");
  expect(offlineBrief.briefMd).toContain("## 一句话结论");
  expect(offlineBrief.briefMd).toContain("## 精读建议");
  expect(offlineBrief.briefMd).toMatch(/\[p\.\d+\]/);
  expect(offlineBrief.transferMd).toContain("迁移锚点");
  expect(offlineBrief.transferMd).toContain("边界条件与验证实验");

  const offlineQa = await answerPaperQuestion({
    paper: ready,
    parsed,
    profile: repo.profile(),
    question: "Cross-domain evaluation ablations show what?",
    useLlm: false,
  });

  expect(offlineQa.mode).toBe("offline");
  expect(offlineQa.citations.length).toBeGreaterThan(0);
  expect(offlineQa.citations[0]!.page).toBe(2);
  expect(offlineQa.answer).toContain("[p.2]");

  // Mocked LLM brief + Q&A
  vi.stubEnv("AI_API_KEY", "test-key");
  vi.stubEnv("AI_BASE_URL", "https://llm.example.org/v1");
  vi.stubEnv("AI_MODEL_STRONG", "deepseek-reasoner");

  const mockFetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                oneLiner: "【已证实】该研究解耦了 索引容量与检索表现 [p.1]。",
                contributions: ["提出动态因果质量评估框架 [p.1]"],
                methodology: "通过索引状态与排序状态双通道建模检索延迟 [p.2]。",
                evidenceAndGaps: "需在独立验证集上进一步核验 [p.2]。",
                readingAdvice: "建议精读第 1 页问题定义与第 2 页消融实验 [p.1]。",
                transferAnchors: ["可比较重复观测的一致性 [p.1]"],
                computableTransferPlan: "将跨域测试约束纳入序贯介入模型 [p.2]。",
                validationExperiment: "在合成样本上验证同一测量协议 [p.2]。",
              }),
            },
          },
        ],
        usage: { total_tokens: 120 },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answer: "【已证实】第 2 页消融实验表明索引大小与文档长度可预测检索延迟 [p.2]。",
                citations: [
                  {
                    page: 2,
                    quote: "Cross-domain evaluation results confirm that index size and document length predict retrieval latency",
                  },
                ],
              }),
            },
          },
        ],
        usage: { total_tokens: 64 },
      }),
    );

  vi.stubGlobal("fetch", mockFetch);

  const llmBrief = await generatePaperBrief({
    paper: ready,
    parsed,
    profile: repo.profile(),
  });
  expect(llmBrief.mode).toBe("llm");
  expect(llmBrief.tokens).toBe(120);
  expect(JSON.parse(mockFetch.mock.calls[0]![1].body).model).toBe(
    "deepseek-reasoner",
  );

  const llmQa = await answerPaperQuestion({
    paper: ready,
    parsed,
    profile: repo.profile(),
    question: "消融实验的结论是什么？",
    selectedText: "Cross-domain evaluation results",
    selectedPage: 2,
  });
  expect(llmQa.mode).toBe("llm");
  expect(llmQa.citations[0]!.page).toBe(2);

  // Export builders
  const bib = buildBibtex(ready);
  expect(bib).toContain("@article{");
  expect(bib).toContain("doi = {10.1000/replication-genai}");

  const md = buildMarkdownExport({
    paper: { ...ready, briefMd: llmBrief.briefMd, transferMd: llmBrief.transferMd },
    highlights: [],
    note: null,
  });
  expect(md).toContain("## AI 读前简报");
  expect(md).toContain("## 研究迁移与验证");
});

it("shares the source across brief entry points and rejects a replacement during generation", async () => {
  const repo = repository();
  const paper = repo.addPaper(paperInput.parse({
    uniqueKey: "title:brief-source",
    title: "Document versions",
    authors: [],
    externalUrl: "https://example.test/versions",
  }));
  const { paper: first } = await storeAndParsePaperPdf(repo, paper.id, samplePdf);
  const result = await getOrGeneratePaperBrief(repo, first, { useLlm: false });
  expect(result).toMatchObject({ cached: false, source: { pdfSha256: first.metadata.pdfSha256 } });
  const ctx = { params: Promise.resolve({ id: paper.id }) };
  const stored = await (await getBriefRoute(new Request("http://localhost/brief"), ctx)).json();
  expect(stored.source).toEqual(result?.source);
  expect((await getOrGeneratePaperBrief(repo, first, { useLlm: false }))?.cached).toBe(true);

  const old = repo.getPaper(paper.id)!;
  expect(readPaperBrief({
    ...old,
    metadata: { ...old.metadata, briefGeneratedAt: new Date(0).toISOString() },
  }).source).toBeUndefined();

  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_BASE_URL", "https://example.test/v1");
  vi.stubEnv("AI_API_KEY", "fixture");
  const gate = Promise.withResolvers<Response>();
  const fetchMock = vi.fn(() => gate.promise);
  vi.stubGlobal("fetch", fetchMock);
  const pending = getOrGeneratePaperBrief(repo, first, { force: true });
  expect(fetchMock).toHaveBeenCalledOnce();
  const { paper: second } = await storeAndParsePaperPdf(
    repo, paper.id, buildFixturePdf(["New document version.", "Independent observations."]),
    { replacePdf: replacementToken(first) },
  );
  gate.resolve(Response.json({ choices: [{ message: { content: "{}" } }] }));
  expect(await pending).toBeNull();
  expect(await getOrGeneratePaperBrief(repo, old)).toBeNull();
  expect(currentSource(second, readPaperBrief(second).source)).toBeNull();
  expect(repo.getPaper(paper.id)?.metadata.pdfSha256).toBe(second.metadata.pdfSha256);
  const refreshed = await postBriefRoute(jsonReq("http://localhost/brief", { useLlm: false }), ctx);
  expect(await refreshed.json()).toMatchObject({
    briefMd: expect.stringContaining("New document version."),
    source: { pdfSha256: second.metadata.pdfSha256 },
  });
});

it("accepts extra LLM keys, longer strings, and string page numbers in brief and Q&A", async () => {
  vi.stubEnv("AI_API_KEY", "test-key");
  vi.stubEnv("AI_BASE_URL", "https://llm.example.org/v1");
  vi.stubEnv("AI_MODEL_STRONG", "deepseek-reasoner");

  const repo = repository();
  const created = repo.addPaper(
    paperInput.parse({
      uniqueKey: "doi:10.1000/resilient-llm",
      title: "Resilient LLM Parsing for Paper Briefs",
      authors: ["Sample Author One"],
      abstract: "We test robust extraction against overly verbose model output.",
      publishedAt: "2026-12-15",
      doi: "10.1000/resilient-llm",
      externalUrl: "https://doi.org/10.1000/resilient-llm",
    }),
  );
  const { paper: ready, parsed } = await storeAndParsePaperPdf(
    repo,
    created.id,
    samplePdf,
  );

  const contributions = Array.from(
    { length: 8 },
    (_, index) => `贡献${index + 1}：` + "贡".repeat(650),
  );
  const transferAnchors = Array.from(
    { length: 8 },
    (_, index) => `锚点${index + 1}：` + "锚".repeat(650),
  );
  const mockFetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                oneLiner: "结".repeat(900),
                contributions,
                methodology: "方".repeat(3500),
                evidenceAndGaps: "证".repeat(3400),
                readingAdvice: "读".repeat(1600),
                transferAnchors,
                computableTransferPlan: "计".repeat(3600),
                validationExperiment: "验".repeat(3500),
                unexpectedExtra: { nested: true },
              }),
            },
          },
        ],
        usage: { total_tokens: 321 },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answer: "答".repeat(6000),
                citations: Array.from({ length: 8 }, (_, index) => ({
                  page: index % 2 === 0 ? "2" : "0",
                  quote: `quote-${index} ` + "x".repeat(500),
                  extraField: "ignored",
                })),
                unexpectedExtra: true,
              }),
            },
          },
        ],
        usage: { total_tokens: 77 },
      }),
    );
  vi.stubGlobal("fetch", mockFetch);

  const brief = await generatePaperBrief({
    paper: ready,
    parsed,
    profile: repo.profile(),
  });
  expect(brief.mode).toBe("llm");
  expect(brief.tokens).toBe(321);
  expect(brief.briefMd).toContain("结".repeat(800));
  expect(brief.briefMd).not.toContain("结".repeat(801));
  expect(brief.briefMd).toContain("- 贡献1：");
  expect(brief.briefMd).toContain("- 贡献5：");
  expect(brief.briefMd).not.toContain("贡献6：");
  expect(brief.briefMd).toContain("方".repeat(3000));
  expect(brief.briefMd).not.toContain("方".repeat(3001));
  expect(brief.transferMd).toContain("- 锚点1：");
  expect(brief.transferMd).toContain("- 锚点4：");
  expect(brief.transferMd).not.toContain("锚点5：");
  expect(brief.transferMd).toContain("计".repeat(3000));
  expect(brief.transferMd).not.toContain("计".repeat(3001));

  const qa = await answerPaperQuestion({
    paper: ready,
    parsed,
    profile: repo.profile(),
    question: "What do the ablations show?",
    selectedText: "Cross-domain evaluation results",
    selectedPage: 2,
  });
  expect(qa.mode).toBe("llm");
  expect(qa.tokens).toBe(77);
  expect(qa.answer).toHaveLength(5000);
  expect(qa.citations).toEqual([]);
  expect(qa.omittedCitations).toBe(8);
});

it("downloads a DOI-only Elsevier radar item using matched Crossref metadata", async () => {
  const { POST: addRadar } = await import("@/app/api/radar/route");
  const { POST: triage } = await import("@/app/api/radar/[id]/triage/route");
  const title = "A Verified Example of Institutional Access";
  const doi = "10.1016/j.example.2026.1234";
  const pii = "S1234567890123456";
  const created = await addRadar(
    jsonReq("http://localhost/api/radar", {
      uniqueKey: `doi:${doi}`,
      title,
      doi,
      authors: [],
      externalUrl: `https://doi.org/${doi}`,
    }),
  );
  expect(created.status).toBe(201);
  const item = await created.json();
  const saved = await triage(
    jsonReq("http://localhost/triage", { action: "save" }),
    { params: Promise.resolve({ id: item.id }) },
  );
  const { paper } = await saved.json();
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  await saveManualPublisherSession("elsevier", {
    cookieHeader: "sid=fixture-only",
  });
  const pdf = buildFixturePdf([title, "Methods and findings."], doi);
  const fetched: Array<{
    host: string;
    path: string;
    sentCredentials: boolean;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options: RequestInit) => {
      const target = new URL(url);
      fetched.push({
        host: target.hostname,
        path: target.pathname,
        sentCredentials: new Headers(options.headers).has("cookie"),
      });
      if (target.hostname === "api.crossref.org")
        return Response.json({
          message: { DOI: doi, "alternative-id": [pii] },
        });
      if (target.hostname === "www.sciencedirect.com") {
        if (!new Headers(options.headers).has("cookie"))
          return new Response(null, { status: 403 });
        return new Response(null, {
          status: 302,
          headers: {
            location:
              "https://pdf.sciencedirectassets.com/file.pdf?ticket=fixture-only",
          },
        });
      }
      if (target.hostname === "pdf.sciencedirectassets.com")
        return new Response(new Uint8Array(pdf), {
          headers: { "content-type": "application/pdf" },
        });
      throw new Error("unexpected target");
    }),
  );
  const result = await downloadPdfRoute(
    jsonReq("http://localhost/download", {}),
    { params: Promise.resolve({ id: paper.id }) },
  );
  expect(result.status).toBe(200);
  expect((await result.json()).pageCount).toBe(2);
  expect(fetched).toEqual([
    {
      host: "api.crossref.org",
      path: `/works/${encodeURIComponent(doi)}`,
      sentCredentials: false,
    },
    {
      host: "www.sciencedirect.com",
      path: `/science/article/pii/${pii}/pdfft`,
      sentCredentials: true,
    },
    {
      host: "pdf.sciencedirectassets.com",
      path: "/file.pdf",
      sentCredentials: false,
    },
  ]);
  const entry = repository()
    .db.select()
    .from(jobs)
    .all()
    .find((job) => job.payload.paperId === paper.id);
  expect(entry).toMatchObject({
    status: "succeeded",
    payload: {
      elsevier: {
        metadata: "crossref",
        httpStatus: 200,
        source: "publisher_asset",
        browser: "not_attempted",
        identity: "doi",
      },
    },
  });
  expect(JSON.stringify(entry)).not.toContain("fixture-only");
});

it.each([
  "missing PII",
  "wrong DOI",
  "outside redirect",
  "HTML challenge",
  "wrong paper",
])(
  "does not publish an Elsevier DOI-only download with %s",
  async (scenario) => {
    const title = "Another Institutional Research Article";
    const doi = `10.1016/j.example.${scenario.toLowerCase().replaceAll(" ", "-")}`;
    const pii = "S1234567890123456";
    const repo = repository();
    const created = repo.addPaper(
      paperInput.parse({
        uniqueKey: `doi:${doi}`,
        title,
        doi,
        authors: [],
        externalUrl: `https://doi.org/${doi}`,
      }),
    );
    const original =
      scenario === "wrong paper"
        ? (
            await storeAndParsePaperPdf(
              repo,
              created.id,
              buildFixturePdf([title], doi),
            )
          ).paper
        : created;
    const targets: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const { hostname } = new URL(url);
        targets.push(hostname);
        if (hostname === "api.crossref.org") {
          return Response.json({
            message: {
              DOI: scenario === "wrong DOI" ? "10.1016/j.example.another" : doi,
              resource: {
                primary: {
                  URL: `https://${scenario === "missing PII" ? "linkinghub.elsevier.com.example.test" : "linkinghub.elsevier.com"}/retrieve/pii/${pii}`,
                },
              },
            },
          });
        }
        expect(hostname).toBe("www.sciencedirect.com");
        if (scenario === "outside redirect")
          return new Response(null, {
            status: 302,
            headers: {
              location: "https://example.test/download?private=value",
            },
          });
        if (scenario === "HTML challenge")
          return new Response("<html>Verify you are human</html>", {
            headers: { "content-type": "text/html" },
          });
        return new Response(
          new Uint8Array(
            buildFixturePdf([title], "10.1016/j.example.unrelated"),
          ),
          { headers: { "content-type": "application/pdf" } },
        );
      }),
    );
    const context = { params: Promise.resolve({ id: created.id }) };
    const result = await downloadPdfRoute(
      jsonReq("http://localhost/download", {}),
      context,
    );
    expect(result.status).toBe(400);
    const metadataOnly = ["missing PII", "wrong DOI"].includes(scenario);
    expect(targets).toEqual(
      metadataOnly
        ? ["api.crossref.org"]
        : ["api.crossref.org", "www.sciencedirect.com"],
    );
    const actual = repo.getPaper(created.id);
    expect(actual?.pdfPath).toBe(original.pdfPath);
    expect(actual?.metadata.pdfSha256).toBe(original.metadata.pdfSha256);
    expect(actual?.pdfStatus).toBe(original.pdfPath ? "ready" : "failed");
    const job = repo.db
      .select()
      .from(jobs)
      .all()
      .find((entry) => entry.payload.paperId === created.id);
    expect(job).toMatchObject({
      status: "failed",
      payload: {
        elsevier: {
          metadata:
            scenario === "missing PII"
              ? "missing_pii"
              : scenario === "wrong DOI"
                ? "doi_mismatch"
                : "crossref",
          browser: "not_attempted",
          ...(scenario === "outside redirect"
            ? { httpStatus: 302, redirectRejected: true }
            : {}),
          ...(scenario === "wrong paper" ? { identity: "rejected" } : {}),
        },
      },
    });
    expect(JSON.stringify(job)).not.toContain("private=value");
  },
);

it("allows an inbox attachment once and rejects different bytes without losing the original", async () => {
  const repo = repository();
  const { id } = repo.addPaper(paperInput.parse({
    title: "A paper already in my library",
    uniqueKey: "title:already-in-library",
    externalUrl: "https://example.org/inbox",
    authors: [],
  }));
  const upload = (bytes: Buffer) => {
    const body = new FormData();
    body.set("file", new File([new Uint8Array(bytes)], "paper.pdf"));
    body.set("source", "triage");
    return downloadPdfRoute(
      new Request("http://localhost/download", { method: "POST", body }),
      { params: Promise.resolve({ id }) },
    );
  };
  expect((await upload(samplePdf)).status).toBe(200);
  const original = repo.getPaper(id)!;
  expect((await upload(samplePdf)).status).toBe(200);
  expect((await upload(buildFixturePdf(["Different article"]))).status).toBe(409);
  expect(repo.getPaper(id)).toEqual(original);
  expect(readParsedDocument(original)?.sha256).toBe(sha256Hex(samplePdf));
});

it("attaches a matching browser download and preserves it on invalid or unrelated uploads", async () => {
  const title =
    "Portable Metadata Indexes for Reproducible Archive Searches";
  const doi = "10.5555/example.2026.0002";
  const { paper } = await (
    await importPaper(
      jsonReq("http://localhost/api/papers/import", {
        title,
        doi,
        lookupRemote: false,
      }),
    )
  ).json();
  const url = `http://localhost/api/papers/${paper.id}`;
  const context = { params: Promise.resolve({ id: paper.id }) };
  vi.stubEnv("MINERU_API_URL", "https://parser.example.test/");
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const attach = (bytes: Buffer) => {
    const body = new FormData();
    body.append("file", new File([new Uint8Array(bytes)], "download.pdf"));
    body.append("source", "browser");
    return downloadPdfRoute(
      new Request(`${url}/download`, { method: "POST", body }),
      context,
    );
  };
  const pdf = buildFixturePdf([title, "Abstract. A sample archive study."]);
  const success = await attach(pdf);
  expect(success.status).toBe(200);
  expect((await success.json()).paper.metadata.pdfBrowserMatch).toBe("title");

  for (const [wrong, reason] of [
    [Buffer.from("<html>Institutional access required</html>"), "INVALID_INPUT"],
    [Buffer.from("%PDF-1.4\nNot a PDF"), "INVALID_INPUT"],
    [buildFixturePdf([
      `Another Article. Abstract: a work that cites ${title} and doi:${doi}.`,
    ]), "PDF_UNVERIFIED"],
    [buildFixturePdf([title], "10.1000/another-article"), "PDF_DOI_MISMATCH"],
  ] as const) {
    const failed = await attach(wrong);
    expect(failed.status).toBe(400);
    expect(failed.headers.get("X-OpenFOLIO-Reason")).toBe(reason);
  }
  const saved = await streamPdfRoute(new Request(`${url}/pdf`), context);
  expect(sha256Hex(new Uint8Array(await saved.arrayBuffer()))).toBe(
    sha256Hex(pdf),
  );
  const doiMatch = await attach(
    buildFixturePdf(
      ["Accepted manuscript with a different title layout."],
      doi,
    ),
  );
  // A DOI can identify multiple manuscripts. Browser imports must not move
  // an existing attachment to a different set of pages.
  expect(doiMatch.status).toBe(409);
  const unchanged = await streamPdfRoute(new Request(`${url}/pdf`), context);
  expect(sha256Hex(new Uint8Array(await unchanged.arrayBuffer()))).toBe(sha256Hex(pdf));
  expect(fetcher).not.toHaveBeenCalled();
});

it("runs the full vertical slice across import, pdf stream, brief, qa, highlights, notes, and export routes", async () => {
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");

  // 1. JSON manual import (offline, no remote lookup)
  const importedJsonRes = await importPaper(
    jsonReq("http://localhost/api/papers/import", {
      identifier: "2602.12345",
      title: "Process Reward Models for Operator Feedback",
      authors: ["Zhang Wei"],
      lookupRemote: false,
    }),
  );
  expect(importedJsonRes.status).toBe(201);
  const importedJson = await importedJsonRes.json();
  expect(importedJson.paper.arxivId).toBe("2602.12345");
  const paperId: string = importedJson.paper.id;
  const ctx = { params: Promise.resolve({ id: paperId }) };

  // 2. Upload local PDF to existing paper via /download multipart
  const uploadForm = new FormData();
  uploadForm.append(
    "file",
    new File([new Uint8Array(samplePdf)], "prm-operator.pdf", {
      type: "application/pdf",
    }),
  );
  const uploadRes = await downloadPdfRoute(
    new Request(`http://localhost/api/papers/${paperId}/download`, {
      method: "POST",
      body: uploadForm,
    }),
    ctx,
  );
  expect(uploadRes.status).toBe(200);
  const uploaded = await uploadRes.json();
  expect(uploaded.pageCount).toBe(2);
  expect(uploaded.paper.pdfStatus).toBe("ready");

  // 3. Stream PDF
  const pdfRes = await streamPdfRoute(
    new Request(`http://localhost/api/papers/${paperId}/pdf`),
    ctx,
  );
  expect(pdfRes.status).toBe(200);
  expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
  const streamedBytes = Buffer.from(await pdfRes.arrayBuffer());
  expect(sha256Hex(streamedBytes)).toBe(sha256Hex(samplePdf));

  // 4. Generate & persist brief
  const briefRes = await postBriefRoute(
    jsonReq(`http://localhost/api/papers/${paperId}/brief`, {
      force: true,
      useLlm: false,
    }),
    ctx,
  );
  expect(briefRes.status).toBe(200);
  const briefData = await briefRes.json();
  expect(briefData.briefMd).toContain("## 一句话结论");
  expect(briefData.transferMd).toContain("## 迁移锚点");

  const cachedBriefRes = await getBriefRoute(
    new Request(`http://localhost/api/papers/${paperId}/brief`),
    ctx,
  );
  expect((await cachedBriefRes.json()).briefMd).toBe(briefData.briefMd);

  // 5. Q&A with citations
  const qaRes = await postQaRoute(
    jsonReq(`http://localhost/api/papers/${paperId}/qa`, {
      question: "What do cross-domain evaluation experiments show?",
      useLlm: false,
    }),
    ctx,
  );
  expect(qaRes.status).toBe(200);
  const qaData = await qaRes.json();
  expect(qaData.citations[0].page).toBe(2);

  // 6. Highlights CRUD
  const hlCreateRes = await postHighlightRoute(
    jsonReq(`http://localhost/api/papers/${paperId}/highlights`, {
      attachment: replacementToken(uploaded.paper),
      page: 1,
      rects: [{ x: 10, y: 20, width: 45, height: 4 }],
      text: "Index Construction under AI Interventions",
      color: "#facc15",
      annotation: "直接关联主线一",
    }),
    ctx,
  );
  expect(hlCreateRes.status).toBe(201);
  const createdHl = await hlCreateRes.json();

  const hlListRes = await getHighlightsRoute(
    new Request(`http://localhost/api/papers/${paperId}/highlights`),
    ctx,
  );
  expect(await hlListRes.json()).toHaveLength(1);

  const hlCtx = {
    params: Promise.resolve({ id: paperId, highlightId: createdHl.id }),
  };
  const hlPatchRes = await patchHighlightRoute(
    jsonReq(
      `http://localhost/api/papers/${paperId}/highlights/${createdHl.id}`,
      { annotation: "补充：需做跨域测试对照" },
      "PATCH",
    ),
    hlCtx,
  );
  expect((await hlPatchRes.json()).annotation).toBe("补充：需做跨域测试对照");

  // 7. Notes PUT & GET
  const noteRead = await getNotesRoute(new Request("http://localhost"), ctx);
  const notePutRes = await putNotesRoute(
    jsonReq(
      `http://localhost/api/papers/${paperId}/notes`,
      {
        libraryScope: noteRead.headers.get("X-Note-Library"),
        expectedRevision: 0,
        markdown: "# 精读总结\n\n- 关键发现：质量评估需要延迟测试。",
      },
      "PUT",
    ),
    ctx,
  );
  expect(notePutRes.status).toBe(200);
  const noteGetRes = await getNotesRoute(
    new Request(`http://localhost/api/papers/${paperId}/notes`),
    ctx,
  );
  expect((await noteGetRes.json()).note.markdown).toContain("质量评估需要延迟测试");

  // A highlight belongs to these page coordinates. Even a fresh, explicit
  // replacement cannot move it, or invalidate related notes and citations.
  const blocked = new FormData();
  blocked.set("file", new File([new Uint8Array(buildFixturePdf(["Changed pages"]))], "different.pdf"));
  blocked.set("replacePdf", replacementToken(uploaded.paper)!);
  const rejected = await downloadPdfRoute(
    new Request("http://localhost/download", { method: "POST", body: blocked }), ctx,
  );
  expect(rejected.status).toBe(409);
  expect(readParsedDocument(repository().getPaper(paperId)!)?.sha256).toBe(sha256Hex(samplePdf));
  expect(await (await getHighlightsRoute(new Request("http://localhost"), ctx)).json())
    .toMatchObject([{ id: createdHl.id, annotation: "补充：需做跨域测试对照" }]);
  expect((await (await getNotesRoute(new Request("http://localhost"), ctx)).json()).note.markdown)
    .toContain("质量评估需要延迟测试");
  expect(qaData.source.pdfSha256).toBe(sha256Hex(samplePdf));

  // 8. Export Markdown & BibTeX
  const mdRes = await exportPaperRoute(
    new Request(`http://localhost/api/papers/${paperId}/export?format=md`),
    ctx,
  );
  expect(mdRes.status).toBe(200);
  expect(mdRes.headers.get("content-type")).toContain("text/markdown");
  const mdBody = await mdRes.text();
  expect(mdBody).toContain("Process Reward Models for Operator Feedback");
  expect(mdBody).toContain("补充：需做跨域测试对照");
  expect(mdBody).toContain("质量评估需要延迟测试");

  const bibRes = await exportPaperRoute(
    new Request(`http://localhost/api/papers/${paperId}/export?format=bib`),
    ctx,
  );
  expect(bibRes.status).toBe(200);
  expect(bibRes.headers.get("content-type")).toContain("application/x-bibtex");
  const bibBody = await bibRes.text();
  expect(bibBody).toContain("eprint = {2602.12345}");

  // 9. Delete highlight & cleanup imported paper
  const hlDelRes = await deleteHighlightRoute(
    new Request(
      `http://localhost/api/papers/${paperId}/highlights/${createdHl.id}`,
      { method: "DELETE" },
    ),
    hlCtx,
  );
  expect(hlDelRes.status).toBe(200);

  const cleanupRes = await deleteImport(
    new Request(`http://localhost/api/papers/import?id=${paperId}`, {
      method: "DELETE",
    }),
  );
  expect(cleanupRes.status).toBe(200);
});

it("disables all live LLM calls when FOLIO_DISABLE_LLM=1 even if API keys are set", async () => {
  const repo = repository();
  const storedPaper = repo.addPaper(
    paperInput.parse({
      uniqueKey: "doi:10.1000/disable-llm-check",
      title: "Testing Offline Determinism with FOLIO_DISABLE_LLM",
      authors: ["Sample Author One"],
      abstract: "Delayed transfer reveals independent capability.",
      externalUrl: "https://example.org/disable-llm",
    }),
  );

  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubEnv("AI_API_KEY", "test-test");
  vi.stubEnv("DEEPSEEK_API_KEY", "test-deepseek-test");
  vi.stubEnv("CI", "");
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("FOLIO_DB_PATH", join(tempDataDir, "disabled.sqlite"));

  expect(getAiConfig().apiKey).toBeUndefined();
  expect(configuredStewardModel()).toBeNull();

  const mockFetch = vi.fn();
  vi.stubGlobal("fetch", mockFetch);

  const brief = await generatePaperBrief({
    paper: storedPaper,
    parsed: null,
    useLlm: true,
  });
  expect(brief.mode).toBe("offline");

  const qa = await answerPaperQuestion({
    paper: storedPaper,
    parsed: null,
    question: "What does delayed transfer reveal?",
    useLlm: true,
  });
  expect(qa.mode).toBe("offline");
  expect(mockFetch).not.toHaveBeenCalled();
});

it("deduplicates redirects, verifies each OA fallback and does not replace saved bytes", async () => {
  const repo = repository();
  const title = "A linked copy with matching source metadata";
  const doi = "10.5555/candidate-locations";
  const first = "https://publisher.example.org/file.pdf";
  const mirror = "https://repository.example.org/accepted.pdf";
  const last = "https://arxiv.org/pdf/2403.19040";
  const { id } = repo.addPaper(paperInput.parse({
    title, doi, authors: [], uniqueKey: "doi:" + doi, externalUrl: "https://doi.org/" + doi,
    oaPdfUrl: first, metadata: {
      source: "paper_search",
      openAccessPdfAlternatives: [
        { doi: "10.5555/wrong", url: "https://wrong.example.org/other.pdf" },
        { doi, url: first + "#page=1" },
        { doi, url: mirror }, { doi, url: last },
        { doi, url: "https://untried.example.org/other.pdf" },
      ],
    },
  }));
  const seen: string[] = [];
  const bytes = buildFixturePdf([title, "Evidence"], doi);
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    seen.push(url);
    expect(new Headers(init?.headers).has("cookie")).toBe(false);
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    if (url === first) return new Response(null, { status: 403 });
    if (url === mirror) return new Response(new Uint8Array(buildFixturePdf([title], "10.5555/wrong")));
    return new Response(new Uint8Array(bytes));
  };
  const { paper } = await downloadAndParsePaperPdf(repo, id, { fetchImpl });
  expect(seen).toEqual([first, mirror, last]);
  expect(paper.metadata.pdfSha256).toBe(sha256Hex(bytes));
  expect(paper.metadata.pdfMatch).toBe("doi");
  expect(readParsedDocument(paper)?.pages).toHaveLength(2);
  const other = new Uint8Array(buildFixturePdf([title, "Other version"], doi));
  seen.length = 0;
  await expect(downloadAndParsePaperPdf(repo, id, { fetchImpl: async (url) => {
    seen.push(String(url));
    if (String(url) === first) return Response.redirect(mirror);
    if (String(url) === mirror) return new Response(null, { status: 503 });
    return new Response(other);
  } })).rejects.toBeInstanceOf(PdfConflict);
  expect(seen).toEqual([first, mirror, last]);
  expect(repo.getPaper(id)).toEqual(paper);
  expect(readParsedDocument(paper)?.sha256).toBe(sha256Hex(bytes));
});

it.each([
  [403, "PDF_DENIED"], [429, "PDF_UNAVAILABLE"], [503, "PDF_UNAVAILABLE"],
  [200, "PDF_NOT_PDF"], [206, "PDF_NOT_PDF"],
] as const)("distinguishes an OA response with HTTP %s in the route and on reload", async (status, reason) => {
  const repo = repository();
  const { id } = repo.addPaper(paperInput.parse({
    uniqueKey: "title:remote-" + status, title: "Remote failure " + status, authors: [],
    externalUrl: "https://example.org/article", oaPdfUrl: "https://example.org/article.pdf",
    metadata: { source: "paper_search" },
  }));
  const send = vi.fn(async () => status === 206
    ? new Response(new Uint8Array(samplePdf), { status })
    : new Response("<html>Access</html>", { status, headers: { "Content-Type": "text/html" } }));
  vi.stubGlobal("fetch", send);
  const response = await downloadPdfRoute(jsonReq("http://localhost/download", {}), {
    params: Promise.resolve({ id }),
  });
  expect(response.headers.get("X-OpenFOLIO-Reason")).toBe(reason);
  expect(send).toHaveBeenCalledTimes(1);
  expect(repo.getPaper(id)).toMatchObject({
    pdfStatus: "failed", pdfPath: null, parsedMdPath: null, metadata: { pdfFailure: reason },
  });
});

it("stops before the next OA address if staging fails locally", async () => {
  const repo = repository();
  const doi = "10.5555/fixture-local";
  const { id } = repo.addPaper(paperInput.parse({
    uniqueKey: "doi:" + doi, title: "Disk error", doi, authors: [],
    externalUrl: "https://example.org/article", oaPdfUrl: "https://example.org/article.pdf",
    metadata: { source: "paper_search", openAccessPdfAlternatives: [{ doi, url: "https://example.org/b.pdf" }] },
  }));
  const folder = join(tempDataDir, "not-a-folder");
  writeFileSync(folder, "occupied");
  vi.stubEnv("FOLIO_DATA_DIR", folder);
  const send = vi.fn(async () => new Response(new Uint8Array(samplePdf)));
  await expect(downloadAndParsePaperPdf(repo, id, { fetchImpl: send })).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  expect(repo.getPaper(id)?.metadata.pdfFailure).toBe("PDF_LOCAL");
});

it("allows a canonical arXiv redirect and a stamped heading after a timed out stream", async () => {
  const repo = repository();
  const doi = "10.5555/archive-stamp";
  const title = "Archives and tables";
  const url = "https://arxiv.org/pdf/2310.11506";
  const first = "https://example.org/slow.pdf";
  const { id } = repo.addPaper(paperInput.parse({
    title, doi, authors: [], uniqueKey: "doi:" + doi, externalUrl: "https://doi.org/" + doi,
    oaPdfUrl: first, metadata: {
      source: "paper_search", openAccessPdfAlternatives: [{ doi, url: url + ".pdf" }],
    },
  }));
  const seen: string[] = [];
  const result = await downloadAndParsePaperPdf(repo, id, { fetchImpl: async (input) => {
    seen.push(String(input));
    if (String(input) === first) return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(samplePdf));
        controller.error(new DOMException("Timeout", "TimeoutError"));
      },
    }));
    if (String(input).endsWith(".pdf")) return Response.redirect(url);
    return new Response(new Uint8Array(buildFixturePdf(["arXiv:2310.11506v1 [cs.LO] 17 Oct 2023 " + title])));
  } });
  expect(seen).toEqual([first, url + ".pdf", url]);
  expect(result.paper.metadata.pdfMatch).toBe("title");
  expect(result.paper.metadata.pdfCopy).toEqual({ host: "arxiv.org", stage: "preprint", arxiv: "2310.11506v1" });
  expect(readdirSync(pdfPipeline.getPdfsDir()).some((name) => name.endsWith(".part"))).toBe(false);
});

it("requires both a matching repository cover DOI and the actual second-page heading", async () => {
  const repo = repository();
  const doi = "10.5555/archive-cover";
  const title = "Archives and tables";
  const { id } = repo.addPaper(paperInput.parse({
    title, doi, authors: [], uniqueKey: "doi:" + doi, externalUrl: "https://doi.org/" + doi,
    oaPdfUrl: "https://example.org/archive.pdf", metadata: { source: "paper_search" },
  }));
  const download = (coverDoi: string, heading: string) =>
    downloadAndParsePaperPdf(repo, id, { fetchImpl: async () => new Response(new Uint8Array(buildFixturePdf([
      "Smith (2025) " + title + ". Systems. https://doi.org/" + coverDoi + " Version: Accepted Version", heading,
    ]))) });
  await expect(download("10.5555/wrong", title)).rejects.toThrow();
  await expect(download(doi, "A different article")).rejects.toThrow();
  const verified = await download(doi, title);
  expect(verified.paper.metadata.pdfMatch).toBe("doi");
  expect(verified.paper.metadata.pdfCopy).toEqual({ host: "example.org", stage: "accepted" });
});

const study = "Language Transfer and Neural Retrieval";
it.each([
  ["toc", ["Conference Proceedings and Index", "Table of Contents", study, "A Author ........ 109"]],
  ["printed", [study, "A Author", "https://doi.org/10.5555/other-work", "Abstract"]],
  ["affiliation", [study, "A Author", "Department of Economics, Example University",
    "https://doi.org/10.5555/other-work", "Abstract"]],
  ["affiliation-initial", [study, "B Author", "Affiliation: Example University", "Abstract"]],
  ["masthead", ["Journal of Retrieval 12 (2025) 10-15 | DOI: 10.5555/other", study, "A Author", "Abstract"]],
  ["wrapped", [study, "A Author", "School of Technology", "Department of Science",
    "Correspondence: A Author, author@example.org", "https://doi.org/10.5555/", "other-work", "Abstract"]],
  ["numbered-address", [study, "A Author", "[1] Department of Computer Science",
    "Corresponding author: A Author", "DOI: 10.5555/another", "Abstract"]],
  ["center", [study, "A Author", "Center for the study of Language",
    "DOI: 10.5555/another", "Abstract"]],
  ["no-heading", [study, "A Author", "Example University", "Article DOI: 10.5555/other-work",
    "We examine document retrieval."]],
  ["prose-author", [study, "B Researcher", "This work builds on A Author's earlier paper."]],
  ["contact-only", [study, "B Researcher", "Correspondence: a.author@example.org", "Abstract"]],
  ["doi-only-a-author", [study, "https://doi.org/10.5555/identity-doi-only-a-author", "Abstract"]],
  ["authors", [study, "B Researcher", "Abstract"]],
  ["initial", [study, "B Author", "Abstract"]],
  ["stamp", [study, "A Author", "arXiv:1810.04805v2 [cs.CL] 24 May 2019", "Abstract"]],
  ["short-stamp", [study, "A Author", "arXiv:1810.04805v2", "Abstract"]],
  ["methods", [study, "B Researcher", "Methods", "The reference model is given in", "https://doi.org/10.5555/identity-methods"]],
  ["footnote", [study, "B Researcher", "For related data see", "https://doi.org/10.5555/identity-footnote"]],
  ["reference", ["A completely different study", "References", study, "A Author"]],
  ["no-doi", ["Unrelated file", "B Author", "Abstract"]],
  ["no-doi-conflict", ["DOI: 10.5555/one", study, "A Author", "DOI: 10.5555/two", "Abstract"]],
  ["unconfirmed", [study]],
])("does not publish an unverified remote copy (%s)", async (tag, lines) => {
  const repo = repository();
  const doi = tag.startsWith("no-doi") ? undefined : "10.5555/identity-" + tag;
  const { id } = repo.addPaper(paperInput.parse({
    title: study, authors: ["A Author"], doi, uniqueKey: "title:check-" + tag,
    externalUrl: "https://example.org/article", oaPdfUrl: "https://arxiv.org/pdf/1706.03762",
    metadata: { source: tag === "authors" ? "manual_import" : "paper_search" },
  }));
  const bytes = buildFixturePdf([lines.join("\n")]);
  await expect(downloadAndParsePaperPdf(repo, id, { fetchImpl: async () =>
    new Response(new Uint8Array(bytes)) })).rejects.toThrow();
  expect(repo.getPaper(id)).toMatchObject({ pdfStatus: "failed", pdfPath: null, parsedMdPath: null });
});

it.each([
  ["prose", "We compare our results with the data available at"],
  ["footnote", "For related data see"],
  ["related", "Related work: Smith et al. (2021)"],
  ["source", "Source: https://doi.org/10.5555/a-cited-work"],
  ["citation", "[1] B Researcher, Comparison of methods (2022)."],
  ["numeric-reference", "[1] B. Researcher. Transfer methods. 2022;4:1-8."],
  ["numeric-prose", "[1] shows that transfer works across languages."],
  ["reused", "[1] Northbridge, Boston, USA\n[1] Smith et al. (2024)."],
  ["numbered-bibliography", "[1] Waveline, USA\nReferences\n[1] DOI: 10.5555/other"],
  ["inline", "Abstract: Based on the analysis reported in"],
  ["section", "1. Introduction"],
  ["reference", "References"],
  ["related-work", "Prior work (see DOI: 10.5555/previous)"],
  ["numbered", "2. References"],
])("ignores another article DOI after the byline (%s)", async (tag, boundary) => {
  const repo = repository();
  const doi = "10.5555/boundary-" + tag;
  const { id } = repo.addPaper(paperInput.parse({
    title: study, authors: ["A Author"], doi, uniqueKey: "doi:" + doi,
    externalUrl: "https://doi.org/" + doi, oaPdfUrl: "https://example.org/paper.pdf",
  }));
  const name = tag === "reused" || tag === "numbered-bibliography" ? "A Author [1]" : "A Author";
  const bytes = buildFixturePdf([[study, name, boundary, "https://doi.org/10.5555/elsewhere"].join("\n")]);
  const { paper } = await downloadAndParsePaperPdf(repo, id, { fetchImpl: async () =>
    new Response(new Uint8Array(bytes)) });
  expect(paper.metadata.pdfSha256).toBe(sha256Hex(bytes));
});

it.each([
  ["initial", "A. Chen", true],
  ["initial-record", "Alice Chen", true],
  ["inverted", "Chen, Alice", true],
  ["inverted-initial", "Chen A.", true],
  ["several", "Bo Wu, Alice Chen and Clara Field", true],
  ["inverted-list", "Wu, Bo; Chen, A. and Field, Clara", true],
  ["middle", "Alice M. Chen", true],
  ["inverted-label", "Chen [1, 2], A.\n[1] Northbridge\n[2] Waveline", true],
  ["numbered-list", "Wu, Bo [1]; Chen, A. [1,2]\n[1] Northbridge\nBoston, USA\n[2] Waveline", true],
  ["affiliation", "Bob Chen\nApplied Informatics Group", false],
  ["different", "Angela Chen", false],
  ["different-inverted", "Chen, Angela", false],
  ["other-person", "Alice Li, Bob Chen", false],
  ["conjunction", "Bob Chen and Alice Li", false],
  ["other-initial", "A. Li & B. Chen", false],
  ["other-inverted", "Chen, Bob; Li, Alice", false],
  ["same-name-in-affiliation", "Bob Chen\nAlice Chen Research Center", false],
] as const)("verifies the given name and surname within one author unit (%s)", async (tag, names, matches) => {
  const repo = repository();
  const doi = "10.5555/byline-" + tag;
  const { id } = repo.addPaper(paperInput.parse({
    title: study, authors: [tag === "initial-record" ? "A. Chen" : "Alice Chen"], doi, uniqueKey: "doi:" + doi,
    externalUrl: "https://doi.org/" + doi, oaPdfUrl: "https://example.org/paper.pdf",
  }));
  const bytes = buildFixturePdf([[study, names, "Abstract", "Alice Chen reports other findings."].join("\n")]);
  const result = downloadAndParsePaperPdf(repo, id, { fetchImpl: async () => new Response(new Uint8Array(bytes)) });
  if (matches) {
    expect((await result).paper.metadata.pdfSha256).toBe(sha256Hex(bytes));
  } else {
    await expect(result).rejects.toMatchObject({ reason: "PDF_UNVERIFIED" });
    expect(repo.getPaper(id)).toMatchObject({ pdfStatus: "failed", pdfPath: null, parsedMdPath: null });
  }
});

it.each([
  ["noauthors", study, [], false],
  ["authorless-printed", study, [], true],
  ["short-title", "Methods", ["Alice Chen"], true],
] as const)("keeps %s unverified without a corroborating identifier", async (tag, title, authors, printed) => {
  const repo = repository();
  const doi = "10.5555/no-evidence-" + tag;
  const { id } = repo.addPaper(paperInput.parse({
    title, authors, doi, uniqueKey: "doi:" + doi,
    externalUrl: "https://doi.org/" + doi, oaPdfUrl: "https://example.org/paper.pdf",
  }));
  const bytes = buildFixturePdf([[title, "Alice Chen", printed ? "DOI: " + doi : "", "Abstract"].join("\n")]);
  await expect(downloadAndParsePaperPdf(repo, id, { fetchImpl: async () =>
    new Response(new Uint8Array(bytes)) })).rejects.toMatchObject({ reason: "PDF_UNVERIFIED" });
  expect(repo.getPaper(id)).toMatchObject({ pdfStatus: "failed", pdfPath: null, parsedMdPath: null });
});

it.each([
  ["other-doi", "Alice Chen\nAffiliation: Example University\nhttps://doi.org/10.5555/other-work"],
  ["numbered", "Alice Chen [1]\n[1] Northbridge Research, Boston, USA\nArticle DOI: 10.5555/other-work"],
  ["history", "Alice Chen [1]\n[1] Northbridge University, Boston, USA\nThis article was accepted on May 12, 2025.\nDOI: 10.5555/other-work"],
  ["cite-this", "Alice Chen [1]\n[1] Northbridge University, Boston, USA\nCite this article: https://doi.org/10.5555/other-work"],
  ["other-name", "Angela Chen"],
])("checks the article header before committing the last trusted preprint (%s)", async (tag, header) => {
  const repo = repository();
  const doi = "10.5555/evidence-" + tag;
  const urls = [0, 1, 2].map(n => "https://arxiv.org/pdf/2401.3200" + n + ".pdf");
  const { id } = repo.addPaper(paperInput.parse({
    title: study, authors: ["Alice Chen"], doi, uniqueKey: "doi:" + doi,
    externalUrl: "https://doi.org/" + doi, oaPdfUrl: urls[0],
    metadata: { source: "paper_search", openAccessPdfAlternatives: urls.slice(1).map(url => ({ doi, url })) },
  }));
  const wrong = buildFixturePdf([[study, header, "Abstract"].join("\n")]);
  const right = buildFixturePdf([["arXiv:2401.32002v2 [cs.CL] 24 May 2024",
    "Language Transfer and", "Neural Retrieval", "A. Chen", "Example University",
    "Correspondence: author@example.org", "DOI: 10.5555/evidence-", tag, "Abstract", "Related work: doi:10.5555/other."].join("\n")]);
  const seen: string[] = [];
  const { paper } = await downloadAndParsePaperPdf(repo, id, { fetchImpl: async u => {
    seen.push(String(u));
    if (String(u) === urls[0]) return new Response(null, { status: 503 });
    return new Response(new Uint8Array(String(u) === urls[1] ? wrong : right));
  } });
  expect(seen).toEqual(urls);
  expect(paper.metadata.pdfCopy).toEqual({ host: "arxiv.org", stage: "preprint", arxiv: "2401.32002v2" });
  expect(paper.metadata.pdfSha256).toBe(sha256Hex(right));
  expect(readParsedDocument(paper)?.sha256).toBe(sha256Hex(right));
  const downloads = repo.db.select().from(jobs).all().filter(job => job.payload.paperId === id);
  expect(downloads).toMatchObject([{ status: "succeeded", payload: { url: urls[2], sha256: sha256Hex(right) } }]);
});

it("skips damaged and misidentified copies but ignores DOIs in prose and references", async () => {
  const repo = repository();
  const doi = "10.5555/retry-content";
  const urls = [0, 1, 2].map(n => "https://arxiv.org/pdf/2401.3200" + n + ".pdf");
  const { id } = repo.addPaper(paperInput.parse({
    title: study, authors: ["A Author"], doi, uniqueKey: "doi:" + doi,
    externalUrl: "https://doi.org/" + doi, oaPdfUrl: urls[0],
    metadata: { source: "paper_search", openAccessPdfAlternatives: urls.slice(1).map(url => ({ doi, url })) },
  }));
  const right = buildFixturePdf([[study, "A Author", "Abstract", "Based on doi:10.5555/other.",
    "References", "https://doi.org/10.5555/another"].join("\n")]);
  const seen: string[] = [];
  const { paper } = await downloadAndParsePaperPdf(repo, id, { fetchImpl: async u => {
    seen.push(String(u));
    return new Response(new Uint8Array(seen.length === 1 ? Buffer.from("%PDF-1.7\nx\n%%EOF") :
      seen.length === 2 ? buildFixturePdf(["Table of Contents\n" + study + "\nA Author"]) : right));
  } });
  expect(seen).toEqual(urls);
  expect(paper.metadata.pdfSha256).toBe(sha256Hex(right));
  expect(paper.metadata.pdfCopy).toEqual({ host: "arxiv.org", stage: "preprint" });
  const replaced = await storeAndParsePaperPdf(repo, id, samplePdf, { replacePdf: replacementToken(paper) });
  expect(replaced.paper.metadata.pdfCopy).toBeNull();
});

it("does not inherit the primary edition when a merged source has no version", async () => {
  const repo = repository();
  const doi = "10.5555/unknown-edition";
  const url = "https://repository.example.org/ms.pdf";
  const { id } = repo.addPaper(paperInput.parse({
    title: study, doi, authors: [], uniqueKey: "doi:" + doi, externalUrl: "https://doi.org/" + doi,
    oaPdfUrl: "https://example.org/published.pdf", metadata: {
      source: "paper_search", openAccessPdfVersion: "publishedVersion", openAccessPdfAlternatives: [{ doi, url }],
    },
  }));
  const { paper } = await downloadAndParsePaperPdf(repo, id, { fetchImpl: async u =>
    String(u) === url ? new Response(new Uint8Array(buildFixturePdf([study], doi))) : new Response(null, { status: 503 }),
  });
  expect(paper.metadata.pdfCopy).toEqual({ host: "repository.example.org", stage: "unknown" });
});
