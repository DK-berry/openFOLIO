import { respond } from "@/server/http";
import { paperCount } from "@/shared";

export function GET() {
  return respond(paperCount, (repo) => ({ total: repo.countPapers() }));
}
