import { ReaderShell } from "@/components/reader/reader-shell";

export default async function ReaderPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ReaderShell key={id} paperId={id} />;
}
