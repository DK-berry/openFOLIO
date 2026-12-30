import { eq } from "drizzle-orm";
import { shanghaiDay } from "@/server/db";
import { dailySerendipity } from "@/server/db/schema";
import { endpoint } from "@/server/v7-http";
import { checkLibraryRequest } from "@/server/library-session";
import { todayPreview } from "@/shared/today";

export async function GET(request: Request) {
  const denied = checkLibraryRequest(request);
  if (denied) return denied;
  return endpoint((repo) => {
    const day = shanghaiDay();
    const [first] = repo.radarFeed.page(
      { stream: "latest", status: "new", curated: true },
      1,
    ).items;
    const fetched = first && Date.parse(first.fetchedAt);
    // Pulse can generate a missing pick online. Preview only its cached title.
    const daily = repo.db
      .select({ title: dailySerendipity.title })
      .from(dailySerendipity)
      .where(eq(dailySerendipity.day, day))
      .get();
    return todayPreview.parse({
      day,
      next: first
        ? {
            title: first.title,
            arrivedToday:
              Number.isFinite(fetched) && shanghaiDay(fetched) === day,
          }
        : null,
      dailyTitle: daily?.title ?? null,
    });
  });
}
