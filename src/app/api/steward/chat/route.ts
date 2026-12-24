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

export const runtime = "nodejs";

const turnInput = chatInput.extend({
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

export function GET(request: Request) {
  return respond(chatHistory, (repo) =>
    createSteward(repo, conversation(request)).history(),
  );
}

function streamingResponse(
  request: Request,
  mediaType: "text/event-stream" | "application/x-ndjson",
  turn: (
    signal: AbortSignal,
    emit: (event: ChatEvent) => void,
  ) => Promise<ChatTurn>,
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
            error instanceof StewardTurnConflict
              ? error.message
              : "本地数据暂时不可用",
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
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      Vary: "Accept",
    },
  });
}

export async function POST(request: Request) {
  const accept = request.headers
    .get("accept")
    ?.split(",")
    .filter((value) => !/;\s*q=0(?:\.0*)?\s*$/.test(value))
    .map((value) => value.split(";")[0].trim());
  let liveResponse: Response | undefined;
  let conflict: Response | undefined;
  const json = await respond(chatTurn.nullable(), async (repo) => {
    const {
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
    const options = { paperContext: focused, provider, model, turnId };
    const sse = accept?.includes("text/event-stream");
    if (sse || stream || accept?.includes("application/x-ndjson")) {
      liveResponse = streamingResponse(
        request,
        sse ? "text/event-stream" : "application/x-ndjson",
        (signal, onEvent) =>
          steward.turn(message, { ...options, signal, onEvent }),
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

export function DELETE(request: Request) {
  return respond(clearedChat, (repo) =>
    createSteward(repo, conversation(request)).clear(),
  );
}
