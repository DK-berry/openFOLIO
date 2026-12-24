import { pulseResponse } from "@/shared/v3";
import { body, respond } from "@/server/http";
import { refreshInput, refreshPulse } from "@/server/pulse";
import { registerV3SocialAndPulseHooks } from "@/server/social";

export function POST(request: Request) {
  return respond(pulseResponse, async (repo) => {
    const input =
      request.body && request.headers.get("content-length") !== "0"
        ? await body(request, refreshInput, 4096)
        : {};
    registerV3SocialAndPulseHooks(repo);
    return refreshPulse(repo, input);
  });
}
