import { body } from "@/server/http";
import { localEndpoint } from "@/server/research/work/http";
import { compare, comparisonRequest } from "@/server/reader-companion/compare";

export async function POST(request: Request) {
  return localEndpoint(request, async (repo) =>
    compare(repo, await body(request, comparisonRequest, 4096), request.signal),
  );
}
