import { MessagesScope } from "@/i18n/client/provider";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { Tracking } from "@/components/tracking";
export default async function Directions() {
  const { locale } = await getRenderSeed();
  return (
    <MessagesScope pack={await load(locale, "tracking")}>
      <Tracking sources={false} />
    </MessagesScope>
  );
}
