import { outboundUrl, resolveOutbound } from "../outbound";
import {
  hasPublisherProof,
  publisherTestReason,
  publisherTestLabels,
  publisherAttemptDetail,
  publisherAttemptHints,
  type PublisherAttemptDetail,
  type PublisherTestReason,
  type ScienceDirectTabs,
} from "@/shared/v5";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { homedir } from "node:os";
import type {
  PublisherBrowserInfo,
  PublisherLoginResponse,
  PublisherConfigUpdateInput,
} from "@/shared/v6";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, win32 } from "node:path";
import type { BrowserContext, Frame, Page } from "playwright-core";
import {
  checkPublisherPage,
  checkScienceDirectPersistentPage,
  classifyAccess,
  observeScienceDirectPage,
  readSameOriginPublisherPdf,
  type PublisherPdfBrowserStage,
  withPersistentPublisherPage,
  withPublisherPage,
} from "./browser";
import {
  PUBLISHERS,
  PUBLISHER_IDS,
  domainMatchesHost,
  getPublisherDefinition,
  matchPublisherByHost,
  normalizeHostname,
  type PublisherDefinition,
  type PublisherId,
} from "./registry";

export interface PublisherCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

export interface StoredPublisherSession {
  publisherId: string;
  savedAt?: string;
  method?: "browser" | "manual";
  cookieHeader?: string;
  cookies?: PublisherCookie[];
  origins?: unknown[];
  portalUrl?: string | null;
  proxyPrefixUrl?: string | null;
  institutionName?: string;
  userAgent?: string;
  [key: string]: unknown;
}

interface PublisherMetaEntry {
  loggedInAt: string | null;
  cookieCount: number;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestReason: PublisherTestReason | null;
  lastAttemptReason: PublisherTestReason | null;
  lastAttemptDetail?: PublisherAttemptDetail | null;
  method: "browser" | "manual" | null;
  portalUrl?: string | null;
  proxyPrefixUrl: string | null;
  institutionName: string;
}

interface PublisherMetaFile {
  institutions: string[];
  proxyPrefixUrl: string | null;
  publishers: Partial<Record<PublisherId, PublisherMetaEntry>>;
}

export interface PublisherLoginState {
  status: "browser_opened" | "saved" | "closed" | "failed";
  loginUrl: string;
  message: string;
  startedAt: string;
  savedAt?: string;
  scienceDirectTabs?: ScienceDirectTabs;
}

export interface PublisherPublicState {
  id: PublisherId;
  label: string;
  labelZh: string;
  domains: string[];
  loginUrl: string;
  testUrl: string;
  institutionHint: string;
  institutionName: string;
  supportsProxyPrefix: boolean;
  hasSession: boolean;
  hasCookies: boolean;
  cookieCount: number;
  loggedInAt: string | null;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestReason: PublisherTestReason | null;
  lastAttemptReason: PublisherTestReason | null;
  lastAttemptDetail: PublisherAttemptDetail | null;
  portalUrl: string | null;
  proxyPrefixUrl: string | null;
  loginState: PublisherLoginState | null;
}

export type PublisherLoginResult = PublisherLoginResponse;

export interface PublisherSessionTestResult {
  ok: boolean;
  reason: PublisherTestReason;
  statusCode: number | null;
  cookieCount: number;
  message: string;
}

export class PublisherError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface ActiveBrowserLogin {
  context: BrowserContext;
  detected: PublisherBrowserInfo;
  closing?: Promise<void>;
  confirming?: AbortController;
  reopening?: Promise<PublisherLoginResult>;
  reviewPage?: Page;
  loginUrl: string;
  startedAt: string;
}

// The directory, login and logout routes can be loaded in separate Next bundles.
const runtime = globalThis as typeof globalThis & {
  folioPublisherLogins?: {
    states: Map<string, PublisherLoginState>;
    active: Map<string, ActiveBrowserLogin>;
    starting: Map<string, Promise<PublisherLoginResult>>;
    profileLocks: Map<string, Promise<void>>;
  };
};
const {
  states: loginStates,
  active: activeBrowsers,
  starting,
  profileLocks,
} = (runtime.folioPublisherLogins ??= {
  states: new Map(),
  active: new Map(),
  starting: new Map(),
  profileLocks: new Map(),
});
// Ensure hot-reloaded runtimes from earlier code also have profileLocks.
const locks = (runtime.folioPublisherLogins.profileLocks ??=
  profileLocks ?? new Map());

async function withProfileLock<T>(
  id: PublisherId,
  work: () => Promise<T>,
): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const next = prev.then(() => gate);
  locks.set(id, next);
  await prev;
  try {
    return await work();
  } finally {
    release();
    if (locks.get(id) === next) locks.delete(id);
  }
}
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Folio/5.0";

export function getPublisherSessionsDir(): string {
  const custom = process.env.FOLIO_DATA_DIR?.trim();
  const base = custom
    ? resolve(/*turbopackIgnore: true*/ custom)
    : join(/*turbopackIgnore: true*/ process.cwd(), "data");
  return join(base, "publisher-sessions");
}

export function getPublisherSessionPath(publisherId: string): string {
  return join(getPublisherSessionsDir(), `${publisherId}.json`);
}

function profileDirectory(id: PublisherId) {
  return join(getPublisherSessionsDir(), "profiles", id);
}

function prepareProfile(id: PublisherId) {
  const profile = profileDirectory(id);
  for (const dir of [getPublisherSessionsDir(), dirname(profile), profile]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error("登录目录无效");
    chmodSync(dir, 0o700);
  }
  return profile;
}

export function getPublisherMetaPath(): string {
  return join(getPublisherSessionsDir(), "meta.json");
}

function writeSecureJson(targetPath: string, data: unknown) {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(data, null, 2), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(tmpPath, targetPath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

function requirePublisher(publisherId: string): PublisherDefinition {
  const definition = getPublisherDefinition(publisherId);
  if (!definition) {
    throw new PublisherError(404, "未找到该出版商通道");
  }
  if (definition.id === "institution_proxy") {
    const prefix = globalProxyPrefix(readMeta());
    if (prefix) {
      const loginUrl = new URL(prefix).origin + "/";
      return {
        ...definition,
        loginUrl,
        testUrl: loginUrl,
        domains: [new URL(loginUrl).hostname],
      };
    }
  }
  return definition;
}

function readSessionFile(
  publisherId: PublisherId,
): StoredPublisherSession | null {
  const file = getPublisherSessionPath(publisherId);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    return raw as StoredPublisherSession;
  } catch {
    return null;
  }
}

function emptyMeta(): PublisherMetaFile {
  return {
    institutions: [],
    proxyPrefixUrl: null,
    publishers: {},
  };
}

function readMeta(): PublisherMetaFile {
  const file = getPublisherMetaPath();
  if (!existsSync(file)) return emptyMeta();
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      return emptyMeta();
    const record = raw as Record<string, unknown>;
    const meta = emptyMeta();
    if (Array.isArray(record.institutions))
      meta.institutions = record.institutions.filter(
        (s): s is string => typeof s === "string" && !!s.trim(),
      );
    if (
      typeof record.proxyPrefixUrl === "string" &&
      record.proxyPrefixUrl.trim()
    ) {
      meta.proxyPrefixUrl = record.proxyPrefixUrl.trim();
    }
    const publishers = record.publishers;
    if (
      publishers &&
      typeof publishers === "object" &&
      !Array.isArray(publishers)
    ) {
      for (const id of PUBLISHER_IDS) {
        const channels = publishers as Record<string, unknown>;
        const entry = channels[id];
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
          continue;
        const e = entry as Record<string, unknown>;
        meta.publishers[id] = {
          loggedInAt: typeof e.loggedInAt === "string" ? e.loggedInAt : null,
          cookieCount: typeof e.cookieCount === "number" ? e.cookieCount : 0,
          lastTestedAt:
            typeof e.lastTestedAt === "string" ? e.lastTestedAt : null,
          lastTestOk: typeof e.lastTestOk === "boolean" ? e.lastTestOk : null,
          lastTestReason:
            publisherTestReason.safeParse(e.lastTestReason).data ??
            (typeof e.lastTestOk === "boolean" ? "unknown" : null),
          lastAttemptReason:
            publisherTestReason.safeParse(e.lastAttemptReason).data ?? null,
          lastAttemptDetail:
            publisherAttemptDetail.safeParse(e.lastAttemptDetail).data ?? null,
          method:
            e.method === "browser" || e.method === "manual" ? e.method : null,
          portalUrl: typeof e.portalUrl === "string" ? e.portalUrl : null,
          proxyPrefixUrl:
            typeof e.proxyPrefixUrl === "string" ? e.proxyPrefixUrl : null,
          institutionName:
            typeof e.institutionName === "string"
              ? e.institutionName.trim()
              : "",
        };
        const name = meta.publishers[id].institutionName;
        if (name && !meta.institutions.includes(name))
          meta.institutions.push(name);
      }
    }
    return meta;
  } catch {
    return emptyMeta();
  }
}

function writeMeta(meta: PublisherMetaFile) {
  const sanitized: PublisherMetaFile = {
    institutions: [...new Set(meta.institutions)],
    proxyPrefixUrl: meta.proxyPrefixUrl || null,
    publishers: {},
  };
  for (const id of PUBLISHER_IDS) {
    const entry = meta.publishers[id];
    if (!entry) continue;
    sanitized.publishers[id] = {
      loggedInAt: entry.loggedInAt ?? null,
      cookieCount: entry.cookieCount ?? 0,
      lastTestedAt: entry.lastTestedAt ?? null,
      lastTestOk: entry.lastTestOk ?? null,
      lastTestReason: entry.lastTestReason,
      lastAttemptReason: entry.lastAttemptReason,
      lastAttemptDetail: entry.lastAttemptDetail ?? null,
      method: entry.method ?? null,
      portalUrl: entry.portalUrl ?? null,
      proxyPrefixUrl: entry.proxyPrefixUrl ?? null,
      institutionName: entry.institutionName,
    };
  }
  writeSecureJson(getPublisherMetaPath(), sanitized);
}

export function savedInstitutions() {
  return readMeta().institutions;
}

function parseCookieHeader(
  header: string,
): Array<{ name: string; value: string }> {
  const pairs: Array<{ name: string; value: string }> = [];
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!name) continue;
    pairs.push({ name, value });
  }
  return pairs;
}

function isCookieExpired(cookie: PublisherCookie): boolean {
  if (typeof cookie.expires !== "number" || cookie.expires <= 0) return false;
  return cookie.expires * 1000 <= Date.now();
}

function sessionCookieCount(session: StoredPublisherSession | null): number {
  if (!session) return 0;
  if (Array.isArray(session.cookies)) {
    const active = session.cookies.filter(
      (cookie) =>
        cookie &&
        typeof cookie === "object" &&
        typeof cookie.name === "string" &&
        typeof cookie.value === "string" &&
        !isCookieExpired(cookie),
    );
    if (active.length > 0) return active.length;
  }
  if (typeof session.cookieHeader === "string" && session.cookieHeader.trim()) {
    return parseCookieHeader(session.cookieHeader).length;
  }
  return 0;
}

function normalizeProxyPrefix(value: string): string {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PublisherError(400, "代理前缀 URL 格式无效");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PublisherError(400, "代理前缀 URL 仅支持 http/https");
  }
  if (parsed.username || parsed.password)
    throw new PublisherError(400, "代理前缀不能包含登录凭据");
  return trimmed;
}

function normalizePortalUrl(value: string): string {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PublisherError(400, "机构访问入口 URL 格式无效");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PublisherError(400, "机构访问入口 URL 仅支持 http/https");
  }
  if (parsed.username || parsed.password)
    throw new PublisherError(400, "机构访问入口 URL 不能包含登录凭据");
  return parsed.href;
}

function configuredPortalUrl(id: PublisherId): string | null {
  const meta = readMeta();
  const fromMeta = meta.publishers[id]?.portalUrl?.trim();
  if (fromMeta) return fromMeta;
  const fromSession = readSessionFile(id)?.portalUrl?.trim();
  return fromSession || null;
}

export function deriveCleanBrowserUserAgent(
  executablePath: string,
  savedUserAgent?: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const trimmed = savedUserAgent?.trim();
  if (trimmed) {
    return trimmed.replace(/\bHeadlessChrome\//g, "Chrome/");
  }
  if (platform !== "darwin") return undefined;
  try {
    const plistPath = join(dirname(dirname(executablePath)), "Info.plist");
    if (!existsSync(plistPath)) return undefined;
    const plist = readFileSync(plistPath, "utf8");
    const match =
      /<key>CFBundleShortVersionString<\/key>\s*<string>(\d+)\./i.exec(plist);
    const major = match?.[1];
    if (!major) return undefined;
    const isEdge = /microsoft edge/i.test(executablePath);
    return (
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ` +
      `(KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36` +
      (isEdge ? ` Edg/${major}.0.0.0` : "")
    );
  } catch {
    return undefined;
  }
}

function buildProxiedUrl(prefix: string, targetUrl: string): string | null {
  const trimmed = prefix.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return null;
  } catch {
    return null;
  }
  if (trimmed.includes("{url}")) {
    return trimmed.replace("{url}", encodeURIComponent(targetUrl));
  }
  if (/[?&]url=$/.test(trimmed) || trimmed.endsWith("=")) {
    return trimmed + encodeURIComponent(targetUrl);
  }
  return trimmed.endsWith("/")
    ? trimmed + targetUrl
    : `${trimmed}/${targetUrl}`;
}

function globalProxyPrefix(meta: PublisherMetaFile): string | null {
  const fromMeta = meta.proxyPrefixUrl?.trim();
  if (fromMeta) return fromMeta;
  const session = readSessionFile("institution_proxy");
  const fromSession = session?.proxyPrefixUrl?.trim();
  return fromSession || null;
}

function cookieHeaderForHost(
  publisherId: PublisherId,
  host: string,
  session = readSessionFile(publisherId),
): string | null {
  if (!session) return null;
  if (typeof session.cookieHeader === "string" && session.cookieHeader.trim()) {
    const pairs = parseCookieHeader(session.cookieHeader);
    return pairs.length > 0
      ? pairs.map((pair) => `${pair.name}=${pair.value}`).join("; ")
      : null;
  }
  if (!Array.isArray(session.cookies)) return null;
  const pairs = session.cookies
    .filter((cookie) => {
      if (
        !cookie ||
        typeof cookie !== "object" ||
        typeof cookie.name !== "string" ||
        typeof cookie.value !== "string"
      ) {
        return false;
      }
      if (isCookieExpired(cookie)) return false;
      if (
        typeof cookie.domain === "string" &&
        cookie.domain.trim() &&
        !domainMatchesHost(cookie.domain, host)
      ) {
        return false;
      }
      return true;
    })
    .map((cookie) => `${cookie.name}=${cookie.value}`);
  return pairs.length > 0 ? pairs.join("; ") : null;
}

/**
 * Match a URL against the 8 publisher channels, load non-expired saved cookies
 * for that host only, and resolve an optional institutional WebVPN/EZproxy URL. Cookies
 * are NEVER attached to unrelated hosts or to other publishers.
 */
export function trustedPdfOrigin(target: URL): string | undefined {
  const meta = readMeta();
  const prefixes = [globalProxyPrefix(meta), ...Object.values(meta.publishers).map((entry) => entry?.proxyPrefixUrl)];
  return prefixes.some((prefix) => prefix && URL.parse(prefix)?.origin === target.origin)
    ? target.origin : undefined;
}

export function buildPublisherRequestHeaders(url: string): {
  headers: Record<string, string>;
  proxiedUrl: string | null;
} {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { headers: {}, proxiedUrl: null };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { headers: {}, proxiedUrl: null };
  }
  const host = parsed.hostname.toLowerCase();
  const publisher = matchPublisherByHost(host);
  const meta = readMeta();
  let cookieHeader: string | null = null;
  let proxiedUrl: string | null = null;

  if (publisher) {
    cookieHeader = cookieHeaderForHost(publisher.id, host);
    const proxyPrefix =
      meta.publishers[publisher.id]?.proxyPrefixUrl ?? globalProxyPrefix(meta);
    if (proxyPrefix) {
      proxiedUrl = buildProxiedUrl(proxyPrefix, parsed.toString());
    }
  } else {
    const prefix = globalProxyPrefix(meta);
    if (
      prefix &&
      host === normalizeHostname(prefix) &&
      parsed.origin === new URL(prefix).origin
    ) {
      cookieHeader = cookieHeaderForHost("institution_proxy", host);
    }
  }

  return {
    headers: cookieHeader ? { Cookie: cookieHeader } : {},
    proxiedUrl,
  };
}

export function getPublisherLoginState(
  publisherId: string,
): PublisherLoginState | null {
  const state = loginStates.get(publisherId) ?? null;
  const active = activeBrowsers.get(publisherId);
  if (
    publisherId !== "elsevier" ||
    state?.status !== "browser_opened" ||
    !active
  )
    return state;
  const publisherOrigin = new URL(requirePublisher(publisherId).testUrl).origin;
  const scienceDirectTabs: ScienceDirectTabs = {
    publisher: 0,
    institutionEntry: 0,
    elsevierIdentity: 0,
    otherSite: 0,
    unavailable: 0,
  };
  for (const page of active.context.pages()) {
    const url = URL.parse(page.url());
    if (url?.origin === publisherOrigin) {
      scienceDirectTabs.publisher++;
      if (url.pathname === "/user/institution/login")
        scienceDirectTabs.institutionEntry++;
    } else if (url?.origin === "https://id.elsevier.com") {
      scienceDirectTabs.elsevierIdentity++;
    } else if (url?.protocol === "https:" || url?.protocol === "http:") {
      scienceDirectTabs.otherSite++;
    } else {
      scienceDirectTabs.unavailable++;
    }
  }
  return { ...state, scienceDirectTabs };
}

export function getPublisherState(publisherId: string): PublisherPublicState {
  const definition = requirePublisher(publisherId);
  const session = readSessionFile(definition.id);
  const meta = readMeta();
  const entry = meta.publishers[definition.id];
  const cookieCount = sessionCookieCount(session);
  const portalUrl = entry?.portalUrl ?? session?.portalUrl ?? null;
  const proxyPrefixUrl =
    definition.id === "institution_proxy"
      ? (meta.proxyPrefixUrl ??
        entry?.proxyPrefixUrl ??
        session?.proxyPrefixUrl ??
        null)
      : (entry?.proxyPrefixUrl ?? session?.proxyPrefixUrl ?? null);
  const hasSession =
    Boolean(session) && (cookieCount > 0 || Boolean(proxyPrefixUrl));
  return {
    id: definition.id,
    label: definition.label,
    labelZh: definition.labelZh,
    domains: [...definition.domains],
    loginUrl: definition.loginUrl,
    testUrl: definition.testUrl,
    institutionHint: definition.institutionHint,
    institutionName: entry?.institutionName ?? "",
    supportsProxyPrefix: definition.supportsProxyPrefix,
    hasSession,
    hasCookies: cookieCount > 0,
    cookieCount,
    loggedInAt: entry?.loggedInAt ?? session?.savedAt ?? null,
    lastTestedAt: entry?.lastTestedAt ?? null,
    lastTestOk: entry?.lastTestReason
      ? hasPublisherProof(entry.lastTestReason)
      : null,
    lastTestReason: entry?.lastTestReason ?? null,
    lastAttemptReason: entry?.lastAttemptReason ?? null,
    lastAttemptDetail: entry?.lastAttemptDetail ?? null,
    portalUrl,
    proxyPrefixUrl,
    loginState: getPublisherLoginState(definition.id),
  };
}

export function listPublisherStates(): PublisherPublicState[] {
  return PUBLISHERS.map((definition) => getPublisherState(definition.id));
}

// Tokenize copied DevTools arguments as data. No shell expansion or execution.
function curlCookies(command: string) {
  const args =
    command
      .replace(/[\\^]\r?\n/g, " ")
      .replace(/\^"/g, '"')
      .match(/'(?:[^']*)'|"(?:\\.|[^"\\])*"|[^\s"']+/g)
      ?.map((arg) => (/^['"]/.test(arg) ? arg.slice(1, -1) : arg)) ?? [];
  if (!/^curl(?:\.exe)?$/i.test(args[0] ?? ""))
    throw new PublisherError(400, "请粘贴有效的 cURL 命令");
  const values: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const flag = args[i]!;
    if (flag === "-b" || flag === "--cookie") values.push(args[++i] ?? "");
    if (flag === "-H" || flag === "--header") {
      const header = args[++i] ?? "";
      if (/^cookie\s*:/i.test(header))
        values.push(header.replace(/^cookie\s*:\s*/i, ""));
    }
  }
  if (!values.length) throw new PublisherError(400, "未找到 Cookie 请求头");
  return values.join("; ");
}

export async function saveManualPublisherSession(
  publisherId: string,
  input: PublisherConfigUpdateInput,
): Promise<PublisherPublicState> {
  const definition = requirePublisher(publisherId);
  const { id } = definition;
  const meta = readMeta(),
    previous = meta.publishers[id];
  const old = readSessionFile(id);
  const name = input.institutionName?.trim() ?? previous?.institutionName ?? "";
  const portalUrl =
    input.portalUrl === undefined
      ? (previous?.portalUrl ?? old?.portalUrl ?? null)
      : input.portalUrl.trim()
        ? normalizePortalUrl(input.portalUrl)
        : null;
  const prefix = input.proxyPrefix ?? input.proxyPrefixUrl;
  const proxyPrefixUrl =
    prefix === undefined
      ? (previous?.proxyPrefixUrl ?? old?.proxyPrefixUrl ?? null)
      : prefix.trim()
        ? normalizeProxyPrefix(prefix)
        : null;
  const header =
    input.curlCommand !== undefined
      ? curlCookies(input.curlCommand)
      : input.cookieHeader;
  if (
    header === undefined &&
    prefix === undefined &&
    input.institutionName === undefined &&
    input.portalUrl === undefined
  )
    throw new PublisherError(400, "请提供机构、入口链接、Cookie 或代理前缀");
  // Never forward a prior proxy credential to a new destination.
  const reset =
    id === "institution_proxy" &&
    proxyPrefixUrl !== (old?.proxyPrefixUrl ?? null);
  const session: StoredPublisherSession = {
    ...(reset ? {} : old),
    publisherId: id,
    institutionName: name,
    portalUrl,
    proxyPrefixUrl,
  };
  if (header !== undefined) {
    const value = header.trim().replace(/^cookie\s*:\s*/i, "");
    const pairs = parseCookieHeader(value);
    if (
      !pairs.length ||
      value.length > 16384 ||
      /[\r\n]/.test(value) ||
      pairs.some((pair) => /[\s:]/.test(pair.name))
    )
      throw new PublisherError(400, "Cookie 格式无效");
    session.cookieHeader = pairs
      .map((pair) => pair.name + "=" + pair.value)
      .join("; ");
    session.savedAt = new Date().toISOString();
    session.method = "manual";
    delete session.cookies;
    delete session.origins;
  }
  let proof: PublisherTestReason | null = null;
  if (header !== undefined && sessionCookieCount(old)) {
    const target =
      id === "institution_proxy" && proxyPrefixUrl
        ? new URL(proxyPrefixUrl).origin + "/"
        : definition.testUrl;
    const checked = await verifySession(
      { ...definition, testUrl: target },
      session,
    );
    assertUnchanged(id, old);
    if (!checked.ok) rejectAttempt(id, checked.reason);
    proof = checked.reason;
  }
  // Other publishers may have changed during the check.
  const latest = readMeta();
  if (id === "institution_proxy") latest.proxyPrefixUrl = proxyPrefixUrl;
  if (name && !latest.institutions.includes(name))
    latest.institutions.push(name);
  const unchanged =
    header === undefined && !reset ? latest.publishers[id] : null;
  latest.publishers[id] = {
    loggedInAt: session.savedAt ?? null,
    cookieCount: sessionCookieCount(session),
    lastTestedAt: proof ? session.savedAt! : (unchanged?.lastTestedAt ?? null),
    lastTestOk: proof ? true : (unchanged?.lastTestOk ?? null),
    lastTestReason: proof ?? unchanged?.lastTestReason ?? null,
    lastAttemptReason: null,
    method: session.method ?? null,
    portalUrl,
    proxyPrefixUrl,
    institutionName: name,
  };
  commitSession(id, session, latest);
  if (!activeBrowsers.has(id)) loginStates.delete(id);
  return getPublisherState(id);
}

export async function clearPublisherSession(
  publisherId: string,
): Promise<PublisherPublicState> {
  const definition = requirePublisher(publisherId);
  const pending = starting.get(definition.id);
  if (pending) await pending.catch(() => undefined);
  const active = activeBrowsers.get(definition.id);
  if (active) await closeLogin(definition.id, active);
  const profile = profileDirectory(definition.id);
  if (
    existsSync(profile) &&
    lstatSync(getPublisherSessionsDir()).isDirectory() &&
    lstatSync(dirname(profile)).isDirectory()
  )
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  const file = getPublisherSessionPath(definition.id);
  if (existsSync(file)) {
    rmSync(file, { force: true });
  }
  const meta = readMeta();
  delete meta.publishers[definition.id];
  if (definition.id === "institution_proxy") {
    meta.proxyPrefixUrl = null;
  }
  writeMeta(meta);
  loginStates.delete(definition.id);
  return getPublisherState(definition.id);
}

function updateTestMeta(
  publisherId: PublisherId,
  cookieCount: number,
  reason: PublisherTestReason,
) {
  const meta = readMeta();
  const previous = meta.publishers[publisherId];
  const session = readSessionFile(publisherId);
  meta.publishers[publisherId] = {
    loggedInAt: previous?.loggedInAt ?? session?.savedAt ?? null,
    cookieCount,
    lastTestedAt: new Date().toISOString(),
    lastTestOk: hasPublisherProof(reason),
    lastTestReason: reason,
    lastAttemptReason: previous?.lastAttemptReason ?? null,
    lastAttemptDetail: previous?.lastAttemptDetail ?? null,
    method: previous?.method ?? null,
    portalUrl: previous?.portalUrl ?? session?.portalUrl ?? null,
    proxyPrefixUrl: previous?.proxyPrefixUrl ?? session?.proxyPrefixUrl ?? null,
    institutionName: previous?.institutionName ?? "",
  };
  writeMeta(meta);
}

function browserAccess(url: string, session: StoredPublisherSession) {
  if (process.env.NODE_ENV === "test" || process.env.FOLIO_DISABLE_LLM === "1")
    return null;
  const installed = detectSystemBrowsers()[0];
  if (!installed) return null;
  const { hostname, origin } = new URL(url);
  const cookies: Parameters<BrowserContext["addCookies"]>[0] =
    session.cookieHeader
      ? parseCookieHeader(session.cookieHeader).map((pair) => ({
          ...pair,
          url: origin,
        }))
      : (session.cookies ?? [])
          .filter(
            (cookie) =>
              cookie.domain &&
              domainMatchesHost(cookie.domain, hostname) &&
              !isCookieExpired(cookie),
          )
          .map(
            ({
              name,
              value,
              domain,
              path,
              expires,
              httpOnly,
              secure,
              sameSite,
            }) => ({
              name,
              value,
              domain,
              path: path || "/",
              expires,
              httpOnly,
              secure,
              sameSite:
                sameSite === "Strict" ||
                sameSite === "Lax" ||
                sameSite === "None"
                  ? sameSite
                  : undefined,
            }),
          );
  return cookies.length
    ? { executablePath: installed.executablePath, cookies }
    : null;
}

function persistentProfileAccess(
  publisherId: PublisherId,
  session: StoredPublisherSession | null,
) {
  if (process.env.NODE_ENV === "test" || process.env.FOLIO_DISABLE_LLM === "1")
    return null;
  if (session?.method !== "browser") return null;
  const installed = detectSystemBrowsers()[0];
  if (!installed) return null;
  const profileDir = profileDirectory(publisherId);
  if (!existsSync(profileDir)) return null;
  return {
    executablePath: installed.executablePath,
    profileDir,
    userAgent: deriveCleanBrowserUserAgent(
      installed.executablePath,
      session.userAgent,
    ),
  };
}

export async function downloadPublisherPdfInBrowser(
  url: string,
  limit: number,
  reportStage?: (stage: PublisherPdfBrowserStage) => void,
) {
  const target = new URL(url);
  if (target.protocol !== "https:") return null;
  const publisher = matchPublisherByHost(target.hostname);
  if (!publisher) {
    const proxy = globalProxyPrefix(readMeta());
    if (!proxy || new URL(proxy).origin !== target.origin) return null;
  }
  const publisherId: PublisherId = publisher?.id ?? "institution_proxy";

  const trustedOrigin = trustedPdfOrigin(target);
  try {
    await resolveOutbound(outboundUrl(url, { trustedOrigin }), { trustedOrigin });
  } catch {
    return null;
  }
  const runOnPage = (page: Page) => {
    reportStage?.("started");
    return readSameOriginPublisherPdf(page, url, limit, (stage) => reportStage?.(stage), [], trustedOrigin);
  };

  // Path 1: If the interactive managed login browser is currently open, reuse a
  // temporary tab inside its live visible context (no profile lock conflict,
  // no headless fingerprint, full live cf_clearance & institutional state).
  const active = activeBrowsers.get(publisherId);
  if (active && !active.closing && process.env.FOLIO_DISABLE_LLM !== "1") {
    reportStage?.("launching");
    let tab: Page | undefined;
    try {
      const openedTab = await active.context.newPage();
      tab = openedTab;
      return await runOnPage(openedTab);
    } catch {
      return null;
    } finally {
      await tab?.close().catch(() => undefined);
    }
  }

  const session = readSessionFile(publisherId);
  if (!session) {
    reportStage?.("no_session");
    return null;
  }

  // Path 2: Reuse the saved persistent Edge/Chrome profile (preserving
  // cf_clearance, institutional cookies, localStorage, and clean Edge UA).
  const persistent = persistentProfileAccess(publisherId, session);
  if (persistent) {
    reportStage?.("launching");
    return withProfileLock(publisherId, () =>
      withPersistentPublisherPage(
        persistent.executablePath,
        persistent.profileDir,
        20_000,
        runOnPage,
        persistent.userAgent,
      ),
    );
  }

  // Path 3: Ephemeral fallback for manual cookie/cURL sessions.
  const access = browserAccess(url, session);
  if (!access) {
    reportStage?.("unavailable");
    return null;
  }
  reportStage?.("launching");
  return withPublisherPage(
    access.executablePath,
    access.cookies,
    15_000,
    runOnPage,
    deriveCleanBrowserUserAgent(access.executablePath, session.userAgent),
  );
}

// Inspect a bounded prefix, excluding non-visible scripts, styles and attributes.
async function responseText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let html = "";
  try {
    while (html.length < 256 * 1024) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(
      /<(script|style|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,
      " ",
    )
    .replace(
      /<(\w+)\b[^>]*\s(?:hidden\b|aria-hidden=["']true["']|style=["'][^"']*(?:display:\s*none|visibility:\s*hidden))[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,
      " ",
    )
    .replace(/<[^>]*>/g, " ")
    .replace(/(?:\s|&nbsp;)+/g, " ");
}

export async function testPublisherSession(
  publisherId: string,
  options?: { fetchImpl?: typeof fetch },
): Promise<PublisherSessionTestResult> {
  const definition = requirePublisher(publisherId);
  const session = readSessionFile(definition.id);
  const result = await verifySession(definition, session, options?.fetchImpl);
  if (
    session &&
    (process.env.FOLIO_DISABLE_LLM !== "1" || options?.fetchImpl)
  ) {
    assertUnchanged(definition.id, session);
    updateTestMeta(definition.id, result.cookieCount, result.reason);
  }
  return result;
}

async function verifySession(
  definition: PublisherDefinition,
  session: StoredPublisherSession | null,
  fetchImpl?: typeof fetch,
): Promise<PublisherSessionTestResult> {
  const cookieCount = sessionCookieCount(session);
  const targetUrl = definition.testUrl;
  const cookie =
    targetUrl &&
    cookieHeaderForHost(definition.id, new URL(targetUrl).hostname, session);
  if (!session || !cookie) {
    return {
      ok: false,
      statusCode: null,
      cookieCount,
      reason: "unknown",
      message: "未检测到适用于验证页的凭证",
    };
  }

  if (process.env.FOLIO_DISABLE_LLM === "1" && !fetchImpl) {
    return {
      ok: false,
      statusCode: null,
      cookieCount,
      reason: "unknown",
      message: "离线模式已跳过在线校验，会话尚未验证",
    };
  }

  const fetcher = fetchImpl ?? fetch;
  let result: PublisherSessionTestResult;
  try {
    const response = await fetcher(targetUrl, {
      method: "GET",
      redirect: "follow",
      cache: "no-store",
      headers: {
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
        "User-Agent": USER_AGENT,
        Cookie: cookie,
      },
      signal: AbortSignal.timeout(10_000),
    });
    const denied = response.status === 403 || response.status === 401;
    const persistent =
      denied && !fetchImpl && !activeBrowsers.has(definition.id)
        ? persistentProfileAccess(definition.id, session)
        : null;
    const local =
      denied && !fetchImpl && !persistent
        ? browserAccess(targetUrl, session)
        : null;
    const text = await responseText(response).catch((error) => {
      if (!denied) throw error;
      return "";
    });
    result = classifyAccess(
      response.status,
      response.url || targetUrl,
      text,
      cookieCount,
      targetUrl,
    );
    if (persistent) {
      const checked = await withProfileLock(definition.id, () =>
        withPersistentPublisherPage(
          persistent.executablePath,
          persistent.profileDir,
          15_000,
          (page) =>
            definition.id === "elsevier"
              ? checkScienceDirectPersistentPage(page, targetUrl, cookieCount)
              : checkPublisherPage(page, targetUrl, cookieCount),
          persistent.userAgent,
        ),
      );
      if (
        checked &&
        (checked.reason !== "unknown" || result.reason !== "blocked")
      )
        result = checked;
    } else if (local) {
      const checked = await withPublisherPage(
        local.executablePath,
        local.cookies,
        12_000,
        (page) => checkPublisherPage(page, targetUrl, cookieCount),
        deriveCleanBrowserUserAgent(local.executablePath, session.userAgent),
      );
      if (
        checked &&
        (checked.reason !== "unknown" || result.reason !== "blocked")
      )
        result = checked;
    }
  } catch (error) {
    result = {
      ok: false,
      statusCode: null,
      cookieCount,
      reason: "unknown",
      message:
        error instanceof Error &&
        /timeout|timed out|abort/i.test(error.name + " " + error.message)
          ? "校验请求超时（10 秒）"
          : "在线验证失败，请检查网络连接",
    };
  }
  return result;
}

function assertUnchanged(id: PublisherId, old: StoredPublisherSession | null) {
  if (JSON.stringify(readSessionFile(id)) !== JSON.stringify(old))
    throw new PublisherError(409, "会话已变更，请重新验证");
}

// Only the final atomic rename changes the credentials. Roll back the
// non-sensitive index if the credential write fails.
function commitSession(
  id: PublisherId,
  session: StoredPublisherSession,
  meta: PublisherMetaFile,
) {
  const previous = readMeta();
  writeMeta(meta);
  try {
    writeSecureJson(getPublisherSessionPath(id), session);
  } catch (error) {
    writeMeta(previous);
    throw error;
  }
}

function rejectAttempt(
  id: PublisherId,
  reason: PublisherTestReason,
  detail?: PublisherAttemptDetail,
): never {
  const meta = readMeta();
  const session = readSessionFile(id);
  meta.publishers[id] = {
    loggedInAt: session?.savedAt ?? null,
    cookieCount: sessionCookieCount(session),
    lastTestedAt: null,
    lastTestOk: null,
    lastTestReason: null,
    method: session?.method ?? null,
    institutionName: session?.institutionName ?? "",
    portalUrl: session?.portalUrl ?? null,
    proxyPrefixUrl: session?.proxyPrefixUrl ?? null,
    ...meta.publishers[id],
    lastAttemptReason: reason,
    lastAttemptDetail: detail ?? null,
  };
  writeMeta(meta);
  throw new PublisherError(
    409,
    "本次" +
      publisherTestLabels[reason] +
      "，未保存" +
      (sessionCookieCount(session) ? "，原凭证已保留" : "") +
      (detail ? "。" + publisherAttemptHints[detail] : ""),
  );
}

function persistBrowserState(
  id: PublisherId,
  cookies: PublisherCookie[],
  reason: PublisherTestReason,
  userAgent?: string,
) {
  const now = new Date().toISOString();
  const meta = readMeta();
  const previous = meta.publishers[id];
  const old = readSessionFile(id);
  const settings = {
    institutionName: previous?.institutionName ?? old?.institutionName ?? "",
    portalUrl: previous?.portalUrl ?? old?.portalUrl ?? null,
    proxyPrefixUrl: previous?.proxyPrefixUrl ?? old?.proxyPrefixUrl ?? null,
  };
  const session: StoredPublisherSession = {
    publisherId: id,
    method: "browser",
    savedAt: now,
    cookies,
    ...(userAgent ? { userAgent } : {}),
    ...settings,
  };
  meta.publishers[id] = {
    ...settings,
    loggedInAt: now,
    cookieCount: cookies.length,
    lastTestedAt: now,
    lastTestOk: true,
    lastTestReason: reason,
    lastAttemptReason: null,
    method: "browser",
  };
  commitSession(id, session, meta);
}

type InstalledBrowser = PublisherBrowserInfo & { executablePath: string };

// Keep the interactive login profile looking like a normal Edge window:
// Playwright still enables Blink's AutomationControlled feature (making
// navigator.webdriver true) through its default/CDP launch setup, and
// Cloudflare Turnstile / Elsevier human checks loop when they see it.
// Ignore --enable-automation for older Playwright versions as well.
export const MANAGED_LOGIN_ARGS = [
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-sync",
  "--disable-features=msEdgeFRE,EdgeFirstRunExperience",
  "--disable-blink-features=AutomationControlled",
  "--window-size=1280,860",
] as const;

export function managedLoginLaunchOptions(executablePath: string) {
  return {
    executablePath,
    headless: false,
    chromiumSandbox: true,
    viewport: null,
    timeout: 15000,
    ignoreDefaultArgs: ["--enable-automation"],
    args: [...MANAGED_LOGIN_ARGS],
  };
}

const browsers = [
  [
    "msedge",
    "Microsoft Edge",
    "Microsoft/Edge/Application/msedge.exe",
    ["microsoft-edge", "microsoft-edge-stable"],
  ],
  [
    "chrome",
    "Google Chrome",
    "Google/Chrome/Application/chrome.exe",
    ["google-chrome", "google-chrome-stable"],
  ],
  [
    "brave",
    "Brave Browser",
    "BraveSoftware/Brave-Browser/Application/brave.exe",
    ["brave-browser", "brave-browser-stable"],
  ],
  ["arc", "Arc", "TheBrowserCompany/Arc/Arc.exe", ["arc"]],
  [
    "chromium",
    "Chromium",
    "Chromium/Application/chrome.exe",
    ["chromium", "chromium-browser"],
  ],
] as const;

export function detectSystemBrowsers(
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): InstalledBrowser[] {
  const roots = [
    process.env.ProgramFiles ?? "C:\\Program Files",
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    process.env.LOCALAPPDATA,
  ];
  return browsers.flatMap(([id, label, exe, linux]) => {
    const paths =
      platform === "darwin"
        ? ["/Applications", join(homedir(), "Applications")].map((base) =>
            join(
              /*turbopackIgnore: true*/ base,
              label + ".app",
              "Contents/MacOS",
              label,
            ),
          )
        : platform === "win32"
          ? roots.flatMap((base) => (base ? [win32.join(base, exe)] : []))
          : linux.flatMap((name) =>
              ["/usr/bin", "/usr/local/bin", "/snap/bin", "/opt/bin"].map(
                (root) => join(/*turbopackIgnore: true*/ root, name),
              ),
            );
    const executablePath = paths.find(exists);
    return executablePath
      ? [{ id, label, available: true, executablePath }]
      : [];
  });
}

async function defaultBrowser(
  loginUrl: string,
  offline: boolean,
): Promise<PublisherLoginResult> {
  let opened = false;
  if (!offline) {
    try {
      const open = promisify(execFile);
      if (process.platform === "win32")
        await open("rundll32.exe", ["url.dll,FileProtocolHandler", loginUrl]);
      else
        await open(
          process.platform === "darwin" ? "open" : "xdg-open",
          [loginUrl],
          { timeout: 5000 },
        );
      opened = true;
    } catch {
      /* Headless machines can still use the returned URL. */
    }
  }
  return {
    ok: true,
    mode: "default_browser",
    status: opened ? "browser_opened" : "closed",
    loginUrl,
    message:
      (opened
        ? "已在系统默认浏览器打开登录页"
        : "请在默认浏览器打开登录页 " + loginUrl) +
      "；如需自动同步 PDF 下载会话，可粘贴登录后的 Cookie 或 cURL，或点击一键检测本机 Edge/Chrome 登录窗。",
  };
}

// Export only publisher cookies to the download session. SSO state stays
// inside the private browser profile until logout.
async function publisherCookies(
  context: BrowserContext,
  definition: PublisherDefinition,
) {
  const cookies = await context.cookies();
  return cookies.filter(
    (cookie) =>
      definition.domains.some(
        (domain) =>
          domainMatchesHost(cookie.domain, domain) ||
          domainMatchesHost(domain, cookie.domain.replace(/^\./, "")),
      ) && !isCookieExpired(cookie),
  );
}

async function focusMacBrowser(context: BrowserContext) {
  if (process.platform !== "darwin" || process.env.NODE_ENV === "test") return;
  const browser = context.browser();
  if (!browser) throw new Error();
  // Activate this process only. Launch Services by app name could choose the
  // user's ordinary Edge window instead.
  const client = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await client.send("SystemInfo.getProcessInfo");
    const pid = processInfo.find((process) => process.type === "browser")?.id;
    if (!pid || !Number.isSafeInteger(pid)) throw new Error();
    await promisify(execFile)(
      "/usr/bin/osascript",
      [
        "-l",
        "JavaScript",
        "-e",
        "ObjC.import('AppKit'); if (!$.NSRunningApplication.runningApplicationWithProcessIdentifier(" +
          pid +
          ").activateWithOptions($.NSApplicationActivateIgnoringOtherApps)) throw Error()",
      ],
      { timeout: 1500 },
    );
  } finally {
    await client.detach();
  }
}

async function focusLogin(
  active: ActiveBrowserLogin,
  page = active.context.pages().at(-1),
) {
  if (!page || active.closing)
    throw new PublisherError(409, "窗口不可用，请取消后重试");
  try {
    await page.bringToFront();
    await focusMacBrowser(active.context);
  } catch {
    throw new PublisherError(409, "无法置前，请切换到登录窗口或取消后重试");
  }
}

function closedLogin(id: PublisherId, active: ActiveBrowserLogin) {
  if (activeBrowsers.get(id) !== active) return;
  active.confirming?.abort();
  activeBrowsers.delete(id);
  if (loginStates.get(id)?.status === "saved") return;
  loginStates.set(id, {
    status: "closed",
    loginUrl: active.loginUrl,
    startedAt: active.startedAt,
    message: "登录窗口已关闭，本次未保存",
  });
}

async function closeLogin(id: PublisherId, active: ActiveBrowserLogin) {
  active.confirming?.abort();
  active.closing ??= active.context.close();
  try {
    await active.closing;
    closedLogin(id, active);
  } catch {
    active.closing = undefined;
    if (activeBrowsers.get(id) === active)
      throw new PublisherError(409, "请手动关闭登录窗口后重试");
  }
}

function currentLogin(id: PublisherId, startedAt?: string) {
  const active = activeBrowsers.get(id);
  if (
    !active ||
    active.closing ||
    (startedAt && active.startedAt !== startedAt)
  )
    throw new PublisherError(409, "登录窗口已关闭或已更换，请重试");
  return active;
}

export async function cancelInteractivePublisherLogin(
  publisherId: string,
  startedAt?: string,
): Promise<PublisherLoginResult> {
  const { id, loginUrl } = requirePublisher(publisherId);
  await closeLogin(id, currentLogin(id, startedAt));
  return {
    ok: true,
    mode: "managed",
    status: "closed",
    loginUrl,
    message: "已取消，本次未保存",
  };
}

export async function reopenScienceDirectHome(
  publisherId: string,
  startedAt?: string,
): Promise<PublisherLoginResult> {
  if (publisherId !== "elsevier" || !startedAt)
    throw new PublisherError(400, "请选择当前 ScienceDirect 登录窗口");
  const { id, testUrl, loginUrl } = requirePublisher(publisherId);
  const active = currentLogin(id, startedAt);
  if (active.confirming) throw new PublisherError(409, "正在验证本次登录");
  if (active.reopening) return active.reopening;

  async function reopen(): Promise<PublisherLoginResult> {
    try {
      let page = active.reviewPage;
      // Only reuse our own tab if it is still on the public home page.
      // An existing authentication flow can continue in any other tab.
      if (
        !page ||
        !active.context.pages().includes(page) ||
        page.url() !== testUrl
      ) {
        page = await active.context.newPage();
        currentLogin(id, startedAt);
        await page.goto(testUrl, {
          waitUntil: "domcontentloaded",
          timeout: 15_000,
        });
        currentLogin(id, startedAt);
        active.reviewPage = page;
      }
      await focusLogin(active, page);
      currentLogin(id, startedAt);
      return {
        ok: true,
        mode: "managed",
        status: "browser_opened",
        browser: active.detected,
        loginUrl,
        message:
          URL.parse(page.url())?.origin === new URL(testUrl).origin
            ? "已在当前受管窗口中打开 ScienceDirect 首页，原标签仍可继续认证"
            : "ScienceDirect 首页已发起跳转，请在当前受管窗口查看，原标签仍可继续认证",
      };
    } catch (error) {
      if (error instanceof PublisherError) throw error;
      currentLogin(id, startedAt);
      throw new PublisherError(
        409,
        "ScienceDirect 首页未能加载，请在受管窗口中检查新标签",
      );
    }
  }
  const reopening = (active.reopening = reopen());
  try {
    return await reopening;
  } finally {
    active.reopening = undefined;
  }
}

export async function openPublisherPortal(
  publisherId: string,
  startedAt?: string,
): Promise<PublisherLoginResult> {
  const { id } = requirePublisher(publisherId);
  const portalUrl = configuredPortalUrl(id);
  if (!portalUrl) throw new PublisherError(400, "尚未配置机构访问入口 URL");
  const active = currentLogin(id, startedAt);
  if (active.confirming) throw new PublisherError(409, "正在验证本次登录");
  try {
    const page = await active.context.newPage();
    currentLogin(id, startedAt);
    await page.goto(portalUrl, {
      waitUntil: "domcontentloaded",
      timeout: 20_000,
    });
    currentLogin(id, startedAt);
    await focusLogin(active, page);
    currentLogin(id, startedAt);
    return {
      ok: true,
      mode: "managed",
      status: "browser_opened",
      browser: active.detected,
      loginUrl: portalUrl,
      message: "已在当前受管窗口打开机构图书馆入口，请完成认证后进入出版商页面",
    };
  } catch (error) {
    if (error instanceof PublisherError) throw error;
    currentLogin(id, startedAt);
    throw new PublisherError(409, "机构入口未能加载，请在受管窗口中检查新标签");
  }
}

export async function startInteractivePublisherLogin(
  publisherId: string,
  mode: "managed" | "default_browser" = "managed",
): Promise<PublisherLoginResult> {
  const definition = requirePublisher(publisherId);
  const { id } = definition;
  const portalUrl = configuredPortalUrl(id);
  const loginUrl = portalUrl ?? definition.loginUrl;
  if (!loginUrl) throw new PublisherError(400, "请先设置机构代理前缀");
  const offline =
    process.env.NODE_ENV === "test" && process.env.FOLIO_DISABLE_LLM === "1";
  if (offline) return defaultBrowser(loginUrl, true);
  const pending = starting.get(id);
  if (pending) return pending;
  const existing = activeBrowsers.get(id);
  if (existing) {
    await focusLogin(existing);
    currentLogin(id, existing.startedAt);
    return {
      ok: true,
      mode: "managed",
      status: "browser_opened",
      loginUrl: existing.loginUrl,
      browser: existing.detected,
      message: "已置前登录窗口",
    };
  }
  const installed = detectSystemBrowsers()[0];
  if (!installed || mode === "default_browser")
    return defaultBrowser(loginUrl, false);
  const effectiveDefinition =
    loginUrl === definition.loginUrl ? definition : { ...definition, loginUrl };
  const opening = openManagedBrowser(effectiveDefinition, installed);
  starting.set(id, opening);
  try {
    return await opening;
  } finally {
    starting.delete(id);
  }
}

async function openManagedBrowser(
  definition: PublisherDefinition,
  { executablePath, ...detected }: InstalledBrowser,
): Promise<PublisherLoginResult> {
  const { id, loginUrl } = definition;
  let opened: BrowserContext | undefined;
  try {
    const { chromium } = await import("playwright-core");
    const profileDir = prepareProfile(id);
    const context = await chromium.launchPersistentContext(
      profileDir,
      managedLoginLaunchOptions(executablePath),
    );
    opened = context;
    const page = context.pages()[0] ?? (await context.newPage());

    const startedAt = new Date().toISOString();
    const message =
      "已打开本机 " +
      detected.label +
      " 独立登录窗口，请完成机构认证后保存会话。";
    const state: PublisherLoginState = {
      status: "browser_opened",
      startedAt,
      loginUrl,
      message,
    };

    const entry: ActiveBrowserLogin = {
      context,
      startedAt,
      detected,
      loginUrl,
    };
    activeBrowsers.set(id, entry);
    loginStates.set(id, state);
    // Closing is cancellation, including during cookie capture or verification.
    context.on("close", () => closedLogin(id, entry));
    const watchPage = (tab: typeof page) => {
      tab.on("close", () => {
        if (!context.pages().length && !entry.closing)
          void closeLogin(id, entry).catch(() => closedLogin(id, entry));
      });
    };
    context.pages().forEach(watchPage);
    context.on("page", watchPage);
    void page
      .goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 45000 })
      .catch(() => undefined);
    await focusLogin(entry);
    currentLogin(id, startedAt);
    return {
      ok: true,
      mode: "managed",
      status: "browser_opened",
      loginUrl,
      browser: detected,
      message,
    };
  } catch (error) {
    // A focus failure is recoverable in the same window. Never launch another.
    if (error instanceof PublisherError) throw error;
    if (opened) {
      await opened.close().catch(() => undefined);
      throw new PublisherError(409, "登录窗口启动失败，请重试");
    }
    return defaultBrowser(loginUrl, false);
  }
}

async function captureScienceDirectLogin(
  context: BrowserContext,
  testUrl: string,
  signal: AbortSignal,
) {
  type Candidate = {
    cookies: PublisherCookie[];
    reason: PublisherTestReason;
    detail?: PublisherAttemptDetail;
    userAgent?: string;
  };
  const unknown = (detail: PublisherAttemptDetail): Candidate => ({
    cookies: [],
    reason: "unknown",
    detail,
  });
  const timeout = unknown("read_timeout");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const origin = new URL(testUrl).origin;
  let pageChanges = 0;
  const changed = () => {
    pageChanges++;
  };
  const watched = new Set<Page>();
  const navigation = (frame: Frame) => {
    if (!frame.parentFrame()) changed();
  };
  const watch = (page: Page) => {
    watched.add(page);
    page.on("framenavigated", navigation);
    page.on("close", changed);
  };
  const newPage = (page: Page) => {
    changed();
    watch(page);
  };
  context.pages().forEach(watch);
  context.on("page", newPage);

  const latestObservation = async () => {
    const observations = await Promise.all(
      context.pages().map(async (page) => ({
        page,
        evidence: await observeScienceDirectPage(page, origin),
      })),
    );
    const unreadable = observations.find(
      ({ evidence }) => evidence?.documentTime === null,
    );
    if (unreadable)
      return {
        detail: unreadable.evidence?.detail ?? "page_read_failed",
      } as const;

    // A newer publisher document supersedes older tabs. The identity provider
    // stays outside this check, including during a redirect.
    const latest = observations.reduce<(typeof observations)[number] | null>(
      (best, tab) =>
        tab.evidence &&
        (tab.evidence.documentTime ?? 0) >= (best?.evidence?.documentTime ?? 0)
          ? tab
          : best,
      null,
    );
    if (!latest?.evidence) return { detail: "publisher_tab_missing" } as const;
    return { page: latest.page, evidence: latest.evidence };
  };

  const openedMenus = new WeakMap<Page, number>();
  const cookieSnapshot = (cookies: PublisherCookie[]) =>
    cookies
      .map((cookie) => JSON.stringify(cookie))
      .sort()
      .join("\n");
  const sample = async (): Promise<Candidate> => {
    const before = pageChanges;
    const latest = await latestObservation();
    if (deadline.aborted) return timeout;
    if (!latest.evidence) return unknown(latest.detail);
    const { evidence, page } = latest;
    if (pageChanges !== before) return unknown("page_changed");
    const url = page.url();
    if (
      (evidence.detail === "account_menu_closed" ||
        evidence.detail === "institution_menu_closed") &&
      evidence.documentTime !== null &&
      openedMenus.get(page) !== evidence.documentTime
    ) {
      openedMenus.set(page, evidence.documentTime);
      const opened = await observeScienceDirectPage(
        page,
        origin,
        evidence.documentTime,
      );
      if (
        opened?.documentTime !== evidence.documentTime ||
        pageChanges !== before
      )
        return unknown("page_changed");
    }
    if (!hasPublisherProof(evidence.signal))
      return { cookies: [], reason: evidence.signal, detail: evidence.detail };

    // Chromium applies cookie domain, path and expiry rules.
    const cookies = await context.cookies(testUrl);
    if (deadline.aborted) return timeout;
    const currentCookies = await context.cookies(testUrl);
    if (deadline.aborted) return timeout;
    const confirmed = await latestObservation();
    if (deadline.aborted) return timeout;
    if (
      pageChanges !== before ||
      page.url() !== url ||
      confirmed.page !== page ||
      confirmed.evidence?.documentTime !== evidence.documentTime
    )
      return unknown(
        confirmed.detail === "page_read_failed"
          ? "page_read_failed"
          : "page_changed",
      );
    if (
      confirmed.evidence.signal !== evidence.signal ||
      cookieSnapshot(currentCookies) !== cookieSnapshot(cookies)
    )
      return unknown("session_changed");
    if (!cookies.length) return unknown("session_missing");
    const userAgent =
      "userAgent" in evidence && typeof evidence.userAgent === "string"
        ? evidence.userAgent
        : undefined;
    return { cookies, reason: evidence.signal, userAgent };
  };

  let last = timeout;
  let reading = false;
  const observe = async () => {
    while (!deadline.aborted) {
      reading = true;
      const candidate = await sample().catch(() => unknown("page_read_failed"));
      reading = false;
      if (deadline.aborted) break;
      last = candidate;
      if (
        hasPublisherProof(last.reason) ||
        last.reason === "blocked" ||
        last.detail === "session_missing" ||
        last.detail === "session_changed" ||
        last.detail === "account_menu_unconfirmed" ||
        last.detail === "page_changed"
      )
        return last;
      // Allow the publisher to finish rendering after navigation or opening
      // its account popover. No user interaction is needed during this wait.
      await delay(250, undefined, { signal: deadline }).catch(() => undefined);
    }
    return last;
  };
  let onAbort: () => void = () => {};
  const stopped = new Promise<Candidate>((resolve) => {
    onAbort = () => resolve(reading ? timeout : last);
    if (deadline.aborted) onAbort();
    else deadline.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([observe(), stopped]);
  } finally {
    deadline.removeEventListener("abort", onAbort);
    context.off("page", newPage);
    for (const page of watched) {
      page.off("framenavigated", navigation);
      page.off("close", changed);
    }
  }
}

export async function completeInteractivePublisherLogin(
  publisherId: string,
  startedAt?: string,
): Promise<PublisherLoginResult> {
  const definition = requirePublisher(publisherId);
  const { id, loginUrl } = definition;
  const active = currentLogin(id, startedAt);
  if (active.confirming) throw new PublisherError(409, "正在验证本次登录");
  if (active.reopening)
    throw new PublisherError(409, "正在打开 ScienceDirect 首页");
  if (definition.supportsProxyPrefix && active.loginUrl !== loginUrl)
    throw new PublisherError(409, "代理已变更，请取消后重试");
  const confirmation = new AbortController();
  active.confirming = confirmation;
  try {
    const old = readSessionFile(id);
    const ensureOpen = () => {
      if (confirmation.signal.aborted || currentLogin(id) !== active)
        throw new PublisherError(409, "登录窗口已更换");
    };
    const capture = async () => {
      if (id === "elsevier")
        return captureScienceDirectLogin(
          active.context,
          definition.testUrl,
          confirmation.signal,
        );
      const cookies = await publisherCookies(active.context, definition).catch(
        () => [],
      );
      ensureOpen();
      const { reason } = await verifySession(definition, {
        publisherId: id,
        cookies,
      });
      return { cookies, reason, detail: undefined, userAgent: undefined };
    };
    const { cookies, reason, detail, userAgent } = await capture();
    ensureOpen();
    assertUnchanged(id, old);
    if (!hasPublisherProof(reason)) rejectAttempt(id, reason, detail);
    persistBrowserState(id, cookies, reason, userAgent);
    let message = "会话已保存，" + publisherTestLabels[reason];
    loginStates.set(id, {
      loginUrl,
      startedAt: active.startedAt,
      savedAt: new Date().toISOString(),
      status: "saved",
      message,
    });
    try {
      await closeLogin(id, active);
    } catch {
      message += "。请手动关闭登录窗口";
    }
    return {
      ok: true,
      mode: "managed",
      status: "saved",
      loginUrl,
      browser: active.detected,
      message,
    };
  } finally {
    active.confirming = undefined;
  }
}
