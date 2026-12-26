import { checkLookup } from "@/server/library-session";
import { respond } from "@/server/http";
import { paperCount } from "@/shared";

export function GET(request?: Request) {
  const rejected = request && checkLookup(request);
  if (rejected) return rejected;
  return respond(paperCount, (repo) => ({ total: repo.countPapers() }));
}
