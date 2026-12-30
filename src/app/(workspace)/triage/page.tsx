import { MessagesScope } from "@/i18n/client/provider";
import { load } from "@/i18n/server/load";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { Inbox } from "@/components/triage/inbox";
import { TriageInterestBar } from "@/components/interests/triage-interest-bar";

export default async function Triage({ searchParams }: PageProps<"/triage">) {
  const { from, source, filter, item, view, slide } = await searchParams;
  const fromToday = from === "today";
  // Next can reuse this page for sidebar navigation from a deep link.
  // Remount on a new server navigation, not on local replaceState updates.
  const entryKey = JSON.stringify([fromToday, source, filter, item, view, slide]);
  const { locale } = await getRenderSeed();
  return (
    <MessagesScope pack={await load(locale, "triage")}>
      <Inbox
        key={entryKey}
        fromToday={fromToday}
        entryKey={entryKey}
        topSlot={<TriageInterestBar />}
      />
    </MessagesScope>
  );
}
