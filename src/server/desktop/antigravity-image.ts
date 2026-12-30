import type { Selection } from "./runtime";

export class UnsupportedImageInput extends Error {}

// One fresh ACP session, one prompt. The client grants no filesystem, terminal,
// permission or MCP capability. Do not send bytes until the session is ready.
export function antigravityImage(
  choice: Selection,
  text: string,
  image: { mimeType: "image/png" | "image/webp"; bytes: Buffer },
) {
  const settings = [
    { configId: "mode", value: "plan" },
    ...(choice.model ? [{ configId: "model", value: choice.model }] : []),
    { configId: "thought_level", value: choice.effort },
  ];
  let id = 0;
  let sessionId = "";
  let answer = "";
  let finished = false;
  function send(method: string, params: object) {
    return JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n";
  }

  return {
    start() {
      return send("initialize", {
        protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "openFOLIO" },
      });
    },
    receive(line: string, cwd: string) {
      if (!line.trim() || finished) return;
      let event;
      try { event = JSON.parse(line); } catch { throw Error("Invalid ACP response"); }
      if (event.method) {
        const update = event.params?.update;
        if (event.id !== undefined || update?.sessionUpdate?.startsWith("tool_call"))
          throw Error("ACP tool access blocked");
        if (event.method === "session/update" && id === settings.length + 3 &&
          event.params?.sessionId === sessionId && update?.sessionUpdate === "agent_message_chunk" &&
          update.content?.type === "text" && typeof update.content.text === "string") {
          answer += update.content.text;
        }
        return;
      }
      const result = event.result;
      if (event.id !== id || event.error || !result) throw Error("ACP request failed");
      if (id === 1) {
        if (result.protocolVersion !== 1) throw Error("Unknown ACP protocol");
        const supported = result.agentCapabilities?.promptCapabilities?.image;
        if (supported === false) throw new UnsupportedImageInput();
        if (supported !== true) throw Error("Image capability unknown");
        return send("session/new", { cwd, mcpServers: [] });
      }
      if (id === 2) {
        if (typeof result.sessionId !== "string" || !result.sessionId) throw Error("No ACP session");
        sessionId = result.sessionId;
      }
      if (id <= settings.length + 2) {
        const options: { id: string; currentValue: string }[] = result.configOptions ?? [];
        for (const setting of settings.slice(0, id - 2)) {
          if (!options.some((o) => o.id === setting.configId && o.currentValue === setting.value))
            throw Error("ACP selection not confirmed");
        }
        const next = settings[id - 2];
        if (next) return send("session/set_config_option", { sessionId, ...next });
        return send("session/prompt", {
          sessionId,
          prompt: [
            { type: "text", text },
            { type: "image", mimeType: image.mimeType, data: image.bytes.toString("base64") },
          ],
        });
      }
      if (result.stopReason !== "end_turn" || !answer.trim()) throw Error("Incomplete ACP turn");
      finished = true;
      return null;
    },
    result() {
      if (!finished) throw Error("Missing ACP result");
      return answer;
    },
  };
}
