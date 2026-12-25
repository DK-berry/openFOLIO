import { publisherBrowserInfo, publisherPageUrl } from "./v6";
import { z } from "zod";
import { count, httpUrl, id, label } from "./domain";
import { patrolTime } from "./v4";

const timestamp = z.iso.datetime();
export const venueCoverageItem = z.strictObject({
  venueId: id,
  venueAbbr: label,
  venueName: label,
  tier: label.nullable(),
  enabled: z.boolean(),
  status: z.enum(["pending", "complete", "partial", "failed", "unavailable"]),
  yearsCovered: z.string(),
  totalScanned: count,
  matchedCount: count,
  providerUsed: label.nullable(),
  lastScannedAt: timestamp.nullable(),
  lastError: z.string().nullable(),
});
export const venueCoverageResponse = z.strictObject({
  items: z.array(venueCoverageItem),
  summary: z.strictObject({
    totalVenues: count,
    totalAllVenues: count,
    coveredVenues: count,
    unavailableVenues: count,
    totalMatched: count,
    missingVenues: count,
  }),
});

export const newsInteractionInput = z.strictObject({
  action: z.enum(["click", "like", "dismiss"]),
});
export const newsArchiveDate = z.strictObject({ day: z.iso.date(), count });
export const newsPreferenceProfile = z.strictObject({
  topCategories: z.array(
    z.strictObject({
      category: label,
      weight: z.number(),
      clicks: count,
      likes: count,
      dismisses: count,
    }),
  ),
  topKeywords: z.array(z.strictObject({ keyword: label, weight: z.number() })),
  totalInteractions: count,
});
export const newsScheduleConfig = z.strictObject({
  enabled: z.boolean(),
  slots: z.array(patrolTime),
  timezone: label,
  lastSlotRunAt: timestamp.nullable(),
  nextSlotAt: timestamp.nullable(),
});

export const aiModelProviderId = z.enum(["deepseek", "openai", "gemini"]);
export const aiModelConfigItem = z.strictObject({
  id: aiModelProviderId,
  label,
  baseUrl: httpUrl,
  defaultModel: label,
  availableModels: z.array(label),
  hasKey: z.boolean(),
  maskedKey: z.string().nullable(),
  source: z.enum(["saved", "env", "none"]),
  configured: z.boolean(),
});
const activeModel = z.strictObject({
  provider: aiModelProviderId,
  model: label,
  label,
});
export const aiModelsResponse = z.strictObject({
  plaintextDevWarning: z.boolean().optional(),
  activeChat: activeModel,
  activeReader: activeModel,
  providers: z.array(aiModelConfigItem),
});
export const aiModelUpdateInput = z.strictObject({
  allowPlaintextDev: z.boolean().optional(),
  activeChatProvider: aiModelProviderId.optional(),
  activeChatModel: label.max(120).optional(),
  activeReaderProvider: aiModelProviderId.optional(),
  activeReaderModel: label.max(120).optional(),
  providerUpdate: z
    .strictObject({
      id: aiModelProviderId,
      apiKey: z.string().max(4096).optional(),
      baseUrl: z.string().max(2048).optional(),
      model: z.string().trim().max(120).optional(),
      clearKey: z.boolean().optional(),
    })
    .optional(),
});

export const publisherId = z.enum([
  "elsevier",
  "ieee",
  "acm",
  "springer",
  "wiley",
  "tandf",
  "sage",
  "institution_proxy",
]);
export const publisherTestReason = z.enum([
  "guest",
  "blocked",
  "unknown",
  "authenticated",
  "institutional",
]);
export type PublisherTestReason = z.infer<typeof publisherTestReason>;
export const publisherTestLabels: Record<PublisherTestReason, string> = {
  guest: "网页显示为游客",
  blocked: "验证受阻",
  unknown: "身份未确认",
  authenticated: "网页登录已确认，机构授权未知",
  institutional: "网页显示机构授权",
};
export function hasPublisherProof(reason?: PublisherTestReason | null) {
  return reason === "authenticated" || reason === "institutional";
}

export const publisherAttemptDetail = z.enum([
  "publisher_tab_missing",
  "page_loading",
  "page_status_unconfirmed",
  "no_visible_proof",
  "account_menu_closed",
  "institution_menu_closed",
  "account_menu_unconfirmed",
  "institution_control_only",
  "page_changed",
  "session_changed",
  "page_read_failed",
  "session_missing",
  "read_timeout",
  "challenge_pending",
  "guest_page",
]);
export type PublisherAttemptDetail = z.infer<typeof publisherAttemptDetail>;
export const scienceDirectTabs = z.strictObject({
  publisher: count,
  institutionEntry: count,
  elsevierIdentity: count,
  otherSite: count,
  unavailable: count,
});
export type ScienceDirectTabs = z.infer<typeof scienceDirectTabs>;
export const publisherAttemptHints: Record<PublisherAttemptDetail, string> = {
  publisher_tab_missing:
    "受管窗口里没有可供复核的 ScienceDirect 同源页面。可保留原标签，另开 ScienceDirect 首页",
  page_loading: "ScienceDirect 页面仍在加载，请等待页面打开后重试",
  page_status_unconfirmed:
    "无法确认 ScienceDirect 页面加载成功，请在登录窗口打开 ScienceDirect 首页后重试",
  no_visible_proof:
    "页面未显示可确认的登录或机构授权。请完成登录并在 ScienceDirect 首页停留后重试",
  account_menu_closed:
    "检测到账户入口，但未能读取已展开的菜单。请在登录窗口返回 ScienceDirect 首页后重试",
  institution_menu_closed:
    "检测到机构标识入口，但未能读取已展开的机构权限浮层。请在登录窗口返回 ScienceDirect 页面后重试",
  account_menu_unconfirmed:
    "检测到账户控件，但未识别到菜单中可见的 My account 和 Sign out 选项",
  institution_control_only: "页面显示机构入口，尚无可验证的登录或授权提示",
  page_changed: "读取登录状态时页面发生变化，请在 ScienceDirect 跳转完成后重试",
  session_changed: "核对期间登录会话发生变化，请待页面稳定后重试",
  page_read_failed:
    "无法读取 ScienceDirect 页面，请在登录窗口打开 ScienceDirect 首页后重试",
  session_missing:
    "页面显示已登录或授权，但未检测到可保存的 ScienceDirect 会话，请返回网站首页后重试",
  read_timeout: "读取登录窗口超时，请待 ScienceDirect 页面加载完成后重试",
  challenge_pending: "请在登录窗口按 ScienceDirect 的提示完成验证后重试",
  guest_page:
    "ScienceDirect 仍显示登录入口或游客状态，请在登录窗口完成登录后重试",
};

export const publisherStatusItem = z.strictObject({
  id: publisherId,
  label,
  labelZh: label,
  domains: z.array(label),
  loginUrl: publisherPageUrl.or(z.literal("")),
  testUrl: publisherPageUrl.or(z.literal("")),
  institutionHint: z.string(),
  institutionName: z.string(),
  supportsProxyPrefix: z.boolean(),
  hasSession: z.boolean(),
  hasCookies: z.boolean(),
  cookieCount: count,
  loggedInAt: timestamp.nullable(),
  lastTestedAt: timestamp.nullable(),
  lastTestOk: z.boolean().nullable(),
  lastTestReason: publisherTestReason.nullable().optional(),
  lastAttemptReason: publisherTestReason.nullable().optional(),
  lastAttemptDetail: publisherAttemptDetail.nullable().optional(),
  portalUrl: publisherPageUrl.nullable().optional(),
  proxyPrefixUrl: z.string().nullable(),
  loginState: z
    .strictObject({
      status: z.enum(["browser_opened", "saved", "closed", "failed"]),
      loginUrl: publisherPageUrl,
      message: z.string(),
      startedAt: timestamp,
      savedAt: timestamp.optional(),
      scienceDirectTabs: scienceDirectTabs.optional(),
    })
    .nullable(),
});
export const publisherDirectory = z.strictObject({
  publishers: z.array(publisherStatusItem),
  detectedBrowsers: z.array(publisherBrowserInfo),
  savedInstitutions: z.array(z.string()),
});
// Older settings clients render the list directly.
export const publishersResponse = z.union([
  z.array(publisherStatusItem),
  publisherDirectory.transform((directory) => directory.publishers),
]);

export type VenueCoverageItem = z.infer<typeof venueCoverageItem>;
export type NewsInteractionInput = z.infer<typeof newsInteractionInput>;
export type NewsArchiveDate = z.infer<typeof newsArchiveDate>;
export type NewsPreferenceProfile = z.infer<typeof newsPreferenceProfile>;
export type NewsScheduleConfig = z.infer<typeof newsScheduleConfig>;
export type AiModelProviderId = z.infer<typeof aiModelProviderId>;
export type AiModelConfigItem = z.infer<typeof aiModelConfigItem>;
export type AiModelsResponse = z.infer<typeof aiModelsResponse>;
export type PublisherId = z.infer<typeof publisherId>;
