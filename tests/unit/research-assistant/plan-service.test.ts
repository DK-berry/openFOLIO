import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { openRepository } from "@/server/db";
import { noteScope } from "@/server/db/note-scope";
import { papers } from "@/server/db/schema";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { plans } from "@/server/research/assistant/plan-service";
import { createTask } from "@/server/research/tasks";
import type { PlanView } from "@/shared/plan-http-v2";
import { observedOptions } from "../../fixtures/observed-pdf";
import { buildFixturePdf } from "../../fixtures/reader-pdf";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });
afterAll(() => vi.resetConfig());

const start = {
  v: 2,
  requestId: "one",
  template: "reading_plan",
  spec: { limit: 30, order: "saved_desc", groupBy: "question", recommendCount: 5 },
};
it("persists an empty selection, replays only the same body, and closes without a task", async () => {
  const repo = openRepository(":memory:", { bare: true });
  try {
    const service = plans(repo, noteScope(repo), () => repo);
    const id = await service.create(start);
    expect(await service.create(start)).toBe(id);
    const result = await service.read(id);
    expect(result.snapshot).toMatchObject({ id, latestSeq: 1, openGates: [] });
    expect(result.count).toBe(0);
    const close = { v: 2, expectedSeq: 1, kind: "discard", requestId: "two" };
    await expect(service.execute(id, { ...close, requestId: "one" })).rejects.toThrow("CONFLICT");
    await service.execute(id, close);
    await service.execute(id, close);
    expect((await service.read(id)).snapshot).toMatchObject({ state: "cancelled", latestSeq: 2 });
    expect(service.byRequest("two")).toBe(id);
    expect(repo.client.prepare("SELECT count(*) FROM research_tasks").pluck().get()).toBe(0);
  } finally {
    repo.close();
  }
});

function groupsFor(view: PlanView, paperIds: string[]) {
  return paperIds.map((paperId) => ({
    relation: "independent" as const,
    question: "How can valve discharge be forecast?",
    members: [
      {
        id: view.cards.find((c) => c.paperId === paperId)!.id,
        role: "author_goal" as const,
        direction: "question" as const,
      },
    ],
  }));
}

function bindingOf(view: PlanView) {
  const { gateId, revision, planRev, draftRev, previewDigest } = view.snapshot.openGates[0]!;
  return { gateId, revision, planRev, draftRev, previewDigest };
}

it("allows preview without supersede once an old gate is invalidated, while guarding live gates and stale cards", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plan-reopen-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubEnv("FOLIO_DISABLE_SCHEDULERS", "1");
  const repo = openRepository(join(root, "test.sqlite"), { bare: true });
  try {
    let at = Date.UTC(2031, 0, 5);
    for (const [i, paperId] of ["a", "b", "c"].entries()) {
      const title = "Measurement of valve flow series " + paperId;
      repo.db
        .insert(papers)
        .values({
          id: paperId,
          uniqueKey: "title:" + paperId,
          title,
          externalUrl: "https://example.org/" + paperId,
          createdAt: new Date(at - 5000 - i).toISOString(),
        })
        .run();
      await storeAndParsePaperPdf(
        repo,
        paperId,
        buildFixturePdf([
          title,
          "Run started. We forecast valve flow for series " + paperId + ". Run finished.",
        ]),
        observedOptions(repo.getPaper(paperId)!),
      );
    }
    const scope = noteScope(repo);
    const service = plans(repo, scope, () => repo, () => at);

    // 1. Live open gate still requires explicit supersede; impact_changed unlocks direct preview.
    const impactPlan = await service.create({ ...start, requestId: randomUUID() });
    const initial = await service.read(impactPlan);
    await service.execute(impactPlan, {
      v: 2,
      expectedSeq: initial.snapshot.latestSeq,
      kind: "preview",
      requestId: randomUUID(),
      groups: groupsFor(initial, ["a"]),
    });
    const open = await service.read(impactPlan);
    expect(open.previewState).toBe("open");
    await expect(
      service.execute(impactPlan, {
        v: 2,
        expectedSeq: open.snapshot.latestSeq,
        kind: "preview",
        requestId: randomUUID(),
        groups: groupsFor(open, ["a"]),
      }),
    ).rejects.toThrow("CONFLICT");

    const manual = createTask(repo, { kind: "reading", paperId: "a", title: "Manual" })!;
    const impactChanged = await service.read(impactPlan);
    expect(impactChanged.previewState).toBe("impact_changed");
    expect(impactChanged.snapshot.openGates).toEqual([]);
    expect(impactChanged.cardsValid).toBe(true);
    // Passing stale supersede for an already-invalidated gate is rejected.
    await expect(
      service.execute(impactPlan, {
        v: 2,
        expectedSeq: impactChanged.snapshot.latestSeq,
        kind: "preview",
        requestId: randomUUID(),
        groups: groupsFor(impactChanged, ["a"]),
        supersede: bindingOf(open),
      }),
    ).rejects.toThrow("CONFLICT");
    // Direct preview without supersede succeeds with currently valid cards and reuses manual task.
    await service.execute(impactPlan, {
      v: 2,
      expectedSeq: impactChanged.snapshot.latestSeq,
      kind: "preview",
      requestId: randomUUID(),
      groups: groupsFor(impactChanged, ["a"]),
    });
    const reopenedImpact = await service.read(impactPlan);
    expect(reopenedImpact.previewState).toBe("open");
    expect(reopenedImpact.snapshot.planRev).toBe(2);
    expect(reopenedImpact.snapshot.impact).toEqual([
      { rowId: "row1", action: "reuse", taskId: manual.id },
    ]);

    // 2. Expired gate + valid rotated cards unlocks direct preview, while rejecting stale/expired cards.
    const expPlan = await service.create({ ...start, requestId: randomUUID() });
    const expInit = await service.read(expPlan);
    at += 200_000;
    await service.execute(expPlan, {
      v: 2,
      expectedSeq: expInit.snapshot.latestSeq,
      kind: "preview",
      requestId: randomUUID(),
      groups: groupsFor(expInit, ["b"]),
    });
    const expOpen = await service.read(expPlan);
    // Cards expire at +300_000 while gate stays open until +500_000.
    at += 100_000;
    await service.execute(expPlan, {
      v: 2,
      expectedSeq: expOpen.snapshot.latestSeq,
      kind: "refresh",
      requestId: randomUUID(),
    });
    const rotated = await service.read(expPlan);
    expect(rotated.previewState).toBe("open");
    expect(rotated.cardsValid).toBe(true);
    // Advance past gate expiry (+500_000) while rotated cards remain valid until +600_000.
    at += 200_000;
    const expiredGate = await service.read(expPlan);
    expect(expiredGate.previewState).toBe("expired");
    expect(expiredGate.snapshot.openGates).toEqual([]);
    expect(expiredGate.cardsValid).toBe(true);
    // Old pre-rotation card IDs must still be rejected.
    await expect(
      service.execute(expPlan, {
        v: 2,
        expectedSeq: expiredGate.snapshot.latestSeq,
        kind: "preview",
        requestId: randomUUID(),
        groups: groupsFor(expInit, ["b"]),
      }),
    ).rejects.toThrow("PREVIEW_REQUIRED");
    // Passing expired supersede must still be rejected.
    await expect(
      service.execute(expPlan, {
        v: 2,
        expectedSeq: expiredGate.snapshot.latestSeq,
        kind: "preview",
        requestId: randomUUID(),
        groups: groupsFor(expiredGate, ["b"]),
        supersede: bindingOf(rotated),
      }),
    ).rejects.toThrow("PREVIEW_REQUIRED");
    // Direct preview without supersede using valid rotated cards succeeds.
    await service.execute(expPlan, {
      v: 2,
      expectedSeq: expiredGate.snapshot.latestSeq,
      kind: "preview",
      requestId: randomUUID(),
      groups: groupsFor(expiredGate, ["b"]),
    });
    const reopenedExpired = await service.read(expPlan);
    expect(reopenedExpired.previewState).toBe("open");
    expect(reopenedExpired.snapshot.planRev).toBe(2);

    // When both gate and cards are expired, direct preview must still fail with PREVIEW_REQUIRED.
    at += 400_000;
    const bothExpired = await service.read(expPlan);
    expect(bothExpired.previewState).toBe("expired");
    expect(bothExpired.cardsValid).toBe(false);
    await expect(
      service.execute(expPlan, {
        v: 2,
        expectedSeq: bothExpired.snapshot.latestSeq,
        kind: "preview",
        requestId: randomUUID(),
        groups: groupsFor(reopenedExpired, ["b"]),
      }),
    ).rejects.toThrow("PREVIEW_REQUIRED");

    // 3. source_changed unlocks direct preview for surviving valid cards, rejects invalidated source.
    const srcPlan = await service.create({ ...start, requestId: randomUUID() });
    const srcInit = await service.read(srcPlan);
    await service.execute(srcPlan, {
      v: 2,
      expectedSeq: srcInit.snapshot.latestSeq,
      kind: "preview",
      requestId: randomUUID(),
      groups: groupsFor(srcInit, ["b", "c"]),
    });
    const srcOpen = await service.read(srcPlan);
    repo.client
      .prepare(
        "UPDATE papers SET metadata_json=json_set(metadata_json,'$.pdfVersion',json_extract(metadata_json,'$.pdfVersion')+1) WHERE id='b'",
      )
      .run();
    const srcChanged = await service.read(srcPlan);
    expect(srcChanged.previewState).toBe("source_changed");
    expect(srcChanged.snapshot.openGates).toEqual([]);
    expect(srcChanged.cardsValid).toBe(true);
    // Attempting to include changed paper 'b' must fail with SOURCE_CHANGED.
    await expect(
      service.execute(srcPlan, {
        v: 2,
        expectedSeq: srcChanged.snapshot.latestSeq,
        kind: "preview",
        requestId: randomUUID(),
        groups: groupsFor(srcInit, ["b"]),
      }),
    ).rejects.toThrow("SOURCE_CHANGED");
    // Passing stale supersede is rejected.
    await expect(
      service.execute(srcPlan, {
        v: 2,
        expectedSeq: srcChanged.snapshot.latestSeq,
        kind: "preview",
        requestId: randomUUID(),
        groups: groupsFor(srcChanged, ["c"]),
        supersede: bindingOf(srcOpen),
      }),
    ).rejects.toThrow("CONFLICT");
    // Direct preview without supersede using surviving valid card 'c' succeeds.
    await service.execute(srcPlan, {
      v: 2,
      expectedSeq: srcChanged.snapshot.latestSeq,
      kind: "preview",
      requestId: randomUUID(),
      groups: groupsFor(srcChanged, ["c"]),
    });
    const reopenedSource = await service.read(srcPlan);
    expect(reopenedSource.previewState).toBe("open");
    expect(reopenedSource.includedPaperIds).toEqual(["c"]);
    expect(reopenedSource.snapshot.planRev).toBe(2);
  } finally {
    repo.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

it("admits verified DOI and arXiv papers via shared heading checks while blocking cross-DOI, dual-DOI, and forged copies", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plan-shared-id-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubEnv("FOLIO_DISABLE_SCHEDULERS", "1");
  const repo = openRepository(join(root, "test.sqlite"), { bare: true });
  try {
    const at = Date.UTC(2031, 0, 5);
    const drawLines = (lines: string[], startY = 697) =>
      lines.map((s, idx) => `BT /F1 11 Tf 50 ${startY - 22 * idx} Td (${s}) Tj ET`).join("\n");
    const add = async (
      id: string,
      fields: Partial<typeof papers.$inferInsert>,
      pages: string[],
      drawings?: Record<number, string>,
      xmpDoi?: string,
    ) => {
      repo.db
        .insert(papers)
        .values({
          id,
          uniqueKey: fields.uniqueKey ?? "title:" + id,
          title: fields.title ?? "Shared Heading Verification Study " + id,
          authors: fields.authors ?? ["Alice Chen"],
          externalUrl: fields.externalUrl ?? "https://example.org/" + id,
          createdAt: new Date(at - 5000).toISOString(),
          ...fields,
        })
        .run();
      await storeAndParsePaperPdf(
        repo,
        id,
        buildFixturePdf(pages, xmpDoi, drawings),
        observedOptions(repo.getPaper(id)!),
      );
    };

    // 1. Valid self-citation DOI (H02)
    await add(
      "same_doi",
      {
        title: "Language Transfer and Neural Retrieval",
        doi: "10.5555/numbered",
        uniqueKey: "doi:10.5555/numbered",
      },
      ["Language Transfer and Neural Retrieval", "We evaluate transfer across neural retrieval."],
      {
        1: drawLines([
          "Alice Chen [1]",
          "[1] Northbridge University, Boston, USA",
          "Cite this article: https://doi.org/10.5555/numbered",
          "Abstract",
        ]),
      },
    );
    // 2. Valid cited-other DOI (H03)
    await add(
      "cited_other",
      {
        title: "Cross Lingual Retrieval Benchmark",
        doi: "10.5555/cross-lingual",
        uniqueKey: "doi:10.5555/cross-lingual",
      },
      ["Cross Lingual Retrieval Benchmark", "We evaluate cross-lingual transfer in detail."],
      {
        1: drawLines([
          "Alice Chen [1]",
          "[1] Northbridge University, Boston, USA",
          "Here we cite prior work: https://doi.org/10.5555/other-work",
          "Abstract",
        ]),
      },
    );
    // 3. Valid arXiv paper with leading permission notice (Attention style)
    await add(
      "arxiv_notice",
      {
        title: "Attention Mechanism Architecture Study",
        arxivId: "1706.03762",
        uniqueKey: "arxiv:1706.03762",
        authors: ["Ashish Vaswani"],
      },
      ["", "We propose a simple attention mechanism for sequence modeling."],
      {
        1: [
          "BT /F1 9 Tf 50 760 Td (Provided proper attribution is provided, permission is granted to reproduce tables.) Tj ET",
          "BT /F1 13 Tf 50 725 Td (Attention Mechanism Architecture Study) Tj ET",
          "BT /F1 11 Tf 50 695 Td (Ashish Vaswani) Tj ET",
          "BT /F1 10 Tf 50 670 Td (Abstract) Tj ET",
          "BT /F1 10 Tf 20 120 Td (arXiv:1706.03762v7 [cs.CL] 2 Aug 2023) Tj ET",
        ].join("\n"),
      },
    );
    // 4. Valid arXiv paper with space-separated text-run author row (BERT style)
    await add(
      "arxiv_runs",
      {
        title: "Bidirectional Transformer Representation Pretraining",
        arxivId: "1810.04805",
        uniqueKey: "arxiv:1810.04805",
        authors: ["Jacob Devlin", "Ming-Wei Chang"],
      },
      [
        "Bidirectional Transformer Representation Pretraining",
        "We introduce a bidirectional transformer representation model.",
      ],
      {
        1: [
          "BT /F1 11 Tf 50 695 Td (Jacob Devlin) Tj 90 0 Td ( ) Tj 5 0 Td (Ming-Wei Chang) Tj ET",
          "BT /F1 10 Tf 50 670 Td (Abstract) Tj ET",
          "BT /F1 10 Tf 20 120 Td (arXiv:1810.04805v2 [cs.CL] 24 May 2019) Tj ET",
        ].join("\n"),
      },
    );
    // 5. Cross-DOI wrong file (H01) -> MUST BE BLOCKED as identity_conflict
    await add(
      "cross_doi",
      {
        title: "Cross Domain Retrieval Evaluation",
        doi: "10.5555/expected-h01",
        uniqueKey: "doi:10.5555/expected-h01",
      },
      ["Cross Domain Retrieval Evaluation", "We measure cross-domain retrieval error rates."],
      {
        1: drawLines([
          "Alice Chen [1]",
          "[1] Northbridge University, Boston, USA",
          "Cite this article: https://doi.org/10.5555/other-work",
          "Abstract",
        ]),
      },
    );
    // 6. Dual DOI conflict -> MUST BE BLOCKED as identity_conflict
    await add(
      "dual_doi",
      {
        title: "Dual Identifier Conflict Investigation",
        doi: "10.5555/first-doi",
        uniqueKey: "doi:10.5555/first-doi",
      },
      ["Dual Identifier Conflict Investigation", "We study dual identifier conflict handling."],
      {
        1: drawLines([
          "Alice Chen",
          "DOI: 10.5555/first-doi",
          "Article DOI: 10.5555/second-doi",
          "Abstract",
        ]),
      },
    );
    // 7. Forged copy with conflicting arXiv stamp -> MUST BE BLOCKED as identity_conflict
    await add(
      "forged_arxiv",
      {
        title: "Forged Preprint Stamp Counterexample",
        arxivId: "2401.11111",
        uniqueKey: "arxiv:2401.11111",
      },
      ["Forged Preprint Stamp Counterexample", "We report forged preprint observations here."],
      {
        1: drawLines([
          "Alice Chen",
          "arXiv:2401.99999v1 [cs.CL] 12 Jan 2024",
          "Abstract",
        ]),
      },
    );

    const service = plans(repo, noteScope(repo), () => repo, () => at);
    const planId = await service.create({ ...start, requestId: randomUUID() });
    const view = await service.read(planId);

    expect(view.cards.map((c) => c.paperId).sort()).toEqual([
      "arxiv_notice",
      "arxiv_runs",
      "cited_other",
      "same_doi",
    ]);
    for (const rejectedId of ["cross_doi", "dual_doi", "forged_arxiv"]) {
      expect(view.cards.some((c) => c.paperId === rejectedId)).toBe(false);
      expect(view.gaps).toContainEqual({ paperId: rejectedId, reason: "identity_conflict" });
    }
    expect(view.gaps.some((g) => g.reason === "reader_unavailable")).toBe(false);

    // End-to-end preview -> select -> submit -> undo_commit on verified DOI + arXiv papers
    await service.execute(planId, {
      v: 2,
      expectedSeq: view.snapshot.latestSeq,
      kind: "preview",
      requestId: randomUUID(),
      groups: groupsFor(view, ["same_doi", "arxiv_notice", "arxiv_runs"]),
    });
    const previewed = await service.read(planId);
    expect(previewed.previewState).toBe("open");
    expect([...previewed.includedPaperIds].sort()).toEqual(["arxiv_notice", "arxiv_runs", "same_doi"]);

    const selectRes = await service.execute(planId, {
      v: 2,
      expectedSeq: previewed.snapshot.latestSeq,
      kind: "select",
      requestId: randomUUID(),
      binding: bindingOf(previewed),
      selectedIds: previewed.snapshot.openGates[0]!.selectableIds,
    });
    const selected = await service.read(selectRes);
    const permit = selected.permit!;
    await service.execute(planId, {
      v: 2,
      expectedSeq: selected.snapshot.latestSeq,
      kind: "submit",
      permitId: permit.permitId,
      decision: {
        ...bindingOf(selected),
        choice: "apply_selected",
        selectedIds: permit.selectedIds,
        requestId: permit.submitRequestId,
      },
    });
    const delivered = await service.read(planId);
    expect(delivered.previewState).toBe("delivered");
    expect(delivered.commitResult?.created).toBe(3);

    await service.execute(planId, {
      v: 2,
      expectedSeq: delivered.snapshot.latestSeq,
      kind: "undo_commit",
      requestId: randomUUID(),
      receiptId: delivered.commitResult!.receiptId,
    });
    const undone = await service.read(planId);
    expect(undone.commitResult?.undone).toBe(true);
    expect(undone.commitResult?.undoneCount).toBe(3);
  } finally {
    repo.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);
