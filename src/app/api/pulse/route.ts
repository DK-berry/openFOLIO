import { outputContext } from "@/i18n/server/request";
import { z } from "zod";
import { pulseResponse } from "@/shared/v3";
import { parse, respond } from "@/server/http";
import { getPulse } from "@/server/pulse";
import { registerV3SocialAndPulseHooks } from "@/server/social";

const query = z.object({
  day: z.iso.date().optional(),
  cachedOnly: z.enum(["0", "1"]).optional(),
});
export function GET(request: Request) {
  const output = outputContext(request);
  return respond(pulseResponse, (repo) => {
    const { day, cachedOnly } = parse(
      query,
      Object.fromEntries(new URL(request.url).searchParams),
    );
    registerV3SocialAndPulseHooks(repo);
    return getPulse(repo, day, cachedOnly === "1", output);
  });
}
