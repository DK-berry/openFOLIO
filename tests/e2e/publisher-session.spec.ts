import { expect, test } from "@playwright/test";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { mock } from "node:test";
import * as outbound from "../../src/server/outbound";
import {
  observeScienceDirectPage,
  readSameOriginPublisherPdf,
} from "../../src/server/publishers/browser";

async function serveFixture(listener: RequestListener) {
  const server = createServer(listener).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture port");
  return Object.assign(server, { origin: `http://127.0.0.1:${address.port}` });
}

test("browser PDF fallback reads only the same origin and does not follow external redirects", async ({
  page,
}) => {
  let outsideRequests = 0;
  await using outside = await serveFixture((_request, response) => {
    outsideRequests++;
    response
      .writeHead(200, { "content-type": "application/pdf" })
      .end("outside");
  });
  const bytes = Buffer.from("%PDF-1.4\nfixture");
  await using publisher = await serveFixture((request, response) => {
    if (request.url === "/redirect") {
      response
        .writeHead(302, { location: outside.origin + "/paper.pdf" })
        .end();
    } else if (request.url === "/paper.pdf") {
      response.writeHead(200, { "content-type": "application/pdf" }).end(bytes);
    } else {
      response
        .writeHead(200, { "content-type": "text/html" })
        .end("<title>Publisher home</title>");
    }
  });
  const stages: string[] = [];
  const read = (path: string) =>
    readSameOriginPublisherPdf(
      page,
      publisher.origin + path,
      100,
      (stage) => stages.push(stage),
      [],
      publisher.origin,
    );
  expect(await read("/paper.pdf")).toEqual(bytes);
  expect(await read("/redirect")).toBeNull();
  expect(stages).toEqual(["pdf_received", "response_rejected"]);
  expect(outsideRequests).toBe(0);
});

test("only trusts visible ScienceDirect controls on the publisher origin after SSO", async ({
  context,
  page,
}) => {
  const institution =
    "<header>You have institutional access <button>Sign in</button></header>";
  let status = 403;
  let html = institution;
  await using publisher = await serveFixture((_request, response) => {
    response.writeHead(status, { "content-type": "text/html" }).end(html);
  });
  const { origin } = publisher;
  await using identity = await serveFixture((request, response) => {
    if (request.url === "/return")
      response.writeHead(302, { location: origin + "/article" }).end();
    else
      response.writeHead(200, { "content-type": "text/html" }).end(institution);
  });
  await page.goto(identity.origin + "/sso");
  expect(await observeScienceDirectPage(page, origin)).toBeNull();
  const returned = await context.newPage();
  await returned.goto(identity.origin + "/return");
  expect(await observeScienceDirectPage(returned, origin)).toMatchObject({
    signal: "blocked",
  });

  status = 200;
  await returned.goto(identity.origin + "/return");
  expect(await observeScienceDirectPage(returned, origin)).toMatchObject({
    signal: "institutional",
  });
  html =
    "<header><button hidden>Sign out</button><button>Sign in</button></header><main><header>You have institutional access <button>Sign out</button></header></main>";
  await returned.reload();
  expect(await observeScienceDirectPage(returned, origin)).toMatchObject({
    signal: "guest",
  });
  html = `<header><svg role="button" aria-label="Help" width="12" height="12"></svg>
    <button id="account">Account</button><nav id="menu" hidden><button>Sign out</button></nav></header>
    <script>
      const menu = document.getElementById('menu');
      document.getElementById('account').onclick = () => { menu.hidden = false; };
      window.addEventListener('blur', () => { menu.hidden = true; });
    </script>`;
  await returned.reload();
  await returned.getByRole("button", { name: "Account" }).click();
  expect(await observeScienceDirectPage(returned, origin)).toMatchObject({
    signal: "authenticated",
  });
  await returned.evaluate(() => window.dispatchEvent(new Event("blur")));
  expect(await observeScienceDirectPage(returned, origin)).toMatchObject({
    signal: "unknown",
    detail: "no_visible_proof",
  });
  await returned.getByRole("button", { name: "Account" }).click();
  expect(await observeScienceDirectPage(returned, origin)).toMatchObject({
    signal: "authenticated",
  });
  await returned.goto(origin + "/user/institution/login");
  expect(await observeScienceDirectPage(returned, origin)).toMatchObject({
    signal: "guest",
  });
});

test("checks the ScienceDirect account popover after it closes on blur", async ({
  page,
}) => {
  // Anonymous recreation of the reported header. The panel is rendered as
  // a div outside the banner, as a portaled popover can be.
  await using publisher = await serveFixture((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end(`
      <header id="gh-cnt">
        <div id="gh-profile-cnt"><div class="gh-ppvr-trigger">
          <button type="button" aria-controls="account-panel" aria-expanded="false">Sample Name</button>
        </div></div>
        <button id="gh-inst-icon-btn">Sample Institution…</button>
      </header>
      <main><a href="/science/article/pii/sample/pdfft">View PDF</a></main>
      <div id="account-panel" class="gh-ppvr-cnt-inner" hidden>
        <a href="/account">My account</a><a href="/sign-out">Sign out</a>
        <a href="/library">My library</a><a href="/alerts">Manage alerts</a>
      </div>
      <script>
        const button = document.querySelector('#gh-profile-cnt button');
        const panel = document.getElementById('account-panel');
        function toggle(open) {
          panel.hidden = !open;
          button.setAttribute('aria-expanded', String(open));
        }
        button.onclick = () => toggle(panel.hidden);
        window.addEventListener('blur', () => toggle(false));
      </script>`);
  });
  await page.goto(publisher.origin);
  await page.locator("#gh-profile-cnt button").click();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const closed = await observeScienceDirectPage(page, publisher.origin);
  expect(closed).toMatchObject({
    signal: "unknown",
    detail: "account_menu_closed",
  });
  if (closed?.documentTime == null) throw new Error("Missing document time");
  await observeScienceDirectPage(page, publisher.origin, closed.documentTime);
  expect(await observeScienceDirectPage(page, publisher.origin)).toMatchObject({
    signal: "authenticated",
  });
  await expect(page.getByRole("link", { name: "Sign out" })).toBeVisible();
  await expect(page).toHaveURL(publisher.origin + "/");

  await page.getByRole("link", { name: "Sign out" }).evaluate((link) => {
    link.textContent = "Déconnexion";
  });
  expect(await observeScienceDirectPage(page, publisher.origin)).toMatchObject({
    signal: "unknown",
    detail: "account_menu_unconfirmed",
  });

  await page.reload();
  expect(
    await observeScienceDirectPage(page, publisher.origin, closed.documentTime),
  ).toMatchObject({ signal: "unknown", detail: "page_changed" });
  await expect(page.getByRole("link", { name: "Sign out" })).toBeHidden();
  await page.locator("#gh-profile-cnt").evaluate((profile) => profile.remove());
  expect(await observeScienceDirectPage(page, publisher.origin)).toMatchObject({
    signal: "unknown",
    detail: "institution_control_only",
  });
});

test("detects ScienceDirect institutional access alongside Sign in and expandable institution popover", async ({
  page,
}) => {
  let html = "";
  await using publisher = await serveFixture((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end(html);
  });

  // 1. Concrete "<Institution> Institutional Access" coexisting with #gh-signin-btn
  html = `<header id="gh-cnt">
    <span class="inst-name">Example University Institutional Access</span>
    <a id="gh-signin-btn" href="/login">Sign in</a>
  </header>`;
  await page.goto(publisher.origin);
  expect(await observeScienceDirectPage(page, publisher.origin)).toMatchObject({
    signal: "institutional",
  });

  // 2. Institution logo alt text coexisting with #gh-signin-btn
  html = `<header id="gh-cnt">
    <img width="120" height="24" alt="Brought to you by Example University" src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='120' height='24'></svg>" />
    <a id="gh-signin-btn" href="/login">Sign in</a>
  </header>`;
  await page.reload();
  expect(await observeScienceDirectPage(page, publisher.origin)).toMatchObject({
    signal: "institutional",
  });

  // 3. Expandable #gh-inst-icon-btn popover closed on blur, coexisting with #gh-signin-btn
  html = `<header id="gh-cnt">
    <div id="gh-inst-cnt" class="gh-ppvr-cnt">
      <button id="gh-inst-icon-btn" type="button" aria-controls="inst-panel" aria-expanded="false">EXU</button>
    </div>
    <a id="gh-signin-btn" href="/login">Sign in</a>
  </header>
  <div id="inst-panel" class="gh-ppvr-cnt-inner" hidden>
    <span>Brought to you by Example University</span>
  </div>
  <script>
    const btn = document.getElementById('gh-inst-icon-btn');
    const panel = document.getElementById('inst-panel');
    btn.onclick = () => {
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    };
  </script>`;
  await page.reload();
  const closed = await observeScienceDirectPage(page, publisher.origin);
  expect(closed).toMatchObject({
    signal: "unknown",
    detail: "institution_menu_closed",
  });
  if (closed?.documentTime == null) throw new Error("Missing document time");
  await observeScienceDirectPage(page, publisher.origin, closed.documentTime);
  expect(await observeScienceDirectPage(page, publisher.origin)).toMatchObject({
    signal: "institutional",
  });

  // 4. Generic "Access through your institution" with Sign in must STILL be rejected as guest!
  html = `<header id="gh-cnt">
    <span>Access through your institution</span>
    <a id="gh-signin-btn" href="/login">Sign in</a>
  </header>`;
  await page.reload();
  expect(await observeScienceDirectPage(page, publisher.origin)).toMatchObject({
    signal: "guest",
  });
});

test("captures trusted two-origin ScienceDirect asset PDF downloads and HTML interstitials while blocking untrusted hosts", async ({
  page,
}) => {
  const bytes = Buffer.from("%PDF-1.4\nScienceDirect trusted asset fixture\n%%EOF\n");
  let outsideRequests = 0;
  await using outside = await serveFixture((_request, response) => {
    outsideRequests++;
    response.writeHead(200, { "content-type": "application/pdf" }).end(bytes);
  });
  await using asset = await serveFixture((request, response) => {
    if (request.url === "/signed-attachment.pdf") {
      response
        .writeHead(200, {
          "content-type": "application/pdf",
          "content-disposition": 'attachment; filename="1-s2.0-S000000002600002X-main.pdf"',
        })
        .end(bytes);
    } else if (request.url === "/signed-inline.pdf") {
      response.writeHead(200, { "content-type": "application/pdf" }).end(bytes);
    } else {
      response.writeHead(404).end();
    }
  });
  await using publisher = await serveFixture((request, response) => {
    if (request.url === "/pdfft-redirect") {
      response
        .writeHead(302, { location: asset.origin + "/signed-attachment.pdf" })
        .end();
    } else if (request.url === "/pdfft-interstitial") {
      response
        .writeHead(200, { "content-type": "text/html" })
        .end(
          `<html><head><meta http-equiv="refresh" content="0;url=${asset.origin}/signed-inline.pdf"></head><body>Redirecting…</body></html>`,
        );
    } else if (request.url === "/pdfft-outside") {
      response
        .writeHead(302, { location: outside.origin + "/evil.pdf" })
        .end();
    } else {
      response
        .writeHead(200, { "content-type": "text/html" })
        .end("<title>ScienceDirect</title>");
    }
  });

  const stages: string[] = [];
  const read = (path: string) =>
    readSameOriginPublisherPdf(
      page,
      publisher.origin + path,
      1024,
      (stage) => stages.push(stage),
      [asset.origin],
      publisher.origin,
    );

  // The second server stands in for a public asset host. Trust only that
  // fixture's ephemeral origin, while keeping the real HTTP transport.
  const request = outbound.outboundFetch;
  const fetchFixture: typeof request = (url, init, policy) =>
    request(
      url,
      init,
      new URL(url).origin === asset.origin ? { trustedOrigin: asset.origin } : policy,
    );
  const fixture = mock.method(outbound, "outboundFetch", fetchFixture);
  try {
    expect(await read("/pdfft-redirect")).toEqual(bytes);
    expect(await read("/pdfft-interstitial")).toEqual(bytes);
    expect(await read("/pdfft-outside")).toBeNull();
    expect(stages).toEqual(["pdf_received", "pdf_received", "response_rejected"]);
    expect(outsideRequests).toBe(0);
    const origins = fixture.mock.calls.map((call) => new URL(call.arguments[0]).origin);
    expect(origins).toContain(asset.origin);
    expect(origins).not.toContain(outside.origin);
  } finally {
    fixture.mock.restore();
  }
});

test("settings displays verified downloads and links to the reader", async ({ page }) => {
  const status = {
    enabled: true,
    libraryUrl: "",
    watchDir: "~/Downloads",
    available: true,
    watching: true,
    pendingPaperCount: 1,
    recentImports: [] as Array<{
      paperId: string;
      title: string;
      fileName: string;
      pageCount: number;
    }>,
  };
  await page.route("**/api/publishers/downloads", (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: status });
    }
    expect(route.request().postDataJSON()).toEqual({ action: "scan" });
    status.pendingPaperCount = 0;
    status.recentImports = [{
      paperId: "paper-archive",
      title: "Portable Metadata Indexes",
      fileName: "1-s2.0-S000000002600002X-main.pdf",
      pageCount: 16,
    }];
    return route.fulfill({ json: { ok: true, imported: status.recentImports, status } });
  });

  await page.goto("/settings?tab=publishers");
  const card = page.locator("#publishers");
  await expect(card.getByRole("switch", { name: "自动监听下载目录" })).toBeChecked();
  await expect(card).toContainText("1 篇待补全文");
  await card.getByRole("button", { name: "立即扫描一次" }).click();
  await expect(card).toContainText("0 篇待补全文");
  await expect(card.getByRole("link", { name: /Portable Metadata.*16 页/ })).toHaveAttribute("href", "/reader/paper-archive");
});
