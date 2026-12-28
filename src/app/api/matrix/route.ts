import { z } from "zod";
import { id } from "@/shared/domain";
import { parse, respond } from "@/server/http";
import { checkedMatrix, matrixListResponse } from "@/server/synthesis";

const query = z.strictObject({
  directionId: id.optional(),
});

export function GET(request: Request) {
  return respond(matrixListResponse, (repo) => {
    const { directionId } = parse(
      query,
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return checkedMatrix(repo, directionId);
  });
}
