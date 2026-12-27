import { MessagesScope } from "@/i18n/client/provider";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { SettingsClient } from "@/components/settings/settings-client";

export default async function SettingsPage() {
  const { locale } = await getRenderSeed();
  const [settingsPack, memoryPack] = await Promise.all([
    load(locale, "settings"),
    load(locale, "memory"),
  ]);
  return (
    <MessagesScope pack={settingsPack}>
      <MessagesScope pack={memoryPack}>
        <SettingsClient />
      </MessagesScope>
    </MessagesScope>
  );
}
