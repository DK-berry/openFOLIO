import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { respond, body } from "@/server/http";
import { jobTicket } from "@/shared";
import {
  runRadarSync,
  syncInput,
  syncResult,
} from "@/server/pipeline/radar-sync";
import { enqueueRadarSync } from "@/server/pipeline/ports";

const requestInput = syncInput.refine(
  (input) => !(input.year && input.stream === "latest"),
  "年份查询仅适用于补档",
);
export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    z.union([jobTicket, syncResult]),
    async (repo) => {
      const input = await body(request, requestInput, 256 * 1024);
      if (input.candidates || input.async === false) return runRadarSync(input);
      return enqueueRadarSync(repo, input);
    },
    (result) => ("jobId" in result ? 202 : 200),
  );
}
