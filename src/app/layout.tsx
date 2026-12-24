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
    <html lang="zh-CN" data-theme="light" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
