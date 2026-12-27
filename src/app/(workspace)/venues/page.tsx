import { Suspense } from "react";
import { MessagesScope } from "@/i18n/client/provider";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { VenuesView } from "@/components/venues/venues-view";
import { Loading } from "@/components/ui/feedback";

export default async function Venues() {
  const { locale } = await getRenderSeed();
  const [venuesPack, trackingPack] = await Promise.all([
    load(locale, "venues"),
    load(locale, "tracking"),
  ]);
  return (
    <MessagesScope pack={venuesPack}>
      <MessagesScope pack={trackingPack}>
        <Suspense fallback={<Loading />}>
          <VenuesView />
        </Suspense>
      </MessagesScope>
    </MessagesScope>
  );
}
