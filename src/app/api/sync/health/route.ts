import { and, desc, eq, sql } from "drizzle-orm";
import { existingRepository, shanghaiDay } from "@/server/db";
import {
  dailySerendipity,
  jobs,
  venueReleaseWatches,
} from "@/server/db/schema";
import {
  getPatrolConfig,
  getPatrolState,
  computeNextPatrolAt,
  dailyNetworkDeferred,
  dailyState,
} from "@/server/pipeline/scheduler";
import { getNewsSchedule } from "@/server/news/scheduler";
import { readCache } from "@/server/social/cache";
import { downloadsHealth } from "@/server/publishers/downloads-bridge";
import { readBackupHealth } from "@/server/backup";
import { aggregateSyncHealth } from "@/server/sync-health";

export const runtime = "nodejs";
export async function GET() {
  const repo = existingRepository();
  if (!repo)
    return Response.json({ error: "同步状态暂不可用" }, { status: 503 });
  const now = Date.now();
  const patrol = getPatrolConfig(repo);
  const latest = and(
    eq(jobs.kind, "fetch"),
    sql`json_extract(${jobs.payload},'$.stream')='latest'`,
  );
  const newest = desc(sql`rowid`);
  const result = aggregateSyncHealth(
    {
      scheduling: process.env.FOLIO_DISABLE_SCHEDULERS !== "1",
      patrol,
      patrolState: getPatrolState(repo),
      nextPatrol: computeNextPatrolAt(patrol, now),
      tickFailure: readCache<{ at: string }>(repo, "patrol:lastTickError")?.at,
      job: repo.db.select().from(jobs).where(latest).orderBy(newest).get(),
      successAt: repo.db
        .select({ at: jobs.updatedAt })
        .from(jobs)
        .where(
          and(
            latest,
            eq(jobs.status, "succeeded"),
            sql`coalesce(json_extract(${jobs.payload}, '$.partial'), 0) = 0`,
          ),
        )
        .orderBy(newest)
        .get()?.at,
      news:
        readCache(repo, "news:lastCheck") ??
        readCache(repo, "news:" + shanghaiDay(now)),
      schedule: getNewsSchedule(repo, now),
      serendipity: dailyState(repo, "serendipity"),
      paperAt: repo.db
        .select({ at: dailySerendipity.createdAt })
        .from(dailySerendipity)
        .orderBy(desc(dailySerendipity.day))
        .get()?.at,
      deadlines: dailyState(repo, "deadlines"),
      releases: dailyState(repo, "releases"),
      dailyNetworkDeferred: dailyNetworkDeferred(repo),
      manual: readCache(repo, "manual:deadlines"),
      watches: repo.db.select().from(venueReleaseWatches).all(),
      downloads: downloadsHealth(),
      backup: await readBackupHealth().catch(() => null),
    },
    now,
  );
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
