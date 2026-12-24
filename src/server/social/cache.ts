import { eq, sql } from "drizzle-orm";
import type { Repository } from "../db";
import { v3Cache } from "../db/schema";

export function readCache<T>(repo: Repository, key: string): T | undefined {
  const row = repo.db.select().from(v3Cache).where(eq(v3Cache.key, key)).get();
  if (row && row.expiresAt > new Date().toISOString()) return row.value as T;
}

export function writeCache(
  repo: Repository,
  key: string,
  value: unknown,
  ttlMs: number,
) {
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  repo.db
    .insert(v3Cache)
    .values({ key, value, expiresAt })
    .onConflictDoUpdate({ target: v3Cache.key, set: { value, expiresAt } })
    .run();
}

export function pruneExpiredCache(repo: Repository, now = new Date().toISOString()) {
  return repo.db.delete(v3Cache).where(sql`${v3Cache.key} in (
    select ${v3Cache.key} from ${v3Cache} where ${v3Cache.expiresAt} <= ${now} limit 500
  )`).run().changes;
}

const cleanupTimers = new WeakMap<Repository, NodeJS.Timeout>();
export function startCacheCleanup(repo: Repository) {
  if (cleanupTimers.has(repo)) return;
  const clean = () => {
    if (!repo.isOpen()) {
      clearInterval(timer);
      cleanupTimers.delete(repo);
      return;
    }
    try {
      pruneExpiredCache(repo);
    } catch {
      console.warn("Folio 缓存清理暂时不可用");
    }
  };
  const timer = setInterval(clean, 60_000).unref();
  cleanupTimers.set(repo, timer);
  clean();
}
