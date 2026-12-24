import { parse, respond } from "@/server/http";
import { getNews, newsQuery, newsResponseV6 } from "@/server/news";

export function GET(request: Request) {
  return respond(newsResponseV6, (repo) => {
    const query = parse(
      newsQuery,
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return getNews(repo, {
      day: query.day,
      cachedOnly: query.cachedOnly === "1",
    });
  });
}
