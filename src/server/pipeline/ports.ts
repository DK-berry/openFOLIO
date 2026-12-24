export { enqueueRadarSync, enqueueBackfill } from "./job-runner";
export {
  registerRadarHooks,
  type RadarHooks,
  type ScholarWork,
} from "../connectors/registry";
export type { BackfillInput } from "./backfill";
export type { SyncInput } from "./radar-sync";
export type { HarvestedScholar } from "@/shared/v4";
