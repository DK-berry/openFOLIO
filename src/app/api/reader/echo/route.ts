import { localEndpoint } from "@/server/research/work/http";
import { echo, echoRequest } from "@/server/reader-companion/echo";

export async function GET(request: Request) {
  return localEndpoint(request, (repo) =>
    echo(repo, echoRequest.parse(Object.fromEntries(new URL(request.url).searchParams))),
  );
}
