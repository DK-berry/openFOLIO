import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ORDERED_ACCOUNTS,
  describeProxyBanner,
  formatProxyHost,
} from "@/components/settings/desktop-ai-panel";

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkFiles(full));
    } else if (/\.(tsx?|css)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("0.7.0 desktop HIG & terminology invariants", () => {
  it("orders official account channels with Google Antigravity and OpenAI Codex first", () => {
    expect(ORDERED_ACCOUNTS.map((a) => a.id)).toEqual([
      "agy",
      "codex",
      "gemini",
      "claude",
    ]);
  });

  it("formats inherited system proxy banners cleanly", () => {
    expect(formatProxyHost("http://127.0.0.1:18080/")).toBe("127.0.0.1:18080");
    const inherited = describeProxyBanner({
      system: "http://127.0.0.1:18080",
      effective: "http://127.0.0.1:18080",
      override: "",
    });
    expect(inherited.active).toBe(true);
    expect(inherited.label).toContain("已自动继承系统代理 127.0.0.1:18080");

    const direct = describeProxyBanner({
      system: "http://127.0.0.1:18080",
      effective: null,
      override: "direct",
    });
    expect(direct.active).toBe(false);
    expect(direct.label).toContain("直连");
  });

  it("enforces zero keyboard shortcut hints and unified venue tracking terminology across UI sources", () => {
    const roots = [
      join(process.cwd(), "src/components"),
      join(process.cwd(), "src/app/(workspace)"),
    ];
    const violations: string[] = [];
    for (const root of roots) {
      for (const file of walkFiles(root)) {
        const text = readFileSync(file, "utf8");
        if (/<kbd\b/i.test(text)) violations.push(`${file}: <kbd> tag`);
        if (/aria-keyshortcuts/i.test(text))
          violations.push(`${file}: aria-keyshortcuts`);
        if (/快捷键|⌘|Ctrl\+|Alt\+|按回车|回车发送|按下 Enter/i.test(text))
          violations.push(`${file}: shortcut copy`);
        // Work watches are named 订阅. Journal and conference tracking still uses 追踪刊会.
        const workCopy = /[/\\]components[/\\](work[/\\]|steward[/\\]panel\.tsx$)/.test(file);
        if ((!workCopy && /订阅/.test(text)) ||
          /订阅.{0,4}(刊会|期刊|会议)|(刊会|期刊|会议).{0,4}订阅/.test(text))
          violations.push(`${file}: legacy 订阅 copy (use 追踪刊会)`);
      }
    }
    expect(violations).toEqual([]);
  });
});
