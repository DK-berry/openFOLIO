import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { MessagesScope } from "@/i18n/client/provider";
import { Workspace } from "@/components/layout/workspace";
export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { locale } = await getRenderSeed();
  const shell = await load(locale, "shell");
  return (
    <MessagesScope pack={shell}>
      <Workspace>{children}</Workspace>
    </MessagesScope>
  );
}
