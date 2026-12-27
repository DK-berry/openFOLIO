import { outputContext } from "@/i18n/server/request";
import { z } from "zod";
import { captionBatch } from "@/server/gallery/captions";
import { optionalJson } from "@/server/http";
import { localEndpoint } from "@/server/research/work/http";

const schema = z.strictObject({ limit: z.int().min(1).max(12).optional() });

export async function POST(request: Request) {
  const output = outputContext(request);
  return localEndpoint(request, async (repo) =>
    captionBatch(repo, (await optionalJson(request, schema, 1024))?.limit ?? 8, request.signal, output),
  );
}
