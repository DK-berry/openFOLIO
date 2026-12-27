import { outputContext } from "@/i18n/server/request";
import { synthesisRequest, synthesisResponse } from "@/shared/v4";
import { body, respond } from "@/server/http";
import { synthesize } from "@/server/synthesis";

export function POST(request: Request) {
  const output = outputContext(request);
  return respond(synthesisResponse, async (repo) => {
    const input = await body(request, synthesisRequest, 32768);
    return synthesize(repo, input, output);
  });
}
