import type { WorkItemSnapshotV1 } from "@/shared/work-items-v1";
import { libraryFetch, formatFault, decodeFault } from "../api";

export type WorkItemsListResponse = {
  items: WorkItemSnapshotV1[];
  openGateCount: number;
};

export async function fetchWorkItems(
  signal?: AbortSignal,
): Promise<WorkItemsListResponse> {
  const res = await libraryFetch("/api/work-items", { signal });
  if (res.status === 404) {
    return { items: [], openGateCount: 0 };
  }
  if (!res.ok)
    throw new Error(
      formatFault(decodeFault(res.status, undefined, res.headers)),
    );
  const json = (await res.json()) as Partial<WorkItemsListResponse>;
  const items = Array.isArray(json.items) ? json.items : [];
  const openGateCount =
    typeof json.openGateCount === "number"
      ? json.openGateCount
      : items.reduce((sum, item) => sum + item.openGates.length, 0);
  return { items, openGateCount };
}
