import { diagnosticSnapshot } from "@/server/diagnostics";
import { checkLibraryRequest } from "@/server/library-session";

export function GET(request: Request) {
  const denied = checkLibraryRequest(request);
  if (denied) return denied;
  return Response.json(diagnosticSnapshot(), {
    headers: { "Cache-Control": "no-store" },
  });
}
