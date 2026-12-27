import { outputContext } from "@/i18n/server/request";
import { checkBrowserLibrary } from "@/server/library-session";
import { qaStreamEventSchema, type QaStreamEvent } from "@/shared/qa-stream";
import { endpoint } from "@/server/v7-http";
import { contextProfile } from "@/server/ai/research-context";
import { z } from "zod";
import {
  body,
  getId,
  respond,
  InvalidInput,
  type Context,
} from "@/server/http";
import { readParsedDocument } from "@/server/pipeline/pdf";
import {
  answerPaperQuestion,
  qaResultSchema,
  sameAttachment,
} from "@/server/ai/reader";

const qaInputSchema = z.strictObject({
  question: z.string().trim().min(1).max(2000),
  selectedText: z.string().trim().max(4000).optional(),
  selectedPage: z.int().positive().optional(),
  pdfSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  useLlm: z.boolean().optional(),
  stream: z.boolean().optional(),
});

export function POST(request: Request, context: Context) {
  const output = outputContext(request);
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(qaResultSchema, async (repo) => {
    const paperId = await getId(context);
    const paper = repo.getPaper(paperId);
    if (!paper) return;
    const checkCancelled = () => {
      if (request.signal.aborted)
        throw new InvalidInput("请求已取消", undefined, 499);
    };
    checkCancelled();
    const input = await body(request, qaInputSchema).catch((error) => {
      checkCancelled();
      throw error;
    });
    checkCancelled();
    const streaming =
      input.stream === true ||
      request.headers
        .get("accept")
        ?.split(",")
        .some((part) => {
          const [mime, ...params] = part.trim().toLowerCase().split(";");
          return (
            mime.trim() === "text/event-stream" &&
            !params.some((p) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(p))
          );
        });
    const checkAttachment = () => {
      if (
        (input.pdfSha256 && input.pdfSha256 !== paper.metadata.pdfSha256) ||
        !sameAttachment(paper, repo.getPaper(paperId))
      ) {
        throw new InvalidInput(
          "附件已变更，请重新打开论文后提问",
          undefined,
          409,
          "SOURCE_CHANGED",
        );
      }
    };
    checkAttachment();
    const start = {
      ...input,
      output,
      paper,
      parsed: readParsedDocument(paper),
      profile: contextProfile(repo),
    };
    const commit = (
      result: z.infer<typeof qaResultSchema>,
      signal: AbortSignal,
    ) => {
      const id = crypto.randomUUID();
      signal.throwIfAborted();
      checkAttachment();
      repo.client
        .prepare(
          "INSERT INTO paper_qa_turns(id,paper_id,question,selected_text,selected_page,result_json,created_at) VALUES(?,?,?,?,?,?,?)",
        )
        .run(
          id,
          paperId,
          input.question,
          input.selectedText ?? null,
          input.selectedPage ?? null,
          JSON.stringify(result),
          new Date().toISOString(),
        );
      return id;
    };
    if (!streaming) {
      try {
        request.signal.throwIfAborted();
        const result = qaResultSchema.parse(
          await answerPaperQuestion({ ...start, signal: request.signal }),
        );
        commit(result, request.signal);
        return Response.json(result, { headers: { Vary: "Accept" } });
      } catch (error) {
        if (request.signal.aborted)
          throw new InvalidInput("请求已取消", undefined, 499);
        throw error;
      }
    }
    const disconnect = new AbortController();
    const signal = AbortSignal.any([request.signal, disconnect.signal]);
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(controller) {
          const send = (frame: QaStreamEvent) => {
            signal.throwIfAborted();
            const data = qaStreamEventSchema.parse(frame);
            controller.enqueue(
              encoder.encode(
                "event: " +
                  data.type +
                  "\ndata: " +
                  JSON.stringify(data) +
                  "\n\n",
              ),
            );
          };
          let draft = "";
          try {
            signal.throwIfAborted();
            const result = qaResultSchema.parse(
              await answerPaperQuestion({
                ...start,
                signal,
                onStart: (mode, modelLabel) =>
                  send({
                    type: "meta",
                    mode,
                    modelLabel,
                    startedAt: new Date().toISOString(),
                  }),
                onText: (text) => {
                  draft += text;
                  send({ type: "delta", text });
                },
              }),
            );
            checkAttachment();
            if (draft !== result.answer)
              send({
                type: "delta",
                text: result.answer,
                ...(draft && { reset: true }),
              });
            for (const citation of result.citations)
              send({ type: "citation", citation });
            const turnId = commit(result, signal);
            send({ type: "done", turnId, result });
          } catch (error) {
            if (!signal.aborted)
              send({
                type: "error",
                code: "QA_FAILED",
                message:
                  output.locale === "en-US"
                    ? error instanceof InvalidInput && error.status === 409
                      ? "The attachment changed. Reopen the paper before asking again."
                      : "The answer was interrupted. Please try again."
                    : error instanceof InvalidInput
                      ? error.message
                      : "回答未完成，请稍后重试。",
              });
          } finally {
            if (!disconnect.signal.aborted) controller.close();
          }
        },
        cancel() {
          disconnect.abort();
        },
      }),
      {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store, no-transform",
          "X-Accel-Buffering": "no",
          Vary: "Accept",
        },
      },
    );
  });
}

export function GET(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return endpoint(async (repo) => {
    const paperId = await getId(context);
    if (!repo.getPaper(paperId)) return;
    const rows = repo.client
      .prepare(
        "SELECT id,question,selected_text AS selectedText,selected_page AS selectedPage,created_at AS createdAt,result_json FROM paper_qa_turns WHERE paper_id=? ORDER BY rowid",
      )
      .all(paperId) as { result_json: string; id: string }[];
    return {
      turns: rows.flatMap(({ result_json, ...row }) => {
        try {
          return [
            { ...row, result: qaResultSchema.parse(JSON.parse(result_json)) },
          ];
        } catch {
          // A damaged legacy row must not hide other completed turns.
          return [];
        }
      }),
    };
  });
}
export function DELETE(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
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
