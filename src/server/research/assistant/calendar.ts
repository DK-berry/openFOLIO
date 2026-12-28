import { z } from "zod";
import { id } from "@/shared/domain";
import { fieldWatchSpec, type FieldWatchSpec } from "@/shared/research-assistant-v2";

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const dayOf = (ms: number) => iso(ms).slice(0, 10);

// A civil timestamp is local calendar fields encoded on a UTC grid. Only do
// calendar arithmetic on that grid. Never add 168 hours to a scheduled instant.
function wallClock(zone: string) {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    fractionalSecondDigits: 3,
  });
  function local(ms: number) {
    const parts = Object.fromEntries(
      format.formatToParts(ms).map((p) => [p.type, Number(p.value)]),
    );
    return Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
      parts.fractionalSecond,
    );
  }
  function instant(civil: number) {
    // Check both sides of a transition. A fold uses the first occurrence.
    // A gap advances by its actual size, including half-hour transitions.
    const options = [civil - 2 * DAY, civil, civil + 2 * DAY].map((t) => civil - (local(t) - t));
    const candidates = options
      .map((ms) => ({ ms, shift: local(ms) - civil }))
      .filter((c) => c.shift >= 0);
    return candidates.sort((a, b) => a.shift - b.shift || a.ms - b.ms)[0].ms;
  }
  return { local, instant };
}

function sixMonths(civil: number, sign: 1 | -1) {
  const d = new Date(civil);
  const original = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + sign * 6, 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  return d.setUTCDate(Math.min(original, last.getUTCDate()));
}

function schedule(spec: FieldWatchSpec, startsAt: number) {
  const { local, instant } = wallClock(spec.zone);
  const [hour, minute] = spec.localTime.split(":").map(Number);
  const end = spec.termMonths === null ? null : instant(sixMonths(local(startsAt), 1));
  function friday(ms: number, direction: 1 | -1) {
    const d = new Date(local(ms));
    const distance = ((5 - d.getUTCDay()) * direction + 7) % 7;
    d.setUTCDate(d.getUTCDate() + distance * direction);
    let civil = d.setUTCHours(hour, minute, 0, 0);
    let at = instant(civil);
    if ((at - ms) * direction < 0) {
      civil += direction * 7 * DAY;
      at = instant(civil);
    }
    return { at, day: dayOf(civil) };
  }
  return { end, first: friday(startsAt, 1), latest: (ms: number) => friday(ms, -1) };
}

export function watchCalendar(spec: FieldWatchSpec, startsAt: number) {
  const { end, first, latest } = schedule(spec, startsAt);
  return {
    zone: spec.zone,
    weekday: spec.weekday,
    localTime: spec.localTime,
    startsAt: iso(startsAt),
    endsAtExclusive: end === null ? null : iso(end),
    firstDay: first.day,
    firstSlot: iso(first.at),
    lastSlot: end === null ? null : iso(latest(end - 1).at),
  };
}

const calendarDay = z.iso.date();
export const watchRule = z.strictObject({
  libraryScope: id,
  ruleId: id,
  state: z.enum(["active", "paused", "cancelled", "expired"]),
  spec: fieldWatchSpec,
  startsAt: z.int(),
  // Last scheduled local Friday, not the wake time.
  claimedThrough: calendarDay.refine((day) => new Date(day).getUTCDay() === 5).optional(),
});
export type WatchRule = z.infer<typeof watchRule>;

// Pure proposal. The owner must claim key and advance the cursor in one transaction.
export function dueFriday(input: WatchRule, now: number) {
  const rule = watchRule.parse(input);
  z.int().parse(now);
  if (rule.state !== "active" || now < rule.startsAt) return null;
  const { first, end, latest } = schedule(rule.spec, rule.startsAt);
  if (now < first.at || (end !== null && now >= end)) return null;
  const { at, day } = latest(now);
  const cursor = rule.claimedThrough;
  if (cursor && cursor >= day) return null;
  const week = 7 * DAY;
  const start = Math.max(Date.parse(first.day), cursor ? Date.parse(cursor) + week : -Infinity);
  return {
    day,
    scheduledFor: iso(at),
    coalesced: Math.floor((Date.parse(day) - start) / week),
    key: JSON.stringify([rule.libraryScope, rule.ruleId, day]),
  };
}

// Work on the source's stated publication date, not its arrival timestamp.
// A month or year that straddles a boundary is insufficient evidence.
export function publicationEligibility(
  published: string | null,
  scheduledDay: string,
  window: FieldWatchSpec["publicationWindow"],
): "inside" | "outside" | "unknown" {
  if (window === "any") return "inside";
  if (!published) return "unknown";
  const from = dayOf(sixMonths(Date.parse(calendarDay.parse(scheduledDay)), -1));
  let lo = published,
    hi = published;
  if (/^\d{4}$/.test(published)) {
    lo += "-01-01";
    hi += "-12-31";
  } else if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(published)) {
    lo += "-01";
    const next = new Date(lo);
    hi = dayOf(next.setUTCMonth(next.getUTCMonth() + 1, 0));
  } else if (z.iso.datetime({ offset: true }).safeParse(published).success) {
    lo = hi = published.slice(0, 10);
  } else if (!calendarDay.safeParse(published).success) {
    return "unknown";
  }
  if (hi < from || lo > scheduledDay) return "outside";
  return lo < from || hi > scheduledDay ? "unknown" : "inside";
}
