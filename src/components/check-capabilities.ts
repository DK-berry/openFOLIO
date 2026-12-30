import { modelCapabilities } from "@/shared/model-capabilities";
import type { ModelEndpointRef } from "@/shared/model-routing";
import { libraryFetch, request } from "./api";

export async function testTool(
  { channel, model, effort }: ModelEndpointRef,
  controller: AbortController,
  reader?: string,
) {
  const path = "/api/models/capabilities";
  const headers = { "X-Capability-Check": crypto.randomUUID() };
  const { signal } = controller;
  // WebKit can keep the socket open after fetch is aborted. Explicitly stop
  // this operation as well, before the engine sends a second sample.
  function stop() {
    void libraryFetch(path, { method: "DELETE", headers, keepalive: true }).catch(() => {});
  }
  const leave = () => controller.abort();
  window.addEventListener("pagehide", leave);
  signal.addEventListener("abort", stop);
  try {
    return await request(path, modelCapabilities, "POST", { channel, model, effort, reader }, {
      headers, signal, timeoutMs: 50_000,
    });
  } finally {
    signal.removeEventListener("abort", stop);
    window.removeEventListener("pagehide", leave);
  }
}
