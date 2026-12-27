// Run after a production build. The child preloads only the synthetic transport.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";

const fault = process.env.PATROL_FIXTURE;
if (fault) {
  let batches = 0;
  const log = (row) => appendFileSync(process.env.PATROL_LOG, JSON.stringify(row) + "\n");
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "samples.example.org") {
      const i = Number(url.pathname.slice(1));
      log({ source: i });
      if (fault === "sources" && [1, 4, 7].includes(i))
        return new Response(null, { status: 503 });
      if (fault === "hang" && i === 9) return new Promise(() => {});
      const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      return new Response(`<meta name="citation_title" content="Sample comparison ${i}">
        <meta name="citation_author" content="Example">
        <meta name="citation_publication_date" content="${day}">
        <meta name="citation_abstract" content="A validation experiment for sample ${i}">
        <meta name="citation_doi" content="10.1000/sample-${i}">`);
    }
    if (url.hostname === "model.example.org") {
      const { candidates } = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
      log({ batch: candidates.map((c) => c.title) });
      if (++batches === 2 && fault === "model") throw Error("network error");
      const results = candidates.map((c) => ({
        index: c.index,
        matchedDirectionIds: c.allowedDirectionIds,
        aiScore: 91,
        aiTldr: "比较不同样本的测量结果",
        aiTransferNote: "可以复核测量过程",
      }));
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ results }) } }],
      });
    }
    throw Error("Unexpected external request");
  };
} else {
  await exercise();
}

async function exercise() {
  const { chromium, expect } = await import("@playwright/test");
  const root = mkdtempSync(join(tmpdir(), "patrol-browser-"));
  const app = join(root, "app");
  const file = join(root, "test.sqlite");
  const log = join(root, "calls.jsonl");
  const calls = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const sources = () => calls().flatMap((row) => row.source ?? []);
  const batches = () => calls().flatMap((row) => (row.batch ? [row.batch] : []));
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  assert(port > 1024 && port !== 13210 && port !== 3210);
  const base = "http://127.0.0.1:" + port;
  let child, browser, db;
  async function api(path, body) {
    const res = await fetch(
      base + "/api/" + path,
      body && {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      },
    );
    if (!res.ok) throw Error(path + " " + res.status + " " + (await res.text()));
    return res.json();
  }
  async function stop() {
    if (child && child.exitCode == null && child.signalCode == null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  }
  async function start(scenario) {
    await stop();
    child = spawn(
      process.execPath,
      ["--import", import.meta.url, join(app, "server.js")],
      {
        stdio: ["ignore", "ignore", "inherit"],
        env: {
          PATH: process.env.PATH,
          HOME: root,
          NODE_ENV: "production",
          HOSTNAME: "127.0.0.1",
          PORT: String(port),
          NEXT_TELEMETRY_DISABLED: "1",
          VITEST: "true",
          FOLIO_ENABLE_SCHEDULES: "0",
          FOLIO_DISABLE_SCHEDULERS: "1",
          FOLIO_DB_PATH: file,
          FOLIO_DATA_DIR: root,
          FOLIO_CLOUD_STORAGE_DIR: join(root, "cloud"),
          FOLIO_DOWNLOADS_DIR: join(root, "staging"),
          FOLIO_DISABLE_LLM: scenario.startsWith("model") ? "0" : "1",
          AI_API_KEY: "fixture",
          AI_BASE_URL: "https://model.example.org",
          PATROL_FIXTURE: scenario,
          PATROL_LOG: log,
        },
      },
    );
    for (let i = 0; i < 100 && child.exitCode == null; i++) {
      if ((await api("health").catch(() => null))?.ok) return;
      await delay(100);
    }
    throw Error("Local server failed to start");
  }
  async function settled(id) {
    let progress;
    await expect
      .poll(
        async () => {
          progress = await api("jobs/" + id);
          return progress.status;
        },
        { timeout: 22000, intervals: [100, 250] },
      )
      .toBe("succeeded");
    return progress;
  }
  try {
    cpSync(".next/standalone", app, { recursive: true, verbatimSymlinks: true });
    cpSync(".next/static", join(app, ".next/static"), { recursive: true });
    cpSync("data/presets", join(app, "data/presets"), { recursive: true });
    await start("sources");
    db = new Database(file, { fileMustExist: true });
    db.exec(
      "UPDATE workspace_state SET onboarding_completed=1; UPDATE venues SET enabled=0",
    );
    await api("directions", { name: "Samples", slug: "samples", keywords: ["sample"] });
    for (let i = 0; i < 10; i++) {
      await api("venues", {
        abbr: "V" + i,
        fullName: "Source " + i,
        kind: "feed",
        connectorType: "custom_url",
        connectorConfig: { url: "https://samples.example.org/" + i },
      });
    }
    browser = await chromium.launch();
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base + "/venues");
    const banner = page.locator('[data-sync-banner="expanded"]');
    const card = page.locator("[data-patrol-card]");
    const jobPoll = /\/api\/jobs\/[^/?]+$/;
    await page.route(jobPoll, (route) => route.abort());
    const started = page.waitForResponse(base + "/api/patrol/trigger");
    await card.getByRole("button", { name: "立即巡检一次" }).click();
    const first = await settled((await (await started).json()).jobId);
    assert.equal(first.inserted, 7);
    assert.equal(first.remainingVenues, 3);
    assert.equal(sources().length, 10);
    assert.equal((await api("sync/health")).modules[0].lastSuccessAt, null);
    await expect(banner.getByText("重连进度")).toBeVisible();
    await page.unroute(jobPoll);
    await banner.getByText("重连进度").click();
    await expect(banner).toContainText("部分完成");
    // Reconnect polling in the original session above. Restarting rotates
    // the library session, so reload before retrying with the new engine.
    await start("ok");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(card.getByText("重新巡检全部")).toBeVisible();
    await banner.getByText("3 个源暂未连上").click();
    await expect(banner.getByText("V4", { exact: true })).toBeVisible();
    for (const button of [
      banner.getByText("补跑未完成项"),
      card.getByText("重新巡检全部"),
    ]) {
      const bounds = await button.boundingBox();
      assert(
        bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390,
        "Button outside viewport",
      );
    }
    const resumed = page.waitForResponse(base + "/api/jobs/" + first.jobId + "/retry");
    await banner.getByText("补跑未完成项").click();
    const retry = await settled((await (await resumed).json()).jobId);
    assert.deepEqual(sources().slice(10).sort(), [1, 4, 7]);
    assert.equal(retry.inserted, 3);
    await expect(banner).toContainText("4/4 完成");
    await expect(card.getByText("立即巡检一次")).toBeVisible();
    console.log("Reconnect and mobile retry", sources());

    await start("hang");
    const tickets = await Promise.all(
      Array.from({ length: 20 }, () => api("patrol/trigger?fresh=1", {})),
    );
    assert.equal(new Set(tickets.map((t) => t.jobId)).size, 1);
    const id = tickets[0].jobId;
    await expect.poll(async () => (await api("jobs/" + id)).remainingVenues).toBe(1);
    assert.equal(sources().length, 23);
    await start("ok");
    // Schedulers are disabled in this process. Wake the runner and let the
    // persisted lease expire naturally, without editing the database.
    assert.equal((await api("patrol/trigger", {})).jobId, id);
    const taken = await settled(id);
    assert.equal(taken.reusedVenues, 10); // Nine fixtures and the empty scholar source.
    assert.deepEqual(sources().slice(23), [9]);
    assert.equal(db.prepare("SELECT count(*) FROM radar_items").pluck().get(), 10);
    console.log("20 concurrent starts and SIGKILL", sources().slice(13));

    await start("model");
    await page.reload();
    const scoring = page.waitForResponse(base + "/api/patrol/trigger");
    await card.getByRole("button", { name: "立即巡检一次" }).click();
    const scored = await settled((await (await scoring).json()).jobId);
    await expect(banner).toContainText("待补 0 个来源、3 篇评分");
    assert.equal(scored.remainingScores, 3);
    assert.equal(scored.partial, true);
    assert.deepEqual(
      batches().map((b) => b.length),
      [3, 3, 3, 1],
    );
    await start("model-ok");
    const next = await browser.newPage({ locale: "zh-CN", viewport: { width: 390, height: 844 } });
    await next.goto(base + "/venues");
    const repair = next.waitForResponse(base + "/api/jobs/" + scored.jobId + "/retry");
    await next.locator("[data-patrol-card]").getByText("补跑未完成项").click();
    const repaired = await settled((await (await repair).json()).jobId);
    // This tab still holds the old ticket. A reload follows its successor.
    await page.reload();
    await expect(banner).toContainText("4/4 完成");
    assert.equal(repaired.reusedScores, 7);
    assert.equal(repaired.partial, false);
    assert.equal(sources().length, 34);
    assert.deepEqual(batches().slice(4), [batches()[1]]);
    console.log(
      "Model submissions per batch",
      batches().map((b) => b.length),
    );
    await start("sources");
    await page.reload();
    await card.getByText("立即巡检一次").click();
    await expect(card.getByText("重新巡检全部")).toBeVisible();
    await start("ok");
    await page.reload();
    const fresh = page.waitForResponse(base + "/api/patrol/trigger?fresh=1");
    await card.getByText("重新巡检全部").click();
    const renewed = await settled((await (await fresh).json()).jobId);
    assert.equal(renewed.reusedVenues, 0);
    assert.equal(renewed.partial, false);
    assert.deepEqual(sources().slice(44).sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    console.log("Mobile fresh start", sources().slice(44));
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    db?.close();
    await stop();
    rmSync(root, { recursive: true, force: true });
  }
}
