import { MessagesScope } from "@/i18n/client/provider";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { Tracking } from "@/components/tracking";
import { DirectionsInterestBanner } from "@/components/interests/interest-control-center";
export default async function Directions() {
  const { locale } = await getRenderSeed();
  return (
    <MessagesScope pack={await load(locale, "tracking")}>
      <DirectionsInterestBanner />
      <Tracking sources={false} />
    </MessagesScope>
  );
}
