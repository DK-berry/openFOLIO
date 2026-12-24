import { respond, body, parse } from "@/server/http";
import { z } from "zod";
import { id, paper, paperImportance, paperInput, searchQuery } from "@/shared";

import { storedPaperList } from "@/server/db/publication-links";

export function GET(request: Request) {
  return respond(storedPaperList, (repo) => {
    const { q, directionId, importance, sort } = parse(
      searchQuery.extend({
        directionId: id.optional(),
        importance: z
          .enum(["1", "2", "3"])
          .transform(Number)
          .pipe(paperImportance)
          .optional(),
        sort: z.enum(["importance", "saved"]).optional(),
      }),
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return repo.listPapers(q, directionId, importance, sort);
  });
}
export function POST(request: Request) {
  return respond(
    paper,
    async (repo) => repo.addPaper(await body(request, paperInput)),
    201,
  );
}
