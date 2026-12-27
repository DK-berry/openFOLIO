import { stewardText } from "./steward-output";
import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  batchSize,
  directionBinding,
  directionConflict,
  directionOutcome,
  directionSource,
  type DirectionReview,
} from "@/shared/steward-directions";
import type { Repository } from "../db";
import { papers, radarItems } from "../db/schema";
import { InvalidInput } from "../http";
import type { DirectionRequest } from "./harness";
import { coarseFilter } from "./scorer";

// Design references only. All matching and persistence use the local repository.
// Saved plan validation (MPL-2.0) https://github.com/opentofu/opentofu/blob/main/internal/command/apply.go#L88-L104
// https://github.com/opentofu/opentofu/blob/main/LICENSE
// Field conflicts (public domain) https://github.com/sqlite/sqlite/blob/master/ext/session/sqlite3session.c#L4848-L4884
// https://sqlite.org/copyright.html
export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const memoryIds = new WeakMap<Repository, string>();
function library(repo: Repository) {
  if (repo.client.memory) {
    if (!memoryIds.has(repo)) memoryIds.set(repo, randomUUID());
    return memoryIds.get(repo)!;
  }
  // Copies and restored databases must not inherit another library's undo rights.
  const file = statSync(repo.client.name, { bigint: true });
  return digest([String(file.dev), String(file.ino), String(file.birthtimeNs)]);
}

const candidate = z.strictObject({
  id: z.uuid(),
  paperId: z.string(),
  identity: z.string(),
  evidence: z.string(),
  source: directionSource,
  before: z.array(z.string()),
  after: z.array(z.string()),
});
const proposal = directionBinding.extend({
  version: z.literal(1),
  messageId: z.uuid(),
  runId: z.uuid(),
  library: z.string(),
  tool: z.string(),
  spec: z.string(),
  more: z.boolean(),
  rows: z.array(candidate).min(1).max(batchSize),
});
const outcome = z.strictObject({
  status: directionOutcome,
  conflict: directionConflict.optional(),
});
const receipt = z.strictObject({
  plan: proposal,
  selected: z.array(z.uuid()).min(1).max(batchSize),
  results: z.array(outcome).min(1).max(batchSize),
});
type Plan = z.infer<typeof proposal>;
type Candidate = Plan["rows"][number];
type Result = z.infer<typeof outcome>;
type Directions = ReturnType<Repository["listDirections"]>;

function sources(repo: Repository) {
  return repo.db
    .select({
      id: papers.id,
      created: papers.createdAt,
      key: papers.uniqueKey,
      title: papers.title,
      abstract: papers.abstract,
      authors: papers.authors,
      url: papers.externalUrl,
      before: papers.directionIds,
      link: papers.radarItemId,
      linked: radarItems.matchedDirectionIds,
    })
    .from(papers)
    .leftJoin(radarItems, eq(papers.radarItemId, radarItems.id));
}
type Source = ReturnType<ReturnType<typeof sources>["all"]>[number];
const identity = (paper: Source) => digest([paper.created, paper.key]);
const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

function suggest(paper: Source, directions: Directions, requested?: string[]) {
  const linked = paper.linked?.filter((id) =>
    directions.some((d) => d.enabled && d.id === id),
  );
  const source = requested ? "explicit" : linked?.length ? "linked" : "keywords";
  const after =
    requested ??
    (linked?.length
      ? [...new Set(linked)]
      : (coarseFilter(
          {
            title: paper.title,
            abstract: paper.abstract ?? undefined,
            authors: paper.authors,
            uniqueKey: paper.key,
            externalUrl: paper.url,
            rawSource: "library",
          },
          directions,
        )?.matches.map((m) => m.direction.id) ?? []));
  const targets = after.map((id) => directions.find((d) => d.id === id && d.enabled));
  if (targets.some((d) => !d) || same(paper.before, after)) return;
  return {
    paperId: paper.id,
    identity: identity(paper),
    source,
    before: paper.before,
    after,
    evidence: digest([
      paper.title,
      source,
      source === "explicit" ? null : [paper.abstract, paper.link, paper.linked],
      targets,
      after,
    ]),
  } satisfies Omit<Candidate, "id">;
}

export function planDirections(
  repo: Repository,
  request: DirectionRequest,
  scope: Pick<Plan, "messageId" | "conversationId" | "runId" | "callId" | "tool" | "spec">,
): Plan | undefined {
  const directions = repo.listDirections();
  const rows: Candidate[] = [];
  let cursor: string | undefined;
  while (rows.length <= batchSize) {
    const page: Source[] = sources(repo)
      .where(
        request === "missing"
          ? and(
              sql`json_array_length(${papers.directionIds})=0`,
              cursor ? gt(papers.id, cursor) : undefined,
            )
          : eq(papers.id, request.paperId),
      )
      .orderBy(papers.id)
      .limit(batchSize)
      .all();
    for (const paper of page) {
      const row = suggest(
        paper,
        directions,
        request === "missing" ? undefined : request.directionIds,
      );
      if (row) rows.push({ id: randomUUID(), ...row });
      if (rows.length > batchSize) break;
    }
    if (page.length < batchSize) break;
    cursor = page.at(-1)!.id;
  }
  if (!rows.length) return;
  return proposal.parse({
    ...scope,
    version: 1,
    grantId: randomUUID(),
    planId: randomUUID(),
    library: library(repo),
    more: rows.length > batchSize,
    rows: rows.slice(0, batchSize),
  });
}

// Titles and direction names are hydrated locally. The durable receipt contains
// identifiers, fingerprints and outcomes only, and is never a model tool result.
export function presentDirections(
  repo: Repository,
  plan: Plan,
  phase: DirectionReview["phase"],
  results?: Result[],
): DirectionReview {
  const names = new Map(repo.listDirections().map((d) => [d.id, d.name]));
  const labels = (ids: string[]) => ids.map((id) => names.get(id) ?? stewardText("已删除的方向", "Deleted research interest"));
  const title = repo.client.prepare("SELECT title FROM papers WHERE id=?").pluck();
  const { runId, callId, grantId, planId, conversationId, more } = plan;
  return {
    runId,
    callId,
    grantId,
    planId,
    conversationId,
    phase,
    more,
    rows: plan.rows.map((row, i) => ({
      id: row.id,
      title: String(title.get(row.paperId) ?? stewardText("文献已移除", "Paper removed")),
      from: labels(row.before),
      to: labels(row.after),
      source: row.source,
      ...(results?.[i] ?? { status: "pending" as const }),
    })),
  };
}

function change(
  repo: Repository,
  directions: Directions,
  row: Candidate,
  undo: boolean,
): Result {
  const paper = sources(repo).where(eq(papers.id, row.paperId)).get();
  const skip = (conflict: NonNullable<Result["conflict"]>): Result => ({
    status: undo ? "preserved" : "skipped",
    conflict,
  });
  if (!paper || identity(paper) !== row.identity) return skip("identity");
  if (!same(paper.before, undo ? row.after : row.before)) return skip("field");
  if (undo) {
    if (row.before.some((id) => !directions.some((d) => d.id === id))) return skip("missing");
  } else {
    const current = suggest(
      paper,
      directions,
      row.source === "explicit" ? row.after : undefined,
    );
    if (!current || current.evidence !== row.evidence || !same(current.after, row.after))
      return skip("proposal");
  }
  const updated = repo.db
    .update(papers)
    .set({ directionIds: undo ? row.before : row.after })
    .where(eq(papers.id, row.paperId))
    .run();
  if (updated.changes !== 1) throw Error("Direction update failed");
  return { status: undo ? "undone" : "applied" };
}

export function stale(): never {
  throw new InvalidInput("授权已过期或已处理，请查看最新记录", undefined, 409);
}

// Called within the same IMMEDIATE transaction that consumes the v7 grant.
export function applyDirections(repo: Repository, plan: Plan, selected: string[]) {
  if (library(repo) !== plan.library) stale();
  const directions = repo.listDirections();
  const results = plan.rows.map((row): Result =>
    selected.includes(row.id)
      ? change(repo, directions, row, false)
      : { status: "unselected" },
  );
  const effect = digest([plan, selected]);
  if (
    repo.client
      .prepare(
        `UPDATE tool_effects SET state='committed',receipt_json=?
      WHERE effect_key=? AND run_id=? AND call_id=? AND state='started'`,
      )
      .run(JSON.stringify({ plan, selected, results }), effect, plan.runId, plan.callId)
      .changes !== 1
  )
    stale();
  return results.filter((r) => r.status === "applied").length;
}

function load(repo: Repository, runId: string) {
  const rows = repo.client
    .prepare(
      `SELECT e.receipt_json AS json,e.effect_key AS key,e.state,
    g.id AS grantId,g.scope AS tool,g.call_id AS callId,r.conversation_id AS conversationId
    FROM tool_effects e JOIN action_grants g ON g.run_id=e.run_id AND g.call_id=e.call_id
      AND g.spec_hash=e.effect_key JOIN steward_runs r ON r.id=g.run_id
    JOIN steward_steps s ON s.run_id=e.run_id AND s.call_id=e.call_id AND s.tool=g.scope
    WHERE e.run_id=? AND g.decision='approve' AND g.consumed_at IS NOT NULL
    AND e.state IN ('committed','undone') AND g.scope IN ('recalibrate_relevance','update_library_paper')
    ORDER BY e.rowid`,
    )
    .all(runId) as {
    json: string;
    key: string;
    state: string;
    grantId: string;
    tool: string;
    callId: string;
    conversationId: string;
  }[];
  return rows.flatMap((row) => {
    let input: unknown;
    try {
      input = JSON.parse(row.json);
    } catch {
      return [];
    }
    const data = receipt.safeParse(input).data;
    if (!data) return [];
    const { plan, selected, results } = data;
    if (
      plan.runId !== runId ||
      plan.grantId !== row.grantId ||
      plan.callId !== row.callId ||
      plan.conversationId !== row.conversationId ||
      plan.tool !== row.tool ||
      plan.library !== library(repo) ||
      digest([plan, selected]) !== row.key ||
      results.length !== plan.rows.length
    )
      return [];
    return [{ ...data, key: row.key, undone: row.state === "undone" }];
  });
}

export function directionHistory(repo: Repository, runId: string) {
  const reviews = load(repo, runId).map(({ plan, results, undone }) =>
    presentDirections(repo, plan, undone ? "undone" : "applied", results),
  );
  return reviews.length ? { directionReviews: reviews } : {};
}

// A process can exit after SQLite commits but before the final assistant reply.
// Surface this receipt next to its original user message without replaying work.
export function recoveredDirections(repo: Repository, conversationId: string) {
  const ids = repo.client
    .prepare(
      `SELECT r.id FROM steward_runs r
      JOIN steward_turns t USING(conversation_id,turn_id)
      WHERE r.conversation_id=? AND (r.state='interrupted' OR
        (r.state IN ('failed','cancelled') AND t.result_json IS NULL))
      ORDER BY r.rowid DESC LIMIT 100`,
    )
    .pluck()
    .all(conversationId) as string[];
  const recovered = ids.flatMap((id) =>
    load(repo, id).map(({ plan, results, undone }) => ({
      messageId: plan.messageId,
      review: presentDirections(repo, plan, undone ? "undone" : "applied", results),
    })),
  );
  return recovered.length ? recovered : undefined;
}

export function undoDirections(
  repo: Repository,
  runId: string,
  target: z.infer<typeof directionBinding>,
) {
  return repo.client
    .transaction(() => {
      const record = load(repo, runId).find(
        ({ plan }) =>
          plan.grantId === target.grantId &&
          plan.callId === target.callId &&
          plan.conversationId === target.conversationId &&
          plan.planId === target.planId,
      );
      if (!record) stale();
      const { plan, selected, key } = record;
      if (record.undone) return presentDirections(repo, plan, "undone", record.results);
      const directions = repo.listDirections();
      const results = record.results.map((result, i) =>
        result.status === "applied" && selected.includes(plan.rows[i].id)
          ? change(repo, directions, plan.rows[i], true)
          : result,
      );
      if (
        repo.client
          .prepare(
            `UPDATE tool_effects SET state='undone',receipt_json=?,updated_at=?
        WHERE effect_key=? AND state='committed'`,
          )
          .run(JSON.stringify({ plan, selected, results }), new Date().toISOString(), key)
          .changes !== 1
      )
        stale();
      return presentDirections(repo, plan, "undone", results);
    })
    .immediate();
}
