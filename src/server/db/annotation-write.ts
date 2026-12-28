import type { Highlight } from "@/shared";
import { annotationToken } from "@/shared/pdf-access";
import { InvalidInput } from "../http";
import type { Repository } from "./index";
import { sourceIdentity, verifyAttachment } from "./reading-source";

function changed(): never {
  throw new InvalidInput("无法核对 PDF 版本，标注未保存。请刷新后重新选择。", undefined, 409, "SOURCE_CHANGED");
}

export async function writeAnnotation(
  repo: Repository,
  paperId: string,
  { attachment, page }: { attachment?: string; page: number },
  insert: (tx: Pick<Repository["db"], "insert">) => Highlight,
) {
  const paper = repo.getPaper(paperId);
  if (!paper || !attachment || attachment !== annotationToken(paper)) changed();
  const digest = paper.metadata.pdfSha256;
  if (typeof digest !== "string") changed();
  const identity = sourceIdentity(paper.pdfPath) ?? changed();
  await verifyAttachment(paper, digest, page).catch(changed);

  // Serialize with PDF publication. Hashing and uploads stay outside the
  // lock, but neither the generation nor the verified file may have changed.
  return repo.db.transaction((tx) => {
    const current = repo.getPaper(paperId);
    if (!current || current.pdfPath !== paper.pdfPath || attachment !== annotationToken(current) ||
        identity !== sourceIdentity(current.pdfPath) ||
        (typeof current.metadata.pageCount === "number" && page > current.metadata.pageCount))
      changed();
    return insert(tx);
  }, { behavior: "immediate" });
}
