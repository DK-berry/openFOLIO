import { qaStreamEventSchema, type QaStreamEvent } from "@/shared/qa-stream";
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
  stream: z.boolean().optional(),
});

export function POST(request: Request, context: Context) {
  return respond(qaResultSchema, async (repo) => {
    const paperId = await getId(context);
    const paper = repo.getPaper(paperId);
    if (!paper) return;
    const checkCancelled = () => {
      if (request.signal.aborted) throw new InvalidInput("请求已取消", undefined, 499);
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
    const start = {
      ...input,
      paper,
      parsed: readParsedDocument(paper),
      profile: contextProfile(repo),
    };
    const commit = (result: z.infer<typeof qaResultSchema>, signal: AbortSignal) => {
      const id = crypto.randomUUID();
      signal.throwIfAborted();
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
                "event: " + data.type + "\ndata: " + JSON.stringify(data) + "\n\n",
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
          } catch {
            if (!signal.aborted)
              send({
                type: "error",
                code: "QA_FAILED",
                message: "回答未完成，请稍后重试。",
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
