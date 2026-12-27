import { updateClip, updateRequest } from "@/server/gallery";
import { body, getId, type Context } from "@/server/http";
import { localEndpoint } from "@/server/research/work/http";

export async function PATCH(request: Request, context: Context) {
  return localEndpoint(request, async (repo) =>
    updateClip(repo, await getId(context), await body(request, updateRequest, 8192)),
  );
}
