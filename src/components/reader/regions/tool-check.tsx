import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useT } from "@/i18n/client/use-t";
import type { RegionRecipient } from "@/shared/reader-regions";
import { capabilityLabels, checkReasons } from "../../settings/model-routing-utils";
import { useCopy } from "./shared";
import styles from "./regions.module.css";

const AiModelsCard = dynamic(() => import("../../settings/ai-models-card").then((m) => m.AiModelsCard));

export function ReaderSettings({ who, onReturn }: { who?: RegionRecipient; onReturn: () => void }) {
  const t = useCopy();
  const connection = who && ["credentials", "missing", "login", "auth"].includes(who.reason ?? "")
    ? who.endpoint.channel : undefined;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className={styles.toolSettings} data-reader-settings
      aria-label={t("配置 AI 工具", "Configure AI tools")}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onReturn();
      }}>
      <header className={styles.head}>
        <button type="button" className="secondary" data-return-to-region onClick={onReturn}>
          {t("返回原选区", "Return to selection")}
        </button>
      </header>
      <LazyScope ns="settings" fallback={t("读取设置…", "Loading settings…")}>
        <AiModelsCard inReader connection={connection} />
      </LazyScope>
    </dialog>,
    document.body,
  );
}

export function ProbeReason({ reason }: { reason: NonNullable<RegionRecipient["reason"]> }) {
  const t = useT("settings");
  const copy = useCopy();
  return (
    <p data-probe-reason={reason}>
      {reason === "imageUnsupported"
        ? copy("工具拒绝了测试图。可改用仅文字解读，或配置支持图片的工具。", "The tool rejected the test image. Choose Text only or configure a tool that accepts images.")
        : reason === "expired"
          ? copy("上次测试已过期，结果有效期为 24 小时。", "The last check expired after 24 hours.")
          : t(checkReasons[reason])}
    </p>
  );
}

export function ToolCheck({
  who, name, testing, onTest, onCancel, onConfigure,
}: {
  who: RegionRecipient;
  name: string;
  testing: boolean;
  onTest: () => void;
  onCancel: () => void;
  onConfigure: () => void;
}) {
  const t = useT("settings");
  const copy = useCopy();
  const { text, image, reason, endpoint } = who;
  const textOnly = endpoint?.channel === "claude" || endpoint?.channel === "gemini";
  const unconfigured = reason === "credentials" || reason === "missing" || reason === "login" || reason === "offline";
  const canProbe = endpoint && !unconfigured && image !== "unsupported" && !(textOnly && text === "verified");
  const { textLabel, imageLabel } = capabilityLabels(who, textOnly);
  return (
    <>
      <div className={styles.tools}>
        <b>{name}</b>
        <div className={styles.tools} data-reader-capabilities>
          <span data-verified={text === "verified"}>{t(textLabel)}</span>
          <span data-verified={image === "verified"}>{t(imageLabel)}</span>
        </div>
      </div>
      {reason && !testing && <ProbeReason reason={reason} />}
      {canProbe && <p>{t(textOnly ? "checkNoticeText" : "checkNotice")}</p>}
      <div className={styles.tools}>
        {testing ? (
          <>
            <span>{t("checkBusy")}</span>
            <button type="button" data-cancel-probe onClick={onCancel}>
              {copy("取消测试", "Cancel test")}
            </button>
          </>
        ) : (
          <>
            {canProbe && (
              <button type="button" className={styles.probe} data-reader-probe onClick={onTest}>
                {t(textOnly ? "checkTryText" : "checkTry")}
              </button>
            )}
            <button type="button" data-reader-configure onClick={onConfigure}>
              {copy("配置 AI 工具", "Configure AI tools")}
            </button>
            <button type="button" onClick={onCancel}>{t("checkCancel")}</button>
          </>
        )}
      </div>
    </>
  );
}
