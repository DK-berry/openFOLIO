import { getId, respond, type Context } from "@/server/http";
import { jobProgress } from "@/shared";
import { getJob } from "@/server/pipeline/job-runner";

export async function GET(_request: Request, context: Context) {
  const response = await respond(jobProgress, async (repo) =>
    getJob(repo, await getId(context)),
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}
