import { id } from "@/shared/domain";
import { matrixRow } from "@/shared/v4";
import { body, parse, respond } from "@/server/http";
import {
  matrixPatchInput,
  updateMatrixRow,
} from "@/server/synthesis";

type Context = RouteContext<"/api/matrix/[paperId]">;

export function PATCH(request: Request, context: Context) {
  return respond(matrixRow, async (repo) => {
    const paperId = parse(id, (await context.params).paperId);
    const patch = await body(request, matrixPatchInput, 16384);
    return updateMatrixRow(repo, paperId, patch);
  });
}
