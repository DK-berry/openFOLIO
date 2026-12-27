import { outputContext } from "@/i18n/server/request";
import { z } from "zod";
import { generateCaption } from "@/server/gallery/captions";
import { getId, optionalJson, type Context } from "@/server/http";
import { localEndpoint } from "@/server/research/work/http";

const schema = z.strictObject({ force: z.boolean().optional() });

export async function POST(request: Request, context: Context) {
  const output = outputContext(request);
  return localEndpoint(request, async (repo) =>
    generateCaption(repo, await getId(context), request.signal, await optionalJson(request, schema, 1024), output),
  );
}
