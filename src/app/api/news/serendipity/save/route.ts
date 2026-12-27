import { checkBrowserLibrary } from "@/server/library-session";
import { body, respond } from "@/server/http";
import {
  saveSerendipityPaper,
  serendipitySaveInput,
  serendipitySaveResponse,
} from "@/server/news/serendipity";

export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(serendipitySaveResponse, async (repo) => {
    const input =
      request.body && request.headers.get("content-length") !== "0"
        ? await body(request, serendipitySaveInput, 4096)
        : {};
    return saveSerendipityPaper(repo, input) ?? undefined;
  });
}
