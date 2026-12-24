import { resolve } from "node:path";
import { repository } from "@/server/db";
import { getDownloadsBridgeStatus } from "@/server/publishers/downloads-bridge";
import { connectorHeaders, connectorOptions, rejectedOrigin } from "../cors";

export function GET(request: Request) {
  const { allowed, headers } = connectorHeaders(request, "GET");
  if (!allowed) return rejectedOrigin(headers);
  const { pendingPaperCount, watching } =
    getDownloadsBridgeStatus(repository());
  return Response.json(
    {
      ok: true,
      app: "folio",
      pendingPaperCount,
      downloadsWatching: watching,
      extensionDir: resolve(process.cwd(), "extensions/folio-connector"),
    },
    { headers },
  );
}

export function OPTIONS(request: Request) {
  return connectorOptions(request, "GET");
}
