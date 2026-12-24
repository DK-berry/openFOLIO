import { respond } from "@/server/http";
import { venueCoverageResponse } from "@/shared";
import { venueReport } from "@/server/pipeline/coverage";

export function GET() {
  return respond(venueCoverageResponse, venueReport);
}
