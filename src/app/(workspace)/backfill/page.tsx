import { MessagesScope } from "@/i18n/client/provider";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { BackfillView } from "@/components/backfill/backfill-view";

export default async function BackfillPage() {
  const { locale } = await getRenderSeed();
  const [backfillPack, triagePack] = await Promise.all([
    load(locale, "backfill"),
    load(locale, "triage"),
  ]);
  return (
    <MessagesScope pack={backfillPack}>
      <MessagesScope pack={triagePack}>
        <BackfillView />
      </MessagesScope>
    </MessagesScope>
  );
}
