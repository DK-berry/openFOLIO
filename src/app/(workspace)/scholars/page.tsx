import { MessagesScope } from "@/i18n/client/provider";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { AcademicInsights } from "@/components/scholars/academic-insights";

export default async function ScholarsPage() {
  const { locale } = await getRenderSeed();
  return (
    <MessagesScope pack={await load(locale, "scholars")}>
      <AcademicInsights />
    </MessagesScope>
  );
}
