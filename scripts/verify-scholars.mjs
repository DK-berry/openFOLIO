#!/usr/bin/env node
import "./register-source.mjs";
import { setTimeout as pause } from "node:timers/promises";
const { openRepository } = await import("../src/server/db/index.ts");
const { seedScholars } = await import("../src/server/seed/presets.ts");
const { scholars } = await import("../src/server/db/schema.ts");
const repo = openRepository(":memory:");
try {
  const summary = seedScholars(repo);
  if (summary.skipped || summary.updated) throw new Error("学者标识重复");
  console.log("已验证学者数", summary.created);
  for (const { openAlexId } of repo.db.select().from(scholars).all()) {
    if (!/^A[0-9]+$/.test(openAlexId)) throw new Error("OpenAlex 学者标识无效");
    if (!process.argv.includes("--online")) continue;
    const url = new URL("https://api.openalex.org/authors/" + openAlexId);
    if (process.env.OPENALEX_API_KEY) url.searchParams.set("api_key", process.env.OPENALEX_API_KEY);
    if (process.env.OPENALEX_MAILTO) url.searchParams.set("mailto", process.env.OPENALEX_MAILTO);
    const response = await fetch(url, {signal: AbortSignal.timeout(20000)});
    if (!response.ok || !(await response.json()).display_name)
      throw new Error("无法验证学者 " + openAlexId + " HTTP " + response.status);
    await pause(250);
  }
} finally {
  repo.close();
}
