import { connection } from "next/server";
import { MessagesScope } from "@/i18n/client/provider";
import { load } from "@/i18n/server/load";
import { getRenderSeed } from "@/i18n/server/render-seed";
import { repository } from "@/server/db";
import { noteScope } from "@/server/db/note-scope";
import { ReaderShell } from "@/components/reader/reader-shell";

export default async function ReaderPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await connection();
  const { locale } = await getRenderSeed();
  const libraryScope = noteScope(repository());
  return (
    <MessagesScope pack={await load(locale, "reader")}>
      <ReaderShell key={id} paperId={id} libraryScope={libraryScope} />
    </MessagesScope>
  );
}
