import { getId, respond, type Context } from "@/server/http";
import { jobProgress } from "@/shared";
import { cancelJob } from "@/server/pipeline/job-runner";

export function POST(_request: Request, context: Context) {
  return respond(jobProgress, async (repo) =>
    cancelJob(repo, await getId(context)),
  );
}
