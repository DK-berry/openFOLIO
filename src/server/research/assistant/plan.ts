import { z } from "zod";
import {
  evidenceRef,
  questionGroups,
  type EvidenceRef,
  type RecentSelection,
  type QuestionGroups,
} from "@/shared/research-assistant-v2";
import { groupWorks } from "./identity";
import { verifyEvidence, type LocalMaterial } from "./evidence";

export function validateGroups(snapshot: RecentSelection, input: unknown) {
  const groups = questionGroups.parse(input);
  const ids = new Set(groups.flatMap((g) => g.paperIds));
  if (snapshot.papers.length !== ids.size || snapshot.papers.some((p) => !ids.has(p.id)))
    throw Error("SELECTION_CHANGED");
  return groups;
}

// Only the trusted review step can build formal groups. Raw topic output,
// untyped legacy groups and the reserved review partition are ineligible.
export function eligible(group: QuestionGroups[number]) {
  return (
    group.id !== "review" &&
    (group.relation === "confirmed" ||
      (group.relation === "independent" && group.paperIds.length === 1))
  );
}

type PickReason = {
  source: EvidenceRef;
  questionId: string;
  newQuestion: boolean;
  unreadOrReading: boolean;
};

// Inputs are a proposed partition and candidate excerpts, not model scores.
// Recompute all decisions locally, breaking ties by the frozen saved order.
export function recommend(
  snapshot: RecentSelection,
  grouping: unknown,
  documents: readonly LocalMaterial[],
  candidates: unknown,
  options: { requirePdf?: boolean } = {},
) {
  const groups = validateGroups(snapshot, grouping);
  const approved = new Set(groups.filter(eligible).flatMap((g) => g.paperIds));
  const docs = new Map(documents.map((doc) => [doc.paperId, doc]));
  if (docs.size !== documents.length) throw Error("AMBIGUOUS_SOURCE");
  const sources = new Map<string, EvidenceRef>();
  for (const candidate of z.array(z.unknown()).max(90).parse(candidates)) {
    const ref = evidenceRef.safeParse(candidate).data;
    if (
      !ref ||
      !approved.has(ref.paperId) ||
      (options.requirePdf && ref.sourceKind !== "pdf_quote")
    )
      continue;
    const source = verifyEvidence(snapshot, docs.get(ref.paperId), ref);
    if (source && (!sources.has(ref.paperId) || source.sourceKind === "pdf_quote"))
      sources.set(ref.paperId, source);
  }
  const work = new Map<string, number>();
  groupWorks(snapshot.papers).forEach(({ members, conflict }, i) => {
    if (!conflict) for (const paper of members) work.set(paper.id, i);
    else for (const paper of members) sources.delete(paper.id);
  });
  const picked = new Set<number>();
  const covered = new Set<string>();
  const picks: PickReason[] = [];
  while (picks.length < 5) {
    let best: PickReason | undefined;
    let bestScore = -1;
    for (const paper of snapshot.papers) {
      const source = sources.get(paper.id);
      if (!source || picked.has(work.get(paper.id)!)) continue;
      const questionId = groups.find((group) => group.paperIds.includes(paper.id))!.id;
      const newQuestion = !covered.has(questionId);
      const unreadOrReading = paper.readStatus === "unread" || paper.readStatus === "reading";
      const score =
        (source.sourceKind === "pdf_quote" ? 4 : 0) +
        (newQuestion ? 2 : 0) +
        Number(unreadOrReading);
      if (score > bestScore) {
        bestScore = score;
        best = { source, questionId, newQuestion, unreadOrReading };
      }
    }
    if (!best) break;
    picks.push(best);
    picked.add(work.get(best.source.paperId)!);
    covered.add(best.questionId);
  }
  return {
    selectionDigest: snapshot.selectionDigest,
    groups,
    picks,
    shortfall: 5 - picks.length,
    sources,
  };
}
