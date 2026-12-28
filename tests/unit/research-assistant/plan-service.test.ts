import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { openRepository } from "@/server/db";
import { noteScope } from "@/server/db/note-scope";
import { papers } from "@/server/db/schema";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { plans } from "@/server/research/assistant/plan-service";
import { createTask } from "@/server/research/tasks";
import type { PlanView } from "@/shared/plan-http-v2";
import { observedOptions } from "../../fixtures/observed-pdf";
import { buildFixturePdf } from "../../fixtures/reader-pdf";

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
