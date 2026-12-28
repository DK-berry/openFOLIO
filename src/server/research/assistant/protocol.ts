import { createRequest, decisionRequest } from "../work/store";
import { researchRequestV2 } from "@/shared/research-assistant-v2";
import { researchSnapshot } from "@/shared/research-work-v2";
import { researchDecision } from "@/shared/research-decisions-v2";

// Only the future HTTP adapter needs the legacy store. The local workflow
// modules never import this file or dispatch a job on the basis of its shape.
export function workProtocol(header: string | null) {
  if (header === null || header === "1")
    return { v: 1, create: createRequest, decision: decisionRequest } as const;
  if (header === "2")
    return { v: 2, create: researchRequestV2, decision: researchDecision } as const;
  throw Error("UNSUPPORTED_WORK_VERSION");
}

export function readSnapshot(projection: unknown, now: number) {
  const snapshot = researchSnapshot.parse(projection);
  snapshot.openGates = snapshot.openGates.filter(
    (g) => Number.isSafeInteger(now) && now < Date.parse(g.expiresAt),
  );
  return snapshot;
}
