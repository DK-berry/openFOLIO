import { randomUUID } from "node:crypto";
import { z } from "zod";
import { patrolTime } from "@/shared/v4";
import { newsScheduleConfig, type NewsScheduleConfig } from "@/shared/v5";
import { shanghaiDay, type Repository } from "../db";
import { readCache, writeCache } from "../social/cache";
import { runDailyTask } from "../pipeline/scheduler";
import { getDailySerendipity } from "./serendipity";
import { refreshNewsBatch } from "./index";

const configKey = "news:schedule";
const stateKey = "news:lastSlotRunAt";
const ttl = 3650 * 86400000;
const configSchema = z.strictObject({
  enabled: z.boolean(),
  slots: z.array(patrolTime).min(1).max(8),
  timezone: z.literal("Asia/Shanghai"),
});
export const scheduleUpdate = newsScheduleConfig
  .partial()
  .extend(configSchema.partial().shape)
  .refine((input) => input.enabled !== undefined || input.slots !== undefined);

function config(repo: Repository) {
  const parsed = configSchema.safeParse(readCache(repo, configKey));
  if (parsed.success) return parsed.data;
  const defaults = configSchema.parse({
    enabled: true,
    slots: ["06:00", "12:00", "15:00", "18:00", "21:00"],
    timezone: "Asia/Shanghai",
  });
  return defaults;
}

function slotsForDay(day: string, slots: string[]) {
  return slots.map((slot) => ({
    slot,
    at: Date.parse(day + "T" + slot + ":00+08:00"),
  }));
}

export function getNewsSchedule(
  repo: Repository,
  now = Date.now(),
): NewsScheduleConfig {
  const current = config(repo);
  const slots = current.enabled ? current.slots : [];
  const next =
    slotsForDay(shanghaiDay(now), slots).find((s) => s.at > now) ??
    slotsForDay(shanghaiDay(now + 86400000), slots)[0];
  return {
    ...current,
    lastSlotRunAt: readCache<string>(repo, stateKey) ?? null,
    nextSlotAt: next ? new Date(next.at).toISOString() : null,
  };
}
export function updateNewsSchedule(
  repo: Repository,
  patch: z.infer<typeof scheduleUpdate>,
) {
  const current = config(repo);
  writeCache(
    repo,
    configKey,
    {
      ...current,
      enabled: patch.enabled ?? current.enabled,
      slots: [...new Set(patch.slots ?? current.slots)].sort(),
    },
    ttl,
  );
  return getNewsSchedule(repo);
}

const SLOT_LEASE_MS = 2 * 60_000;
const SLOT_RETRY_MS = 60_000;
type SlotAttempt = { token: string; retryAt: number; lastError?: string };

export async function runNewsTick(repo: Repository, now = Date.now()) {
  if (!repo.isOpen()) return;
  const day = shanghaiDay(now);
  if (day !== shanghaiDay()) return;
  const token = randomUUID();
  const claim = repo.db.transaction(
    () => {
      const schedule = getNewsSchedule(repo, now);
      if (!schedule.enabled) return;
      const latest = slotsForDay(day, schedule.slots).findLast(
        (slot) => slot.at <= now,
      );
      if (
        !latest ||
        (schedule.lastSlotRunAt &&
          Date.parse(schedule.lastSlotRunAt) >= latest.at)
      )
        return;
      const key = `news:slot:${day}:${latest.slot}`;
      const previous = readCache<SlotAttempt>(repo, key);
      if (previous && previous.retryAt > now) return;
      writeCache(
        repo,
        key,
        { token, retryAt: now + SLOT_LEASE_MS },
        2 * 86400_000,
      );
      return { key, slot: latest.slot };
    },
    { behavior: "immediate" },
  );
  if (!claim) return;

  const { key, slot } = claim;
  function finish(error?: string) {
    repo.db.transaction(
      () => {
        if (readCache<SlotAttempt>(repo, key)?.token !== token) return;
        if (error) {
          writeCache(
            repo,
            key,
            { token, retryAt: Date.now() + SLOT_RETRY_MS, lastError: error },
            2 * 86400_000,
          );
          return;
        }
        const completed = new Date(now).toISOString();
        if ((readCache<string>(repo, stateKey) ?? "") < completed) {
          writeCache(repo, stateKey, completed, ttl);
        }
      },
      { behavior: "immediate" },
    );
  }

  try {
    const { response, published } = await refreshNewsBatch(repo, {
      day,
      batchSlot: slot,
      automatic: true,
    });
    if (!published) {
      finish("已有更新的快报批次，或上海日期已切换。");
      return;
    }
    finish();
    return response;
  } catch (error) {
    finish(error instanceof Error ? error.message : String(error));
    throw error;
  }
}

export async function runSerendipityTick(repo: Repository, now = Date.now()) {
  if (!repo.isOpen() || now < Date.parse(shanghaiDay(now) + "T06:00:00+08:00"))
    return;
  await runDailyTask(repo, "serendipity", now, async () => {
    const response = await getDailySerendipity(repo, { now });
    if (!response.paper) throw Error("今日没有合格论文");
    return 0;
  });
}

const runtime = globalThis as typeof globalThis & {
  folioNewsTimers?: WeakMap<Repository, NodeJS.Timeout>;
};
export function startNewsScheduler(repo: Repository) {
  if (
    process.env.VITEST ||
    process.env.NODE_ENV === "test" ||
    process.env.FOLIO_DISABLE_SCHEDULERS === "1"
  )
    return;
  const timers = (runtime.folioNewsTimers ??= new WeakMap<
    Repository,
    NodeJS.Timeout
  >());
  if (timers.has(repo)) return;
  const tick = () => {
    if (!repo.isOpen()) {
      clearInterval(timers.get(repo));
      timers.delete(repo);
      return;
    }
    void runSerendipityTick(repo).catch(() =>
      console.warn("每日破茧预生成失败"),
    );
    void runNewsTick(repo).catch((error) =>
      console.error("News refresh failed", error),
    );
  };
  timers.set(repo, setInterval(tick, 60000).unref());
  tick();
}
