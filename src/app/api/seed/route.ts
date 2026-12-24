import { respond } from "@/server/http";
import { seedPresetData, seedResult } from "@/server/db/seed";
import { seedScholars } from "@/server/seed/presets";

export function POST(request: Request) {
  return respond(seedResult, (repo) => {
    const result = seedPresetData(repo, new URL(request.url).searchParams.get("catalog") === "1");
    seedScholars(repo);
    return result;
  });
}
