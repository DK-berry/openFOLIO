import { checkBrowserLibrary } from "@/server/library-session";
import { getId, respond, type Context } from "@/server/http";
import { jobProgress } from "@/shared";
import { cancelJob } from "@/server/pipeline/job-runner";

export async function POST(request: Request, context: Context) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(jobProgress, async (repo) =>
    cancelJob(repo, await getId(context)),
  );
}
