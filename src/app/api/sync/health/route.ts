import { collectSyncHealth } from "@/server/sync-health-snapshot";

export const runtime = "nodejs";
export async function GET() {
  const result = await collectSyncHealth();
  if (!result)
    return Response.json({ error: "同步状态暂不可用" }, { status: 503 });
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
