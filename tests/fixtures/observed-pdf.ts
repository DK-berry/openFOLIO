import type { Paper } from "@/shared";
import { replacementToken } from "@/shared/pdf-access";

export function observedOptions(paper: Paper) {
  if (!paper.pdfPath) return { preservePdf: false };
  const token = replacementToken(paper);
  if (!token) throw Error("Unversioned test attachment");
  return { preservePdf: false, replacePdf: token };
}
