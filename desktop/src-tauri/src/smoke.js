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
      for (const path of [
        "/api/backfill/status",
        "/api/memory",
        "/api/models/routing",
        "/api/tasks",
        "/api/automations",
        "/api/desktop/update/status",
      ]) {
        const check = await fetch(path, { cache: "no-store" });
        if (check.status !== 200) return;
        const value = await check.json();
        if (path === "/api/backfill/status" && value.minYear !== 2000) return;
      }
    }
    const response = await fetch(routes[i]);
    if (!response.ok || !(await fetch("/api/desktop")).ok) return;
    if (
      routes[i] === "/venues" &&
      !document.querySelector('[aria-label="研究方向"]')
    )
      return;
    if (
      routes[i] === "/settings" &&
      !document.querySelector('[aria-label="模型接入方式"]')
    )
      return;
    await fetch("/_smoke", {
      method: "POST",
      headers: { "X-Page": routes[i] },
    });
    if (routes[i + 1]) location.replace(routes[i + 1]);
  });
}
