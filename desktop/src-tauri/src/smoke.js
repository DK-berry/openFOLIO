if (location.hostname === "127.0.0.1") {
  addEventListener("load", async () => {
    const routes = [
      "/triage",
      "/backfill",
      "/library",
      "/pulse",
      "/venues",
      "/insights",
      "/settings",
    ];
    const i = routes.indexOf(location.pathname);
    if (i < 0) return;
    await new Promise((resolve) => setTimeout(resolve, 350));
    const health = await fetch("/api/health");
    if (
      !health.ok ||
      !document.querySelector("main") ||
      document.body.innerText.includes("Internal Server Error")
    )
      return;
    if (i === 0) {
      const session = document.documentElement.dataset.librarySession;
      if (!session) return;
      for (const path of [
        "/api/backfill/status",
        "/api/memory",
        "/api/models/routing",
        "/api/tasks",
        "/api/automations",
        "/api/desktop/update/status",
        "/api/desktop/import/copies",
      ]) {
        const check = await fetch(path, {
          cache: "no-store",
          headers: { "X-Library-Session": session },
          redirect: "error",
        });
        if (check.status !== 200) return;
        const value = await check.json();
        if (path === "/api/backfill/status" && value.minYear !== 2000) return;
      }
    }
    const response = await fetch(routes[i]);
    if (response.status !== 200 || !(await fetch("/api/desktop")).ok) return;
    const waitForElement = async (selector) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const element = document.querySelector(selector);
        if (element) return element;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return null;
    };
    if (routes[i] === "/venues") {
      // Starter venues collapse recommendations until the user expands them.
      const card = await waitForElement("[data-venue-recommend]");
      if (!card) return;
      card.querySelector('button[aria-expanded="false"]')?.click();
      const topic =
        '[data-venue-recommend] form input[data-venue-recommend-topic="true"][aria-label]';
      if (!(await waitForElement(topic))) return;
    }
    if (routes[i] === "/settings") {
      const tab = await waitForElement('[data-settings-tab="models"]');
      if (!tab) return;
      tab.click();
      const models =
        '[data-desktop-settings] [data-desktop-mode-switcher="true"][role="group"][aria-label]';
      if (!(await waitForElement(models))) return;
    }
    await fetch("/_smoke", {
      method: "POST",
      headers: { "X-Page": routes[i] },
    });
    if (routes[i + 1]) location.replace(routes[i + 1]);
  });
}
