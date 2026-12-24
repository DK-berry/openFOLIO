import { body, respond } from "@/server/http";
import {
  paperCollectionInput,
  paperCollectionList,
  paperCollection,
} from "@/shared";
import { addCollection, listCollections } from "./store";

export function GET() {
  return respond(paperCollectionList, listCollections);
}

export function POST(request: Request) {
  return respond(
    paperCollection,
    async (repo) => {
      const { name } = await body(request, paperCollectionInput, 4096);
      return { ...addCollection(repo, name), paperIds: [] };
    },
    201,
  );
}
