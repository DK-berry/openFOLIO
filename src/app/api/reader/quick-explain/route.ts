import { outputContext } from "@/i18n/server/request";
import { body } from "@/server/http";
import { localEndpoint } from "@/server/research/work/http";
import { explain, explainRequest } from "@/server/reader-companion/explain";

export async function POST(request: Request) {
  const output = outputContext(request);
  return localEndpoint(request, async (repo) =>
    explain(repo, await body(request, explainRequest, 64 * 1024), request.signal, output),
  );
}
