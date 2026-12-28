import type { Repository } from "@/server/db";
import type { Paper } from "@/shared";
import { attachmentIds } from "@/server/papers/attachment-identity";
import { material } from "../work/evidence";
import { attributionOf } from "../work/body-excerpts";
import type { EvidenceRef, RecentSelection } from "@/shared/research-assistant-v2";
import type { PlanView } from "@/shared/plan-http-v2";

// Until the shared heading reader is connected, quarantine the whole class
// affected by its known counterexamples. Never infer an ID from the page here.
export function requiresSharedReader(paper: Paper) {
  const ids = attachmentIds(paper);
  return ids.dois.length > 0 || ids.preprints.length > 0;
}

export async function localCandidates(repo: Repository, frozen: RecentSelection) {
  const candidates: EvidenceRef[] = [];
  const missing: PlanView["gaps"] = [];
  for (const row of frozen.papers) {
    const paper = repo.getPaper(row.id);
    const gap = (reason: PlanView["gaps"][number]["reason"]) =>
      missing.push({ paperId: row.id, reason });
    if (!paper?.pdfPath) {
      gap("no_original");
      continue;
    }
    if (attachmentIds(paper).conflict) {
      gap("identity_conflict");
      continue;
    }
    if (requiresSharedReader(paper)) {
      gap("reader_unavailable");
      continue;
    }
    if (paper.metadata.pdfPageIndexVersion !== 2) {
      gap("index_unknown");
      continue;
    }
    const doc = await material(paper);
    if (!doc.available || doc.stamp !== row.stamp) {
      gap("attachment_changed");
      continue;
    }
    // Offer a complete first-party statement for explicit review. A cached
    // excerpt alone cannot create a card. inspect reopens its physical page.
    let ref: EvidenceRef | undefined;
    for (const [page, quotes] of doc.body()) {
      const quote = [...quotes].find(
        (q) =>
          attributionOf(q) === "current" &&
          /\b(?:we|our|this (?:study|paper|work))\b|我们|本研究|本文/iu.test(q),
      );
      if (!quote) continue;
      ref = {
        sourceKind: "pdf_quote",
        paperId: row.id,
        page,
        quote,
        pdfSha256: String(paper.metadata.pdfSha256),
      };
      break;
    }
    if (ref) candidates.push(ref);
    else gap("no_supported_objective");
  }
  return { candidates, missing };
}
