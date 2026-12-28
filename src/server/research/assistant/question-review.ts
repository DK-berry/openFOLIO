import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pageText, quoteIndex } from "@/shared/reader-source";
import type { EvidenceRef, RecentSelection } from "@/shared/research-assistant-v2";
import { verifyEvidence, type LocalMaterial } from "./evidence";
import { fingerprintOf } from "./identity";
import { groupQuestions } from "./questions";
import { restoreRecent } from "./selection";

type Input = { snapshot: RecentSelection; documents: readonly LocalMaterial[] };
const annotation = z.strictObject({
  revision: z.int().positive(),
  id: z.uuid(),
  role: z.enum(["unknown", "author_goal", "author_result", "prior", "method", "setting"]),
  direction: z.enum(["unknown", "question", "negative", "positive", "mixed"]),
});
type Mark = Pick<z.infer<typeof annotation>, "role" | "direction">;
const ids = z.tuple([z.uuid(), z.uuid()]);
const edit = z.strictObject({
  revision: z.int().positive(),
  ids,
  question: z.string().trim().min(1).max(300),
  relation: z.enum(["candidate", "related"]),
});
const grant = z.strictObject({
  choice: z.literal("allow_once"),
  ticket: z.uuid(),
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
});
const reference = z.strictObject({ candidateId: z.uuid(), evidenceId: z.uuid() });
const proposal = z.strictObject({
  pair: z.tuple([reference, reference]),
  relation: z.enum(["candidate", "related", "uncertain"]),
  reason: z.enum([
    "shared_endpoint",
    "shared_method",
    "different_target",
    "contrasting_results",
    "uncertain",
  ]),
  confidence: z.enum(["low", "medium", "high"]),
});
type Link = {
  ids: string[];
  origin: "model" | "user";
  question: string;
  relation: "candidate" | "related";
  reason?: string;
  confidence?: string;
};
type State = { marks: Record<string, Mark>; pairs: Link[] };
export type PairPacket = {
  v: 1;
  excerpts: Array<{ candidateId: string; evidenceId: string; quote: string } & Mark>;
};
type Adapter = {
  provider: string;
  enabled: () => boolean;
  now?: () => number;
  timeoutMs?: number;
  send: (packet: PairPacket, signal: AbortSignal) => Promise<unknown>;
};

// Never splice clauses or infer an author or a direction from a topic.
// Preserve separate sentences even when the heuristic skips a negation,
// selects a methods sentence, or only finds a prior study.
function spans(
  snapshot: RecentSelection,
  doc: LocalMaterial | undefined,
  primary: EvidenceRef | null,
) {
  if (!doc) return [];
  const refs = [primary];
  const abstract = doc.abstract && pageText(doc.abstract.slice(0, 12000));
  if (abstract) {
    for (const { segment } of new Intl.Segmenter("en", { granularity: "sentence" }).segment(
      abstract,
    )) {
      const quote = segment.trim();
      if (quote.length < 12 || quote.length > 300) continue;
      if (primary?.sourceKind === "abstract" && primary.quote === quote) continue;
      refs.push({ paperId: doc.paperId, sourceKind: "abstract", quote });
      if (refs.length >= 13) break;
    }
  }
  return refs.flatMap((ref) => {
    const verified = verifyEvidence(snapshot, doc, ref);
    const span = verified && location(doc, verified);
    return span ? [{ ...span, id: randomUUID() }] : [];
  });
}

function location(doc: LocalMaterial, source: EvidenceRef) {
  const raw =
    source.sourceKind === "abstract"
      ? doc.abstract
      : doc.pages.find((p) => p.page === source.page)?.text;
  if (!raw) return null;
  const text = pageText(raw);
  const offset = quoteIndex(text, source.quote);
  if (offset < 0 || quoteIndex(text, source.quote, offset + 1) >= 0) return null;
  return {
    offset,
    length: source.quote.length,
    hash: fingerprintOf([text]),
    quote: source.quote,
    source,
  };
}

// Local comparison notebook. References originate on the server and are
// never rebound from model output. A fresh owner/material projection is
// required before disclosure and again before using a response.
export function openQuestionReview(
  current: () => Input,
  adapter?: Adapter,
  locale: "zh-CN" | "en-US" = "zh-CN",
) {
  const initial = current();
  const snapshot = restoreRecent(initial.snapshot.libraryScope, initial.snapshot);
  const local = groupQuestions(snapshot, initial.documents, locale);
  const cards = snapshot.papers.map((paper) => {
    const doc = initial.documents.find((d) => d.paperId === paper.id);
    const row = local.assignments.find((a) => a.paperId === paper.id)!;
    const [evidence, ...alternatives] = spans(snapshot, doc, row.source);
    return {
      candidateId: randomUUID(),
      paperId: paper.id,
      title: paper.title,
      topicId: row.groupId,
      evidence: evidence ?? null,
      alternatives,
    };
  });
  let state: State = { marks: {}, pairs: [] };
  const prior: State[] = [];
  let revision = 1;
  const now = adapter?.now ?? Date.now;
  function verify() {
    const live = current();
    if (
      live.snapshot.libraryScope !== snapshot.libraryScope ||
      live.snapshot.selectionDigest !== snapshot.selectionDigest
    )
      throw Error("SOURCE_CHANGED");
    restoreRecent(snapshot.libraryScope, live.snapshot);
    for (const { paperId, evidence, alternatives } of cards) {
      if (!evidence) continue;
      const docs = live.documents.filter((d) => d.paperId === paperId);
      if (
        docs.length !== 1 ||
        [evidence, ...alternatives].some(
          (entry) =>
            !verifyEvidence(snapshot, docs[0], entry.source) ||
            location(docs[0], entry.source)?.hash !== entry.hash,
        )
      )
        throw Error("SOURCE_CHANGED");
    }
  }
  const mark = (id: string): Mark => state.marks[id] ?? { role: "unknown", direction: "unknown" };
  function read() {
    verify();
    return structuredClone({
      revision,
      topics: local.groups,
      cards: cards.map((c) => ({
        ...c,
        evidence: c.evidence && { ...c.evidence, ...mark(c.evidence.id) },
        alternatives: c.alternatives.map((a) => ({ ...a, ...mark(a.id) })),
      })),
      pairs: state.pairs,
    });
  }
  function lookup(id: string) {
    for (const card of cards) {
      const evidence = [card.evidence, ...card.alternatives].find((e) => e?.id === id);
      if (evidence)
        return {
          candidateId: card.candidateId,
          evidenceId: id,
          quote: evidence.quote,
          ...mark(id),
        };
    }
    throw Error("UNKNOWN_EVIDENCE");
  }
  function pair(input: unknown) {
    const chosen = ids.parse(input).map(lookup);
    if (chosen[0].candidateId === chosen[1].candidateId) throw Error("DUPLICATE");
    return chosen;
  }
  function update(expected: number, next: State) {
    verify();
    if (revision !== expected) throw Error("CONFLICT");
    prior.push(state);
    if (prior.length > 30) prior.shift();
    state = next;
    revision++;
    ticket = undefined;
    return read();
  }
  function compare(link: Link, expected: number) {
    const items = pair(link.ids);
    if (
      link.relation === "candidate" &&
      items.some((i) => ["prior", "method", "setting"].includes(i.role))
    )
      throw Error("UNSUPPORTED_ROLE");
    // A comparison grant permits a suggestion, never replacement of a
    // user judgement. An explicit local edit supersedes both.
    const keep = state.pairs.filter(
      (old) =>
        (link.origin === "model" && old.origin === "user") ||
        !old.ids.every((id) => link.ids.includes(id)),
    );
    return update(expected, { ...state, pairs: [...keep, link] });
  }
  type Offer = {
    ticket: string;
    digest: string;
    expiresAt: number;
    provider: string;
    packet: PairPacket;
    revision: number;
  };
  let ticket: Offer | undefined;
  // Consuming a ticket clears it. Keep its generation until superseded,
  // including when the next ticket has itself already been consumed.
  let generation = 0;
  function prepare(input: unknown) {
    verify();
    const packet: PairPacket = { v: 1, excerpts: pair(input) };
    const provider = adapter?.provider ?? "disabled";
    const expiresAt = now() + 60000;
    const digest = fingerprintOf([snapshot.selectionDigest, revision, provider, packet, expiresAt]);
    generation++;
    ticket = { ticket: randomUUID(), digest, expiresAt, provider, packet, revision };
    return structuredClone(ticket);
  }
  const enabled = () => !!adapter && process.env.FOLIO_DISABLE_LLM !== "1" && adapter.enabled();
  const fallback = () => ({ mode: "local" as const, preview: read() });
  async function run(input: unknown) {
    const consent = grant.parse(input);
    const offer = ticket;
    const issued = generation;
    if (
      !offer ||
      offer.ticket !== consent.ticket ||
      offer.digest !== consent.digest ||
      offer.expiresAt <= now() ||
      offer.revision !== revision
    )
      throw Error("CONFLICT");
    ticket = undefined;
    verify();
    if (!adapter || !enabled() || adapter.provider !== offer.provider) return fallback();
    const controller = new AbortController();
    const timeout = Math.min(15000, Math.max(1, adapter.timeoutMs ?? 5000));
    let timer: ReturnType<typeof setTimeout> | undefined;
    let answer: unknown;
    try {
      const expired = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve(null);
        }, timeout);
      });
      answer = await Promise.race([
        adapter.send(structuredClone(offer.packet), controller.signal),
        expired,
      ]);
    } catch {
      return fallback();
    } finally {
      clearTimeout(timer);
    }
    verify();
    if (
      !enabled() ||
      issued !== generation ||
      controller.signal.aborted ||
      revision !== offer.revision ||
      offer.expiresAt <= now() ||
      adapter.provider !== offer.provider
    )
      return fallback();
    const result = proposal.safeParse(answer).data;
    if (
      !result ||
      result.relation === "uncertain" ||
      result.confidence === "low" ||
      result.reason === "uncertain"
    )
      return fallback();
    const { excerpts } = offer.packet;
    if (
      result.pair.some(
        (r, i) =>
          r.candidateId !== excerpts[i].candidateId || r.evidenceId !== excerpts[i].evidenceId,
      )
    )
      return fallback();
    if (
      result.relation === "candidate" &&
      (!["shared_endpoint", "contrasting_results"].includes(result.reason) ||
        excerpts.some((i) => ["prior", "method", "setting"].includes(i.role)))
    )
      return fallback();
    // The protocol has no text, citation, tool or accepted-decision fields.
    const question =
      locale === "zh-CN"
        ? "两项研究的对象、终点和限制条件是否可比？"
        : "Are the targets, outcomes and constraints comparable?";
    const preview = compare(
      {
        origin: "model",
        ids: excerpts.map((e) => e.evidenceId),
        question,
        relation: result.relation,
        reason: result.reason,
        confidence: result.confidence,
      },
      offer.revision,
    );
    return { mode: "suggested" as const, preview };
  }
  return {
    read,
    prepare,
    run,
    annotate(input: unknown) {
      const { revision: expected, id, role, direction } = annotation.parse(input);
      lookup(id);
      return update(expected, {
        marks: { ...state.marks, [id]: { role, direction } },
        pairs: state.pairs.filter((p) => !p.ids.includes(id)),
      });
    },
    compare(input: unknown) {
      const { revision: expected, ...data } = edit.parse(input);
      return compare({ ...data, origin: "user" }, expected);
    },
    undo(expected: number) {
      verify();
      if (!prior.length || revision !== expected) throw Error("CONFLICT");
      state = prior.pop()!;
      revision++;
      ticket = undefined;
      return read();
    },
  };
}
