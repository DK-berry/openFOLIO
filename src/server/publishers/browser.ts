import { outboundFetch, readBounded } from "../outbound";
import {
  hasPublisherProof,
  publisherTestLabels,
  type PublisherAttemptDetail,
  type PublisherTestReason,
} from "@/shared/v5";
import { readFile, stat } from "node:fs/promises";
import type {
  Browser,
  BrowserContext,
  Download,
  Page,
  Response as PlaywrightResponse,
} from "playwright-core";
import type { PublisherSessionTestResult } from "./session";

type Cookies = Parameters<BrowserContext["addCookies"]>[0];

export const scienceDirectOrigin = "https://www.sciencedirect.com";
export const scienceDirectAssetOrigin = "https://pdf.sciencedirectassets.com";

const challengeText =
  /verify (?:that )?you(?:'re| are)(?: a)? human|are you a robot|captcha|just a moment\b|checking your browser|人机验证|安全验证|cloudflare ray id|attention required.{0,10}cloudflare|access denied|request blocked|akamai reference|there was a problem providing the content you requested/i;
const challengePath = /\/cdn-cgi\/challenge|\/captcha\b/i;
const loginPath =
  /(?:^|[./_-])(?:log-?in|sign-?in|sso(?:start)?|wayf|shibboleth|saml2?|oauth2?|authenticate)(?:[./_-]|$)/i;
const guestText =
  /\b(?:signed|logged) in as (?:a )?(?:guest|anonymous)\b|\bnot (?:signed|logged) in\b|游客身份/i;
const institutionalByPattern =
  /\b(?:access (?:provided|granted) by|brought to you by|access through)\s+(?!your\b|an?\b|the\s+(?:institution|organization|library)\b|institutional\b)[\p{L}\d][\p{L}\d .,'&()-]{1,100}|由(?!您的机构|所属机构|贵机构).{1,80}提供(?:机构)?访问权限/iu;
const institutionalNamedAccessSegment =
  /^([^\n·|•;]{3,100}?)\s+institutional access\b/i;
const genericInstitutionalPhrase =
  /\b(?:sign in|log in|login|sign-in|check|get|about|for|via|your|my|no|without|remote|free|request|verify|how to|learn more|manage|set up|activate|need|obtain)\b/i;

export function hasConcreteInstitutionalProof(text: string): boolean {
  if (!text) return false;
  if (
    institutionalByPattern.test(text) ||
    /\byou have institutional access\b/i.test(text)
  ) {
    return true;
  }
  const segments = text.split(/[\r\n·|•;]+/);
  for (const raw of segments) {
    const segment = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
    if (!segment) continue;
    const match = institutionalNamedAccessSegment.exec(segment);
    if (!match?.[1]) continue;
    const institution = match[1].trim();
    if (
      institution.length >= 3 &&
      !genericInstitutionalPhrase.test(institution) &&
      /[\p{L}\d]/u.test(institution)
    ) {
      return true;
    }
  }
  return false;
}

export function persistentBackgroundLaunchOptions(
  executablePath: string,
  userAgent?: string,
) {
  return {
    executablePath,
    headless: false,
    chromiumSandbox: true,
    viewport: null,
    acceptDownloads: true,
    timeout: 15_000,
    ignoreDefaultArgs: ["--enable-automation"],
    ...(userAgent ? { userAgent } : {}),
    args: [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--disable-features=msEdgeFRE,EdgeFirstRunExperience",
      "--disable-blink-features=AutomationControlled",
      "--window-size=1280,860",
    ],
  };
}

// Ephemeral context for manual cookie sessions (no persistent profile on disk).
export async function withPublisherPage<T>(
  executablePath: string,
  cookies: Cookies,
  timeout: number,
  work: (page: Page) => Promise<T>,
  userAgent?: string,
): Promise<T | null> {
  let browser: Browser | undefined;
  const deadline = AbortSignal.timeout(timeout);
  const run = async () => {
    const { chromium } = await import("playwright-core");
    deadline.throwIfAborted();
    browser = await chromium.launch({
      executablePath,
      headless: true,
      timeout,
      ignoreDefaultArgs: ["--enable-automation"],
      args: ["--disable-blink-features=AutomationControlled"],
    });
    if (deadline.aborted) {
      await browser.close();
      return null;
    }
    const context = await browser.newContext({
      acceptDownloads: true,
      ...(userAgent ? { userAgent } : {}),
    });
    await context.addCookies(cookies);
    return work(await context.newPage());
  };
  try {
    return await Promise.race([
      run(),
      new Promise<null>((resolve) =>
        deadline.addEventListener("abort", () => resolve(null), { once: true }),
      ),
    ]);
  } catch {
    // Never propagate browser diagnostics, which can include credentials.
    return null;
  } finally {
    void browser?.close().catch(() => undefined);
  }
}

// Reuse the publisher's persistent profile so cf_clearance, institutional
// session cookies, localStorage, and matching browser User-Agent stay intact.
export async function withPersistentPublisherPage<T>(
  executablePath: string,
  profileDir: string,
  timeout: number,
  work: (page: Page) => Promise<T>,
  userAgent?: string,
): Promise<T | null> {
  let context: BrowserContext | undefined;
  const deadline = AbortSignal.timeout(timeout);
  const run = async () => {
    const { chromium } = await import("playwright-core");
    deadline.throwIfAborted();
    context = await chromium.launchPersistentContext(profileDir, {
      ...persistentBackgroundLaunchOptions(executablePath, userAgent),
      timeout,
    });
    if (deadline.aborted) {
      await context.close();
      return null;
    }
    const page = context.pages()[0] ?? (await context.newPage());
    return work(page);
  };
  try {
    return await Promise.race([
      run(),
      new Promise<null>((resolve) =>
        deadline.addEventListener("abort", () => resolve(null), { once: true }),
      ),
    ]);
  } catch {
    // Never propagate browser diagnostics, which can include credentials.
    return null;
  } finally {
    void context?.close().catch(() => undefined);
  }
}

export function classifyAccess(
  status: number,
  url: string,
  text: string,
  cookieCount: number,
  targetUrl = url,
): PublisherSessionTestResult {
  function result(reason: PublisherTestReason): PublisherSessionTestResult {
    return {
      ok: hasPublisherProof(reason),
      reason,
      statusCode: status,
      cookieCount,
      message: publisherTestLabels[reason],
    };
  }
  const challenge = challengeText.test(text) || challengePath.test(url);
  if (challenge || [403, 429, 503].includes(status)) return result("blocked");
  if (status === 401) return result("guest");
  if (status !== 200) return result("unknown");
  if (loginPath.test(url.split(/[?#]/)[0])) return result("guest");
  // A redirect to an identity provider cannot prove the publisher session.
  if (new URL(url).origin !== new URL(targetUrl).origin)
    return result("unknown");
  if (guestText.test(text)) return result("guest");
  if (hasConcreteInstitutionalProof(text)) return result("institutional");
  if (
    /\b(?:signed in as|logged in as|sign out|log out|logout)\b|退出登录/i.test(
      text,
    )
  )
    return result("authenticated");
  if (/\b(?:sign in|log in|sign-in|login|guest)\b|请登录|游客/i.test(text))
    return result("guest");
  return result("unknown");
}

export async function observeScienceDirectPage(
  page: Page,
  origin: string,
  openAccountMenuFor?: number,
) {
  if (URL.parse(page.url())?.origin !== origin) return null;
  try {
    return await page.evaluate(
      ({
        origin,
        challengeText,
        challengePath,
        loginPath,
        guestText,
        institutionalByPattern,
        institutionalNamedAccessSegment,
        genericInstitutionalPhrase,
        openAccountMenuFor,
      }) => {
        if (location.origin !== origin)
          return {
            documentTime: null,
            signal: "unknown",
            detail: "page_changed",
          } as const;
        const documentTime = performance.timeOrigin;
        const userAgent = navigator.userAgent;
        const navigation = performance.getEntriesByType("navigation")[0] as
          | PerformanceNavigationTiming
          | undefined;
        const status = navigation?.responseStatus ?? 0;
        function result(
          signal: PublisherTestReason,
          detail?: PublisherAttemptDetail,
        ) {
          return { documentTime, signal, detail, userAgent };
        }
        function hasInstitutionalProof(sample: string) {
          if (!sample) return false;
          if (
            institutionalByPattern.test(sample) ||
            /\byou have institutional access\b/i.test(sample)
          ) {
            return true;
          }
          for (const raw of sample.split(/[\r\n·|•;]+/)) {
            const segment = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
            if (!segment) continue;
            const match = institutionalNamedAccessSegment.exec(segment);
            if (!match?.[1]) continue;
            const institution = match[1].trim();
            if (
              institution.length >= 3 &&
              !genericInstitutionalPhrase.test(institution) &&
              /[\p{L}\d]/u.test(institution)
            ) {
              return true;
            }
          }
          return false;
        }
        if (
          [403, 429, 503].includes(status) ||
          challengePath.test(location.pathname) ||
          challengeText.test(
            document.title +
              "\n" +
              (document.body?.innerText.slice(0, 8192) ?? ""),
          )
        )
          return result("blocked", "challenge_pending");
        if (status === 401 || loginPath.test(location.pathname))
          return result("guest", "guest_page");
        if (document.readyState === "loading")
          return result("unknown", "page_loading");
        if (status !== 200) return result("unknown", "page_status_unconfirmed");
        if (
          openAccountMenuFor !== undefined &&
          openAccountMenuFor !== documentTime
        )
          return result("unknown", "page_changed");

        // Look for site account controls and institutional notices outside
        // article content. Hidden elements and title tooltips cannot prove access.
        const landmarks = document.querySelectorAll(
          ":is(header, nav, [role=banner], [role=navigation], #gh-cnt, [class*='InstitutionBanner' i], [data-testid*='institution' i]):not(main *, article *)",
        );
        function visible(element: Element) {
          return (
            element.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            }) &&
            element.getClientRects().length > 0 &&
            !element.closest('[hidden], [aria-hidden="true"], [inert]')
          );
        }
        const controlSelector = "a, button, [role=menuitem], [role=button]";
        const labelsWithin = (element: Element) =>
          Array.from(element.querySelectorAll(controlSelector))
            .filter(visible)
            .flatMap((control) => [
              control instanceof HTMLElement ? control.innerText : "",
              control.getAttribute("aria-label") ?? "",
            ])
            .map((label) =>
              label.normalize("NFKC").replace(/\s+/g, " ").trim(),
            );
        const visibleProofText = (element: Element) => {
          const parts: string[] = [];
          if (element instanceof HTMLElement && element.innerText) {
            parts.push(element.innerText);
          }
          const selfAria = element.getAttribute("aria-label");
          if (selfAria) parts.push(selfAria);
          for (const node of element.querySelectorAll(
            "[aria-label], img[alt]",
          )) {
            if (!visible(node)) continue;
            const aria = node.getAttribute("aria-label");
            if (aria) parts.push(aria);
            if (node instanceof HTMLImageElement && node.alt) {
              parts.push(node.alt);
            }
          }
          return parts.join("\n").slice(0, 8192);
        };

        const signOut = /^(?:sign out|log out|退出登录)$/i;
        const chrome = Array.from(landmarks).filter(visible);
        const text = chrome
          .map((element) =>
            element instanceof HTMLElement ? element.innerText : "",
          )
          .join("\n")
          .slice(0, 8192);
        if (guestText.test(text)) return result("guest", "guest_page");

        // Institutional access often coexists with the optional personal
        // "Sign in" button on ScienceDirect, so check concrete institutional
        // proof before rejecting on #gh-signin-btn.
        const chromeProof = chrome.map(visibleProofText).join("\n").slice(0, 12288);
        if (hasInstitutionalProof(chromeProof)) {
          return result("institutional");
        }

        const institution = document.querySelector<HTMLElement>(
          "#gh-cnt #gh-inst-icon-btn",
        );
        if (institution && visible(institution)) {
          const instPanelId = institution.getAttribute("aria-controls");
          const instHost =
            institution.closest(".gh-ppvr-cnt, #gh-inst-cnt") ??
            institution.parentElement;
          const instPanels = instPanelId
            ? [document.getElementById(instPanelId)]
            : instHost
              ? Array.from(instHost.querySelectorAll(".gh-ppvr-cnt-inner"))
              : [];
          const instPanel = instPanels.length === 1 ? instPanels[0] : null;
          if (
            instPanel &&
            !instPanel.closest("main, article") &&
            visible(instPanel)
          ) {
            if (hasInstitutionalProof(visibleProofText(instPanel))) {
              return result("institutional");
            }
          } else if (
            institution instanceof HTMLButtonElement &&
            institution.type === "button" &&
            !institution.disabled &&
            !institution.form &&
            (institution.hasAttribute("aria-controls") ||
              institution.hasAttribute("aria-expanded"))
          ) {
            if (
              openAccountMenuFor !== undefined &&
              institution.getAttribute("aria-expanded") !== "true"
            ) {
              institution.click();
            }
            return result("unknown", "institution_menu_closed");
          }
        }

        const labels = chrome.flatMap(labelsWithin);
        const profile = document.querySelector("#gh-cnt #gh-profile-cnt");
        if (!profile && labels.some((label) => signOut.test(label)))
          return result("authenticated");
        const signIn = document.querySelector("#gh-cnt #gh-signin-btn");
        if (signIn && visible(signIn)) return result("guest", "guest_page");
        if (profile && visible(profile)) {
          const triggers = Array.from(
            profile.querySelectorAll<HTMLButtonElement>(
              ".gh-ppvr-trigger button",
            ),
          ).filter(visible);
          const trigger = triggers.length === 1 ? triggers[0] : undefined;
          const panelId = trigger?.getAttribute("aria-controls");
          const panels = panelId
            ? [document.getElementById(panelId)]
            : Array.from(profile.querySelectorAll(".gh-ppvr-cnt-inner"));
          const panel = panels.length === 1 ? panels[0] : null;
          if (panel && !panel.closest("main, article") && visible(panel)) {
            const accountLabels = labelsWithin(panel);
            if (
              accountLabels.some((label) => signOut.test(label)) &&
              accountLabels.some((label) =>
                /^(?:my account|我的账户|我的帐户)$/i.test(label),
              )
            )
              return result("authenticated");
            return result("unknown", "account_menu_unconfirmed");
          }
          if (
            trigger?.type === "button" &&
            !trigger.disabled &&
            !trigger.form
          ) {
            // Open only the publisher's display control. Proof must still be
            // visible in the resulting panel and checked again before saving.
            if (
              openAccountMenuFor !== undefined &&
              trigger.getAttribute("aria-expanded") !== "true"
            )
              trigger.click();
            return result("unknown", "account_menu_closed");
          }
          return result("unknown", "account_menu_unconfirmed");
        }
        if (labels.some((label) => /^(?:sign in|log in|登录)$/i.test(label)))
          return result("guest", "guest_page");
        if (institution && visible(institution))
          return result("unknown", "institution_control_only");
        return result("unknown", "no_visible_proof");
      },
      {
        origin,
        challengeText,
        challengePath,
        loginPath,
        guestText,
        institutionalByPattern,
        institutionalNamedAccessSegment,
        genericInstitutionalPhrase,
        openAccountMenuFor,
      },
    );
  } catch {
    // Playwright errors can contain page data. Keep only the failure category.
    return {
      documentTime: null,
      signal: "unknown",
      detail: "page_read_failed",
    } as const;
  }
}

export async function checkPublisherPage(
  page: Page,
  url: string,
  cookieCount: number,
) {
  const response = await page.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: 12_000,
  });
  if (!response) return null;
  const title = await page.title();
  const body = await page.evaluate(
    () => document.body?.innerText.slice(0, 65536) ?? "",
  );
  return classifyAccess(
    response.status(),
    page.url(),
    title + "\n" + body,
    cookieCount,
    url,
  );
}

export async function checkScienceDirectPersistentPage(
  page: Page,
  url: string,
  cookieCount: number,
): Promise<PublisherSessionTestResult | null> {
  const response = await page.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: 15_000,
  });
  if (!response) return null;
  const origin = new URL(url).origin;
  let observed = await observeScienceDirectPage(page, origin);
  if (
    observed &&
    observed.documentTime !== null &&
    (observed.detail === "institution_menu_closed" ||
      observed.detail === "account_menu_closed")
  ) {
    await observeScienceDirectPage(page, origin, observed.documentTime);
    await new Promise((resolve) => setTimeout(resolve, 350));
    observed = await observeScienceDirectPage(page, origin);
  }
  if (observed) {
    return {
      ok: hasPublisherProof(observed.signal),
      reason: observed.signal,
      statusCode: response.status(),
      cookieCount,
      message: publisherTestLabels[observed.signal],
    };
  }
  const title = await page.title();
  const body = await page.evaluate(
    () => document.body?.innerText.slice(0, 65536) ?? "",
  );
  return classifyAccess(
    response.status(),
    page.url(),
    title + "\n" + body,
    cookieCount,
    url,
  );
}

export type PublisherPdfBrowserStage =
  | "not_attempted"
  | "no_session"
  | "unavailable"
  | "launching"
  | "started"
  | "landing_blocked"
  | "landing_unavailable"
  | "response_rejected"
  | "pdf_received";

function isPdfMagic(buffer: Buffer): boolean {
  if (buffer.byteLength < 8) return false;
  return /^\s*%PDF-\d\.\d/.test(
    buffer.subarray(0, Math.min(1024, buffer.byteLength)).toString("latin1"),
  );
}

async function captureTrustedNavigationPdf(
  page: Page,
  url: string,
  allowedOrigins: readonly string[],
  limit: number,
): Promise<Buffer | null> {
  const allowed = new Set(allowedOrigins);
  let settled = false;
  let resolvePdf: (bytes: Buffer | null) => void = () => {};
  const pdfPromise = new Promise<Buffer | null>((resolve) => {
    resolvePdf = (bytes) => {
      if (settled) return;
      settled = true;
      resolve(bytes);
    };
  });

  const onDownload = async (download: Download) => {
    try {
      const dlOrigin = URL.parse(download.url())?.origin;
      if (!dlOrigin || !allowed.has(dlOrigin)) {
        await download.cancel().catch(() => undefined);
        return;
      }
      const path = await download.path();
      if (!path) return;
      const info = await stat(path);
      if (info.size < 8 || info.size > limit) return;
      const bytes = await readFile(path);
      if (bytes.byteLength <= limit && isPdfMagic(bytes)) {
        resolvePdf(bytes);
      }
    } catch {
      // Ignore individual download errors; timeout resolves cleanly to null.
    } finally {
      await download.delete().catch(() => undefined);
    }
  };

  const onResponse = async (response: PlaywrightResponse) => {
    try {
      if (settled || response.status() !== 200) return;
      const respOrigin = URL.parse(response.url())?.origin;
      if (!respOrigin || !allowed.has(respOrigin)) return;
      const ct = response.headers()["content-type"] ?? "";
      if (!/^application\/pdf(?:\s*;|$)/i.test(ct)) return;
      const cl = Number(response.headers()["content-length"]);
      if (Number.isFinite(cl) && cl > limit) return;
      const bytes = await response.body();
      if (bytes.byteLength <= limit && isPdfMagic(bytes)) {
        resolvePdf(bytes);
      }
    } catch {
      // Ignore non-readable responses (e.g. converted to browser download).
    }
  };

  page.on("download", onDownload);
  page.on("response", onResponse);
  let timer = setTimeout(() => resolvePdf(null), 10_000);
  try {
    // Navigating to /pdfft can either trigger a native browser download
    // (causing goto to reject with "Download is starting") or load an HTML
    // interstitial that redirects to pdf.sciencedirectassets.com.
    let downloadTriggered = false;
    await page
      .goto(url, { waitUntil: "domcontentloaded", timeout: 10_000 })
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error);
        if (/download is starting/i.test(msg)) {
          downloadTriggered = true;
        } else {
          resolvePdf(null);
        }
        return null;
      });
    if (!settled && !downloadTriggered) {
      clearTimeout(timer);
      timer = setTimeout(() => resolvePdf(null), 4_000);
    }
    return await pdfPromise;
  } finally {
    clearTimeout(timer);
    page.off("download", onDownload);
    page.off("response", onResponse);
  }
}

export async function readSameOriginPublisherPdf(
  page: Page,
  url: string,
  limit: number,
  stage: (stage: PublisherPdfBrowserStage) => void,
  extraAllowedOrigins: readonly string[] = [],
  privateOrigin?: string,
) {
  const origin = new URL(url).origin;
  const trustedOrigins = Array.from(
    new Set([
      origin,
      ...(origin === scienceDirectOrigin ? [scienceDirectAssetOrigin] : []),
      ...extraAllowedOrigins,
    ]),
  );
  const allowedSet = new Set(trustedOrigins);
  const routeHandler = async (
    route: Parameters<Parameters<Page["route"]>[1]>[0],
  ) => {
    const request = route.request();
    const reqOrigin = URL.parse(request.url())?.origin ?? "";
    if (!allowedSet.has(reqOrigin)) {
      return route.abort();
    }
    try {
      const headers = new Headers(await request.allHeaders());
      for (const key of ["host", "connection", "content-length", "transfer-encoding"])
        headers.delete(key);
      headers.set("accept-encoding", "identity");
      const policy = { trustedOrigin: privateOrigin };
      const signal = AbortSignal.timeout(10_000);
      let target = request.url();
      let method = request.method();
      let body = request.postData() ?? undefined;
      for (let hop = 0; hop <= 4; hop++) {
        const response = await outboundFetch(target, {
          headers, method, body, signal, redirect: "manual",
        }, policy);
        if (![301, 302, 303, 307, 308].includes(response.status)) {
          const responseHeaders = new Headers(response.headers);
          for (const key of ["connection", "transfer-encoding", "content-length", "set-cookie"])
            responseHeaders.delete(key);
          const cookies = response.headers.getSetCookie();
          const type = response.headers.get("content-type") ?? "";
          const bytes = await readBounded(response.body,
            /^application\/pdf(?:\s*;|$)/i.test(type) ? limit : Math.min(limit, 4 * 1024 * 1024),
            signal);
          return route.fulfill({
            status: response.status,
            headers: {
              ...Object.fromEntries(responseHeaders),
              ...(cookies.length && { "set-cookie": cookies.join("\n") }),
            },
            body: bytes,
          });
        }
        const location = response.headers.get("location");
        void response.body?.cancel().catch(() => undefined);
        const next = location ? URL.parse(location, target) : null;
        if (!next || !allowedSet.has(next.origin)) return route.abort();
        if (next.origin !== reqOrigin) {
          if (method !== "GET") return route.abort();
          const asset = await outboundFetch(next.href, { signal });
          const type = asset.headers.get("content-type") ?? "";
          if (!asset.ok || !/^application\/pdf(?:\s*;|$)/i.test(type)) {
            void asset.body?.cancel().catch(() => undefined);
            return route.abort();
          }
          const bytes = await readBounded(asset.body, limit, signal);
          if (!isPdfMagic(bytes)) return route.abort();
          return route.fulfill({ status: 200, contentType: type, body: bytes });
        }
        if ((response.status === 303 && method !== "HEAD") ||
            ([301, 302].includes(response.status) && method === "POST")) {
          method = "GET";
          body = undefined;
          headers.delete("content-type");
        }
        target = next.href;
      }
      return route.abort();
    } catch {
      return route.abort();
    }
  };
  await page.route("**/*", routeHandler);
  try {
    const landing = await checkPublisherPage(page, origin, 0);
    if (landing?.reason === "blocked") {
      stage("landing_blocked");
      return null;
    }
    if (
      landing?.statusCode !== 200 ||
      URL.parse(page.url())?.origin !== origin
    ) {
      stage("landing_unavailable");
      return null;
    }

    // Fast path: direct same-origin PDF response without redirect.
    const encoded = await page.evaluate(
      async ({ url, limit, origin }) => {
        if (location.origin !== origin) return null;
        const response = await fetch(url, {
          credentials: "same-origin",
          redirect: "error",
          signal: AbortSignal.timeout(12_000),
        }).catch(() => null);
        if (
          !response ||
          response.status !== 200 ||
          !/^application\/pdf(?:\s*;|$)/i.test(
            response.headers.get("content-type") ?? "",
          ) ||
          Number(response.headers.get("content-length")) > limit ||
          !response.body
        )
          return null;
        const reader = response.body.getReader();
        const chunks: string[] = [];
        let length = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > limit) {
            await reader.cancel();
            return null;
          }
          for (let offset = 0; offset < value.byteLength; offset += 16384) {
            chunks.push(
              btoa(
                String.fromCharCode(...value.subarray(offset, offset + 16384)),
              ),
            );
          }
        }
        return chunks;
      },
      { url, limit, origin },
    );
    if (encoded?.length) {
      stage("pdf_received");
      return Buffer.concat(encoded.map((chunk) => Buffer.from(chunk, "base64")));
    }

    // ScienceDirect /pdfft redirects (HTTP 302 or HTML interstitial) to signed
    // asset URLs on pdf.sciencedirectassets.com or triggers a native download.
    // Only allow this navigation capture when trusted asset origins are configured.
    if (trustedOrigins.length > 1) {
      const captured = await captureTrustedNavigationPdf(
        page,
        url,
        trustedOrigins,
        limit,
      );
      if (captured) {
        stage("pdf_received");
        return captured;
      }
    }

    stage("response_rejected");
    return null;
  } finally {
    await page.unroute?.("**/*", routeHandler).catch(() => undefined);
  }
}
