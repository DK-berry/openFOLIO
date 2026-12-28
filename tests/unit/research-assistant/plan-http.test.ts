import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { decodeFault, formatFault, libraryFetch } from "@/components/api";
import * as db from "@/server/db";
import { librarySession } from "@/server/library-session";
import { GET as listPlans } from "@/app/api/reading-plans/route";
import { planAction, planCommit, planList, reviewGroups } from "@/shared/plan-http-v2";
import { researchFailure } from "@/shared/research-work-v2";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const binding = {
  gateId: randomUUID(),
  planRev: 1,
  draftRev: 2,
  revision: 3,
  previewDigest: "d".repeat(64),
};
const base = { v: 2, expectedSeq: 4 };
const decision = {
  ...binding,
  choice: "apply_selected",
  selectedIds: ["row2"],
  requestId: "submit",
};
const apply = { ...base, kind: "submit", permitId: randomUUID(), decision };
it("accepts an explicit selection and decision, never a client-authored preview", () => {
  expect(planAction.parse(apply)).toEqual(apply);
  expect(
    planAction.parse({ ...base, kind: "select", binding, requestId: "select", selectedIds: [] }),
  ).toBeDefined();
  for (const bad of [
    { gate: binding },
    { draft: {} },
    { libraryScope: "x" },
    { permitId: null },
    { expectedSeq: 0 },
    { decision: { ...decision, choice: "discard" } },
    { decision: { ...decision, selectedIds: [] } },
    { decision: { ...decision, selectedIds: ["row2", "row2"] } },
  ]) {
    expect(planAction.safeParse({ ...apply, ...bad }).success).toBe(false);
  }
});
it("approves groups from card IDs and an explicit attribution only", () => {
  const member = { id: randomUUID(), role: "author_goal", direction: "question" };
  const g = { question: "Effect?", relation: "independent", members: [member] };
  expect(reviewGroups.parse([g])).toEqual([g]);
  for (const bad of [
    { ...member, quote: "trust me" },
    { ...member, direction: "negative" },
  ])
    expect(reviewGroups.safeParse([{ ...g, members: [bad] }]).success).toBe(false);
  expect(reviewGroups.safeParse([{ ...g, relation: "confirmed" }]).success).toBe(false);
});
it("requires exact row-by-row delivery totals and a complete undo partition", () => {
  const row = { rowId: "row2", paperId: "a", taskId: "t", action: "create", outcome: "pending" };
  const x = {
    mode: "live",
    receiptId: randomUUID(),
    requestId: "go",
    committedRowIds: ["row2"],
    created: 1,
    reused: 0,
    canUndo: true,
    undone: false,
    undoneCount: 0,
    preservedCount: 0,
    rows: [row],
  };
  expect(planCommit.parse(x)).toEqual(x);
  for (const bad of [
    { rows: [] },
    { created: 2 },
    { committedRowIds: ["a"] },
    { undone: true },
    { rows: [{ ...row, outcome: "removed" }] },
  ])
    expect(planCommit.safeParse({ ...x, ...bad }).success).toBe(false);
});

it("validates the reading-plan collection response schema", () => {
  const valid = {
    v: 2 as const,
    items: [{ id: randomUUID(), seq: 2, phase: "open" as const }],
  };
  expect(planList.parse(valid)).toEqual(valid);
  expect(planList.parse({ v: 2, items: [] })).toEqual({ v: 2, items: [] });
  for (const bad of [
    { v: 1, items: [] },
    { v: 2, items: [{ id: "not-a-uuid", seq: 1, phase: "open" }] },
    { v: 2, items: [{ id: randomUUID(), seq: 0, phase: "open" }] },
    { v: 2, items: [{ id: randomUUID(), seq: 1, phase: "expired" }] },
    { v: 2, items: [], extra: true },
  ]) {
    expect(planList.safeParse(bad).success).toBe(false);
  }
});

it("returns sanitized HTTP 500 INTERNAL_ERROR and never misclassifies it as a conflict", async () => {
  const repo = db.openRepository(":memory:", { bare: true });
  const spy = vi.spyOn(db, "repository").mockReturnValue(repo);
  try {
    repo.client.exec("DROP TABLE reading_plan_rows_v2; DROP TABLE reading_plan_receipts_v2; DROP TABLE reading_plan_requests_v2; DROP TABLE reading_plans_v2;");
    const res = await listPlans(
      new Request("http://localhost/api/reading-plans", {
        headers: { "X-Library-Session": librarySession },
      }),
    );
    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-OpenFOLIO-Reason")).toBe("INTERNAL_ERROR");
    const text = await res.text();
    expect(text).not.toMatch(/SQLITE|reading_plans_v2|\/Users|Error:/i);
    const json = JSON.parse(text);
    expect(researchFailure.parse(json)).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        messageKey: "work.internalError",
        retryable: false,
      },
    });
    const fault = decodeFault(res.status, json, res.headers);
    expect(formatFault(fault, "zh-CN")).toBe("服务内部错误，请稍后重试");
    expect(formatFault(fault, "en-US")).toBe("Internal server error. Try again shortly.");
    expect(formatFault(fault, "zh-CN")).not.toContain("内容已变更");
    expect(formatFault(fault, "en-US")).not.toContain("has changed");

    // Defense in depth: even a 500 carrying legacy CONFLICT code never renders as conflict.
    const legacy500 = decodeFault(
      500,
      { error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false } },
      new Headers({ "X-OpenFOLIO-Reason": "INTERNAL_ERROR" }),
    );
    expect(formatFault(legacy500, "zh-CN")).toBe("服务内部错误，请稍后重试");
    const bare500Conflict = decodeFault(500, { error: { code: "CONFLICT" } });
    expect(formatFault(bare500Conflict, "zh-CN")).toContain("500");
    expect(formatFault(bare500Conflict, "zh-CN")).not.toContain("内容已变更");
    expect(formatFault(bare500Conflict, "en-US")).toContain("500");
  } finally {
    spy.mockRestore();
    repo.close();
  }
});

it("maps all reading-plan fault reasons to distinct bilingual copy", () => {
  const reasons = [
    "INTERNAL_ERROR",
    "SCOPE_CHANGED",
    "BUSY",
    "PREVIEW_REQUIRED",
    "REVIEW_REQUIRED",
    "IMPACT_CHANGED",
    "DUPLICATE_WORK",
    "NO_ELIGIBLE_SOURCES",
    "SELECTION_CHANGED",
  ] as const;
  for (const reason of reasons) {
    const status = reason === "INTERNAL_ERROR" ? 500 : reason === "BUSY" ? 503 : reason === "SCOPE_CHANGED" ? 412 : 409;
    const fault = decodeFault(
      status,
      { error: { code: "CONFLICT" } },
      new Headers({ "X-OpenFOLIO-Reason": reason }),
    );
    const zhCopy = formatFault(fault, "zh-CN");
    const enCopy = formatFault(fault, "en-US");
    expect(zhCopy, reason).not.toBe("内容已变更，请刷新后重试");
    expect(enCopy, reason).not.toBe("This item has changed. Refresh and try again.");
    expect(enCopy, reason).not.toMatch(/\p{Script=Han}/u);
  }
});

it("protects /api/reading-plans in libraryFetch and uses the long-running timeout policy", async () => {
  vi.stubGlobal("document", {
    documentElement: { dataset: { librarySession: "session-plan" } },
  });
  const send = vi.fn<typeof fetch>(
    async () =>
      new Response(null, {
        status: 200,
        headers: { "X-Library-Session": "session-plan" },
      }),
  );
  vi.stubGlobal("fetch", send);

  const planId = randomUUID();
  await libraryFetch(`/api/reading-plans/${planId}`, {
    method: "POST",
    body: JSON.stringify({ v: 2 }),
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]?.[0]).toBe("/api/collections");
  expect(send.mock.calls[0]?.[1]?.method).toBe("HEAD");
  const [url, init] = send.mock.calls[1]!;
  expect(url).toBe(`/api/reading-plans/${planId}`);
  expect(new Headers(init?.headers).get("X-Library-Session")).toBe("session-plan");
  // Long-running default omits the 30s AbortSignal.timeout cutoff.
  expect(init?.signal).toBeUndefined();

  // Explicit timeoutMs still attaches a timeout AbortSignal.
  send.mockClear();
  await libraryFetch("/api/reading-plans", { timeoutMs: 5_000 });
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
});
