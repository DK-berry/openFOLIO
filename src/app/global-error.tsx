"use client";

import { documentLocale, htmlLang } from "@/i18n/core/locale";
import en from "@/i18n/messages/core/en-US";
import zh from "@/i18n/messages/core/zh-CN";

type GlobalErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

export default function GlobalError({ reset }: GlobalErrorProps) {
  const locale = documentLocale();
  const messages = locale === "en-US" ? en : zh;
  return (
    <html lang={htmlLang[locale]} data-locale={locale}>
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          padding: "24px",
          background: "#f7f7f5",
          color: "#18181b",
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", system-ui, sans-serif',
        }}
      >
        <main
          role="alert"
          aria-live="polite"
          data-global-error="true"
          style={{
            width: "100%",
            maxWidth: "460px",
            background: "#ffffff",
            border: "1px solid rgba(15, 23, 42, 0.08)",
            borderRadius: "16px",
            padding: "28px 26px",
            boxShadow:
              "0 14px 40px rgba(15, 23, 42, 0.12), 0 2px 6px rgba(15, 23, 42, 0.04)",
          }}
        >
          <p
            style={{
              margin: "0 0 8px",
              fontSize: "12px",
              fontWeight: 600,
              color: "#646873",
              letterSpacing: "0.02em",
            }}
          >
            {messages.appRecovery}
          </p>
          <h1
            style={{ margin: "0 0 10px", fontSize: "20px", lineHeight: 1.35 }}
          >
            {messages.appFailed}
          </h1>
          <p
            style={{
              margin: "0 0 20px",
              fontSize: "13.5px",
              lineHeight: 1.6,
              color: "#646873",
            }}
          >
            {messages.appHelp}
          </p>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                border: "none",
                borderRadius: "10px",
                padding: "9px 16px",
                background: "#0066cc",
                color: "#ffffff",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {messages.appRestore}
            </button>
            <a
              href="/triage"
              style={{
                border: "1px solid rgba(15, 23, 42, 0.14)",
                borderRadius: "10px",
                padding: "9px 16px",
                background: "#ffffff",
                color: "#18181b",
                fontSize: "13px",
                fontWeight: 500,
                textDecoration: "none",
                display: "inline-flex",
                alignItems: "center",
              }}
            >
              {messages.backToReview}
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
