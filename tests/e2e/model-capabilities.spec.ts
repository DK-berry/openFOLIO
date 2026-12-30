import { expect, test } from "@playwright/test";

for (const locale of ["zh-CN", "en-US"] as const) {
  test.describe(locale, () => {
    test.use({ locale, viewport: { width: 390, height: 900 } });
    test("keeps empty credentials local and only reuses an existing key at its address", async ({ page }) => {
      const writes: string[] = [];
      const active = { provider: "deepseek", model: "demo", label: "DeepSeek" };
      const provider = {
        id: "deepseek", label: "DeepSeek", defaultModel: "demo",
        availableModels: ["demo"], baseUrl: "https://example.org/v1",
        hasKey: false, configured: false, source: "none", maskedKey: null,
      };
      await page.route("**/api/models**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() !== "GET") {
          writes.push(path);
          return route.abort();
        }
        if (path !== "/api/models") return route.continue();
        return route.fulfill({ json: { activeChat: active, activeReader: active, providers: [provider] } });
      });
      const expand = page.locator("[data-model-provider-card=deepseek] button[aria-expanded]");
      const save = page.locator("[data-save-model-btn=deepseek]");
      const input = page.getByLabel("DeepSeek API Key", { exact: true });
      await page.goto("/settings?tab=models");
      await expand.click();
      await expect(save).toBeDisabled();
      await input.fill("  ");
      await page.locator("[data-test-model-btn=deepseek]").click();
      await expect(input).toBeFocused();
      await expect(save).toBeDisabled();
      await expect(page.locator("#key-help-deepseek")).toContainText(locale === "en-US" ? "Enter an API key" : "请先填写");
      Object.assign(provider, { hasKey: true, configured: true, source: "saved" });
      await page.reload();
      await expand.click();
      await expect(input).toHaveValue("");
      await expect(save).toBeEnabled();
      await page.getByLabel("DeepSeek Base URL").fill("https://example.org/new");
      await expect(save).toBeDisabled();
      expect(writes).toEqual([]);
    });

    test("AI setup separates detection, testing and applying", async ({ page }) => {
      const en = locale === "en-US";
      const posts: string[] = [];
      let hasCheck = false;
      let expired = false;
      const account = { channel: "agy", model: "", effort: "low" };
      const original = { channel: "deepseek_api", model: "deepseek-chat" };
      let saved = { version: 2, unified: false, fast: original, deep: original };
      const unknown = { ...original, request: "untested", text: "unknown", image: "unknown" };
      const tested = {
        channel: "agy", model: "agy", effort: account.effort, text: "verified", image: "unsupported",
        request: "succeeded", reason: "imageUnsupported", checkedAt: new Date().toISOString(),
      };
      await page.addInitScript((theme) => localStorage.setItem("folio-theme", theme), en ? "dark" : "light");
      await page.route("**/api/desktop", (route) => {
        if (route.request().method() === "POST") {
          posts.push(route.request().postDataJSON().action);
          return route.fulfill({ json: { ok: true } });
        }
        return route.fulfill({ json: {
          desktop: true, selection: { mode: "api", model: "", effort: "low" },
          accounts: [{ id: "agy", installed: true, authorized: null, models: ["sample"] }],
          proxy: { system: null, effective: null, override: "" },
        } });
      });
      await page.route("**/api/models", (route) => route.fulfill({ json: {
        activeChat: { provider: "deepseek", model: original.model, label: "Test" },
        activeReader: { provider: "deepseek", model: original.model, label: "Test" },
        providers: [],
      } }));
      await page.route("**/api/models/ollama/tags", (route) => route.fulfill({ json: { reachable: false, models: [] } }));
      await page.route("**/api/models/routing", (route) => {
        if (route.request().method() === "PUT") {
          posts.push("apply");
          saved = route.request().postDataJSON();
        }
        return route.fulfill({ json: { ...saved, ready: saved.unified, missingKeys: saved.unified ? [] : ["fast", "deep"] } });
      });
      await page.route("**/api/models/capabilities*", (route) => {
        if (route.request().method() === "POST") {
          expect(route.request().postDataJSON()).toEqual(account);
          hasCheck = true;
          posts.push("check");
          return route.fulfill({ json: tested });
        }
        if (expired) {
          const result = { ...unknown, channel: "agy", model: "agy", reason: "expired" };
          return route.fulfill({ json: { fast: unknown, deep: result, selected: result } });
        }
        return route.fulfill({ json: {
          selected: hasCheck ? tested : { ...unknown, channel: "agy", model: "agy" },
          fast: saved.fast.channel === "agy" ? tested : unknown,
          deep: saved.deep.channel === "agy" ? tested : unknown,
        } });
      });

      await page.goto("/settings?tab=models");
      const card = page.locator("[data-model-check]");
      await expect(card).toContainText(en ? "Sign-in unknown" : "登录状态未知");
      await expect(card.locator("[data-capability=text]")).toHaveAttribute("data-verified", "false");
      await expect(card.locator("[data-capability=text]")).toHaveText(en ? "Text untested" : "文字未实测");
      await expect(card.locator("[data-probe-model]")).toHaveText(en ? "Test text and image reading" : "测试读文字和图片");
      await expect(card.getByText(en ? "Untested" : "未实测", { exact: true })).toHaveCount(0);
      await expect(card.locator("[data-capability=image]")).toHaveText(en ? "Images untested" : "图片未实测");
      await expect(page.locator("[data-model-role-card=deep]")).toBeHidden();
      expect(posts).toEqual([]);
      await card.getByRole("button", { name: en ? "Refresh local tools" : "刷新本机工具列表" }).click();
      await expect.poll(() => posts).toEqual(["refresh"]);
      await card.locator("[data-probe-model]").click();
      await expect(card.locator("[data-capability=text]")).toHaveAttribute("data-verified", "true");
      await expect(card.locator("[data-capability=image]")).toHaveAttribute("data-verified", "false");
      await expect(card.locator("[data-capability=image]")).toHaveText(en ? "No image input on this connection" : "此连接不支持图片");
      expect(posts).toEqual(["refresh", "check"]);
      await page.reload();
      await expect(card.locator("[data-capability=text]")).toHaveAttribute("data-verified", "true");
      await expect(card.locator("[data-probe-model]")).toHaveText(en ? "Test text and image reading" : "测试读文字和图片");
      expect(posts).toEqual(["refresh", "check"]);
      const details = card.locator("[data-check-details]");
      await expect(card.locator("[data-check-expires]")).toBeVisible();
      await expect(details.locator("time")).toBeHidden();
      await expect(card.getByText(/Sign-in unknown|登录状态未知/)).toBeHidden();
      await details.locator("summary").click();
      await expect(details.getByText(/Sign-in unknown|登录状态未知/)).toBeVisible();
      await expect(card.locator("[data-apply-model]")).toHaveText(en ? "Save and use for all tasks" : "保存并用于全部任务");
      await card.locator("[data-apply-model]").click();
      await expect.poll(() => saved.unified).toBe(true);
      expect(saved).toEqual({ version: 2, unified: true, fast: account, deep: account });
      await page.reload();
      await expect(card.locator("[data-capability=text]")).toHaveAttribute("data-verified", "true");
      expect(posts).toEqual(["refresh", "check", "apply"]);
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await page.locator("[data-routing-advanced] > summary").click();
      await expect(page.locator("[data-role-channel=deep]")).toHaveValue("agy");
      const role = page.locator("[data-model-role-card=deep]");
      await expect(role.locator("[data-assignment-evidence]")).toContainText(en ? "Reads text" : "能读文字");
      await expect(role).not.toContainText(/Sign-in unknown|登录状态未知/);
      await page.locator("[data-connection-details] > summary").click();
      await page.locator("[data-ai-mode-tab=account]").click();
      await expect(page.locator("[data-account-status=agy]")).toHaveText(en ? "Installed" : "已安装");

      // A separate fast assignment must survive viewing and testing the deep tool.
      saved = { version: 2, unified: false, fast: original, deep: account };
      await page.reload();
      await card.locator("[data-probe-model]").click();
      await expect(card.locator("[data-replace-assignments]")).toBeVisible();
      await expect(card.locator("[data-apply-model]")).toBeHidden();
      await card.locator("[data-replace-assignments] > summary").click();
      await expect(card.locator("[data-apply-model]")).toBeVisible();
      expect(saved.fast).toEqual(original);
      expect(posts).toEqual(["refresh", "check", "apply", "check"]);

      expired = true;
      await page.reload();
      await expect(card.locator("[data-probe-reason=expired]")).toContainText("24");
      await expect(card.locator("[data-capability=text]")).toHaveText(en ? "Retest text" : "文字待复测");
      await expect(card.locator("[data-capability=image]")).toHaveText(en ? "Retest images" : "图片待复测");
      await expect(card.locator("[data-apply-model]")).toHaveCount(0);
      expect(posts).toEqual(["refresh", "check", "apply", "check"]);
      expect(saved.fast).toEqual(original);
    });
  });
}
