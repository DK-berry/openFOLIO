import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen, Home } from "lucide-react";
import {
  OPENFOLIO_BRAND_NAME,
  OPENFOLIO_SLOGAN_ZH,
  OpenFolioMark,
} from "@/components/brand/openfolio-mark";
import styles from "./(workspace)/boundary.module.css";

export const metadata: Metadata = {
  title: "页面不存在 · openFOLIO",
  description:
    "openFOLIO · 你的本地开源科研雷达 — 你访问的页面不存在或已移动，可返回待审阅继续浏览。",
};

export default function NotFound() {
  return (
    <main className={styles.fullPageStage} data-not-found-page="true">
      <div className={styles.card}>
        <OpenFolioMark size={48} />
        <span className={styles.eyebrow}>{OPENFOLIO_BRAND_NAME} · 404</span>
        <h1 className={styles.title}>找不到这个页面</h1>
        <p className={styles.description}>
          你访问的地址可能已移动、拼写有误，或对应内容已不存在。
        </p>

        <div className={styles.actions}>
          <Link href="/triage" className={`primary ${styles.actionBtn}`}>
            <Home aria-hidden="true" />
            返回待审阅
          </Link>
          <Link href="/library" className={`secondary ${styles.actionBtn}`}>
            <BookOpen aria-hidden="true" />
            前往我的文献
          </Link>
        </div>

        <p className={styles.brandFootnote}>
          {OPENFOLIO_BRAND_NAME} · {OPENFOLIO_SLOGAN_ZH}
        </p>
      </div>
    </main>
  );
}
