import { copyCurrentArtifact } from "@/components/steward/artifact-copy";
import { afterEach, expect, it, vi } from "vitest";
import { libraryFetch } from "@/components/api";
import { createStewardClient } from "@/components/steward/session";
import { z } from "zod";

afterEach(() => vi.unstubAllGlobals());

function browser() {
  const dataset = { librarySession: "initial" };
  vi.stubGlobal("document", { documentElement: { dataset } });
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  return { dataset, send };
}

const probe = (owner: string) =>
  new Response(null, { headers: { "X-Library-Session": owner } });

it("keeps the page's owner for reads, stream replay and writes, including after a probe", async () => {
  const { send, dataset } = browser();
  const expire = vi.fn();
  const client = createStewardClient("initial", expire);
  const history = "/api/steward/chat?version=7";
  send.mockResolvedValueOnce(Response.json({ messages: [] }))
    .mockResolvedValueOnce(probe("initial"))
    .mockResolvedValueOnce(new Response("stream"))
    .mockResolvedValueOnce(new Response("replay"));
  expect(await client.request(history, z.object({ messages: z.array(z.string()) })))
    .toEqual({ messages: [] });
  const turn = await client.fetch("/api/steward/chat", {
    method: "POST",
    headers: { Accept: "text/event-stream" },
    body: "synthetic",
  });
  expect(await turn.text()).toBe("stream");
  const replay = await client.fetch("/api/steward/runs/sample/events?after=2");
  expect(await replay.text()).toBe("replay");
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    history, "/api/collections", "/api/steward/chat", "/api/steward/runs/sample/events?after=2",
  ]);
  for (const index of [0, 2, 3]) {
    const init = send.mock.calls[index][1];
    expect(new Headers(init?.headers).get("X-Library-Session")).toBe("initial");
    expect(init).toMatchObject({ cache: "no-store", redirect: "error" });
  }
  expect(new Headers(send.mock.calls[2][1]?.headers).get("Accept")).toBe("text/event-stream");
  dataset.librarySession = "other";
  await expect(client.fetch(history)).rejects.toThrow("刷新");
  expect(send).toHaveBeenCalledTimes(4);
  expect(expire).toHaveBeenCalledOnce();
});

it("aborts pending work on a server rejection and never retries against the new library", async () => {
  const { send } = browser();
  const expire = vi.fn();
  const client = createStewardClient("initial", expire);
  send.mockResolvedValueOnce(new Response("stream"))
    .mockResolvedValueOnce(probe("initial"))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  await client.fetch("/api/steward/runs/sample/events", { signal: new AbortController().signal });
  const confirm = () => client.request(
    "/api/steward/runs/sample/confirm", z.unknown(), "POST", { decision: "approve" },
  );
  await expect(confirm()).rejects.toThrow("刷新");
  expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await expect(confirm()).rejects.toThrow("刷新");
  expect(expire).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledTimes(3);
});

it("does not submit an old approval if the page changes while its check is in flight", async () => {
  const { send, dataset } = browser();
  const pending = Promise.withResolvers<Response>();
  send.mockReturnValueOnce(pending.promise);
  const client = createStewardClient("initial", vi.fn());
  const approval = client.fetch("/api/steward/runs/sample/confirm", {
    method: "POST",
    body: "synthetic",
  });
  dataset.librarySession = "other";
  pending.resolve(probe("initial"));
  await expect(approval).rejects.toThrow("刷新");
  expect(send).toHaveBeenCalledOnce();
  expect(client.signal.aborted).toBe(true);
});

it("discards late JSON so an expired conversation cannot refill its cache", async () => {
  const { send } = browser();
  const started = Promise.withResolvers<void>();
  const body = Promise.withResolvers<string>();
  const client = createStewardClient("initial", vi.fn());
  const response = new Response();
  vi.spyOn(response, "text").mockImplementation(() => {
    started.resolve();
    return body.promise;
  });
  send.mockResolvedValueOnce(response).mockResolvedValueOnce(probe("other"));
  const history = client.request("/api/steward/chat?version=7", z.unknown());
  await started.promise;
  await expect(client.fetch("/api/steward/chat", { method: "DELETE" })).rejects.toThrow("刷新");
  body.resolve('{"messages":[]}');
  await expect(history).rejects.toThrow("刷新");
});

it("sends only a bodyless probe when the steward's port now serves another library", async () => {
  const { send } = browser();
  send.mockResolvedValue(probe("other"));
  const actions = [
    ["POST", "chat"],
    ["DELETE", "chat"],
    ["POST", "runs/sample/confirm"],
    ["POST", "runs/sample/cancel"],
    ["POST", "runs/sample/undo"],
    ["PATCH", "artifacts/sample"],
    ["DELETE", "artifacts/sample"],
    ["POST", "artifacts/sample/save-note"],
  ];
  for (const [method, action] of actions) {
    await expect(libraryFetch("/api/steward/" + action, {
      method, body: "synthetic",
    })).rejects.toThrow("刷新");
  }
  expect(send).toHaveBeenCalledTimes(actions.length);
  for (const [path, init] of send.mock.calls) {
    expect(path).toBe("/api/collections");
    expect(init).toMatchObject({ method: "HEAD", cache: "no-store", redirect: "error" });
    expect(init?.body).toBeUndefined();
  }
});

it("checks the displayed text in the original session before each clipboard write", async () => {
  const { send, dataset } = browser();
  const client = createStewardClient("initial", vi.fn());
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const card = {
    id: "example", title: "Report", markdown: "First edition", summary: "One study",
    paperIds: ["doc"], kind: "comparison_matrix" as const,
    createdAt: new Date().toISOString(), pinned: false,
  };
  const copy = () => copyCurrentArtifact(client, card, () => true);
  send.mockResolvedValueOnce(Response.json(card));
  await copy();
  expect(send.mock.calls[0][0]).toBe("/api/steward/artifacts/example");
  expect(send.mock.calls[0][1]).toMatchObject({cache: "no-store", method: "GET"});
  expect(writeText).toHaveBeenCalledWith("# Report\n\nFirst edition");
  for (const drift of [{ title: "Other" }, { markdown: "Withdrawn" }, { id: "other" }]) {
    send.mockResolvedValueOnce(Response.json({ ...card, ...drift }));
    await expect(copy()).rejects.toThrow("ARTIFACT_CHANGED");
  }
  send.mockResolvedValueOnce(new Response(null, { status: 409 }));
  await expect(copy()).rejects.toThrow();
  send.mockResolvedValueOnce(Response.json(card));
  await copyCurrentArtifact(client, card, () => false);
  const pending = Promise.withResolvers<Response>();
  send.mockReturnValueOnce(pending.promise);
  const switched = copy();
  dataset.librarySession = "other";
  pending.resolve(Response.json(card));
  await expect(switched).rejects.toThrow();
  expect(writeText).toHaveBeenCalledOnce();
});
