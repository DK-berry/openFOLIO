import { expect, type Page, type Request } from "@playwright/test";
import { test } from "./engine";
import { insertPapers } from "./papers";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const privateText = /PRIVATE_LIBRARY|手边|我的文献|论文笔记|助手/;

async function present(page: Page, origin: string) {
  // Observe every document, including the one replaced before hydration.
  await page.addInitScript(() => {
    const check = () => {
      if (!document.body || !sessionStorage.getItem("watch-audience")) return;
      if (location.pathname !== "/present" && (
        !document.documentElement.dataset.audienceCover ||
        document.body.getClientRects().length ||
        document.querySelector("dialog:modal")?.getClientRects().length
      )) sessionStorage.setItem("private-frame", location.pathname);
    };
    new MutationObserver(check).observe(document, {
      childList: true, subtree: true, attributes: true,
    });
    const frame = () => { check(); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  });
  await page.goto(origin + "/settings");
  await page.goto(origin + "/library");
  await expect(page.getByText("PRIVATE_LIBRARY", { exact: true })).toBeVisible();
  await page.locator('[data-library-row="paper-0"]').getByLabel("放到手边").click();
  await button(page, "手边").click();
  await button(page, "演示").click();
  await expect(page.locator("article")).toContainText("Public example");
  const privateApi: string[] = [];
  const track = (r: Request) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/api/") && !(path === "/api/desk" && r.headers()["x-folio-audience"]))
      privateApi.push(path);
  };
  page.on("request", track);
  await page.evaluate(() => sessionStorage.setItem("watch-audience", "1"));
  return {
    async check(closed = false) {
      await expect(page).toHaveURL(origin + "/present");
      await expect(button(page, "退出演示")).toBeInViewport();
      if (closed) await expect(page.getByText("演示已结束")).toBeVisible();
      else await expect(button(page, "继续演示")).toBeFocused();
      await expect(page.locator("article,aside,textarea")).toHaveCount(0);
      expect(await page.locator("body").innerText()).not.toMatch(privateText);
      expect(await page.locator("body").ariaSnapshot()).not.toMatch(privateText);
      expect(await page.evaluate(() => sessionStorage.getItem("private-frame"))).toBeNull();
      expect(privateApi).toEqual([]);
    },
    async exit() {
      page.off("request", track);
      await page.evaluate(() => sessionStorage.removeItem("watch-audience"));
      await button(page, "退出演示").click();
    },
  };
}

test("same-tab navigation stays covered until explicit exit", async ({ openLibrary, page }) => {
  const library = await openLibrary();
  const { origin } = library;
  library.seed((db) => insertPapers(db, ["Public example", "PRIVATE_LIBRARY"]));
  const guard = await present(page, origin);
  const resume = button(page, "继续演示");
  await page.goto(origin + "/library", { waitUntil: "commit" });
  await guard.check();
  await page.reload();
  await guard.check();
  await resume.click();
  await expect(page.locator("article")).toBeVisible();
  await page.keyboard.press("Escape");
  await guard.check();
  for (const route of ["/reader/paper-1", "/settings", "/"]) {
    await page.goto(origin + route, { waitUntil: "commit" });
    await guard.check();
  }
  await guard.exit();
  await expect(page).toHaveURL(origin + "/library");
  await expect(button(page, "演示")).toBeFocused();
  await button(page, "收起手边").click();
  await expect(page.getByText("PRIVATE_LIBRARY", { exact: true })).toBeVisible();
});

test("history, reconnect and a different library cannot resume private content", async ({
  openLibrary, page, context,
}) => {
  const library = await openLibrary();
  library.seed((db) => insertPapers(db, ["Public example", "PRIVATE_LIBRARY"]));
  const guard = await present(page, library.origin);
  await context.setOffline(true);
  await guard.check();
  await context.setOffline(false);
  await guard.check();
  await page.goBack();
  await guard.check();
  await page.goForward();
  await guard.check();
  await page.goBack();
  await page.goBack({ waitUntil: "commit" });
  await guard.check();
  const other = await library.replaceLibrary();
  other.seed((db) => insertPapers(db, ["PRIVATE_LIBRARY"]));
  await page.goto(other.origin + "/library", { waitUntil: "commit" });
  await guard.check(true);
  await guard.exit();
  await expect(page).toHaveURL(other.origin + "/triage");
  await page.goto(other.origin + "/library");
  await expect(page.getByText("PRIVATE_LIBRARY", { exact: true })).toBeVisible();
});

test("a damaged ticket still permits a safe exit", async ({ openLibrary, page }) => {
  const library = await openLibrary();
  library.seed((db) => insertPapers(db, ["Public example", "PRIVATE_LIBRARY"]));
  const guard = await present(page, library.origin);
  await page.evaluate(() => sessionStorage.setItem("openfolio:audience", "{"));
  await page.goto(library.origin + "/library", { waitUntil: "commit" });
  await guard.check(true);
  await guard.exit();
  await expect(page).toHaveURL(library.origin + "/triage");
});

for (const mode of ["missing", "denied"] as const) {
  test(`a ${mode} ticket keeps the cover until exit without locking ordinary navigation`, async ({
    openLibrary, page,
  }) => {
    const library = await openLibrary();
    library.seed((db) => insertPapers(db, ["Public example", "PRIVATE_LIBRARY"]));
    const guard = await present(page, library.origin);
    if (mode === "missing") {
      await page.evaluate(() => sessionStorage.removeItem("openfolio:audience"));
    } else {
      await page.addInitScript(() => {
        for (const op of ["getItem", "removeItem"] as const) {
          const original: (this: Storage, key: string) => unknown = Storage.prototype[op];
          Object.defineProperty(Storage.prototype, op, {
            value(this: Storage, key: string) {
              if (key === "openfolio:audience") throw new DOMException("Unavailable", "SecurityError");
              return original.call(this, key);
            },
          });
        }
      });
    }
    await page.goto(library.origin + "/library", { waitUntil: "commit" });
    await guard.check(true);
    await guard.exit();
    await expect(page).toHaveURL(library.origin + "/triage");
    await page.goto(library.origin + "/library");
    await expect(page.getByText("PRIVATE_LIBRARY", { exact: true })).toBeVisible();
  });
}
