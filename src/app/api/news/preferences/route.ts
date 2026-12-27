import { checkBrowserLibrary } from "@/server/library-session";
import { newsPreferenceProfile } from "@/shared/v5";
import { respond } from "@/server/http";
import { newsInteractions } from "@/server/db/schema";
import { getNewsPreferences } from "@/server/news/personalization";

export async function GET(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(newsPreferenceProfile, getNewsPreferences);
}
export async function DELETE(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(newsPreferenceProfile, (repo) => {
    repo.db.delete(newsInteractions).run();
    return getNewsPreferences(repo);
  });
}
