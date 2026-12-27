import { test as base, expect } from "@playwright/test";

const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await use(errors);
      expect(errors, "Browser console and uncaught page errors").toEqual([]);
    },
    { auto: true },
  ],
});

test("all workspace routes load cleanly with zero shortcuts and default-closed assistant", async ({
  page,
  request,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const health = await request.get("/api/health");
  expect(await health.json()).toEqual({ ok: true, database: "sqlite" });

  for (const [path, title, ready] of [
    [
      "/",
      "待审阅",
      "欢迎来到 openFOLIO，开启你的第一轮论文雷达",
    ],
    ["/backfill", "历史补档", /还没有历史补档论文|当前补档论文已全部审阅完/],
    ["/library", "我的文献", "还没有收藏论文"],
    ["/venues", "会议与期刊", "学术期刊"],
    ["/directions", "研究兴趣", "当前启用 0 / 1 个研究兴趣"],
    ["/settings", "偏好与设置", "外观主题"],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    if (path === "/directions") {
      await expect(page.getByText(ready, { exact: true })).toBeVisible();
      await expect(page.getByRole("switch")).toHaveCount(1);
      await expect(page.getByRole("switch")).not.toBeChecked();
    } else {
      await expect(page.getByRole("heading", { level: 2, name: ready })).toBeVisible();
    }

    // Zero kbd badges anywhere
    await expect(page.locator("kbd")).toHaveCount(0);

    // Assistant drawer must be closed by default
    await expect(
      page.getByRole("button", { name: "助手", exact: true }),
    ).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("aside.inspector")).toHaveCount(0);

    // Zero horizontal overflow on document and sidebar
    const overflow = await page.evaluate(() => {
      const sidebar = document.querySelector("aside.sidebar");
      return {
        docOverflow: document.documentElement.scrollWidth > innerWidth,
        sidebarOverflow: sidebar
          ? sidebar.scrollWidth > sidebar.clientWidth
          : false,
      };
    });
    expect(overflow).toEqual({ docOverflow: false, sidebarOverflow: false });

    // Single-row toolbar check on /library at 1280x800
    if (path === "/library") {
      const metrics = await page.evaluate(() => {
        const header = document.querySelector("header.toolbar");
        const h1 = header?.querySelector("h1");
        const addBtn = Array.from(header?.querySelectorAll("button") ?? []).find(
          (b) => b.textContent?.includes("添加论文"),
        );
        return {
          headerHeight: header?.getBoundingClientRect().height ?? 0,
          h1Top: h1?.getBoundingClientRect().top ?? 0,
          addBtnTop: addBtn?.getBoundingClientRect().top ?? 0,
        };
      });
      expect(metrics.headerHeight).toBeLessThanOrEqual(64);
      expect(Math.abs(metrics.addBtnTop - metrics.h1Top)).toBeLessThanOrEqual(14);
    }

    if (path === "/") {
      await page.screenshot({ path: testInfo.outputPath("triage.png") });
    }
  }

  // Click navigation, collapsible 管理设置 group & sidebar controls
  await page.getByRole("link", { name: /待审阅/ }).click();
  await expect(page).toHaveURL(/triage$/);
  const settingsToggle = page.getByRole("button", { name: "管理设置" });
  await expect(settingsToggle).toHaveAttribute("aria-expanded", "false");
  await settingsToggle.click();
  await expect(settingsToggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    page
      .getByRole("navigation", { name: "工作台" })
      .getByRole("link", { name: "会议与期刊" }),
  ).toBeVisible();
  await settingsToggle.click();
  await expect(settingsToggle).toHaveAttribute("aria-expanded", "false");

  await page.getByLabel("收起导航栏").click();
  await page.getByLabel("展开导航栏").click();
  const separator = page.getByRole("separator", { name: "导航栏宽度" });
  await separator.press("ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "230");

  // Open on-demand frosted-glass assistant drawer via 助手 button
  await page.getByRole("button", { name: "助手" }).click();
  await expect(page.locator("aside.inspector")).toBeVisible();
  await page.getByLabel("发消息给助手").fill("查看学术源");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect(
    page.getByRole("group", { name: "工具执行记录" })
      .getByRole("button", { name: /已完成 查看来源 · 找到 12 个学术源/ }),
  ).toBeVisible();
  await expect(page.locator("aside.inspector")).toContainText("找到 12 个学术源。");
  await page.getByLabel("关闭助手").click();
  await expect(page.locator("aside.inspector")).toHaveCount(0);
});

test("create, pause and confirm removal of a source", async ({ page }) => {
  const venueIds = async () => {
    const response = await page.request.get("/api/venues");
    expect(response.ok()).toBe(true);
    return (await response.json() as { id: string }[]).map(row => row.id).sort();
  };
  const before = await venueIds();
  await page.goto("/venues");
  await page.getByRole("button", { name: "添加会议/期刊" }).click();
  await page.getByLabel("简称").fill("CLIM");
  await page
    .getByLabel("完整名称")
    .fill("AI for Climate Simulation");
  await page.getByRole("button", { name: "保存" }).click();
  const toggle = page.getByRole("switch", { name: "追踪 CLIM" });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await page.getByLabel("删除 CLIM").click();
  await page.getByRole("dialog").getByRole("button", { name: "删除" }).click();
  await expect(toggle).toHaveCount(0);
  await expect.poll(venueIds).toEqual(before);
});

test("click save transfers a real radar item into the library", async ({
  page,
  request,
}) => {
  let radarId: string | null = null;
  let savedPaperId: string | null = null;

  try {
    const result = await request.post("/api/radar", {
      data: {
        title: "Reasoning in Climate",
        uniqueKey: "doi:10.1234/paper",
        externalUrl: "https://example.org/one",
        authors: ["John Smith"],
      },
    });
    expect(result.status()).toBe(201);
    const created = (await result.json()) as { id: string };
    radarId = created.id;

    await page.goto("/triage");

    // V2.0 defaults to 刷流 (Swipe Feed) mode
    await expect(
      page.getByRole("button", { name: "刷流", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-swipe-feed="true"]')).toBeVisible();

    const activeSlide = page.locator('[data-active-slide="true"]');
    await expect(
      activeSlide.getByRole("heading", {
        level: 2,
        name: "Reasoning in Climate",
      }),
    ).toBeVisible();

    const saveResp = page.waitForResponse(
      (r) => r.url().endsWith("/triage") && r.request().method() === "POST",
    );
    await activeSlide.getByRole("button", { name: "先收藏" }).click();
    await page
      .getByRole("button", { name: "★★ 重点参考", exact: true })
      .click();
    const saveJson = (await (await saveResp).json()) as {
      undoPaperId?: string;
    };
    savedPaperId = saveJson.undoPaperId ?? null;
    await expect(
      page.getByText("已收藏 · ★★ 重点参考，已移出待看"),
    ).toBeVisible();

    await page.getByRole("link", { name: "我的文献" }).click();
    await expect(page.getByText("Reasoning in Climate")).toBeVisible();
    await page.getByLabel("搜索论文").fill("unknown");
    await expect(page.getByText("没有符合条件的论文")).toBeVisible();
  } finally {
    if (savedPaperId) {
      await request
        .delete(`/api/papers/import?id=${savedPaperId}`)
        .catch(() => {});
    }
    if (radarId) {
      await request
        .post(`/api/radar/${radarId}/triage`, { data: { action: "dismiss" } })
        .catch(() => {});
    }
  }
});

test("phone layout in dark mode can open navigation and save profile with tag chips", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 375, height: 736 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/triage");
  await expect(page.getByLabel("展开导航栏")).toBeVisible();
  await expect(page.getByLabel("搜索论文")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("mobile.png") });
  await page.getByLabel("展开导航栏").click();
  await page.getByRole("button", { name: "管理设置" }).click();
  await page
    .getByRole("navigation", { name: "工作台" })
    .getByRole("link", { name: "偏好与设置" })
    .click();
  await page.locator('[data-settings-tab="research"]').click();
  await page.getByLabel("研究简介").fill("Data analytics");
  await page.getByLabel("研究主线").fill("Index Construction");
  await page
    .locator(".tag-input-row")
    .filter({ has: page.getByLabel("研究主线") })
    .getByRole("button", { name: "添加" })
    .click();
  await expect(page.getByText("Index Construction")).toBeVisible();
  await page.getByRole("button", { name: "保存画像" }).click();
  await expect(page.getByText("科研画像已保存")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("研究简介")).toHaveValue("Data analytics");
  await expect(page.getByText("Index Construction")).toBeVisible();
});

test("directions preserve exclusion terms and keywords across edits", async ({
  page,
}) => {
  await page.goto("/directions");
  await page.getByRole("button", { name: "添加研究兴趣" }).click();
  await page.getByLabel("方向名称").fill("气候");
  await page.getByLabel("关注关键词（用逗号分隔）").fill("reasoning，agent");
  await page.getByLabel("不想看的内容 / 排除词（用逗号分隔）").fill("finance");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText("reasoning")).toBeVisible();
  await expect(page.getByText("agent")).toBeVisible();
  await page.reload();
  await page.getByLabel("编辑 气候").click();
  await expect(
    page.getByLabel("不想看的内容 / 排除词（用逗号分隔）"),
  ).toHaveValue("finance");
  await page.getByLabel("方向名称").fill("认知科学");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText("认知科学")).toBeVisible();
});

test("theme switching, venues conference vs journal split, and Conference+Year badges work seamlessly", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Even when OS prefers dark mode, Folio defaults to warm Paper White light theme
  await page.emulateMedia({ colorScheme: "dark" });

  let confVenueId: string | null = null;
  let journalVenueId: string | null = null;
  let radarId: string | null = null;
  let savedPaperId: string | null = null;

  try {
    const confRes = await request.post("/api/venues", {
      data: {
        abbr: "AAAI",
        fullName: "AAAI Conference on Artificial Intelligence",
        kind: "conference",
        rankSystem: "ccf",
        rankValue: "CCF-A",
        connectorType: "openalex",
      },
    });
    expect(confRes.status()).toBe(201);
    confVenueId = ((await confRes.json()) as { id: string }).id;

    const journalRes = await request.post("/api/venues", {
      data: {
        abbr: "BEX",
        fullName: "Open Research Series 9",
        kind: "journal",
        rankSystem: "jcr",
        rankValue: "JCR Q1",
        connectorType: "openalex",
      },
    });
    expect(journalRes.status()).toBe(201);
    journalVenueId = ((await journalRes.json()) as { id: string }).id;

    const paperRes = await request.post("/api/radar", {
      data: {
        title: "Comparing Lexical and Semantic Search in Controlled Experiments",
        uniqueKey: "doi:10.5555/aaai-2026-test",
        externalUrl: "https://example.org/aaai-2026",
        authors: ["Alice Chen", "Bob Lin"],
        venueId: confVenueId,
        publishedAt: "2026-02-20",
      },
    });
    expect(paperRes.status()).toBe(201);
    radarId = ((await paperRes.json()) as { id: string }).id;

    // 1. Default theme is Light (Editorial Warm Paper), switching to Dark & System persists cleanly
    await page.goto("/triage");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("kbd")).toHaveCount(0);

    // Conference + Year badge on /triage Swipe Feed card
    const activeSlide = page.locator('[data-active-slide="true"]');
    await expect(activeSlide.locator('[data-venue-badge="true"]')).toHaveText(
      "AAAI 2026",
    );

    // Switch to Dark via compact sidebar switcher & verify persistence across reload
    const compactSwitcher = page.locator('[data-theme-switcher="compact"]');
    await compactSwitcher.locator('[data-theme-option="dark"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // Verify programmatic event `folio:set-theme` switches back to light
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("folio:set-theme", { detail: { theme: "light" } }),
      );
    });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // Verify `system` follows OS dark media
    await compactSwitcher.locator('[data-theme-option="system"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await compactSwitcher.locator('[data-theme-option="light"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // Save paper and verify AAAI 2026 badge in /library
    const saveResp = page.waitForResponse(
      (r) => r.url().endsWith("/triage") && r.request().method() === "POST",
    );
    await activeSlide.getByRole("button", { name: "先收藏" }).click();
    await page
      .getByRole("button", { name: "★★ 重点参考", exact: true })
      .click();
    savedPaperId =
      ((await (await saveResp).json()) as { undoPaperId?: string })
        .undoPaperId ?? null;

    await page.goto("/library");
    const savedRow = page
      .locator("[data-library-row]")
      .filter({ hasText: "AAAI" })
      .first();
    await expect(savedRow).toBeVisible();
    await expect(savedRow).toContainText("2026");
    await page.getByRole("button", { name: "卡片视图" }).click();
    await expect(
      page.locator('[data-venue-badge="true"]', { hasText: "AAAI 2026" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "列表视图" }).click();

    // 2. Verify /venues strict Conference vs Journal separation
    await page.goto("/venues");
    await expect(
      page.locator('[data-venue-type-section="conference"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-venue-type-section="journal"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-venue-type-section="conference"]'),
    ).toContainText("AAAI");
    await expect(
      page.locator('[data-venue-type-section="journal"]'),
    ).toContainText("BEX");

    // Clicking "学术会议" hides journals; clicking "学术期刊" hides conferences
    const typeTabs = page.locator('[data-venue-type-tabs="true"]');
    await typeTabs.locator('[data-venue-type="conference"]').click();
    await expect(
      page.locator('[data-venue-type-section="conference"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-venue-type-section="journal"]'),
    ).toHaveCount(0);

    await typeTabs.locator('[data-venue-type="journal"]').click();
    await expect(
      page.locator('[data-venue-type-section="journal"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-venue-type-section="conference"]'),
    ).toHaveCount(0);

    // 3. Verify /settings appearance card
    await page.goto("/settings");
    await expect(
      page.locator('[data-settings-appearance="true"]'),
    ).toBeVisible();
    await page
      .locator('[data-theme-switcher="settings"] [data-theme-option="dark"]')
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page
      .locator('[data-theme-switcher="settings"] [data-theme-option="light"]')
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  } finally {
    if (savedPaperId) {
      await request
        .delete(`/api/papers/import?id=${savedPaperId}`)
        .catch(() => {});
    }
    if (radarId) {
      await request
        .post(`/api/radar/${radarId}/triage`, { data: { action: "dismiss" } })
        .catch(() => {});
    }
    if (confVenueId) {
      await request.delete(`/api/venues/${confVenueId}`).catch(() => {});
    }
    if (journalVenueId) {
      await request.delete(`/api/venues/${journalVenueId}`).catch(() => {});
    }
  }
});
