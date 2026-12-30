import { FileUp } from "lucide-react";
import Link from "next/link";
import { useT } from "@/i18n/client/use-t";

export function ImportPdfLink({ className }: { className?: string }) {
  const t = useT("shell");
  return (
    <Link href="/library?import=pdf" prefetch={false} className={className}>
      <FileUp size={15} aria-hidden="true" />
      {t("importLocalPdf")}
    </Link>
  );
}
