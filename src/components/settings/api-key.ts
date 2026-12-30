// The browser only knows whether a credential exists at the current address.
// The server checks again against the effective destination before writing.
export function apiKeyIssue(
  provider: { hasKey: boolean; baseUrl: string },
  draft: { apiKey: string; baseUrl: string },
) {
  if (draft.apiKey.trim()) return;
  if (!provider.hasKey) return "apiKeyRequired";
  const address = (url: string) => URL.parse(url.trim())?.href.replace(/\/+$/, "");
  const target = address(draft.baseUrl);
  if (!target || target !== address(provider.baseUrl)) return "apiKeyNewUrl";
}

// The same credential can back both an assigned role and a manually selected tool.
export function isCapabilityRequest(key: unknown) {
  return typeof key === "string" && /^\/api\/models\/capabilities(?:\?|$)/.test(key);
}
