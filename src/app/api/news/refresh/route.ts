import { body, respond } from "@/server/http";
import {
  newsRefreshInput,
  newsResponseV6,
  NewsSourcesUnavailable,
  readNews,
  refreshDailyNews,
} from "@/server/news";

export function POST(request: Request) {
  let sourcesUnavailable = false;
  return respond(
    newsResponseV6,
    async (repo) => {
      const input =
        request.body && request.headers.get("content-length") !== "0"
          ? await body(request, newsRefreshInput, 4096)
          : {};
      try {
        return await refreshDailyNews(repo, input);
      } catch (error) {
        if (!(error instanceof NewsSourcesUnavailable)) throw error;
        sourcesUnavailable = true;
        return readNews(repo, input.day);
      }
    },
    () => (sourcesUnavailable ? 503 : 200),
  );
}
