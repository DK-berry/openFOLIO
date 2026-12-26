import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

it("limits the bootstrap bearer, varies CSP nonces and isolates control output", async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe,"listening");
  const address = probe.address();
  probe.close();
  await once(probe,"close");
  if (!address || typeof address === "string" || address.port === 3210) throw Error("Invalid test port");
  const dir = mkdtempSync(join(tmpdir(),"of-session-"));
  const base = "http://127.0.0.1:" + address.port;
  const token = randomBytes(32).toString("hex");
  const secret = randomBytes(24).toString("hex");
  const headers = {authorization:"Bearer "+token};
  copyFileSync("desktop/boot.cjs", join(dir,"boot.cjs"));
  writeFileSync(join(dir,"server.js"), `
    globalThis.openfolio.ready(async () => {});
    console.log(globalThis.openfolio.keys.backup);
    console.error(globalThis.openfolio.keys.backup);
    require("node:http").createServer((req,res)=>res.end(req.headers["x-nonce"]))
      .listen(+process.env.PORT,"127.0.0.1");
  `);
  const child = spawn(process.execPath,["boot.cjs"],{
    cwd:dir,env:{NODE_ENV:"test",HOSTNAME:"127.0.0.1", PORT:String(address.port),SystemRoot:process.env.SystemRoot},
  });
  const closed = once(child,"close");
  let logs="";
  child.stdout.on("data",chunk=>{ logs+=chunk; });
  child.stderr.on("data",chunk=>{ logs+=chunk; });
  try {
    child.stdin.write(JSON.stringify({OPENFOLIO_SESSION_TOKEN:token,keys:{backup:secret}})+"\n");
    await vi.waitFor(()=>expect(logs).toContain("listening"),{timeout:3000});
    expect((await fetch(base+"/api/health",{headers})).status).toBe(200);
    expect((await fetch(base+"/api/models",{headers})).status).toBe(401);
    expect((await fetch(base+"/_session",{headers,method:"POST"})).status).toBe(401);
    child.stdin.write(JSON.stringify({v:2,kind:"healthy"})+"\n");
    await vi.waitFor(()=>expect(logs).toContain("activated"));
    const exchange=await fetch(base+"/_session",{headers,method:"POST"});
    expect(exchange.status).toBe(204);
    expect((await fetch(base+"/api/health",{headers})).status).toBe(401);
    expect((await fetch(base+"/_session",{headers,method:"POST"})).status).toBe(401);
    const cookie=exchange.headers.get("set-cookie")!.split(";")[0];
    const page=()=>fetch(base+"/triage",{headers:{cookie,"x-nonce":"ignored"}});
    const first=await page();
    const nonce=await first.text();
    const policy=first.headers.get("content-security-policy");
    expect(policy).toContain("script-src 'self' 'nonce-"+nonce+"';");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(nonce).not.toBe("ignored");
    expect(await (await page()).text()).not.toBe(nonce);
    expect(logs).not.toContain(token);
    expect(logs).not.toContain(secret);
  } finally {
    child.stdin.end();
    await closed;
    rmSync(dir,{recursive:true,force:true});
  }
});
