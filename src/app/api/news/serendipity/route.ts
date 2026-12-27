import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { body, parse, respond } from "@/server/http";
import {
  getDailySerendipity,
  refreshDailySerendipity,
  serendipityRefreshInput,
  serendipityResponse,
} from "@/server/news/serendipity";

const serendipityQuery = z.object({ day: z.iso.date().optional() });

export async function GET(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(serendipityResponse, (repo) => {
    const query = parse(
      serendipityQuery,
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return getDailySerendipity(repo, { day: query.day });
  });
}

export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(serendipityResponse, async (repo) => {
    const input =
      request.body && request.headers.get("content-length") !== "0"
        ? await body(request, serendipityRefreshInput, 4096)
        : {};
    return refreshDailySerendipity(repo, input);
  });
}
