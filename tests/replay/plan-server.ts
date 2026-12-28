// Real route handlers behind a loopback-only Node transport. Controls are
// private parent IPC, never HTTP parameters and never part of the app.
import { createServer } from "node:http";
import { readFileSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import assert from "node:assert/strict";
import { openRepository } from "@/server/db";
import { librarySession } from "@/server/library-session";
import * as collection from "@/app/api/reading-plans/route";
import * as item from "@/app/api/reading-plans/[id]/route";
import { GET as tasks } from "@/app/api/tasks/route";

const root = realpathSync(process.env.FOLIO_DATA_DIR!);
assert(
  process.send &&
    dirname(root) === realpathSync(process.env.TMPDIR!) &&
    process.env.FOLIO_DISABLE_SCHEDULERS === "1" &&
    process.env.FOLIO_DISABLE_LLM === "1",
);
assert.equal(readFileSync(join(root, "fixture"), "utf8"), "synthetic");
globalThis.fetch = async () => {
  throw Error("offline");
};
const repo = openRepository(join(root, "test.sqlite"), { bare: true });
Object.assign(globalThis, { folioRepository: repo });
let now = Number(process.env.PLAN_AT);
Date.now = () => now;
let lose = false;
const server = createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url!, "http://" + req.headers.host);
    const method = req.method === "POST" ? "POST" : "GET";
    const request = new Request(url, {
      method,
      headers: req.headers as HeadersInit,
      body: method === "POST" ? Buffer.concat(chunks) : undefined,
    });
    const id = url.pathname.split("/")[3];
    const reply =
      url.pathname === "/api/tasks"
        ? await tasks(request)
        : id
          ? await item[method](request, { params: Promise.resolve({ id }) })
          : await collection[method](request);
    if (lose && reply.ok) {
      lose = false;
      res.destroy();
      return;
    }
    res.writeHead(reply.status, Object.fromEntries(reply.headers));
    res.end(Buffer.from(await reply.arrayBuffer()));
  } catch {
    res.writeHead(500);
    res.end();
  }
});
process.on("message", ({ op, value }: { op: string; value: number }) => {
  if (op === "stop") {
    server.close();
    repo.close();
    process.exit(0);
  }
  if (op === "clock") now = value;
  if (op === "lose") lose = true;
  if (op === "expire") {
    repo.client.function("cross_expiry", () => {
      now = value;
      return 1;
    });
    repo.client.exec(
      "CREATE TEMP TRIGGER expiry AFTER INSERT ON research_tasks BEGIN SELECT cross_expiry(); END",
    );
  }
  if (op === "reject")
    repo.client.exec(
      "CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON reading_plan_rows_v2 BEGIN SELECT RAISE(ABORT,'receipt fault'); END",
    );
  if (op === "clear")
    repo.client.exec(
      "DROP TRIGGER IF EXISTS temp.expiry; DROP TRIGGER IF EXISTS temp.fail_receipt",
    );
  process.send!("ok");
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  assert(address && typeof address !== "string");
  process.send!({ url: "http://127.0.0.1:" + address.port, session: librarySession });
});
