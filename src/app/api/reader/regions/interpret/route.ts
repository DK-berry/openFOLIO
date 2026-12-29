import { outputContext } from "@/i18n/server/request";
import { body } from "@/server/http";
import { localEndpoint } from "@/server/research/work/http";
import { interpret, interpretation, recipient } from "@/server/reader-regions/interpret";

export async function GET(request: Request) {
  return localEndpoint(request, () => ({ recipient: recipient() }));
}

export async function POST(request: Request) {
  return localEndpoint(request, async (repo) =>
    interpret(
      repo,
      await body(request, interpretation, 2_810_000),
      request.signal,
      outputContext(request).locale === "en-US",
    ),
  );
}
