import { newsPreferenceProfile } from "@/shared/v5";
import { respond } from "@/server/http";
import { newsInteractions } from "@/server/db/schema";
import { getNewsPreferences } from "@/server/news/personalization";

export function GET() {
  return respond(newsPreferenceProfile, getNewsPreferences);
}
export function DELETE() {
  return respond(newsPreferenceProfile, (repo) => {
    repo.db.delete(newsInteractions).run();
    return getNewsPreferences(repo);
  });
}
