import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { GET } from "@/app/api/desktop/diagnostics/route";
import * as db from "@/server/db";
import { recordDiagnostic } from "@/server/diagnostics";
import { respond } from "@/server/http";
import { librarySession } from "@/server/library-session";
import { endpoint } from "@/server/v7-http";
import { diagnosticsV1 } from "@/shared/diagnostics-v1";

const marker = "synthetic-privacy-marker";
const read = (session = librarySession) =>
  GET(new Request("http://127.0.0.1/api/desktop/diagnostics?q=" + marker, {
    headers: { "X-Library-Session": session },
  }));

beforeEach(() => {
  vi.stubGlobal("openfolioDiagnostics", []);
});
afterEach(() => vi.unstubAllGlobals());

it("binds local diagnostics to this library even without a browser origin", async () => {
  expect((await GET(new Request("http://127.0.0.1/api/desktop/diagnostics"))).status).toBe(403);
  expect((await read("stale")).status).toBe(403);
  const response = await read();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ version: 1, events: [] });
});

it("retains only fixed events and coarse durations from native and server producers", async () => {
  vi.stubGlobal("openfolioDiagnostics", [
    { event: "native-spawn", bucket: 1 },
    { event: "native-healthy", bucket: 2, path: "/" + marker, title: marker, key: marker },
    { event: marker, bucket: 0 },
    { event: "native-ready", bucket: 180_000 },
  ]);
  recordDiagnostic(marker as never, 45);
  recordDiagnostic("api-failure", marker as never);
  recordDiagnostic("background-failure", Infinity);
  recordDiagnostic("database-busy", -1);
  for (const ms of [10, 50, 250, 1000, 5000, 30000, 30001])
    recordDiagnostic("pdf-timeout", ms);
  const snapshot = await (await read()).text();
  expect(snapshot).not.toContain(marker);
  expect(diagnosticsV1.parse(JSON.parse(snapshot))).toEqual({
    version: 1,
    events: [
      { event: "native-spawn", bucket: 1 },
      ...[0, 1, 2, 3, 4, 5, 6].map((bucket) => ({ event: "pdf-timeout", bucket })),
    ],
  });
  expect(await (await read()).text()).toBe(snapshot);
});

it("evicts the oldest event at capacity and never includes an exception or timestamp", async () => {
  recordDiagnostic("native-ready", 230);
  for (let i = 0; i < 256; i++) recordDiagnostic("database-busy", 1200);
  const snapshot = diagnosticsV1.parse(await (await read()).json());
  expect(snapshot.events).toEqual(Array(256).fill({ event: "database-busy", bucket: 4 }));
  expect(Reflect.get(globalThis, "openfolioDiagnostics")).toHaveLength(256);
});

it("reports API failures and database contention without retaining an exception, name or stack", async () => {
  const open = vi.spyOn(db, "repository").mockImplementation(() => {
    throw Object.assign(new Error(marker), { name: marker, stack: marker });
  });
  try {
    const failure = await respond(z.string(), () => "unreachable");
    expect(failure.status).toBe(500);
    open.mockImplementation(() => {
      throw Object.assign(new Error(marker), { code: "SQLITE_BUSY" });
    });
    const busy = await endpoint(() => "unreachable");
    expect(busy.status).toBe(503);
    const diagnostics = await (await read()).text();
    expect(diagnosticsV1.parse(JSON.parse(diagnostics)).events.map((e) => e.event))
      .toEqual(["api-failure", "database-busy"]);
    for (const text of [await failure.text(), await busy.text(), diagnostics])
      expect(text).not.toContain(marker);
  } finally {
    open.mockRestore();
  }
});
