import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test as base } from "@playwright/test";

async function unusedPort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  await new Promise<void>((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
  if (
    address === null ||
    typeof address === "string" ||
    address.port === 13210
  ) {
    throw new Error("无法获取隔离测试端口");
  }
  return address.port;
}

// This fixture owns its server. Use a Playwright config without `webServer`
// and set FOLIO_BACKUP_E2E=1 to run this spec on its isolated port.
const test = base.extend<{ backupServer: { url: string; target: string } }>({
  backupServer: async ({}, provide) => {
    const port = await unusedPort();
    const root = await mkdtemp(join(tmpdir(), "folio-backup-e2e-"));
    const cloud = join(root, "cloud");
    const parent = join(cloud, "GoogleDrive-example", "我的云端硬盘");
    const data = join(root, "data");
    await mkdir(parent, { recursive: true });
    const url = `http://127.0.0.1:${port}`;
    const target = join(parent, "Folio-Backups");
    const next = spawn(
      process.execPath,
      [
        join(process.cwd(), "node_modules", "next", "dist", "bin", "next"),
        process.env.PLAYWRIGHT_PRODUCTION === "1" ? "start" : "dev",
        "-H",
        "127.0.0.1",
        "-p",
        String(port),
      ],
      {
        env: {
          ...process.env,
          FOLIO_DB_PATH: join(data, "app.db"),
          FOLIO_DATA_DIR: data,
          FOLIO_CLOUD_STORAGE_DIR: cloud,
          FOLIO_DOWNLOADS_DIR: join(root, "downloads"),
          FOLIO_DISABLE_LLM: "1",
          VITEST: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let logs = "";
    next.stdout.on("data", (chunk) => {
      logs = (logs + chunk).slice(-5000);
    });
    next.stderr.on("data", (chunk) => {
      logs = (logs + chunk).slice(-5000);
    });
    try {
      await expect
        .poll(
          async () => {
            if (next.exitCode !== null) throw new Error(logs);
            return (await fetch(`${url}/api/health`).catch(() => null))?.status;
          },
          { timeout: 60_000 },
        )
        .toBe(200);
      await provide({ url, target });
    } finally {
      if (next.exitCode === null && next.signalCode === null) {
        const exited = once(next, "exit");
        next.kill("SIGTERM");
        await exited;
      }
      await rm(root, { force: true, recursive: true });
    }
  },
});

test.skip(
  process.env.FOLIO_BACKUP_E2E !== "1",
  "Run with the isolated backup E2E fixture.",
);
test.setTimeout(90_000);

for (const { width, theme } of [
  { width: 1440, theme: "light" },
  { width: 1440, theme: "dark" },
  { width: 1024, theme: "light" },
] as const) {
  test(`Google Drive backup at ${width}px in ${theme} mode`, async ({
    page,
    backupServer,
  }) => {
    const errors: string[] = [];
    const backupWrites: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (["error", "warning"].includes(message.type()))
        errors.push(message.text());
    });
    page.on("request", (request) => {
      if (request.url().endsWith("/api/backup") && request.method() !== "GET")
        backupWrites.push(request.method());
    });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.goto(`${backupServer.url}/settings`);
    await page
      .locator(
        `[data-theme-switcher="settings"] [data-theme-option="${theme}"]`,
      )
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const nav = page.getByRole("navigation", { name: "设置分区导航" });
    const tab = nav.getByRole("button", { name: "数据备份", exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-current", "true");
    const card = page.getByRole("region", { name: "数据备份（云盘或本地）" });
    const heading = card.getByRole("heading", { level: 2 });
    const bar = page.locator("[data-settings-anchor-bar]");
    await expect
      .poll(async () => {
        const [title, anchor] = await Promise.all([
          heading.boundingBox(),
          bar.boundingBox(),
        ]);
        return Math.round(title!.y - anchor!.y - anchor!.height);
      })
      .toBe(24);
    const publisherEdge = await page
      .locator("#publishers")
      .evaluate((section) => section.getBoundingClientRect().bottom);
    const barBox = (await bar.boundingBox())!;
    expect(publisherEdge).toBeLessThanOrEqual(barBox.y + barBox.height);

    await expect(card.getByText("云盘已就绪")).toBeVisible();
    await expect(card.getByLabel("备份目标路径")).toHaveValue(
      backupServer.target,
    );
    const automatic = card.getByRole("switch", { name: "每日自动备份" });
    await expect(automatic).not.toBeChecked();
    await automatic.click();
    await expect(automatic).toBeChecked();
    await automatic.click();
    await expect(automatic).not.toBeChecked();
    const focusBefore = await page.evaluate(
      () => document.activeElement?.outerHTML,
    );
    for (const key of ["j", "k", "s", "x", "J", "K", "S", "X"])
      await page.keyboard.press(key);
    expect(await page.evaluate(() => document.activeElement?.outerHTML)).toBe(
      focusBefore,
    );
    expect(backupWrites).toEqual(["PATCH", "PATCH"]);

    await card.getByRole("button", { name: "立即备份到云盘" }).click();
    await expect(card.getByRole("status")).toContainText(
      /备份成功.*新增 0 份 PDF/,
    );
    await expect(
      card.getByRole("list", { name: "最近备份记录" }).getByRole("listitem"),
    ).toContainText("成功");
    const manifest = JSON.parse(
      await readFile(join(backupServer.target, "manifest.json"), "utf8"),
    );
    expect(manifest.snapshot).toMatch(/^app-\d{8}-\d{6}\.sqlite$/);
    expect(manifest.dbBytes).toBeGreaterThan(0);
    await page.reload();
    await tab.click();
    await expect(
      card.getByRole("list", { name: "最近备份记录" }).getByRole("listitem"),
    ).toContainText("成功");
    await expect(automatic).not.toBeChecked();
    expect(backupWrites).toEqual(["PATCH", "PATCH", "POST"]);
    expect(errors).toEqual([]);
  });
}
