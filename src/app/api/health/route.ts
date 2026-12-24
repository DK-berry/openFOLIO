import { respond } from "@/server/http";
import { health } from "@/shared";
export function GET() {
  return respond(health, (repo) => {
    repo.health();
    return { ok: true as const, database: "sqlite" as const };
  });
}
