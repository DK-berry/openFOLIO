import { connection } from "next/server";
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
  const libraryScope = noteScope(repository());
  return <ReaderShell key={id} paperId={id} libraryScope={libraryScope} />;
}
