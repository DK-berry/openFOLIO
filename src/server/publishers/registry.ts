export const INSTITUTION_HINT = "机构图书馆账号";

export const PUBLISHER_IDS = [
  "elsevier",
  "ieee",
  "acm",
  "springer",
  "wiley",
  "tandf",
  "sage",
  "institution_proxy",
] as const;

export type PublisherId = (typeof PUBLISHER_IDS)[number];

export interface PublisherDefinition {
  id: PublisherId;
  label: string;
  labelZh: string;
  domains: string[];
  loginUrl: string;
  testUrl: string;
  institutionHint: string;
  supportsProxyPrefix: boolean;
}

export const PUBLISHERS: readonly PublisherDefinition[] = [
  {
    id: "elsevier",
    label: "Elsevier / ScienceDirect",
    labelZh: "Elsevier ScienceDirect",
    domains: ["sciencedirect.com", "elsevier.com"],
    loginUrl: "https://www.sciencedirect.com/",
    testUrl: "https://www.sciencedirect.com/",
    institutionHint: INSTITUTION_HINT,
    supportsProxyPrefix: false,
  },
  {
    id: "ieee",
    label: "IEEE Xplore",
    labelZh: "IEEE Xplore",
    domains: ["ieeexplore.ieee.org"],
    loginUrl: "https://ieeexplore.ieee.org/servlet/wayf.jsp",
    testUrl: "https://ieeexplore.ieee.org/",
    institutionHint: INSTITUTION_HINT,
    supportsProxyPrefix: false,
  },
  {
    id: "acm",
    label: "ACM Digital Library",
    labelZh: "ACM 数字图书馆",
    domains: ["dl.acm.org"],
    loginUrl: "https://dl.acm.org/action/ssostart",
    testUrl: "https://dl.acm.org/",
    institutionHint: INSTITUTION_HINT,
    supportsProxyPrefix: false,
  },
  {
    id: "springer",
    label: "SpringerLink / Nature",
    labelZh: "SpringerLink / Nature",
    domains: ["link.springer.com", "nature.com"],
    loginUrl: "https://wayf.springernature.com/",
    testUrl: "https://link.springer.com/",
    institutionHint: INSTITUTION_HINT,
    supportsProxyPrefix: false,
  },
  {
    id: "wiley",
    label: "Wiley Online Library",
    labelZh: "Wiley 在线图书馆",
    domains: ["onlinelibrary.wiley.com"],
    loginUrl: "https://onlinelibrary.wiley.com/action/ssostart",
    testUrl: "https://onlinelibrary.wiley.com/",
    institutionHint: INSTITUTION_HINT,
    supportsProxyPrefix: false,
  },
  {
    id: "tandf",
    label: "Taylor & Francis Online",
    labelZh: "Taylor & Francis 在线",
    domains: ["tandfonline.com"],
    loginUrl: "https://www.tandfonline.com/action/ssostart",
    testUrl: "https://www.tandfonline.com/",
    institutionHint: INSTITUTION_HINT,
    supportsProxyPrefix: false,
  },
  {
    id: "sage",
    label: "SAGE Journals",
    labelZh: "SAGE 期刊",
    domains: ["journals.sagepub.com"],
    loginUrl: "https://journals.sagepub.com/action/ssostart",
    testUrl: "https://journals.sagepub.com/",
    institutionHint: INSTITUTION_HINT,
    supportsProxyPrefix: false,
  },
  {
    id: "institution_proxy",
    label: "WebVPN / EZproxy",
    labelZh: "机构图书馆统一代理",
    domains: [],
    loginUrl: "",
    testUrl: "",
    institutionHint: "请先配置机构代理前缀",
    supportsProxyPrefix: true,
  },
];

const publisherMap = new Map<string, PublisherDefinition>(
  PUBLISHERS.map((publisher) => [publisher.id, publisher]),
);

export function getPublisherDefinition(
  id: string,
): PublisherDefinition | undefined {
  return publisherMap.get(id);
}

export function normalizeHostname(input: string): string {
  const raw = input.trim().toLowerCase();
  if (!raw) return "";
  if (raw.includes("://")) {
    try {
      return new URL(raw).hostname.toLowerCase().replace(/\.$/, "");
    } catch {
      return "";
    }
  }
  return raw.split("/")[0]!.split(":")[0]!.replace(/\.$/, "");
}

export function domainMatchesHost(domain: string, host: string): boolean {
  const normalizedDomain = domain.trim().toLowerCase().replace(/^\.+/, "");
  const normalizedHost = host.trim().toLowerCase().replace(/\.$/, "");
  if (!normalizedDomain || !normalizedHost || normalizedDomain === "*") {
    return false;
  }
  return (
    normalizedHost === normalizedDomain ||
    normalizedHost.endsWith(`.${normalizedDomain}`)
  );
}

export function publisherMatchesHost(
  publisher: PublisherDefinition,
  hostOrUrl: string,
): boolean {
  const host = normalizeHostname(hostOrUrl);
  if (!host) return false;
  return publisher.domains.some((domain) => domainMatchesHost(domain, host));
}

export function matchPublisherByHost(
  hostOrUrl: string,
): PublisherDefinition | null {
  const host = normalizeHostname(hostOrUrl);
  if (!host) return null;
  for (const publisher of PUBLISHERS) {
    if (publisher.domains.includes("*")) continue;
    if (publisherMatchesHost(publisher, host)) return publisher;
  }
  return null;
}
