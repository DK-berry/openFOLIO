import { outputContext } from "@/i18n/server/request";
import { localEndpoint } from "@/server/research/work/http";
import { echo, echoRequest } from "@/server/reader-companion/echo";

export async function GET(request: Request) {
  // Echo returns exact source excerpts, never translations of other papers.
  const output = outputContext(request);
  const response = await localEndpoint(request, (repo) =>
    echo(repo, echoRequest.parse(Object.fromEntries(new URL(request.url).searchParams)), output),
  );
  response.headers.set("Content-Language", output.locale);
  return response;
}
