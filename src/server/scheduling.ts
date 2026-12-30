import { existingRepository, type Repository } from "./db";

const runtime = globalThis as typeof globalThis & {
  folioAutomationClocks?: WeakSet<Repository>;
};

export const automationClocks = (runtime.folioAutomationClocks ??= new WeakSet());

// Both news and patrol slots run on this library's automation clock.
// Preserve the stored schedule and the JSON understood by older clients.
export function withSchedulingState(response: Response) {
  const repo = existingRepository();
  if (!repo || !automationClocks.has(repo) ||
      repo.client.prepare("SELECT 1 FROM workspace_state WHERE jobs_paused=1").get())
    response.headers.set("X-OpenFOLIO-Scheduling", "disabled");
  return response;
}
