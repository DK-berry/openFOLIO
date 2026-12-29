import { body } from "@/server/http";
import { localEndpoint } from "@/server/research/work/http";
import { readRegions, verifyRegion } from "@/server/reader-regions";
import { regionRequest } from "@/shared/reader-regions";

export async function POST(request: Request) {
  return localEndpoint(request, async (repo) => {
    const q = await body(request, regionRequest, 4096);
    return new URL(request.url).searchParams.has("verify")
      ? verifyRegion(repo, q)
      : readRegions(repo, q, request.signal);
  });
}
