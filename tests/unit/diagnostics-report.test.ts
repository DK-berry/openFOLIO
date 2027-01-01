import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/desktop/diagnostics/report/route";
import { DiagnosticsExportCard } from "@/components/settings/diagnostics-card";
import { addMemory } from "@/server/ai/memory";
import * as db from "@/server/db";
import { highlights, jobs, notes, papers } from "@/server/db/schema";
import { recordDiagnostic } from "@/server/diagnostics";
import { librarySession } from "@/server/library-session";
import { formatDisplayDir } from "@/server/publishers/downloads-bridge";
import { venueInput } from "@/shared";
import {
  formatRedactedDiagnosticsReport,
  redactDiagnosticText,
  redactedDiagnosticsReportV1,
} from "@/shared/diagnostics-report";
import { renderLocalized } from "./i18n-render";

let root: string;
let repo: db.Repository;

const readReport = (session = librarySession, locale = "en-US") =>
  GET(
    new Request("http://127.0.0.1/api/desktop/diagnostics/report", {
      headers: {
        "X-Library-Session": session,
        "Accept-Language": locale,
      },
    }),
  );

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "diag-report-test-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("OPENFOLIO_BUILD", "6fe4720b4169");
  vi.stubGlobal("openfolioDiagnostics", []);
  repo = db.openRepository(join(root, "app.db"));
  vi.spyOn(db, "existingRepository").mockReturnValue(repo);
  vi.spyOn(db, "repository").mockReturnValue(repo);
});

afterEach(() => {
  if (repo.isOpen()) repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("redacted diagnostics report", () => {
  it("enforces library session binding and no-store cache headers", async () => {
    expect(
      (await GET(new Request("http://127.0.0.1/api/desktop/diagnostics/report")))
        .status,
    ).toBe(403);
    expect((await readReport("stale-session")).status).toBe(403);

    const response = await readReport();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const parsed = redactedDiagnosticsReportV1.parse(await response.json());
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.appVersion).toBe("0.19.2-beta.1");
    expect(parsed.build).toBe("6fe4720");
    expect(parsed.engine.database).toBe("ok");
  });

  it("never leaks API keys, pairing tokens, home paths, proxy hosts, paper titles, notes, profiles, or venue names", async () => {
    const secrets = {
      openaiKey: "sk-proj-SyntheticOpenAiSecretKey99887766",
      deepseekKey: "sk-SyntheticDeepSeekSecretKey11223344",
      geminiKey: "AIzaSySyntheticGeminiSecretKey1234567890123",
      backupKey: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
      connectorToken: "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100",
      proxyHost: "proxy.private-lab.internal:8844",
      macPath: "/Users/synthetic_alice/Library/Application Support/openFOLIO",
      winPath: "C:\\Users\\synthetic_bob\\AppData\\Roaming\\openFOLIO",
      paperTitle: "Confidential Draft: Quantum Ocean Coupling Under Private Data",
      paperAbstract: "Private unpublished abstract content sentinel-abstract-771.",
      noteText: "Private personal reading note sentinel-note-882.",
      highlightText: "Sensitive highlighted sentence sentinel-highlight-993.",
      profileBio: "Private lab researcher sentinel-bio-445.",
      memoryText: "Prefer unpublished marine datasets sentinel-memory-556.",
      venueAbbr: "PRIVCONF99",
    };

    vi.stubEnv("OPENAI_API_KEY", secrets.openaiKey);
    vi.stubEnv("DEEPSEEK_API_KEY", secrets.deepseekKey);
    vi.stubEnv("GEMINI_API_KEY", secrets.geminiKey);
    vi.stubEnv("OPENFOLIO_SYSTEM_PROXY", `http://${secrets.proxyHost}`);
    vi.stubEnv("HTTPS_PROXY", `http://${secrets.proxyHost}`);
    vi.stubGlobal("openfolio", {
      keys: {
        openai: {
          apiKey: secrets.openaiKey,
          keyBaseUrl: "https://api.openai.com/v1",
        },
        deepseek: {
          apiKey: secrets.deepseekKey,
          keyBaseUrl: "https://api.deepseek.com",
        },
        gemini: {
          apiKey: secrets.geminiKey,
          keyBaseUrl: "https://generativelanguage.googleapis.com",
        },
        backup: secrets.backupKey,
      },
      connector: secrets.connectorToken,
      persist: vi.fn(),
    });

    // Seed private library data: paper, note, highlight, profile, memory, venue
    const insertedPaper = repo.db
      .insert(papers)
      .values({
        id: "private-paper-1",
        title: secrets.paperTitle,
        uniqueKey: "t:private-paper-1",
        externalUrl: "https://example.org/private",
        abstract: secrets.paperAbstract,
      })
      .returning()
      .get();

    repo.db
      .insert(notes)
      .values({
        paperId: insertedPaper.id,
        title: "Private Reading Note Title",
        markdown: secrets.noteText,
      })
      .run();

    repo.db
      .insert(highlights)
      .values({
        paperId: insertedPaper.id,
        page: 1,
        rects: [{ x: 0.1, y: 0.1, width: 0.3, height: 0.05 }],
        text: secrets.highlightText,
        color: "yellow",
        annotation: "Private highlight comment sentinel-ann-321",
      })
      .run();

    repo.db
      .insert(jobs)
      .values({
        kind: "fetch",
        status: "succeeded",
        payload: {
          stream: "latest",
          inserted: 1,
          failedVenues: [{ abbr: secrets.venueAbbr }],
        },
      })
      .run();

    repo.setProfile({
      markdown: secrets.profileBio,
      details: {
        researchLines: ["Secret Line Alpha"],
        theories: [],
        technologies: [],
        preferences: [],
        exclusions: [],
      },
    });
    addMemory(repo, {
      source: "manual",
      category: "direction",
      content: secrets.memoryText,
    });
    repo.addVenue(
      venueInput.parse({
        abbr: secrets.venueAbbr,
        fullName: "Private Symposium on Confidential Topics",
        kind: "conference",
        connectorType: "openalex",
      }),
    );

    // Inject adversarial dirty diagnostic entries alongside valid ones
    vi.stubGlobal("openfolioDiagnostics", [
      { event: "native-ready", bucket: 2 },
      {
        event: "api-failure",
        bucket: 4,
        path: secrets.macPath,
        winPath: secrets.winPath,
        title: secrets.paperTitle,
        apiKey: secrets.openaiKey,
      },
    ]);
    recordDiagnostic("api-failure", 650);
    recordDiagnostic("database-busy", 1200);

    const response = await readReport();
    expect(response.status).toBe(200);
    const jsonText = await response.text();
    const parsed = redactedDiagnosticsReportV1.parse(JSON.parse(jsonText));
    const formatted = formatRedactedDiagnosticsReport(parsed);

    expect(parsed.runtimeMode).toBe("desktop");
    expect(parsed.proxyMode).toBe("system");
    expect(parsed.aiSetup.mode).toBe("api");
    expect(parsed.engine.eventCounts["api-failure"]).toEqual({
      count: 1,
      maxBucket: 3,
    });
    expect(parsed.engine.eventCounts["database-busy"]).toEqual({
      count: 1,
      maxBucket: 4,
    });
    expect(parsed.errorSummary).toContain("engine:api-failure:count-1:b3");
    expect(parsed.errorSummary).toContain("engine:database-busy:count-1:b4");
    expect(parsed.errorSummary).toContain("sync:patrol:degraded:fetch");

    for (const secretValue of Object.values(secrets)) {
      expect(jsonText).not.toContain(secretValue);
      expect(formatted).not.toContain(secretValue);
    }
    expect(jsonText).not.toContain("Private Reading Note Title");
    expect(formatted).not.toContain("Private Reading Note Title");
    expect(jsonText).not.toContain("sentinel-ann-321");
    expect(formatted).not.toContain("sentinel-ann-321");
    expect(jsonText).not.toContain(root);
    expect(formatted).not.toContain(root);
    expect(formatted).toContain("openFOLIO Redacted Diagnostics (v1)");
    expect(formatted).toContain("Privacy: No API keys, local paths, usernames");
  });

  it("redacts API keys, tokens, pairing codes, user paths (macOS/Linux/Windows), emails, and URL creds", () => {
    const raw = [
      "OpenAI key sk-proj-AbCdEfGh1234567890 failed",
      "DeepSeek key sk-1234567890abcdef",
      "Gemini key AIzaSyB1234567890abcdefghijk",
      "GitHub ghp_1234567890abcdefghijklmnop",
      "Slack xoxb-1234567890-abcdef",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
      "api_key=super_secret_token_99",
      "pair 13210.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "mac /Users/alice/Library/Application Support/openFOLIO/app.db",
      "linux /home/bob/papers/manuscript.pdf",
      "win1 C:\\Users\\carol\\AppData\\Roaming\\openFOLIO\\app.db",
      "win2 C:/Users/dave/Downloads/preprint.pdf",
      "uri file:///Users/alice/secret.pdf",
      "email researcher.jane@example.edu",
      "proxy https://user:secretpass@corp-proxy.example:8080/",
      "custom runtime-secret-xyz987",
    ].join("\n");

    const sanitized = redactDiagnosticText(raw, ["runtime-secret-xyz987"]);

    for (const forbidden of [
      "sk-proj-AbCdEfGh1234567890",
      "sk-1234567890abcdef",
      "AIzaSyB1234567890abcdefghijk",
      "ghp_1234567890abcdefghijklmnop",
      "xoxb-1234567890-abcdef",
      "eyJhbGciOiJIUzI1NiJ9",
      "super_secret_token_99",
      "0123456789abcdef0123456789abcdef",
      "/Users/alice",
      "/home/bob",
      "C:\\Users\\carol",
      "C:/Users/dave",
      "file:///Users/alice",
      "researcher.jane@example.edu",
      "user:secretpass",
      "runtime-secret-xyz987",
    ]) {
      expect(sanitized).not.toContain(forbidden);
    }
    expect(sanitized).toContain("[REDACTED_KEY]");
    expect(sanitized).toContain("<USER_HOME>");
    expect(sanitized).toContain("<USER_HOME_WIN>");
    expect(sanitized).toContain("[REDACTED_EMAIL]");
  });

  it("redacts both POSIX and Windows home directories in Downloads watchDir display", () => {
    expect(formatDisplayDir("/Users/alice/Downloads", "/Users/alice")).toBe(
      "~/Downloads",
    );
    expect(formatDisplayDir("/Users/alice", "/Users/alice")).toBe("~");
    expect(
      formatDisplayDir("C:\\Users\\carol\\Downloads", "C:\\Users\\carol"),
    ).toBe("~/Downloads");
    expect(
      formatDisplayDir("c:\\users\\carol\\Downloads\\Sub", "C:\\Users\\carol"),
    ).toBe("~/Downloads/Sub");
    expect(
      formatDisplayDir("C:/Users/carol/Downloads", "C:\\Users\\carol"),
    ).toBe("~/Downloads");
    expect(
      formatDisplayDir("c:/Users\\carol/Downloads\\Sub", "C:/Users/carol/"),
    ).toBe("~/Downloads/Sub");
    expect(formatDisplayDir("C:/Users/carol/", "C:\\Users\\carol")).toBe("~");
    expect(
      formatDisplayDir("C:\\Users\\carol2\\Downloads", "C:\\Users\\carol"),
    ).toBe("C:\\Users\\carol2\\Downloads");
    expect(
      formatDisplayDir("C:/Users/carol2/Downloads", "C:\\Users\\carol"),
    ).toBe("C:/Users/carol2/Downloads");
  });

  it("renders DiagnosticsExportCard cleanly in both zh-CN and en-US with no shortcut hints", () => {
    const zhHtml = renderLocalized(createElement(DiagnosticsExportCard), "zh-CN");
    expect(zhHtml).toContain('data-diagnostics-export-card="true"');
    expect(zhHtml).toContain('data-copy-diagnostics-btn="true"');
    expect(zhHtml).toContain('data-export-diagnostics-btn="true"');
    expect(zhHtml).toContain("复制脱敏诊断");
    expect(zhHtml).toContain("不包含 API 密钥");

    const enHtml = renderLocalized(createElement(DiagnosticsExportCard), "en-US");
    expect(enHtml).toContain("Copy redacted diagnostics");
    expect(enHtml).toContain("Export .txt");
    expect(enHtml).toContain("Excludes API keys");
    expect(enHtml).not.toMatch(/\p{Script=Han}/u);

    const shortcutRe = /(?:⌘|⌥|⌃|⇧|Ctrl\+|Alt\+|Cmd\+|Shift\+|快捷键|<kbd>)/i;
    expect(zhHtml).not.toMatch(shortcutRe);
    expect(enHtml).not.toMatch(shortcutRe);
  });
});
