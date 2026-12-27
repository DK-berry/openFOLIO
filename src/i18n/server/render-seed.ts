import { cache } from "react";
import { headers } from "next/headers";
import { requestState } from "./request";
import type { RenderSeed } from "../core/locale";

export const getRenderSeed = cache(async (): Promise<RenderSeed> => ({
  ...requestState(await headers()),
  nowMs: Date.now(),
}));
