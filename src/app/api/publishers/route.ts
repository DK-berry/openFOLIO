import { publisherDirectory } from "@/shared/v5";
import {
  detectSystemBrowsers,
  listPublisherStates,
  savedInstitutions,
} from "@/server/publishers/session";
import { publisherErrorResponse } from "@/server/publishers/route-error";

export function GET() {
  try {
    return Response.json(
      publisherDirectory.parse({
        publishers: listPublisherStates(),
        detectedBrowsers: detectSystemBrowsers().map(
          ({ id, label, available }) => ({ id, label, available }),
        ),
        savedInstitutions: savedInstitutions(),
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return publisherErrorResponse(error);
  }
}
