import { isPersonalDiscovery } from "@/server/seed/bootstrap";
import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { respond, body, failure } from "@/server/http";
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
      // Explicit venue sweeps, backfills and supplied candidates have their own
      // selection rules. Only the general personal feed needs an active interest.
      if (
        !input.year && input.stream !== "backfill" && !input.candidates &&
        !input.venueIds?.length && isPersonalDiscovery(repo) &&
        !repo.listDirections().some((d) => d.enabled)
      ) {
        return failure(409, "CONFLICT", "请先在研究方向中启用一个方向，再拉取最新论文。", undefined, "DIRECTION_REQUIRED");
      }
      if (input.candidates || input.async === false) return runRadarSync(input);
      return enqueueRadarSync(repo, input);
    },
    (result) => ("jobId" in result ? 202 : 200),
  );
}
