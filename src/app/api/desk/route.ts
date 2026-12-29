import { z } from "zod";
import { checkLibraryRequest } from "@/server/library-session";
import { body, endpoint } from "@/server/v7-http";
import {
  contextFor,
  editDesk,
  presentationEntry,
  snapshot,
} from "@/server/db/desk";
import { readTemporarySessionHeader } from "@/server/interests/store";
import { boardSlide } from "@/server/desk/board";
import { deskMutation, slideId } from "@/shared/desk";
import { id } from "@/shared/domain";

// Resolve display fields from the current library, never trust a client URL.
const mutation = z.union([
  deskMutation,
  deskMutation.extend({
    change: z.strictObject({
      action: z.literal("add"),
      source: z.strictObject({
        paperId: id,
        clipId: id,
        imageUrl: z.string().max(1024).optional(),
        page: z.int().positive().optional(),
        captionZh: z.string().max(2000).optional(),
      }),
    }),
  }),
]);

export function GET(request: Request) {
  return (
    checkLibraryRequest(request) ??
    endpoint((repo) => {
      const item = request.headers.get("X-Folio-Audience");
      if (item !== null) {
        if (request.headers.get("X-Folio-Board") === "1")
          return boardSlide(repo, slideId.parse(item));
        return presentationEntry(repo, z.uuid().parse(item));
      }
      return repo.client.transaction(() => snapshot(repo))();
    })
  );
}

export function POST(request: Request) {
  return (
    checkLibraryRequest(request) ??
    endpoint(async (repo) => {
      const { id } = await body(request, z.strictObject({ id: z.uuid() }), 256);
      return contextFor(repo, id);
    })
  );
}

export function PATCH(request: Request) {
  return (
    checkLibraryRequest(request) ??
    endpoint(async (repo) => {
      const { revision, change } = await body(request, mutation, 24576);
      const temporarySessionId = readTemporarySessionHeader(request);
      return editDesk(
        repo,
        revision,
        change,
        temporarySessionId ? { temporarySessionId } : undefined,
      );
    })
  );
}
