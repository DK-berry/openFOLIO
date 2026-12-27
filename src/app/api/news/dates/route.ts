import { checkBrowserLibrary } from "@/server/library-session";
import { newsArchiveDate } from "@/shared/v5";
import { respond } from "@/server/http";
import { readNewsDates } from "@/server/news";

export async function GET(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(newsArchiveDate.array(), readNewsDates);
}
