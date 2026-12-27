import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Paper } from "@/shared";
import {
  getReview,
  reviewFields,
  valueSchemas,
  type Origin,
  type Review,
  type ReviewAction,
} from "@/shared/paper-review";
import {
  combineEvidence,
  localEvidence,
  subjectOf,
  type Evidence,
} from "@/shared/publication-status";
import { papers } from "../db/schema";
import type { Repository } from "../db";
import { InvalidInput } from "../http";
import { wakeWatches } from "../research/work/outbox";

type Incoming = Partial<
  Pick<Paper, "title" | "authors" | "abstract" | "publishedAt">
>;
type Writer = Pick<Repository["db"], "update">;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

function metadata(paper: Paper, next: Review): Paper["metadata"] {
  return {
    ...paper.metadata,
    sourceReview: z.json().parse({ ...next, revision: randomUUID() }),
  };
}

export function offerChanges(
  tx: Writer,
  paper: typeof papers.$inferSelect,
  input: Incoming,
  source: Origin,
  evidence?: Evidence[],
  check?: Review["check"],
) {
  const next = getReview(paper);
  const before = JSON.stringify(next);
  if (check) next.check = check;
  for (const key of reviewFields) {
    const incoming = valueSchemas[key].safeParse(input[key]).data;
    if (incoming === undefined) continue;
    const state = next.fields[key] ?? {};
    if (same(incoming, paper[key])) {
      if (state.offer?.source === source) delete state.offer;
      continue;
    }
    if (state.offer?.source === source && same(state.offer.value, incoming))
      continue;
    state.offer = { value: incoming, source, kept: false };
    next.fields[key] = state;
  }
  const updates = evidence?.filter((e) => e.subject === subjectOf(paper));
  const merged = updates?.length
    ? combineEvidence(localEvidence(paper), updates)
    : undefined;
  if (
    JSON.stringify(next) === before &&
    (!merged || same(paper.metadata.publicationEvidence, merged))
  )
    return paper;
  const data = metadata(paper, next);
  if (merged) data.publicationEvidence = merged;
  // The UPDATE trigger owns the event, including single-statement imports.
  wakeWatches();
  return tx
    .update(papers)
    .set({ metadata: data })
    .where(eq(papers.id, paper.id))
    .returning()
    .get();
}

export function revise(
  paper: Paper,
  change: Exclude<ReviewAction, { action: "check" }>,
) {
  const next = getReview(paper);
  const key = change.field;
  const { undo, ...prior } = next.fields[key] ?? {};
  const state = { ...prior };
  let value = paper[key];
  if (change.action === "undo") {
    if (!undo || !same(undo.applied, value))
      throw new InvalidInput("此字段已变化，请重新核对", undefined, 409);
    value = undo.value;
    // Undo the local decision without discarding a new proposal received since.
    const current = prior.offer;
    const original = undo.prior.offer;
    next.fields[key] =
      current &&
      (current.source !== original?.source ||
        !same(current.value, original?.value))
        ? { ...undo.prior, offer: current }
        : undo.prior;
  } else {
    if (change.action === "keep") {
      if (!prior.offer) throw new InvalidInput("没有待核对的值");
      state.offer = { ...prior.offer, kept: true };
    } else {
      value =
        valueSchemas[key].safeParse(
          change.action === "edit" ? change.value : prior.offer?.value,
        ).data ?? null;
      if (value === null) throw new InvalidInput("请检查字段内容和格式");
      state.source = change.action === "edit" ? "手动" : prior.offer?.source;
      if (change.action === "accept") delete state.offer;
    }
    next.fields[key] = {
      ...state,
      undo: { value: paper[key], applied: value, prior },
    };
  }
  // Revalidate even the undo value from a restored library.
  const valid =
    key === "authors"
      ? Array.isArray(value) &&
        (!value.length || valueSchemas.authors.safeParse(value).success)
      : (key !== "title" && value === null) ||
        valueSchemas[key].safeParse(value).success;
  if (!valid) throw new InvalidInput("无法恢复此字段，请手动修订");
  wakeWatches();
  return { [key]: value, metadata: metadata(paper, next) };
}
