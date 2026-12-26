import { z } from "zod";
import { checkLibraryRequest } from "@/server/library-session";
import { body, endpoint } from "@/server/v7-http";
import {
  contextFor,
  editDesk,
  presentationEntry,
  snapshot,
} from "@/server/db/desk";
import { deskMutation } from "@/shared/desk";

export function GET(request: Request) {
  return (
    checkLibraryRequest(request) ??
    endpoint((repo) => {
      const item = request.headers.get("X-Folio-Audience");
      if (item !== null) return presentationEntry(repo, z.uuid().parse(item));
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
      const { revision, change } = await body(request, deskMutation, 24576);
      return editDesk(repo, revision, change);
    })
  );
}
