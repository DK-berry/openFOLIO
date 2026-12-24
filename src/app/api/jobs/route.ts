import { safeDownloadJob } from "@/server/pipeline/pdf";
import { desc } from "drizzle-orm";
import { job, jobProgress } from "@/shared";
import { jobs } from "@/server/db/schema";
import { activeJobs, projectJob } from "@/server/pipeline/job-runner";
import { respond } from "@/server/http";

export function GET(request?: Request) {
  if (request && new URL(request.url).searchParams.get("active") === "1")
    return respond(jobProgress.array(), activeJobs);
  return respond(job.array(), ({ db }) =>
    db
      .select()
      .from(jobs)
      .orderBy(desc(jobs.createdAt))
      .limit(50)
      .all()
      .map((row) => {
        if (row.kind === "download") return safeDownloadJob(row);
        const progress = projectJob(row);
        return progress ? { ...row, payload: { progress } } : row;
      }),
  );
}
