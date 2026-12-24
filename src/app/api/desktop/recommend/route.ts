import { recommend } from "@/server/desktop/recommend";
import { z } from "zod";
export async function POST(request: Request) {
  if (!globalThis.openfolio) return new Response(null, { status: 404 });
  const input = z
    .object({ topic: z.string().trim().min(2).max(400) })
    .safeParse(await request.json().catch(() => null));
  if (!input.success) return new Response(null, { status: 400 });
  const stop = new AbortController();
  const signal = AbortSignal.any([request.signal, stop.signal]);
  const stream = new ReadableStream({
    start(controller) {
      const write = (event: string, value: object) => {
        if (!signal.aborted)
          controller.enqueue(
            new TextEncoder().encode(
              "event: " + event + "\ndata: " + JSON.stringify(value) + "\n\n",
            ),
          );
      };
      const started = Date.now();
      const tick = setInterval(
        () => write("tick", { elapsedMs: Date.now() - started }),
        500,
      );
      void recommend(input.data.topic, signal, (value) =>
        write("progress", value),
      )
        .catch(() => write("error", { message: "刊会核验未完成" }))
        .finally(() => {
          clearInterval(tick);
          if (!stop.signal.aborted) controller.close();
        });
    },
    cancel() {
      stop.abort();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      "Content-Encoding": "identity",
    },
  });
}
