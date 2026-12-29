import { MessagesScope } from "@/i18n/client/provider";
import { load } from "@/i18n/server/load";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { Inbox } from "@/components/triage/inbox";
import { TriageInterestBar } from "@/components/interests/triage-interest-bar";

export default async function Triage() {
  const { locale } = await getRenderSeed();
  return (
    <MessagesScope pack={await load(locale, "triage")}>
      <Inbox topSlot={<TriageInterestBar />} />
    </MessagesScope>
  );
}
