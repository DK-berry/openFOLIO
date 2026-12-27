import { getRenderSeed } from "@/i18n/server/render-seed";
import { load } from "@/i18n/server/load";
import { createT } from "@/i18n/core/translate";
import type { Spec } from "@/i18n/messages/core/spec";
import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen, Home } from "lucide-react";
import {
  OPENFOLIO_BRAND_NAME,
  OPENFOLIO_SLOGAN_ZH,
  OPENFOLIO_SLOGAN_EN,
  OpenFolioMark,
} from "@/components/brand/openfolio-mark";
import styles from "./(workspace)/boundary.module.css";

async function notFoundCopy() {
  const { locale } = await getRenderSeed();
  const { messages } = await load(locale, "core");
  return { locale, translate: createT<Spec>(locale, messages) };
}
export async function generateMetadata(): Promise<Metadata> {
  const { translate } = await notFoundCopy();
  return {
    title: translate("notFoundTitle"),
    description: translate("notFoundDesc"),
  };
}

export default async function NotFound() {
  const { locale, translate } = await notFoundCopy();
  return (
    <main className={styles.fullPageStage} data-not-found-page="true">
      <div className={styles.card}>
        <OpenFolioMark size={48} />
        <span className={styles.eyebrow}>{OPENFOLIO_BRAND_NAME} · 404</span>
        <h1 className={styles.title}>{translate("notFound")}</h1>
        <p className={styles.description}>{translate("notFoundHelp")}</p>

        <div className={styles.actions}>
          <Link href="/triage" className={`primary ${styles.actionBtn}`}>
            <Home aria-hidden="true" />
            {translate("backToReview")}
          </Link>
          <Link href="/library" className={`secondary ${styles.actionBtn}`}>
            <BookOpen aria-hidden="true" />
            {translate("toLibrary")}
          </Link>
        </div>

        <p className={styles.brandFootnote}>
          {OPENFOLIO_BRAND_NAME} ·{" "}
          {locale === "en-US" ? OPENFOLIO_SLOGAN_EN : OPENFOLIO_SLOGAN_ZH}
        </p>
      </div>
    </main>
  );
}
