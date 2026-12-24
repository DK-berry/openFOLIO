import { scholarGraphResponse } from "@/shared/v4";
import { failure, respond } from "@/server/http";
import { repository } from "@/server/db";
import {
  getScholarGraph,
  getScholarGraphSnapshot,
  rebuildScholarEdges,
} from "@/server/social/graph";

export async function GET() {
  try {
    const { json } = await getScholarGraphSnapshot(repository());
    return new Response(json, {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  } catch (error) {
    console.error("Folio scholar graph read failed", error);
    return failure(500, "INTERNAL_ERROR", "本地数据暂时不可用");
  }
}

export function POST() {
  return respond(scholarGraphResponse, async (repo) => {
    await rebuildScholarEdges(repo, { includeRemote: true });
    return getScholarGraph(repo);
  });
}
