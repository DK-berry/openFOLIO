import { MessagesScope } from "@/i18n/client/provider";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { PulseView } from "@/components/pulse/pulse-view";

export default async function PulsePage() {
  const { locale } = await getRenderSeed();
  return (
    <MessagesScope pack={await load(locale, "pulse")}>
      <PulseView />
    </MessagesScope>
  );
}
