import { endpoint } from "@/server/v7-http";
import { contextProfile } from "@/server/ai/research-context";
import { z } from "zod";
import { body, getId, respond, InvalidInput, type Context } from "@/server/http";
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
    if (request.signal.aborted) throw new InvalidInput("请求已取消", undefined, 499);
    const result = await answerPaperQuestion({
      signal: request.signal,
      paper,
      parsed,
      profile: contextProfile(repo),
      question: input.question,
      selectedText: input.selectedText,
      selectedPage: input.selectedPage,
      useLlm: input.useLlm,
    }).catch((e) => {
      if (!request.signal.aborted) throw e;
    });
    if (!result || request.signal.aborted)
      throw new InvalidInput("请求已取消", undefined, 499);
    repo.client
      .prepare(
        "INSERT INTO paper_qa_turns(id,paper_id,question,selected_text,selected_page,result_json,created_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        crypto.randomUUID(),
        paperId,
        input.question,
        input.selectedText ?? null,
        input.selectedPage ?? null,
        JSON.stringify(result),
        new Date().toISOString(),
      );
    return result;
  });
}

export function GET(_request: Request, context: Context) {
  return endpoint(async (repo) => {
    const paperId = await getId(context);
    if (!repo.getPaper(paperId)) return;
    const rows = repo.client
      .prepare(
        "SELECT id,question,selected_text AS selectedText,selected_page AS selectedPage,created_at AS createdAt,result_json FROM paper_qa_turns WHERE paper_id=? ORDER BY rowid",
      )
      .all(paperId) as { result_json: string; id: string }[];
    return {
      turns: rows.map(({ result_json, ...row }) => ({
        ...row,
        result: qaResultSchema.parse(JSON.parse(result_json)),
      })),
    };
  });
}
export function DELETE(_request: Request, context: Context) {
  return endpoint(async (repo) => {
    const id = await getId(context);
    if (!repo.getPaper(id)) return;
    return {
      deleted: repo.client
        .prepare("DELETE FROM paper_qa_turns WHERE paper_id=?")
        .run(id).changes,
    };
  });
}
