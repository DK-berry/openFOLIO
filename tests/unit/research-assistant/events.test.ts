import { expect, it } from "vitest";
import { researchEvent } from "@/shared/research-decisions-v2";
import { watchPreview } from "@/server/research/assistant/decision";
import { fieldWatchSpec } from "@/shared/research-assistant-v2";

it("allows localized progress with counts and opaque references, never raw inputs, paths or text", () => {
  const event = {
    v: 2,
    seq: 42,
    itemId: "item-b",
    kind: "draft_ready",
    planRev: 1,
    draftRev: 1,
    at: "2025-04-04T09:02:00Z",
    messageKey: "work.planReady",
    params: { selected: 30, recommended: 5, missing: 0 },
    refs: { artifactId: "a-b" },
  };
  expect(researchEvent.parse(event)).toEqual(event);
  for (const change of [
    { seq: 0 },
    { v: 1 },
    { itemId: null },
    { params: { selected: 30, prompt: "private" } },
    { messageKey: "arbitrary text" },
    { refs: { artifactId: "/tmp/example" } },
    { kind: "approved" },
    { params: { selected: 3, recommended: 6, missing: 0 } },
    { raw: "tool call" },
  ]) {
    expect(researchEvent.safeParse({ ...event, ...change }).success).toBe(false);
  }
  expect(
    researchEvent.parse({
      ...event,
      kind: "slot_missed",
      messageKey: "work.slotMissed",
      params: { coalesced: 2 },
    }).seq,
  ).toBe(42);
});

it("binds the first scheduled local Friday and coverage to the approval card", () => {
  const spec = fieldWatchSpec.parse({
    topic: "RAG",
    zone: "Pacific/Auckland",
    termMonths: null,
    publicationWindow: "last_6_months",
    localTime: "08:00",
  });
  const input = {
    libraryScope: "library",
    coverage: "complete" as const,
    rows: [],
    scheduledDay: "2025-04-04",
  };
  const start = Date.parse("2025-04-01T00:00Z");
  const preview = watchPreview(spec, input, start);
  expect(preview.calendar).toMatchObject({
    firstSlot: "2025-04-03T19:00:00.000Z",
    zone: "Pacific/Auckland",
    endsAtExclusive: null,
  });
  expect(preview.scope).toMatchObject({ scheduledDay: "2025-04-04", matched: 0, items: [] });
  expect(preview.binding.previewDigest).not.toBe(
    watchPreview({ ...spec, termMonths: 6 }, input, start).binding.previewDigest,
  );
  expect(() => watchPreview(spec, { ...input, scheduledDay: "2025-04-03" }, start)).toThrow(
    "SLOT_CHANGED",
  );
});
