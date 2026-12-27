import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { MessagesScope } from "@/i18n/client/provider";
import { Audience } from "@/components/desk/audience";
import { librarySession } from "@/server/library-session";

// The audience document has no workspace, reader, assistant or feedback region.
export default async function PresentPage() {
  const { locale } = await getRenderSeed();
  return (
    <MessagesScope pack={await load(locale, "audience")}>
      <Audience session={librarySession} />
    </MessagesScope>
  );
}
