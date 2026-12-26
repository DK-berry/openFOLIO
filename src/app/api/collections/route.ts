import { checkBrowserLibrary, checkLookup, librarySession } from "@/server/library-session";
import { body, respond } from "@/server/http";
import {
  paperCollectionInput,
  paperCollectionList,
  paperCollection,
} from "@/shared";
import { addCollection, listCollections } from "./store";

export function HEAD() {
  return new Response(null, {
    headers: { "X-Library-Session": librarySession, "Cache-Control": "no-store" },
  });
}

export async function GET(request?: Request) {
  const rejected = request && checkLookup(request);
  if (rejected) return rejected;
  const response = await respond(paperCollectionList, listCollections);
  response.headers.set("X-Library-Session", librarySession);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    paperCollection,
    async (repo) => {
      const { name } = await body(request, paperCollectionInput, 4096);
      return { ...addCollection(repo, name), paperIds: [] };
    },
    201,
  );
}
