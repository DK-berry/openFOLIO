import { it, expect } from "vitest";
import { readSnapshot, workProtocol } from "@/server/research/assistant/protocol";
import { researchFailure, researchSnapshot } from "@/shared/research-work-v2";
import { snapshot, docs, quotes, groups } from "./sample";
import { recommend } from "@/server/research/assistant/plan";
import { createDraft } from "@/server/research/assistant/draft";
import { planPreview, watchPreview } from "@/server/research/assistant/decision";
import { fieldWatchSpec } from "@/shared/research-assistant-v2";

it("requires opt-in and retains the V1 transforms without executing a work item", () => {
  const old = {
    requestId: "r",
    template: "evidence_table",
    paperIds: ["p"],
    title: "Review",
    intent: "",
  };
  const plan = {
    v: 2,
    template: "reading_plan",
    requestId: "r",
    spec: { limit: 30, order: "saved_desc", groupBy: "question", recommendCount: 5 },
  };
  expect(workProtocol(null).create.parse(old)).toMatchObject({ budget: { maxCalls: 0 } });
  expect(workProtocol("1").create.safeParse(plan).success).toBe(false);
  expect(workProtocol("2").create.safeParse(old).success).toBe(false);
  expect(workProtocol("2").create.parse(plan)).toEqual(plan);
  expect(() => workProtocol("3")).toThrow("UNSUPPORTED_WORK_VERSION");
});

it("projects only gates belonging to the current snapshot, without the local scope identifier", () => {
  const choices = recommend(snapshot, groups, docs, quotes);
  const draft = createDraft(choices, "2025-04-04");
  const { binding, impact } = planPreview(snapshot, choices, draft, {
    libraryScope: "scope",
    tasks: [],
  });
  const base = { v: 2, id: "item", state: "needs_you", planRev: 1, latestSeq: 42 };
  const gate = {
    ...binding,
    itemId: "item",
    planRev: 1,
    gateId: "gate",
    revision: 2,
    expiresAt: "2025-04-04T16:00:00Z",
    state: "open",
  };
  const selection = { asOf: snapshot.asOf, count: 30, selectionDigest: snapshot.selectionDigest };
  const view = { ...base, template: "reading_plan", selection, draft, impact, openGates: [gate] };
  expect(researchSnapshot.parse(view)).toEqual(view);
  expect(readSnapshot(view, Date.parse(gate.expiresAt) - 1)).toEqual(view);
  expect(readSnapshot(view, Date.parse(gate.expiresAt)).openGates).toEqual([]);
  expect(readSnapshot(view, Number.NaN).openGates).toEqual([]);
  for (const change of [
    { planRev: 2 },
    { selection: snapshot },
    { state: "cancelled" },
    { impact: undefined },
    { impact: impact.slice(1) },
    { draft: { ...draft, draftRev: 2 } },
    { openGates: [{ ...gate, itemId: "else" }] },
    { openGates: [{ ...gate, selectableIds: ["outside"] }] },
    { selection: { ...selection, count: 3 } },
  ]) {
    expect(researchSnapshot.safeParse({ ...view, ...change }).success).toBe(false);
  }
  const spec = fieldWatchSpec.parse({
    topic: "RAG",
    termMonths: 6,
    publicationWindow: "any",
    zone: "Asia/Shanghai",
  });
  const {
    scope,
    calendar,
    binding: watch,
  } = watchPreview(
    spec,
    { libraryScope: "scope", coverage: "complete", scheduledDay: "2025-04-04", rows: [] },
    Date.parse(snapshot.asOf),
  );
  const other = {
    ...base,
    template: "field_watch",
    spec,
    scope,
    calendar,
    openGates: [{ ...gate, ...watch }],
  };
  expect(researchSnapshot.parse(other)).toEqual(other);
  expect(
    researchSnapshot.safeParse({ ...other, calendar: { ...calendar, zone: "UTC" } }).success,
  ).toBe(false);
});

it("keeps failures machine-readable and prevents arbitrary error details in responses", () => {
  const failure = {
    code: "SOURCE_CHANGED",
    messageKey: "work.sourceChanged",
    retryable: false,
    currentRevision: 3,
  };
  expect(researchFailure.parse({ error: failure })).toEqual({ error: failure });
  const internal = {
    code: "INTERNAL_ERROR",
    messageKey: "work.internalError",
    retryable: false,
  };
  expect(researchFailure.parse({ error: internal })).toEqual({ error: internal });
  expect(researchFailure.safeParse({ error: { ...internal, retryable: true } }).success).toBe(
    false,
  );
  for (const change of [
    { messageKey: "private" },
    { code: "BUSY" },
    { reason: "/tmp/private" },
    { retryable: true },
  ]) {
    expect(researchFailure.safeParse({ error: { ...failure, ...change } }).success).toBe(false);
  }
});
