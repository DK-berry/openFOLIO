import { body } from "@/server/http";
import { localEndpoint } from "@/server/research/work/http";
import { glance, glanceRequest } from "@/server/reader-companion/glance";

export async function POST(request: Request) {
  return localEndpoint(request, async (repo) =>
    glance(repo, await body(request, glanceRequest, 16_384)),
  );
}
