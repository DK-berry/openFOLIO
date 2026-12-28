import { afterEach, expect, it, vi } from "vitest";
import { libraryFetch } from "@/components/api";
import { POST as replace } from "@/app/api/papers/[id]/download/route";
import { POST as upload } from "@/app/api/papers/import/route";
import { POST as qa } from "@/app/api/papers/[id]/qa/route";
import { POST as clip } from "@/app/api/papers/[id]/highlights/area/route";
import { POST as highlight } from "@/app/api/papers/[id]/highlights/route";
import { POST as triage } from "@/app/api/radar/[id]/triage/route";

afterEach(() => vi.unstubAllGlobals());

it("binds RC reads and probes before sending a selection, decision or subscription", async () => {
  vi.stubGlobal("document", { documentElement: { dataset: { librarySession: "owner" } } });
  const send = vi.fn(async () => new Response(null, { headers: { "X-Library-Session": "owner" } }));
  vi.stubGlobal("fetch", send);
  for (const path of [
    "/api/reader/echo?paperId=x&page=1", "/api/work-items", "/api/work-items/x/events",
    "/api/work-artifacts/x/export?format=csv", "/api/watches/x/delta",
    "/api/library-views", "/api/directions",
  ]) {
    send.mockClear();
    await libraryFetch(path);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(path, expect.objectContaining({
      headers: new Headers({ "X-Library-Session": "owner" }), redirect: "error",
    }));
  }
  for (const path of ["/api/work-items", "/api/work-items/x/decision", "/api/watches/preview",
    "/api/reader/glance", "/api/reader/quick-explain", "/api/reader/compare-brief"]) {
    send.mockClear();
    send.mockResolvedValueOnce(new Response(null, { headers: { "X-Library-Session": "changed" } }));
    await expect(libraryFetch(path, {method:"POST",body:"selection"})).rejects.toThrow("文库已切换");
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith("/api/collections",expect.objectContaining({method:"HEAD"}));
  }
});

it("does not transmit the file if this origin now serves a different library", async () => {
  vi.stubGlobal("document", {
    documentElement: { dataset: { librarySession: "initial" } },
  });
  const send = vi
    .fn()
    .mockResolvedValue(
      new Response(null, { headers: { "X-Library-Session": "other" } }),
    );
  vi.stubGlobal("fetch", send);
  const body = new FormData();
  body.set("file", new Blob(["private"]));
  for (const path of ["/api/papers/one/download", "/api/papers/import"]) {
    await expect(libraryFetch(path, { method: "POST", body })).rejects.toThrow(
      "文库已切换",
    );
  }
  expect(send).toHaveBeenCalledTimes(2);
  for (const [url, options] of send.mock.calls) {
    expect(url).toBe("/api/collections");
    expect(options.method).toBe("HEAD");
    expect(options.body).toBeUndefined();
  }
});

it("rejects unbound and stale browser writes before consuming the body, even after a probe", async () => {
  for (const post of [replace, upload, qa, highlight, clip, triage]) {
    const cases: HeadersInit[] = [
      { "sec-fetch-site": "same-origin" },
      { "X-Library-Session": "previous" },
      { origin: "http://localhost" },
    ];
    for (const headers of cases) {
      const request = new Request("http://localhost/api/papers/one/download", {
        method: "POST",
        headers,
        body: "private",
      });
      const response = await post(request, {
        params: Promise.resolve({ id: "one" }),
      });
      expect(response.status).toBe(403);
      expect(request.bodyUsed).toBe(false);
    }
  }
});
