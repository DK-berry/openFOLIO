import { expect, it } from "vitest";
import { fieldWatchSpec } from "@/shared/research-assistant-v2";
import {
  dueFriday,
  publicationEligibility,
  watchCalendar,
} from "@/server/research/assistant/calendar";

const spec = fieldWatchSpec.parse({
  topic: "Topic",
  zone: "Asia/Shanghai",
  termMonths: 6,
  publicationWindow: "any",
});

it("clamps the end to the last local day and excludes a Friday exactly at expiry", () => {
  const calendar = watchCalendar(spec, Date.parse("2024-08-31T17:00:00+08:00"));
  expect(calendar).toMatchObject({
    zone: "Asia/Shanghai",
    localTime: "17:00",
    firstSlot: "2024-09-06T09:00:00.000Z",
    lastSlot: "2025-02-21T09:00:00.000Z",
    endsAtExclusive: "2025-02-28T09:00:00.000Z",
  });
  expect(watchCalendar(spec, Date.parse("2024-08-31T18:00:00+08:00")).lastSlot).toBe(
    "2025-02-28T09:00:00.000Z",
  );
  expect(
    watchCalendar({ ...spec, termMonths: null }, Date.parse("2024-08-30T09:00Z")),
  ).toMatchObject({
    firstSlot: "2024-08-30T09:00:00.000Z",
    lastSlot: null,
    endsAtExclusive: null,
  });
});

const active = {
  libraryScope: "library",
  ruleId: "rule",
  state: "active" as const,
  startsAt: Date.parse("2025-01-01T00:00Z"),
  spec: { ...spec, zone: "America/New_York", termMonths: null },
};

it.each([
  "2025-03-07T22:00:00.000Z",
  "2025-03-14T21:00:00.000Z",
  "2025-10-31T21:00:00.000Z",
  "2025-11-07T22:00:00.000Z",
])("keeps local 17:00 across DST at %s", (scheduledFor) => {
  const now = Date.parse(scheduledFor);
  expect(dueFriday(active, now)?.scheduledFor).toBe(scheduledFor);
  expect(dueFriday(active, now - 1)?.scheduledFor).not.toBe(scheduledFor);
});

it("advances across a missing local Friday time and uses the earlier repeated time", () => {
  expect(
    watchCalendar(
      { ...spec, zone: "Africa/Cairo", localTime: "00:30" },
      Date.parse("2025-04-24T00:00Z"),
    ).firstSlot,
  ).toBe("2025-04-24T22:30:00.000Z");
  expect(
    watchCalendar(
      { ...spec, zone: "Asia/Amman", localTime: "00:30" },
      Date.parse("2021-10-28T00:00Z"),
    ).firstSlot,
  ).toBe("2021-10-28T21:30:00.000Z");
});

it("coalesces missed weeks by scheduled Friday, even if another wake changes the local hour", () => {
  const rule = { ...active, claimedThrough: "2025-03-21" };
  const monday = Date.parse("2025-04-14T19:00Z");
  const catchup = dueFriday(rule, monday)!;
  expect(catchup).toMatchObject({
    day: "2025-04-11",
    coalesced: 2,
    scheduledFor: "2025-04-11T21:00:00.000Z",
  });
  const earlier = { ...rule, spec: { ...rule.spec, localTime: "16:00" } };
  expect(dueFriday(earlier, monday)?.key).toBe(catchup.key);
  expect(dueFriday({ ...earlier, libraryScope: "b" }, monday)?.key).not.toBe(catchup.key);
  expect(dueFriday({ ...earlier, claimedThrough: catchup.day }, monday)).toBeNull();
  expect(dueFriday({ ...rule, state: "paused" }, monday)).toBeNull();
  expect(dueFriday({ ...rule, state: "cancelled" }, monday)).toBeNull();
  expect(dueFriday({ ...rule, spec }, Date.parse("2025-07-01T00:00Z"))).toBeNull();
  expect(dueFriday({ ...active, startsAt: monday }, monday)).toBeNull();
});

it("uses the original Friday for rolling calendar months, respecting imprecise dates", () => {
  const check = (date: string | null) =>
    publicationEligibility(date, "2025-08-29", "last_6_months");
  expect(["2025-02-27", "2025-02-28", "2025-08-29", "2025-08-30"].map(check)).toEqual([
    "outside",
    "inside",
    "inside",
    "outside",
  ]);
  expect(["2025-02", "2025-03", "2025-08", "2025", "2024", null, "2025-02-29"].map(check)).toEqual([
    "unknown",
    "inside",
    "unknown",
    "unknown",
    "outside",
    "unknown",
    "unknown",
  ]);
  expect(publicationEligibility("2023-12-29", "2024-06-28", "last_6_months")).toBe("inside");
  expect(publicationEligibility("2024-02-29", "2024-08-30", "last_6_months")).toBe("inside");
  expect(publicationEligibility(null, "2025-08-29", "any")).toBe("inside");
});

it("does not use malformed cursors or invalid clock values to claim a slot", () => {
  expect(() =>
    dueFriday({ ...active, claimedThrough: "Tuesday" }, Date.parse("2025-03-10Z")),
  ).toThrow();
  expect(() =>
    dueFriday({ ...active, claimedThrough: "2025-03-03" }, Date.parse("2025-03-10Z")),
  ).toThrow();
  expect(() => dueFriday(active, NaN)).toThrow();
});
