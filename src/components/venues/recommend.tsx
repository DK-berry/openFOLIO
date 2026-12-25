"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, Compass, Sparkles, X } from "lucide-react";
import { type Venue } from "@/shared";
import { useDesktop } from "../settings/desktop";
import {
  RecommendProgressCard,
  RecommendStatusNotice,
  TOPIC_EXAMPLES,
  VenueCandidateList,
  saveTrackedVenues,
  useVenueRecommend,
} from "./venue-tracker-picker";
import styles from "./recommend.module.css";

export function Recommend({
  venues,
  refresh,
  onOpenOnboarding,
}: {
  venues: Venue[];
  refresh: () => Promise<unknown>;
  onOpenOnboarding?: () => void;
}) {
  const { data } = useDesktop();
  const [topic, setTopic] = useState("");
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(() => venues.length === 0);
  const rec = useVenueRecommend();

  if (!data?.desktop) return null;

  const isOpen = expanded || venues.length === 0 || rec.busy || rec.rows.length > 0;

  async function apply() {
    setSaving(true);
    try {
      const result = await saveTrackedVenues(rec.rows, venues);
      if (result.invalidIssn) {
        rec.setStatus({
          tone: "error",
          text: `请检查 ISSN 格式与校验位（${result.invalidIssn}），前 7 位数字，末位为数字或 X。`,
        });
        return;
      }
      rec.setRows([]);
      rec.setStatus({
        tone: "ok",
        text: `已开启追踪 ${result.count} 个刊会。可在下方管理覆盖状态或开始巡检。`,
      });
    } catch {
      rec.setStatus({
        tone: "error",
        text: "保存部分刊会时遇到问题，请检查后重试。",
      });
    } finally {
      setSaving(false);
      await refresh();
    }
  }

  const selected = rec.rows.filter((r) => r.enabled).length;

  return (
    <section
      className={styles.card}
      aria-label="按研究方向追踪刊会"
      data-venue-recommend="true"
    >
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <strong className={styles.title}>
            <Sparkles aria-hidden="true" />
            按研究方向智能追踪刊会
          </strong>
          <p className={styles.subtitle}>
            仅追踪公开发表的论文标题与摘要目录，绝不自动付费下载 PDF。
            <Link href="/settings#models">配置大模型与系统代理</Link>
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {venues.length > 0 && !rec.busy && rec.rows.length === 0 && (
            <button
              type="button"
              className="secondary"
              aria-expanded={isOpen}
              onClick={() => setExpanded((prev) => !prev)}
            >
              <ChevronDown
                size={14}
                style={{
                  transform: isOpen ? "rotate(180deg)" : undefined,
                  transition: "transform 0.16s ease",
                }}
                aria-hidden="true"
              />
              {isOpen ? "收起" : "展开推荐"}
            </button>
          )}
          {onOpenOnboarding && (
            <button
              type="button"
              className="secondary"
              onClick={onOpenOnboarding}
            >
              <Compass size={14} aria-hidden="true" />
              3 步快速引导
            </button>
          )}
        </div>
      </div>

      {isOpen && (
        <>
          <form
        className={styles.formRow}
        onSubmit={(e) => {
          e.preventDefault();
          void rec.start(topic);
        }}
      >
        <input
          aria-label="研究方向"
          className={styles.topicInput}
          required
          minLength={2}
          maxLength={400}
          placeholder="例如：气候建模 / Climate modeling"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        />
        {rec.busy ? (
          <button
            type="button"
            className="secondary"
            onClick={() => rec.cancel()}
          >
            <X size={14} aria-hidden="true" />
            取消
          </button>
        ) : (
          <button type="submit" className="primary" disabled={saving}>
            推荐并并发核验
          </button>
        )}
      </form>

      {!rec.busy && rec.rows.length === 0 && (
        <div className={styles.exampleChips}>
          <span className={styles.exampleLabel}>快捷示例：</span>
          {TOPIC_EXAMPLES.map((ex) => (
            <button
              key={ex.label}
              type="button"
              className={styles.exampleChip}
              onClick={() => setTopic(ex.topic)}
            >
              {ex.label}
            </button>
          ))}
        </div>
      )}

      {rec.progress && (rec.busy || rec.rows.length === 0) && (
        <RecommendProgressCard
          progress={rec.progress}
          elapsedMs={rec.liveElapsedMs}
          busy={rec.busy}
          failed={rec.status?.tone === "error"}
        />
      )}

      {rec.status && <RecommendStatusNotice status={rec.status} />}

      {rec.rows.length > 0 && (
        <>
          <VenueCandidateList
            rows={rec.rows}
            onPatch={rec.patchRow}
            onBulkSelect={rec.bulkSelect}
            variant="inline"
            verificationMs={rec.progress?.verificationMs}
          />
          <div className={styles.footerRow}>
            <span className={styles.privacyNote}>
              已核验项默认开启；待核对项开关保持可用，可随时手动追踪。
            </span>
            <button
              type="button"
              className="primary"
              disabled={!selected || saving}
              onClick={() => void apply()}
            >
              {saving ? "保存中…" : `追踪选中的 ${selected} 个刊会`}
            </button>
          </div>
        </>
      )}
        </>
      )}
    </section>
  );
}
