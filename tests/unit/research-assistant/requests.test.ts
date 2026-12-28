import { expect, it } from "vitest";
import { createRequest, decisionRequest } from "@/server/research/work/store";
import { researchRequestV2 } from "@/shared/research-assistant-v2";

it("keeps both legacy templates and their limits, and accepts only explicit local V2 work", () => {
  const legacy = { title: "Review", intent: "", requestId: "legacy", paperIds: ["p"] };
  const parse = createRequest.or(researchRequestV2);
  expect(parse.parse({ ...legacy, template: "evidence_table" })).toMatchObject({
    budget: { maxCalls: 0 },
  });
  expect(
    parse.parse({ ...legacy, template: "delta_digest", paperIds: [], watchId: "w" }),
  ).toMatchObject({ watchId: "w" });
  expect(
    parse.safeParse({
      ...legacy,
      template: "evidence_table",
      paperIds: Array.from({ length: 13 }, (_, i) => String(i)),
    }).success,
  ).toBe(false);
  expect(
    decisionRequest.safeParse({
      gateId: "g",
      revision: 1,
      planRev: 1,
      choice: "apply_selected",
      selectedIds: ["p"],
      requestId: "r",
    }).success,
  ).toBe(false);
  const plan = {
    v: 2,
    requestId: "r",
    template: "reading_plan",
    spec: { limit: 30, order: "saved_desc", groupBy: "question", recommendCount: 5 },
  };
  expect(parse.parse(plan)).toEqual(plan);
  const watch = {
    v: 2,
    requestId: "w",
    template: "field_watch",
    spec: {
      topic: "retrieval",
      zone: "Europe/Berlin",
      termMonths: null,
      publicationWindow: "last_6_months",
    },
  };
  expect(parse.parse(watch)).toMatchObject({
    spec: { weekday: 5, localTime: "17:00", skipRead: true, sourceMode: "local" },
  });
  for (const change of [
    { zone: "+13:00" },
    { zone: "unknown" },
    { localTime: "24:00" },
    { directionId: "x" },
    { termMonths: 180 },
    { allowExternalModel: true },
    { skipRead: false },
  ]) {
    expect(parse.safeParse({ ...watch, spec: { ...watch.spec, ...change } }).success).toBe(false);
  }
  for (const change of [
    { v: 1 },
    { v: 3 },
    { libraryScope: "b" },
    { template: "field_digest" },
    { spec: { ...plan.spec, limit: 31 } },
  ]) {
    expect(parse.safeParse({ ...plan, ...change }).success).toBe(false);
  }
});
