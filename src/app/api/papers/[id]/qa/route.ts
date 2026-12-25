import {contextProfile} from "@/server/ai/research-context";
import { z } from "zod";
import { body, getId, respond, type Context } from "@/server/http";
import { readParsedDocument } from "@/server/pipeline/pdf";
import { answerPaperQuestion, qaResultSchema } from "@/server/ai/reader";

const qaInputSchema = z.strictObject({
  question: z.string().trim().min(1).max(2000),
  selectedText: z.string().trim().max(4000).optional(),
  selectedPage: z.int().positive().optional(),
  useLlm: z.boolean().optional(),
});

export function POST(request: Request, context: Context) {
  return respond(qaResultSchema, async (repo) => {
    const paperId = await getId(context);
    const paper = repo.getPaper(paperId);
    if (!paper) return;
    const input = await body(request, qaInputSchema);
    const parsed = readParsedDocument(paper);
    return answerPaperQuestion({
      paper,
      parsed,
      profile: contextProfile(repo),
      question: input.question,
      selectedText: input.selectedText,
      selectedPage: input.selectedPage,
      useLlm: input.useLlm,
    });
  });
}
