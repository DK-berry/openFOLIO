import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { apiContractManifest } from "@/server/api-contract-manifest";
import { librarySession } from "@/server/library-session";
import * as db from "@/server/db";

it("checks every declared required or browser binding before opening the library or consuming a body", async () => {
  const open = vi.spyOn(db, "repository").mockImplementation(() => { throw Error("unexpected open"); });
  try {
    for (const [key, { library }] of Object.entries(apiContractManifest)) {
      if (library !== "browser" && library !== "required") continue;
      const [method, path] = key.split(" ");
      const route = await import(pathToFileURL(join(process.cwd(), "src/app", path, "route.ts")).href);
      const cases: Record<string, string>[] = [
        { origin: "http://localhost" },
        { "sec-fetch-site": "same-origin" },
        { "X-Library-Session": "old" },
        { origin: "http://127.0.0.1", "X-Library-Session": librarySession },
      ];
      if (library === "required") cases.push({});
      for (const headers of cases) {
        const request = new Request("http://localhost" + path, {
          method,
          headers,
          body: ["GET", "HEAD"].includes(method) ? undefined : "{}",
        });
        const response = await route[method](request, { params: Promise.resolve({}) });
        expect(response.status, key).toBe(403);
        expect(request.bodyUsed, key).toBe(false);
      }
    }
    expect(open).not.toHaveBeenCalled();
  } finally {
    open.mockRestore();
  }
});

it("preserves the direct client and the current browser session including 201 writes", async () => {
  const { GET, POST } = await import("@/app/api/tasks/route");
  const url = "http://localhost/api/tasks";
  const headers = { origin: "http://localhost", "X-Library-Session": librarySession };
  vi.stubEnv("FOLIO_DB_PATH", ":memory:");
  try {
    const response = await POST(new Request(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "custom", title: "synthetic" }),
    }));
    expect(response.status).toBe(201);
    const direct = await GET(new Request(url));
    expect(direct.status).toBe(200);
    const current = await GET(new Request(url, { headers }));
    expect(current.status).toBe(200);
    expect(await current.json()).toEqual(await direct.json());
  } finally {
    vi.unstubAllEnvs();
  }
});
