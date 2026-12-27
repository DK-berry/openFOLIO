import { MessagesScope } from "@/i18n/client/provider";
import { load } from "@/i18n/server/load";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { LibraryView } from "@/components/library/library-view";

export default async function LibraryPage() {
  const { locale } = await getRenderSeed();
  return (
    <MessagesScope pack={await load(locale, "library")}>
      <LibraryView />
    </MessagesScope>
  );
}
