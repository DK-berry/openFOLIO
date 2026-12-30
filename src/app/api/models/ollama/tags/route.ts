import { ollamaInventory } from "@/server/desktop/accounts";

export async function GET(request: Request) {
  const state = await ollamaInventory(AbortSignal.any([request.signal, AbortSignal.timeout(1200)]));
  return Response.json(state, { headers: { "Cache-Control": "no-store" } });
}
