import { checkBrowserLibrary } from "@/server/library-session";
import { parse, respond } from "@/server/http";
import { getNews, newsQuery, newsResponseV6 } from "@/server/news";

export async function GET(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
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
