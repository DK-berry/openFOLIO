import { z } from "zod";
import { libraryViews } from "@/server/db/schema";
import { body, respond } from "@/server/http";
import { checkLibraryRequest } from "@/server/library-session";
import { countedView, viewInput } from "@/shared/library-views";
import { libraryRevision, listViews, withCount } from "./store";

export async function HEAD(request: Request) {
  return (
    checkLibraryRequest(request) ??
    respond(
      z.string(),
      async (repo) =>
        new Response(null, {
          headers: {
            "Cache-Control": "no-store",
            "X-Library-Revision": libraryRevision(repo),
          },
        }),
    )
  );
}

export async function GET(request: Request) {
  const rejected = checkLibraryRequest(request);
  if (rejected) return rejected;
  const response = await respond(countedView.array(), listViews);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function POST(request: Request) {
  return (
    checkLibraryRequest(request) ??
    respond(
      countedView,
      async (repo) => {
        const { name, criteria } = await body(request, viewInput, 8192);
        const { id, createdAt, updatedAt } = repo.db
          .insert(libraryViews)
          .values({ name, criteriaJson: JSON.stringify(criteria) })
          .returning()
          .get();
        return withCount(repo, { id, name, createdAt, updatedAt, criteria });
      },
      201,
    )
  );
}
