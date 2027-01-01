import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { htmlLang } from "@/i18n/core/locale";
import { LocaleProvider, MessagesScope } from "@/i18n/client/provider";
import { AUDIENCE_BOOT } from "@/components/desk/audience-session";
import { DeskProvider } from "@/components/desk/provider";
import { InterestSignalHost } from "@/components/interests/interest-signal-host";
import { librarySession } from "@/server/library-session";
import { readClientPreferences } from "@/server/ui-preferences";
import {
  DEFAULT_THEME,
  parseThemeCookieValue,
  THEME_COOKIE,
  THEME_INIT_SCRIPT,
} from "@/shared/client-prefs";
import { cookies, headers } from "next/headers";
import type { Metadata } from "next";
import { ThemeProvider } from "@/components/theme/theme-provider";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await getRenderSeed();
  const { messages } = await load(locale, "core");
  return { title: messages.appTitle, description: messages.appDescription };
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const seed = await getRenderSeed();
  const core = await load(seed.locale, "core");
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const cookieStore = await cookies();
  const cookieTheme = parseThemeCookieValue(cookieStore.get(THEME_COOKIE)?.value);
  const storedPrefs = readClientPreferences();
  const initialTheme = storedPrefs.theme ?? cookieTheme ?? DEFAULT_THEME;
  const initialResolved = initialTheme === "dark" ? "dark" : "light";
  return (
    <html
      lang={htmlLang[seed.locale]}
      data-locale={seed.locale}
      data-library-session={librarySession}
      data-theme={initialResolved}
      data-theme-pref={initialTheme}
      data-theme-source={storedPrefs.theme ? "server" : undefined}
      style={{ colorScheme: initialResolved }}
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
        <LocaleProvider seed={seed}>
          <MessagesScope pack={core}>
            <ThemeProvider
              initialTheme={initialTheme}
              initialPrefs={storedPrefs}
            >
              <DeskProvider session={librarySession}>
                <InterestSignalHost />
                {children}
              </DeskProvider>
            </ThemeProvider>
          </MessagesScope>
        </LocaleProvider>
      </body>
    </html>
  );
}
