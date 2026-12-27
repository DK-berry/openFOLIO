import { outputContext } from "@/i18n/server/request";
import { chatHistoryV7, chatTurnV7 } from "@/shared/steward-v7";
import { directionHistory, recoveredDirections } from "@/server/ai/direction-review";
import { cancelDirectionReviews, startRun } from "@/server/ai/orchestrator";
import { modelEndpointRef } from "@/shared/model-routing";
import { z } from "zod";
import { id } from "@/shared";
import {
  chatHistory,
  chatInput,
  chatTurn,
  clearedChat,
  type ChatEvent,
  type ChatTurn,
} from "@/components/steward/chat-contract";
import { createSteward, StewardTurnConflict } from "@/server/ai/steward";
import { body, failure, respond, parse } from "@/server/http";
import { checkBrowserLibrary } from "@/server/library-session";

export const runtime = "nodejs";

const turnInput = chatInput.extend({
  version: z.literal(7).optional(),
  channel: modelEndpointRef.shape.channel.optional(),
  effort: modelEndpointRef.shape.effort,
  conversationId: id.optional(),
  focusedPaperId: id.optional(),
});

function conversation(request: Request) {
  return {
    conversationId: parse(
      id.optional(),
      new URL(request.url).searchParams.get("conversationId") ?? undefined,
    ),
  };
}

export async function GET(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  const response = await history(request);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function history(request: Request) {
  if (
    new URL(request.url).searchParams.get("version") === "7" ||
    request.headers.get("x-folio-events") === "v7"
  ) {
    return respond(chatHistoryV7, (repo) => {
      const scope = conversation(request);
      const history = createSteward(repo, scope).history();
      const completed = repo.client
        .prepare(`SELECT r.id AS runId,r.turn_id AS turnId,t.result_json AS result
        FROM steward_runs r JOIN steward_turns t USING(conversation_id,turn_id)
        WHERE r.conversation_id=? AND r.state IN ('done','failed','cancelled') AND t.result_json IS NOT NULL
        ORDER BY r.rowid DESC LIMIT 100`)
        .all(scope.conversationId ?? "local") as {
        runId: string;
        turnId: string;
        result: string;
      }[];
      const turns = completed.reverse().flatMap(({ runId, turnId, result }) => {
        const turn = chatTurnV7.safeParse(JSON.parse(result)).data;
        if (!turn) return [];
        const reviews = turn.toolActivities?.some(
          ({ tool }) => tool === "update_library_paper" || tool === "recalibrate_relevance",
        ) ? directionHistory(repo, runId) : {};
        return [{ runId, turnId, turn: { ...turn, ...reviews, toolCalls: [], uiActions: [] } }];
      });
      return {
        ...history,
        turns,
        recoveredDirections: recoveredDirections(repo, scope.conversationId ?? "local"),
        messages: history.messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({ ...m, toolName: null, toolInput: null, toolResult: null })),
      };
    });
  }
  return respond(chatHistory, (repo) =>
    createSteward(repo, conversation(request)).history(),
  );
}

function streamingResponse(
  request: Request,
  mediaType: "text/event-stream" | "application/x-ndjson",
  turn: (signal: AbortSignal, emit: (event: ChatEvent) => void) => Promise<ChatTurn>,
) {
  const encoder = new TextEncoder();
  const disconnect = new AbortController();
  const signal = AbortSignal.any([request.signal, disconnect.signal]);
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: ChatEvent) => {
        if (cancelled || request.signal.aborted) return;
        const json = JSON.stringify(event);
        controller.enqueue(
          encoder.encode(
            mediaType === "text/event-stream"
              ? `event: ${event.type}\ndata: ${json}\n\n`
              : json + "\n",
          ),
        );
      };
      try {
        const result = chatTurn.parse(await turn(signal, emit));
        if (result.modelInfo?.executionMode === "error")
          emit({
            type: "error",
            turn: result,
            reason: result.modelInfo.errorReason ?? "回复失败",
          });
        else emit({ type: "done", turn: result });
      } catch (error) {
        emit({
          type: "error",
          reason:
            error instanceof StewardTurnConflict ? error.message : "本地数据暂时不可用",
        });
      } finally {
        if (!cancelled) controller.close();
      }
    },
    cancel() {
      cancelled = true;
      disconnect.abort();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": mediaType + "; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      Vary: "Accept",
    },
  });
}

export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  const accept = request.headers
    .get("accept")
    ?.split(",")
    .filter((value) => !/;\s*q=0(?:\.0*)?\s*$/.test(value))
    .map((value) => value.split(";")[0].trim());
  let liveResponse: Response | undefined;
  let conflict: Response | undefined;
  const json = await respond(chatTurn.nullable(), async (repo) => {
    const {
      version,
      channel,
      effort,
      message,
      conversationId,
      focusedPaperId,
      paperContext,
      provider,
      model,
      stream,
      turnId,
    } = await body(request, turnInput, 128_000);
    const paper = focusedPaperId
      ? (repo.getRadar(focusedPaperId) ?? repo.getPaper(focusedPaperId))
      : undefined;
    if (focusedPaperId && !paper) return;
    const focused = paper
      ? {
          id: paper.id,
          title: paper.title,
          abstract: paper.abstract,
          externalUrl: paper.externalUrl,
          year: paper.publishedAt?.slice(0, 4),
          venue: "venueFullName" in paper ? paper.venueFullName : null,
          aiTldr: "aiTldr" in paper ? paper.aiTldr : paper.briefMd,
          aiTransferNote:
            "aiTransferNote" in paper ? paper.aiTransferNote : paper.transferMd,
        }
      : paperContext;
    const steward = createSteward(repo, { conversationId });
    const options = { output: outputContext(request), paperContext: focused, provider, model, turnId, channel, effort };
    if (version === 7 || request.headers.get("x-folio-events") === "v7") {
      liveResponse = startRun(repo, request, message, conversationId, options);
      return null;
    }
    const sse = accept?.includes("text/event-stream");
    if (sse || stream || accept?.includes("application/x-ndjson")) {
      liveResponse = streamingResponse(
        request,
        sse ? "text/event-stream" : "application/x-ndjson",
        (signal, onEvent) => steward.turn(message, { ...options, signal, onEvent }),
      );
      return null;
    }
    try {
      return await steward.turn(message, {
        ...options,
        signal: request.signal,
      });
    } catch (error) {
      if (!(error instanceof StewardTurnConflict)) throw error;
      conflict = failure(409, "CONFLICT", error.message);
      return null;
    }
  });
  return liveResponse ?? conflict ?? json;
}

export async function DELETE(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(clearedChat, (repo) => {
    const scope = conversation(request);
    cancelDirectionReviews(repo, scope.conversationId ?? "local");
    return createSteward(repo, scope).clear();
  });
}
