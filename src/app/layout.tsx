import { AUDIENCE_BOOT } from "@/components/desk/audience-session";
import { DeskProvider } from "@/components/desk/provider";
import { librarySession } from "@/server/library-session";
import { headers } from "next/headers";
import type { Metadata } from "next";
import {
  THEME_INIT_SCRIPT,
  ThemeProvider,
} from "@/components/theme/theme-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "openFOLIO · 你的本地开源科研雷达",
  description:
    "openFOLIO · 你的本地开源科研雷达 — 每天帮你挑出值得读的高相关论文，顺畅阅读与记录。",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html
      lang="zh-CN"
      data-library-session={librarySession}
      data-theme="light"
      suppressHydrationWarning
    >
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: AUDIENCE_BOOT }}
        />
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }}
        />
      </head>
      <body>
        <ThemeProvider>
          <DeskProvider session={librarySession}>{children}</DeskProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
