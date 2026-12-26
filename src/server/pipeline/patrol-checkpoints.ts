import { createHash } from "node:crypto";
import { z } from "zod";
import { count, id, type JobProgress } from "@/shared";
import { normalizedPaperCandidate } from "../connectors/types";
import type { Repository } from "../db";
import type { radarItems, radarEntries } from "../db/schema";
import type { Candidate } from "./radar-sync";

export function digest(input: unknown) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

const sourceResult = z.strictObject({
  scanned: count,
  overLimit: count,
  rows: z.array(
    normalizedPaperCandidate.extend({
      venueId: id.optional(),
      scholarIds: z.array(id).optional(),
    }),
  ),
});
const scoreResult = z.strictObject({
  aiScore: z.number().min(0).max(95),
  aiTldr: z.string().max(512),
  aiTransferNote: z.string().max(512),
  matchedDirectionIds: z.array(id),
});

function prefix(run: string) {
  return "patrol:run:" + run + ":";
}

export function discardCheckpoints(repo: Repository, run?: string) {
  if (!run) return;
  const start = prefix(run);
  repo.client
    .prepare("DELETE FROM v3_cache WHERE key >= ? AND key < ?")
    .run(start, start + "\uffff");
}

// Bind scores to the merged evidence, independently of batch order or index.
function evidence(c: Candidate) {
  return digest([
    c.uniqueKey,
    c.doi,
    c.arxivId,
    c.title,
    c.abstract,
    c.authors,
    c.venueId,
    c.venueAbbr,
    c.venueFullName,
    c.venueTier,
    c.venueSourceId,
    c.rawSource,
    c.scholarIds,
    c.publishedAt,
    c.externalUrl,
  ]);
}

export function patrolCheckpoints(
  repo: Repository,
  run: string,
  scope: string,
  progress: JobProgress,
  fenced: (save: () => void) => void,
  checkInputs: () => void,
) {
  const select = repo.client.prepare<
    [string],
    { value_json: string; expires_at: string }
  >("SELECT value_json, expires_at FROM v3_cache WHERE key=?");
  const upsert = repo.client.prepare(
    `INSERT INTO v3_cache(key,value_json,expires_at) VALUES(?,?,?)
     ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, expires_at=excluded.expires_at`,
  );
  function read<T>(part: string, schema: z.ZodType<T>): T | undefined {
    const key = prefix(run) + part;
    const row = select.get(key);
    if (!row || !(Date.parse(row.expires_at) > Date.now())) return;
    // Parse the raw column ourselves so malformed JSON invalidates just this unit.
    try {
      const { value, checksum } = JSON.parse(row.value_json);
      if (checksum !== digest([key, scope, row.expires_at, value])) return;
      return schema.safeParse(value).data;
    } catch {
      return;
    }
  }
  function write(part: string, value: unknown) {
    const key = prefix(run) + part;
    const expires = new Date(Date.now() + 86400_000).toISOString();
    const checksum = digest([key, scope, expires, value]);
    upsert.run(key, JSON.stringify({ value, checksum }), expires);
  }

  const missing = new Set<Candidate>();
  const accepted = new Set<Candidate>();
  return {
    checkInputs,
    source(index: number) {
      return read("source:" + index, sourceResult);
    },
    saveSource(index: number, result: z.infer<typeof sourceResult>) {
      fenced(() => write("source:" + index, result));
    },
    scores: {
      checkInputs,
      read(candidate: Candidate) {
        const score = read("score:" + evidence(candidate), scoreResult);
        if (score) {
          accepted.add(candidate);
          progress.reusedScores = (progress.reusedScores ?? 0) + 1;
        } else {
          missing.add(candidate);
          progress.remainingScores = missing.size;
        }
        return score;
      },
      save(candidate: Candidate, score: z.infer<typeof scoreResult>) {
        missing.delete(candidate);
        progress.remainingScores = missing.size;
        accepted.add(candidate);
        fenced(() => write("score:" + evidence(candidate), scoreResult.parse(score)));
      },
    },
    needsScore: (candidate: Candidate) => missing.has(candidate),
    hasScore: (candidate: Candidate) => accepted.has(candidate),
    // Both calls run inside the guarded publication transaction. A change to
    // either stored row (including a user edit) invalidates the receipt.
    rememberFallback(
      candidate: Candidate,
      item: typeof radarItems.$inferSelect,
      entry: typeof radarEntries.$inferSelect,
    ) {
      write("card:" + evidence(candidate), digest([item, entry]));
    },
    canUpgrade(
      candidate: Candidate,
      item: typeof radarItems.$inferSelect,
      entry: typeof radarEntries.$inferSelect,
    ) {
      return (
        accepted.has(candidate) &&
        read("card:" + evidence(candidate), z.string()) === digest([item, entry])
      );
    },
  };
}

export type PatrolCheckpoints = ReturnType<typeof patrolCheckpoints>;
