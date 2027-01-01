import { checkLibraryRequest } from "@/server/library-session";
import { buildServerRedactedDiagnosticsReport } from "@/server/diagnostics-report";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const denied = checkLibraryRequest(request);
  if (denied) return denied;
  const report = await buildServerRedactedDiagnosticsReport(request);
  return Response.json(report, {
    headers: { "Cache-Control": "no-store" },
  });
}
