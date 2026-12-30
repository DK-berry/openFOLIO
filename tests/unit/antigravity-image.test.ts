import { expect, it } from "vitest";
import { antigravityImage, UnsupportedImageInput } from "@/server/desktop/antigravity-image";

function setup() {
  const image = { mimeType: "image/png" as const, bytes: Buffer.from("synthetic") };
  const client = antigravityImage({ mode: "agy", model: "selected", effort: "low" }, "sample only", image);
  const receive = (event: object) => client.receive(JSON.stringify(event), "/isolated");
  const reply = (id: number, result: object) => receive({ id, result });
  const start = JSON.parse(client.start());
  const initialize = (enabled?: boolean) => reply(1, {
    protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: enabled } },
  });
  return { client, start, initialize, reply, receive, image };
}

it("keeps a single image in memory until sandbox mode, the requested model and effort are confirmed", () => {
  const { client, start, initialize, reply, receive, image } = setup();
  expect(start.params.clientCapabilities).toEqual({});
  expect(JSON.parse(initialize(true)!)).toMatchObject({ method: "session/new", params: { cwd: "/isolated", mcpServers: [] } });
  const configOptions: { id: string; currentValue: string }[] = [];
  let next = reply(2, { sessionId: "local" });
  for (const [id, currentValue] of [["mode", "plan"], ["model", "selected"], ["thought_level", "low"]]) {
    expect(JSON.parse(next!)).toMatchObject({
      method: "session/set_config_option", params: { sessionId: "local", configId: id, value: currentValue },
    });
    expect(next).not.toContain("sample only");
    configOptions.push({ id, currentValue });
    next = reply(2 + configOptions.length, { configOptions });
  }
  expect(JSON.parse(next!).params).toEqual({
    sessionId: "local", prompt: [
      { type: "text", text: "sample only" },
      { type: "image", mimeType: "image/png", data: image.bytes.toString("base64") },
    ],
  });
  for (const sessionId of ["other", "local"]) {
    receive({ method: "session/update", params: { sessionId, update: {
      sessionUpdate: "agent_message_chunk", content: { type: "text", text: sessionId },
    } } });
  }
  expect(reply(6, { stopReason: "end_turn" })).toBeNull();
  expect(client.result()).toBe("local");
});

it("distinguishes unavailable image input, missing evidence and unconfirmed settings", () => {
  expect(() => setup().initialize(false)).toThrow(UnsupportedImageInput);
  expect(() => setup().initialize()).toThrow("Image capability unknown");
  const { initialize, reply } = setup();
  initialize(true);
  reply(2, { sessionId: "local" });
  expect(() => reply(3, { configOptions: [{ id: "mode", currentValue: "auto" }] })).toThrow("not confirmed");
});

it("does not grant permissions, run tools or accept partial output", () => {
  expect(() => setup().receive({ id: 9, method: "session/request_permission" })).toThrow("blocked");
  expect(() => setup().receive({ method: "session/update", params: { update: { sessionUpdate: "tool_call" } } })).toThrow("blocked");
  expect(() => setup().client.result()).toThrow("Missing");
});
