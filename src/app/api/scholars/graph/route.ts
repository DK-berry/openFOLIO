import { checkBrowserLibrary } from "@/server/library-session";
import { scholarGraphResponse } from "@/shared/v4";
import { failure, respond } from "@/server/http";
import { repository } from "@/server/db";
import { recordDiagnostic } from "@/server/diagnostics";
import {
  getScholarGraph,
  getScholarGraphSnapshot,
  rebuildScholarEdges,
} from "@/server/social/graph";

export async function GET(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  const started = performance.now();
  try {
    const { json } = await getScholarGraphSnapshot(repository());
    return new Response(json, {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  } catch {
    recordDiagnostic("api-failure", performance.now() - started);
    return failure(500, "INTERNAL_ERROR", "本地数据暂时不可用");
  }
}

export async function POST(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(scholarGraphResponse, async (repo) => {
    await rebuildScholarEdges(repo, { includeRemote: true });
    return getScholarGraph(repo);
  });
}
