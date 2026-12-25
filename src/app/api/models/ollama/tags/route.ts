import { listOllamaModels } from "@/server/desktop/accounts";
export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    const models = await listOllamaModels(
      AbortSignal.any([request.signal, AbortSignal.timeout(1200)]),
    );
    return Response.json({ reachable: true, models }, { headers });
  } catch {
    return Response.json({ reachable: false, models: [] }, { headers });
  }
}
