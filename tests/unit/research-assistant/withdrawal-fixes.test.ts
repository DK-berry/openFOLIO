import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import * as db from "@/server/db";
import { highlights, notes, paperMatrixRows, papers } from "@/server/db/schema";
import { mainNote, writePaperNote } from "@/server/db/note-write";
import { librarySession } from "@/server/library-session";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { drainWork } from "@/server/research/work/runner";
import * as provider from "@/server/ai/provider";
import * as quick from "@/server/reader-companion/fast";
import { POST as createWork } from "@/app/api/work-items/route";
import { GET as getWork } from "@/app/api/work-items/[id]/route";
import { GET as getArtifact } from "@/app/api/steward/artifacts/[id]/route";
import { POST as saveNote } from "@/app/api/steward/artifacts/[id]/save-note/route";
import { POST as extractMatrix } from "@/app/api/matrix/extract/route";
import { GET as listMatrix } from "@/app/api/matrix/route";
import { POST as compareBrief } from "@/app/api/reader/compare-brief/route";
import { GET as readerEcho } from "@/app/api/reader/echo/route";
import { POST as synthesizeRoute } from "@/app/api/synthesis/route";
import {
  ARTIFACT_SOURCE_EVENT,
  copyCurrentArtifact,
  notifyArtifactSourceChanged,
  subscribeArtifactInvalidation,
} from "@/components/steward/artifact-copy";
import { createStewardClient } from "@/components/steward/session";
import type { ReaderEchoItemV1 } from "@/shared/reader-companion-v1";
import { buildFixturePdf } from "../../fixtures/reader-pdf";
import { observedOptions } from "../../fixtures/observed-pdf";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });
afterAll(() => vi.resetConfig());

let repo: db.Repository;
let root: string;

const title = "Evidence from replicated valve tests";
const marker = "ZIRCON41";
const sentence = "The material ZIRCON41 keeps stable pressure.";
const replacementSentence = "The material RUBY82 produces a different response.";
const cfg = {
  provider: "openai" as const,
  model: "fixture",
  modelLabel: "offline",
  providerLabel: "offline",
  apiKey: "mock-only",
  baseUrl: "https://offline.invalid/v1",
};

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (path = "", body?: object, headers: Record<string, string> = {}) =>
  new Request("http://127.0.0.1/api/test" + path, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Library-Session": librarySession,
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

function open() {
  repo = db.openRepository(join(root, "app.db"), { bare: true });
  vi.spyOn(db, "repository").mockReturnValue(repo);
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "of16-fixes-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  open();
  repo.db
    .insert(papers)
    .values({
      id: "doc",
      uniqueKey: "title:doc",
      externalUrl: "https://example.invalid/doc",
      title,
      authors: ["Lin Chen"],
      publishedAt: "2024-05-01",
    })
    .run();
  await storeAndParsePaperPdf(
    repo,
    "doc",
    buildFixturePdf([title, sentence]),
    observedOptions(repo.getPaper("doc")!),
  );
});

afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function seedSavedEvidenceArtifact() {
  const created = await createWork(
    req("", {
      requestId: "job-valve",
      template: "evidence_table",
      title: "Valve Evidence",
      intent: "material " + marker,
      paperIds: ["doc"],
      doneCriteria: { requirePdfQuotePerPaper: true },
    }),
  );
  expect(created.status).toBe(201);
  const workId = (await created.json()).item.id as string;
  await drainWork(repo);
  const view = await (await getWork(req(), ctx(workId))).json();
  expect(view.item.state).toBe("delivered");
  expect(view.artifact.sources[0]).toMatchObject({ page: 2, status: "verified", quote: sentence });
  const artifactId = view.artifact.artifactId as string;
  expect((await saveNote(req("", { paperId: "doc" }), ctx(artifactId))).status).toBe(200);
  return artifactId;
}

function bumpVersion(paperId = "doc") {
  const m = repo.getPaper(paperId)!.metadata;
  repo.db
    .update(papers)
    .set({ metadata: { ...m, pdfVersion: Number(m.pdfVersion ?? 1) + 1 } })
    .where(eq(papers.id, paperId))
    .run();
}

async function replaceFormalPdf(paperId = "doc") {
  await storeAndParsePaperPdf(
    repo,
    paperId,
    buildFixturePdf([title, replacementSentence]),
    observedOptions(repo.getPaper(paperId)!),
  );
}

function overwriteSamePathPdf(paperId = "doc") {
  const path = realpathSync(repo.getPaper(paperId)!.pdfPath!);
  expect(path.startsWith(root + "/")).toBe(true);
  writeFileSync(path, buildFixturePdf([title, replacementSentence]));
}

async function queryEcho(paperId: string, query: string): Promise<ReaderEchoItemV1[]> {
  return vi.waitUntil(
    async () => {
      const res = await readerEcho(
        req(`?paperId=${encodeURIComponent(paperId)}&page=1&query=${encodeURIComponent(query)}`),
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      return json.warming ? false : (json.items as ReaderEchoItemV1[]);
    },
    { timeout: 10_000 },
  );
}

function mockModels(impl: (opts: { role?: string }, prompt: Record<string, unknown>) => unknown) {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.spyOn(provider, "getAiConfig").mockReturnValue({
    apiKey: cfg.apiKey,
    baseUrl: cfg.baseUrl,
    fastModel: cfg.model,
    strongModel: cfg.model,
  });
  vi.spyOn(provider, "resolveAiConfig").mockReturnValue(cfg);
  vi.spyOn(provider, "chatJson").mockImplementation((async (opts: {
    role?: string;
    prompt: string;
  }) => ({
    data: impl(opts, JSON.parse(opts.prompt)),
    tokens: 1,
  })) as typeof provider.chatJson);
}

it("filters withdrawn matrix rows in compare-brief across cache, restart, and fastModel LLM input without deleting DB rows", async () => {
  await seedSavedEvidenceArtifact();
  repo.db
    .insert(papers)
    .values({
      id: "peer",
      uniqueKey: "title:peer",
      externalUrl: "https://example.invalid/peer",
      title: "Independent peer study",
      abstract: "A separate control group measured steady flow.",
    })
    .run();

  const llmInputs: Array<{ role?: string; left?: Record<string, unknown> }> = [];
  mockModels((opts, prompt) => {
    if (opts.role === "matrix") {
      return { rows: [{ paperId: "doc", problemZh: sentence, methodZh: sentence }] };
    }
    llmInputs.push({ role: opts.role, left: prompt.left as Record<string, unknown> | undefined });
    return {
      rows: [
        { dimension: "problem", leftSummary: "Clean left problem.", rightSummary: "Peer.", keyDelta: "Diff." },
        { dimension: "method", leftSummary: "Clean left method.", rightSummary: "Peer.", keyDelta: "Diff." },
        { dimension: "findings", leftSummary: "Clean left findings.", rightSummary: "Peer.", keyDelta: "Diff." },
      ],
    };
  });

  const extracted = await extractMatrix(req("", { paperIds: ["doc"], force: true }));
  expect(extracted.status).toBe(200);
  expect(JSON.stringify(await extracted.json())).toContain(marker);

  // Offline comparison before withdrawal uses the verified matrix row and caches it.
  const fastSpy = vi.spyOn(quick, "fastModel").mockReturnValue(undefined);
  const before = await (await compareBrief(req("", { leftPaperId: "doc", rightPaperId: "peer" }))).json();
  expect(JSON.stringify(before)).toContain(marker);
  expect(before.cached).toBe(false);
  const beforeCached = await (await compareBrief(req("", { leftPaperId: "doc", rightPaperId: "peer" }))).json();
  expect(beforeCached.cached).toBe(true);

  // Withdraw attachment -> same-process cache MUST invalidate and hide old sentence.
  bumpVersion();
  const matrixListed = await (await listMatrix(req())).json();
  expect(JSON.stringify(matrixListed)).not.toContain(marker);

  const afterSameProcess = await (
    await compareBrief(req("", { leftPaperId: "doc", rightPaperId: "peer" }))
  ).json();
  expect(afterSameProcess.cached).toBe(false);
  expect(JSON.stringify(afterSameProcess)).not.toContain(marker);

  // Restart process -> fresh read offline MUST NOT leak old sentence.
  repo.close();
  open();
  const afterRestartOffline = await (
    await compareBrief(req("", { leftPaperId: "doc", rightPaperId: "peer" }))
  ).json();
  expect(afterRestartOffline.cached).toBe(false);
  expect(JSON.stringify(afterRestartOffline)).not.toContain(marker);

  // Restart process with fastModel enabled -> MUST NOT send withdrawn matrix text to chatJson.
  repo.close();
  open();
  fastSpy.mockReturnValue(cfg);
  const afterRestartLlm = await (
    await compareBrief(req("", { leftPaperId: "doc", rightPaperId: "peer" }))
  ).json();
  expect(afterRestartLlm.cached).toBe(false);
  expect(JSON.stringify(afterRestartLlm)).not.toContain(marker);
  for (const packet of llmInputs) {
    expect(JSON.stringify(packet)).not.toContain(marker);
  }

  // Raw DB matrix row is preserved (read-time projection only, no silent deletion).
  const rawRow = repo.db.select().from(paperMatrixRows).where(eq(paperMatrixRows.paperId, "doc")).get();
  expect(rawRow?.problemZh).toContain(marker);
});

it("rejects compare-brief with 409 when a source is revoked while fastModel is in flight", async () => {
  repo.db
    .insert(papers)
    .values({
      id: "peer",
      uniqueKey: "title:peer-race",
      externalUrl: "https://example.invalid/peer-race",
      title: "Peer",
      abstract: "A control group.",
    })
    .run();
  repo.db
    .update(papers)
    .set({ abstract: "Valve pressure study." })
    .where(eq(papers.id, "doc"))
    .run();
  vi.spyOn(quick, "fastModel").mockReturnValue(cfg);
  mockModels(() => {
    bumpVersion();
    return {
      rows: [
        { dimension: "problem", leftSummary: "Stale.", rightSummary: "Peer.", keyDelta: "Diff." },
        { dimension: "method", leftSummary: "Stale.", rightSummary: "Peer.", keyDelta: "Diff." },
        { dimension: "findings", leftSummary: "Stale.", rightSummary: "Peer.", keyDelta: "Diff." },
      ],
    };
  });
  const res = await compareBrief(req("", { leftPaperId: "doc", rightPaperId: "peer" }));
  expect(res.status).toBe(409);
});

it("projects echo notes and highlights through sourceView while preserving independent personal notes and manual text", async () => {
  await seedSavedEvidenceArtifact();
  const saved = mainNote(repo.db, "doc")!;
  expect(
    writePaperNote(
      repo,
      "doc",
      {
        markdown: "ManualPrefixNote kept\n\n" + saved.markdown + "\n\nManualSuffixNote kept",
        expectedRevision: saved.revision,
      },
      "main",
    ).kind,
  ).toBe("written");
  repo.db
    .insert(highlights)
    .values({
      id: "hl-doc",
      paperId: "doc",
      page: 2,
      rects: [],
      text: sentence,
      color: "gold",
    })
    .run();

  // Control C: independent user note on another paper containing the same marker.
  repo.db
    .insert(papers)
    .values([
      {
        id: "control",
        uniqueKey: "title:control",
        externalUrl: "https://example.invalid/control",
        title: "Personal Control Study",
      },
      {
        id: "peer",
        uniqueKey: "title:peer-echo",
        externalUrl: "https://example.invalid/peer-echo",
        title: "Reader Peer Paper",
      },
    ])
    .run();
  repo.db
    .insert(notes)
    .values({
      id: "note-control",
      paperId: "control",
      title: "Personal Observation",
      markdown: "My independent manual memo mentioning " + marker + ".",
    })
    .run();
  // Unbound highlight on a paper without any local PDF must never surface.
  repo.db
    .insert(highlights)
    .values({
      id: "hl-unbound",
      paperId: "control",
      page: 4,
      rects: [],
      text: "UNBOUNDHL99 fabricated quote",
      color: "gold",
    })
    .run();

  const beforeHits = await queryEcho("peer", marker);
  expect(beforeHits.some((h) => h.paperId === "doc" && h.kind === "note")).toBe(true);
  expect(beforeHits.some((h) => h.paperId === "doc" && h.kind === "highlight")).toBe(true);
  expect(beforeHits.some((h) => h.paperId === "control" && h.kind === "note")).toBe(true);
  expect(await queryEcho("peer", "UNBOUNDHL99")).toEqual([]);

  const rawNoteBefore = mainNote(repo.db, "doc");
  const rawHighlightBefore = repo.db.select().from(highlights).where(eq(highlights.id, "hl-doc")).get();

  // Withdraw attachment via version bump: withdrawn artifact block & highlight MUST NOT echo,
  // while manual prefix/suffix and Control C MUST remain searchable.
  bumpVersion();
  const afterWithdraw = await queryEcho("peer", marker);
  expect(afterWithdraw.some((h) => h.paperId === "doc")).toBe(false);
  expect(afterWithdraw.some((h) => h.paperId === "control" && h.kind === "note")).toBe(true);

  const manualHits = await queryEcho("peer", "ManualPrefixNote");
  expect(manualHits.some((h) => h.paperId === "doc" && h.kind === "note")).toBe(true);
  expect(JSON.stringify(manualHits)).not.toContain(marker);

  // Underlying database rows are preserved untouched.
  expect(mainNote(repo.db, "doc")).toEqual(rawNoteBefore);
  expect(repo.db.select().from(highlights).where(eq(highlights.id, "hl-doc")).get()).toEqual(
    rawHighlightBefore,
  );

  // Restart process: withdrawn content stays excluded and Control C remains searchable.
  repo.close();
  open();
  const afterRestart = await queryEcho("peer", marker);
  expect(afterRestart.some((h) => h.paperId === "doc")).toBe(false);
  expect(afterRestart.some((h) => h.paperId === "control" && h.kind === "note")).toBe(true);
});

it("excludes withdrawn echo notes and highlights after formal PDF replacement while keeping Control C", async () => {
  await seedSavedEvidenceArtifact();
  repo.db
    .insert(papers)
    .values([
      {
        id: "control",
        uniqueKey: "title:control-formal",
        externalUrl: "https://example.invalid/control-formal",
        title: "Personal Control",
      },
      {
        id: "peer",
        uniqueKey: "title:peer-formal",
        externalUrl: "https://example.invalid/peer-formal",
        title: "Peer",
      },
    ])
    .run();
  repo.db
    .insert(notes)
    .values({
      id: "note-control-formal",
      paperId: "control",
      title: "Independent Note",
      markdown: "Manual observation of " + marker,
    })
    .run();
  const before = await queryEcho("peer", marker);
  expect(before.some((h) => h.paperId === "doc" && h.kind === "note")).toBe(true);

  await replaceFormalPdf();
  // Even if an old highlight remains linked to the replaced PDF, sourceView excludes it.
  repo.db
    .insert(highlights)
    .values({
      id: "hl-replaced",
      paperId: "doc",
      page: 2,
      rects: [],
      text: sentence,
      color: "gold",
    })
    .run();
  const after = await queryEcho("peer", marker);
  expect(after.some((h) => h.paperId === "doc")).toBe(false);
  expect(after.some((h) => h.paperId === "control" && h.kind === "note")).toBe(true);
});

it("blocks echo highlights and cached parsed pages after same-path byte overwrite", async () => {
  repo.db
    .insert(papers)
    .values({
      id: "peer",
      uniqueKey: "title:peer-samepath",
      externalUrl: "https://example.invalid/peer-samepath",
      title: "Peer",
    })
    .run();
  repo.db
    .insert(highlights)
    .values({
      id: "hl-sp",
      paperId: "doc",
      page: 2,
      rects: [],
      text: sentence,
      color: "gold",
    })
    .run();
  const before = await queryEcho("peer", marker);
  expect(before.some((h) => h.paperId === "doc" && h.kind === "highlight")).toBe(true);

  overwriteSamePathPdf();
  const after = await queryEcho("peer", marker);
  expect(after.some((h) => h.paperId === "doc")).toBe(false);
});

it.each(["change", "same-path", "version"] as const)(
  "rejects late in-flight artifact copy GET after %s withdrawal using fingerprint revalidation",
  async (mode) => {
    const artifactId = await seedSavedEvidenceArtifact();
    const initialRes = await getArtifact(req(), ctx(artifactId));
    expect(initialRes.status).toBe(200);
    const displayed = await initialRes.json();
    expect(displayed.markdown).toContain(marker);

    // Simulate browser environment with a delayed first GET response computed BEFORE withdrawal.
    const dataset = { librarySession };
    vi.stubGlobal("document", { documentElement: { dataset } });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    let holdFirst = true;
    const heldStarted = Promise.withResolvers<void>();
    const releaseHeld = Promise.withResolvers<void>();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const headers = new Headers(init?.headers);
        const serverRes = await getArtifact(
          new Request("http://127.0.0.1" + url, { method: init?.method ?? "GET", headers }),
          ctx(artifactId),
        );
        if (holdFirst) {
          holdFirst = false;
          const body = await serverRes.text();
          const resHeaders = new Headers(serverRes.headers);
          heldStarted.resolve();
          await releaseHeld.promise;
          return new Response(body, { status: serverRes.status, headers: resHeaders });
        }
        return serverRes;
      }),
    );

    const client = createStewardClient(librarySession, vi.fn());
    const pendingCopy = copyCurrentArtifact(client, displayed, () => true);
    await heldStarted.promise;

    if (mode === "change") await replaceFormalPdf();
    else if (mode === "same-path") overwriteSamePathPdf();
    else bumpVersion();

    releaseHeld.resolve();
    await expect(pendingCopy).rejects.toThrow();
    expect(writeText).not.toHaveBeenCalled();

    // Direct conditional GET check: server returns ETag + X-OpenFOLIO-Artifact-Fingerprint and 412 on stale If-Match.
    const oldFingerprint = initialRes.headers.get("X-OpenFOLIO-Artifact-Fingerprint");
    expect(oldFingerprint).toBeTruthy();
    expect(initialRes.headers.get("ETag")).toBe(`"${oldFingerprint}"`);
    const staleIfMatch = await getArtifact(
      req("", undefined, { "If-Match": `"${oldFingerprint}"` }),
      ctx(artifactId),
    );
    expect(staleIfMatch.status).toBe(412);
    expect(staleIfMatch.headers.get("X-OpenFOLIO-Reason")).toBe("SOURCE_CHANGED");
    const newFingerprint = staleIfMatch.headers.get("X-OpenFOLIO-Artifact-Fingerprint");
    expect(newFingerprint).toBeTruthy();
    expect(newFingerprint).not.toBe(oldFingerprint);
    const matched = await getArtifact(
      req("", undefined, { "If-Match": `"${newFingerprint}"` }),
      ctx(artifactId),
    );
    expect(matched.status).toBe(200);
  },
);

it("aborts in-flight artifact copy immediately when a source-change invalidation event arrives", async () => {
  const artifactId = await seedSavedEvidenceArtifact();
  const initialRes = await getArtifact(req(), ctx(artifactId));
  const displayed = await initialRes.json();

  const listeners = new Map<string, Set<(event: Event) => void>>();
  const fakeWindow = {
    addEventListener(type: string, fn: (event: Event) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (event: Event) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event: Event) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
      return true;
    },
  };
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("document", { documentElement: { dataset: { librarySession } } });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });

  const started = Promise.withResolvers<void>();
  let abortedSignal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((_input: unknown, init?: RequestInit) => {
      abortedSignal = init?.signal ?? undefined;
      started.resolve();
      return new Promise<Response>((_resolve, reject) => {
        abortedSignal?.addEventListener("abort", () => reject(abortedSignal?.reason ?? new Error("aborted")));
      });
    }),
  );

  const client = createStewardClient(librarySession, vi.fn());
  const controller = new AbortController();
  let invalidated = false;
  const unsub = subscribeArtifactInvalidation(librarySession, displayed, () => {
    invalidated = true;
    controller.abort(new Error("ARTIFACT_CHANGED"));
  });

  const pending = copyCurrentArtifact(client, displayed, () => !invalidated, {
    signal: controller.signal,
  });
  await started.promise;

  expect(listeners.has(ARTIFACT_SOURCE_EVENT)).toBe(true);
  notifyArtifactSourceChanged({ session: librarySession, paperId: "doc", reason: "attachment_changed" });
  await expect(pending).rejects.toThrow("ARTIFACT_CHANGED");
  expect(invalidated).toBe(true);
  expect(abortedSignal?.aborted).toBe(true);
  expect(writeText).not.toHaveBeenCalled();
  unsub();
});

it("blocks unbound Chinese and English free-text page claims while preserving verified citations and benign numbers", async () => {
  await seedSavedEvidenceArtifact();
  let reply: { answerMd: string; citations: unknown[] } = { answerMd: "", citations: [] };
  mockModels(() => ({ ...reply, reviewerCritiques: [] }));

  const ask = async () => (await synthesizeRoute(req("", { question: "What was measured?", paperIds: ["doc"] }))).json();

  // Unbound / unverified page claims MUST fall back to mode: "rules".
  const rejectedCases: Array<[string, string, unknown[]]> = [
    ["zh-parens", "稳压特性结论见（第99页）。", []],
    ["zh-spaced", "详情参见第 99 页。", []],
    ["zh-range", "实验记录见第99-101页。", []],
    ["zh-list", "结果见第99、100页。", []],
    ["zh-fullwidth", "结论详见（第９９页）。", []],
    ["zh-label", "页码：99 给出了相关数据。", []],
    ["zh-unbound-existing-page", "稳压特性见第 2 页。", []],
    ["en-see-page", "Valve behavior is summarized, see page 99.", []],
    ["en-p-dot", "Pressure stays stable (p. 99).", []],
    ["en-pp-range", "Details appear in pp. 12-15.", []],
    ["en-pages-list", "Compare pages 2 and 99.", []],
    ["en-pg", "See pg. 99 for valve curves.", []],
    ["en-unbound-existing-page", "See page 2 for valve data.", []],
  ];
  for (const [label, answerMd, citations] of rejectedCases) {
    reply = { answerMd: "PROBE_LLM " + answerMd, citations };
    const result = await ask();
    expect(result.mode, label).toBe("rules");
    expect(result.answerMd, label).not.toContain("PROBE_LLM");
  }

  // Verified page citations & benign prose (years, sample sizes, sections, p-values, page counts) MUST pass in mode: "llm".
  const allowedCases: Array<[string, string, unknown[]]> = [
    [
      "zh-verified-page",
      "稳压特性见第 2 页 [Chen, 2024, p. 2]。",
      [{ paperId: "doc", page: 2 }],
    ],
    [
      "en-verified-page",
      "Stable pressure is reported on page 2 [Chen, 2024, p. 2].",
      [{ paperId: "doc", page: 2 }],
    ],
    [
      "zh-benign-numbers",
      "2024 年第 3 节与第 2 章基于 99 个样本（共 12 页报告、第 1 组对照，p < 0.01）检验了稳压效应 [Chen, 2024]。",
      [{ paperId: "doc", page: null }],
    ],
    [
      "en-benign-numbers",
      "In 2024, Section 3 and Chapter 2 tested N = 99 samples across a 12-page study (p < 0.05, P99 latency, 15 pages total, Table 2, Fig. 3, app. 2) [Chen, 2024].",
      [{ paperId: "doc", page: null }],
    ],
  ];
  for (const [label, answerMd, citations] of allowedCases) {
    reply = { answerMd: "ALLOW_LLM " + answerMd, citations };
    const result = await ask();
    expect(result.mode, label).toBe("llm");
    expect(result.answerMd, label).toContain("ALLOW_LLM");
  }

  // Once the source attachment is revoked, even previously verified page 2 references MUST fall back.
  bumpVersion();
  for (const [label, answerMd, citations] of [
    ["zh-revoked-page2", "稳压特性见第 2 页 [Chen, 2024, p. 2]。", [{ paperId: "doc", page: 2 }]],
    ["en-revoked-page2", "See page 2 for details.", []],
  ] as Array<[string, string, unknown[]]>) {
    reply = { answerMd: "STALE_LLM " + answerMd, citations };
    const result = await ask();
    expect(result.mode, label).toBe("rules");
    expect(result.answerMd, label).not.toContain("STALE_LLM");
  }
}, 20_000);
