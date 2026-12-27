import { stopping } from "../../lifecycle";
import { sql } from "drizzle-orm";
import type { Repository } from "@/server/db";

const runtime = globalThis as typeof globalThis & {
  folioRepository?: Repository;
  watchWakes?: WeakSet<Repository>;
};
const pending = (runtime.watchWakes ??= new WeakSet());

// The runner's live connection also receives source events from triggers
// (for example manual paper edits). Never persist a process callback in the
// library schema: offline imports and copies must remain independent.
export function connectWatchWakes(repo: Repository) {
  repo.client.function("wake_work_watches", () => {
    wakeWatches(repo);
    return null;
  });
  repo.client.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS wake_watch_outbox
    AFTER INSERT ON main.work_events WHEN NEW.item_id IS NULL
    BEGIN SELECT wake_work_watches(); END
  `);
}

// SQLite writes are synchronous. The next turn sees either a committed event
// or nothing after rollback. Never start a runner, an import or a repository
// just to deliver a hint. Restart/resume and the minute tick replay lost hints.
export function wakeWatches(repo = runtime.folioRepository) {
  if (!repo || stopping() || pending.has(repo)) return;
  pending.add(repo);
  setImmediate(async () => {
    try {
      if (stopping() || !repo.isOpen() || !repo.client.prepare(
        "SELECT 1 FROM watch_bindings WHERE enabled=1 LIMIT 1",
      ).get()) return;
      const { drainWatches } = await import("./watches");
      if (!stopping() && repo.isOpen()) drainWatches(repo);
    } catch {
      // Retain the cursor on contention or close. A later tick can replay it.
    } finally {
      pending.delete(repo);
    }
  });
}

// Papers (including reviews and attachments), collections and radar triage
// emit in SQLite triggers, covering all write paths. Stream publication and
// job settlement additionally carry their domain-specific revision here.
export function sourceEvent(
  tx: Pick<Repository["db"], "run">,
  repo: Repository,
  kind: "radar.published" | "job.settled",
  id: string,
  revision: string,
) {
  const result = tx.run(sql`
    INSERT INTO work_events(kind,object_id,object_rev,created_at)
    SELECT ${kind},${id},${revision},${new Date().toISOString()}
    WHERE EXISTS (SELECT 1 FROM watch_bindings w WHERE w.enabled=1 AND NOT EXISTS (
      SELECT 1 FROM work_holds h WHERE h.kind='watch' AND h.object_id=w.id))`);
  if (result.changes) wakeWatches(repo);
}
