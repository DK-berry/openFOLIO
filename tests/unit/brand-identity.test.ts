import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  OPENFOLIO_BRAND_NAME,
  OPENFOLIO_SLOGAN_EN,
  OPENFOLIO_SLOGAN_ZH,
} from "@/components/brand/openfolio-mark";

describe("openFOLIO 0.6 brand identity & asset consistency", () => {
  it("exposes unified brand name and bilingual slogans", () => {
    expect(OPENFOLIO_BRAND_NAME).toBe("openFOLIO");
    expect(OPENFOLIO_SLOGAN_ZH).toBe("你的本地开源科研雷达。");
    expect(OPENFOLIO_SLOGAN_EN).toBe("Your local-first research radar.");
  });

  it("keeps desktop and web Signal Prism SVG icons byte-identical", () => {
    const hash = (rel: string) =>
      createHash("sha256").update(readFileSync(resolve(rel))).digest("hex");
    expect(hash("src/app/icon.svg")).toBe(hash("desktop/icon.svg"));
  });

  it("brands the browser extension as openFOLIO Connector while keeping compatibility files", () => {
    const manifest = JSON.parse(
      readFileSync(resolve("extensions/folio-connector/manifest.json"), "utf8"),
    ) as {
      name: string;
      description: string;
      icons: Record<string, string>;
    };
    expect(manifest.name).toBe("openFOLIO Connector");
    expect(manifest.description).toContain("openFOLIO");
    expect(manifest.icons["16"]).toBe("icons/folio-16.png");
    expect(manifest.icons["128"]).toBe("icons/folio-128.png");
  });

  it("uses Signal Prism, bilingual slogan, and DK-berry/openFOLIO links in README", () => {
    const readme = readFileSync(resolve("README.md"), "utf8");
    expect(readme).toContain("desktop/assets/brand/openfolio-icon-master.png");
    expect(readme).toContain("你的本地开源科研雷达。");
    expect(readme).toContain("Your local-first research radar.");
    const repo = "https://github.com/DK-berry/openFOLIO";
    const links = readme.match(
      /(?:https?:)?\/\/(?:www\.)?github\.com\/[^\s"'<>\])]+/gi,
    );
    const allowed = new Set([
      repo,
      `${repo}.git`,
      `${repo}/releases`,
      `${repo}/releases/latest`,
      `${repo}/issues`,
    ]);
    for (const link of new Set(links)) {
      expect(allowed.has(link), `Unexpected GitHub link in README: ${link}`).toBe(true);
    }
    expect(links?.length).toBeGreaterThan(0);
    for (const file of ["package.json", "desktop/package.json"]) {
      const metadata = JSON.parse(readFileSync(resolve(file), "utf8"));
      expect(metadata.homepage).toBe(repo);
      expect(metadata.repository.url).toBe(`git+${repo}.git`);
      expect(metadata.bugs.url).toBe(`${repo}/issues`);
    }
  });
});
