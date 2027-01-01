import { useRef, useState, useLayoutEffect } from "react";
import { useLocale } from "@/i18n/client/provider";
import { CHANNEL_META, channelLabel, type ChannelId } from "../../settings/model-routing-utils";
import { Sparkles } from "lucide-react";
import { LazyScope } from "@/i18n/client/lazy-scope";
import type { ModelCapabilities } from "@/shared/model-capabilities";
import { ProbeReason, ReaderSettings, ToolCheck } from "./tool-check";
import { ApiFault, libraryFetch } from "../../api";
import { testTool } from "../../check-capabilities";
import type {
  ReadingRegion,
  RegionMode,
  RegionRequest,
  RegionRecipient,
  RegionInsight,
  InterpretationResult,
} from "@/shared/reader-regions";
import { useCopy } from "./shared";
import styles from "./regions.module.css";

// A successful probe issues new evidence. Check the destination separately
// from the timestamp, then use only the ID from a fresh local preview.
function matchesResult(before: RegionRecipient, after: RegionRecipient, result: ModelCapabilities) {
  if (before.target !== after.target || result.channel !== after.endpoint.channel) return false;
  if (!result.checkedAt) return result.request === "untested" && !!result.reason;
  return result.model === after.model && result.checkedAt === after.checkedAt &&
    result.text === after.text && result.image === after.image && result.reason === after.reason;
}

type Failure = NonNullable<InterpretationResult["reason"]> | "offline" | "oversize" | "stale"
  | "probeTimeout" | "probeExpired" | "probeError" | "cancelled" | "inProgress";
function description(why: Failure, t: ReturnType<typeof useCopy>) {
  switch (why) {
    case "offline":
      return t(
        "精读工具未配置或已停用。未发送文献，可继续本机精读。",
        "The reading tool is disabled or not configured. Nothing from the paper was sent. You can keep reading locally.",
      );
    case "unsupported":
      return t(
        "工具拒绝了图片。可另选仅文字解读，或配置支持图片的工具。",
        "The tool rejected the image. Choose Text only or configure a tool that accepts images.",
      );
    case "changed":
      return t(
        "工具、分工或检测状态已变更。已丢弃旧结果，请重新核对接收方。",
        "The tool, assignment or test result changed. The old result was discarded. Review the recipient again.",
      );
    case "probeTimeout":
      return t("测试超时。请检查网络，再核对工具状态。", "The test timed out. Check your connection and review the tool status.");
    case "inProgress":
      return t("此工具已有测试在进行，请稍后核对结果。", "A test is already running. Review the result shortly.");
    case "cancelled":
      return t("已取消测试，未发送文献。已发出的样本可能消耗额度。", "Test cancelled. No paper content was sent. Samples already sent may use quota.");
    case "probeError":
      return t("无法核实测试结果。未发送文献，请先核对工具状态。", "Could not verify the test result. No paper content was sent. Check the tool status first.");
    case "timeout":
      return t(
        "模型响应超时。可重框一个子图或一行公式后重试。",
        "The model timed out. Retry with a single panel or equation line.",
      );
    case "oversize":
      return t(
        "图像过大，未发送。请重框局部细节。",
        "Image too large. Nothing was sent. Recrop a smaller detail.",
      );
    case "empty":
      return t(
        "这一区域没有可用的文字层或图注。文字模式无法读图，请重框或检测图像能力。",
        "No readable text layer or caption. Text mode cannot see images. Recrop or test image support.",
      );
    case "invalid":
      return t(
        "返回内容为空，或坐标、连线等无法核对。请缩小选区后重试。",
        "The reply was empty or had invalid coordinates or links. Retry with a tighter crop.",
      );
    case "stale":
      return t(
        "附件版本已改变。请重新打开文献再选取。",
        "The attachment changed. Reopen the paper and select again.",
      );
    default:
      return t(
        "请求失败。请检查连接或在 AI 设置中重新检测模型。",
        "Request failed. Check connectivity or retest the model in AI settings.",
      );
  }
}

// Keep the original untouched for zoom, saving and correction. Only resize a
// copy if lossless PNG would exceed the bounded interpretation endpoint.
function boundedImage(source: HTMLCanvasElement) {
  for (const scale of [1, 0.85, 0.7, 0.55]) {
    const canvas = scale === 1 ? source : document.createElement("canvas");
    if (canvas !== source) {
      canvas.width = Math.round(source.width * scale);
      canvas.height = Math.round(source.height * scale);
      if (Math.max(canvas.width, canvas.height) < 800) break;
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    }
    const data = canvas.toDataURL("image/png").split(",")[1];
    if (data && data.length <= 2800000) return { data, width: canvas.width, height: canvas.height };
  }
}

export function useAnalysis(
  region: ReadingRegion,
  query: RegionRequest,
  advanced: boolean,
  getCanvas: () => HTMLCanvasElement | null,
  ready: boolean,
) {
  const t = useCopy();
  const { locale } = useLocale();
  const [recipient, choose] = useState<RegionRecipient>();
  const [source, setSource] = useState<RegionRecipient>();
  function name(who: RegionRecipient) {
    const channel = who.label.split(" · ")[0];
    const label = Object.hasOwn(CHANNEL_META, channel)
      ? channelLabel(channel as ChannelId, locale) + who.label.slice(channel.length)
      : who.label;
    const effort = who.endpoint?.effort;
    const level = effort && ({
      low: t("轻量", "Low effort"), medium: t("标准", "Medium effort"), high: t("深度", "High effort"),
    })[effort];
    return [label, level, who.host].filter(Boolean).join(" · ");
  }
  const [state, set] = useState<"idle" | "checking" | "tool" | "testing" | "confirm" | "sending" | "failed">("idle");
  const [reason, fail] = useState<Failure>("request");
  const [mode, select] = useState<RegionMode>("image");
  const [tested, setTested] = useState(false);
  const [configuring, configure] = useState(false);
  const [dimensions, setDimensions] = useState("");
  const [insight, setInsight] = useState<RegionInsight>();
  const [reviewed, setReviewed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const cancel = () => {
    pending.current?.abort();
    pending.current = null;
    if (state === "testing") error("cancelled");
    else set("idle");
  };
  function error(reason: Failure) {
    fail(reason);
    set("failed");
  }
  async function run(action: RegionMode, intent: "analyze" | "test" | "review") {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    const url = "/api/reader/regions/interpret";
    const confirm = intent === "analyze" && state === "confirm" && mode === action;
    const testing = intent === "test";
    select(action);
    setTested(false);
    try {
      if (!confirm || !recipient) {
        set(testing ? "testing" : "checking");
        // A test is independent of the paper. Never include the query,
        // selection or canvas, and never fall through to interpretation.
        const result = testing && recipient ? await testTool(recipient.endpoint, controller, recipient.id) : undefined;
        signal.throwIfAborted();
        if (result?.reason === "changed") return error("changed");
        const resp = await libraryFetch(url, { signal, cache: "no-store", timeoutMs: 15_000 });
        const who: RegionRecipient | null = (await resp.json()).recipient;
        signal.throwIfAborted();
        if (!resp.ok) return error(testing ? "probeError" : "request");
        if (result && (!who || !recipient || !matchesResult(recipient, who, result))) return error("changed");
        choose(who ?? undefined);
        if (!who) return error("offline");
        if (result && !result.checkedAt) {
          choose({ ...who, text: "unknown", image: "unknown", reason: result.reason ?? "request" });
          fail("unverified");
          return set("tool");
        }
        setTested(Boolean(result));
        if (who[action] !== "verified") {
          fail(
            who[action] === "unsupported" ? "unsupported"
              : who.reason === "timeout" ? "probeTimeout"
              : who.reason === "expired" ? "probeExpired" : "unverified",
          );
          return set("tool");
        }
        if (action === "text" && !region.text.trim() && !region.caption.trim()) return error("empty");
        set("confirm");
        return;
      }
      set("sending");
      const canvas = getCanvas();
      const image = action === "image" && ready && canvas ? boundedImage(canvas) : undefined;
      if (action === "image" && !image) return error("oversize");
      const response = await libraryFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...query,
          kind: region.kind,
          rect: region.rect,
          image: image?.data,
          mode: action,
          consent: true,
          recipient: recipient.id,
          depth: advanced ? "advanced" : "intro",
        }),
        signal,
        timeoutMs: 75000,
      });
      const result: InterpretationResult = await response.json();
      signal.throwIfAborted();
      if (!response.ok || !result.insight || result.insight.mode !== action)
        return error(response.status === 409 ? "stale" : (result.reason ?? "request"));
      // Keep the previous interpretation, attribution and reviewed overlays
      // until a separately authorized replacement has actually succeeded.
      setDimensions(image ? image.width + " × " + image.height + " px" : "");
      setSource(recipient);
      setReviewed(false);
      setInsight(result.insight);
      set("idle");
    } catch (e) {
      if (signal.aborted) {
        if (pending.current === controller) set("idle");
        return;
      }
      const timedOut = e instanceof Error && e.name === "TimeoutError";
      if (testing && e instanceof ApiFault && e.fault.status === 409) error("inProgress");
      else if (testing) error(timedOut ? "probeTimeout" : "probeError");
      else error(timedOut ? "timeout" : "request");
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }
  const busy = state === "checking" || state === "sending" || state === "testing";
  const showCheck = state === "testing" || state === "tool";
  const actionButton = (action: RegionMode) => (
    <button
      key={action}
      data-analysis={action}
      type="button"
      disabled={!ready || busy}
      onClick={() => void run(action, "analyze")}
    >
      {action === "image" && <Sparkles size={14} />}
      {mode === action && state === "sending"
        ? t("识别中…", "Reading…")
        : mode === action && state === "confirm"
          ? action === "image"
            ? t("确认发送原图", "Send crop")
            : t("确认仅发文字", "Send text only")
          : action === "image"
            ? t("视觉解读", "Vision analysis")
            : t("仅文字解读", "Text only")}
    </button>
  );
  const buttons = (
    <>
      {actionButton("image")}
      {actionButton("text")}
    </>
  );
  const status = (
    <>
      {state === "confirm" && recipient && (
        <div className={styles.notice} role="status">
          <b>
            {name(recipient)} ·{" "}
            {mode === "image"
              ? t("图像能力已验证", "Image verified")
              : t("文字能力已验证", "Text verified")}
          </b>
          {tested && <p data-reader-tested>{t("样本测试完成，尚未发送选区。", "Sample test complete. Your selection has not been sent.")}</p>}
          {tested && recipient.reason && (
            <LazyScope ns="settings">
              <ProbeReason reason={recipient.reason} />
            </LazyScope>
          )}
          <p>
            {mode === "image"
              ? t(
                  "将发送上方原图、图注和少量相邻原文。请先核对框选范围。",
                  "Send this crop, its caption and short nearby excerpts. Check the crop first.",
                )
              : t(
                  "仅发送文字层、候选符号、图注及少量相邻原文。模型看不到图片，无法核对箭头或排版。",
                  "Send extracted text, candidate symbols, caption and short excerpts only. The model cannot see the image, arrowheads or layout.",
                )}
          </p>
          <button type="button" onClick={cancel}>
            {t("取消", "Cancel")}
          </button>
        </div>
      )}
      {(state === "checking" || state === "sending") && (
        <button type="button" onClick={cancel}>
          {t("停止", "Stop")}
        </button>
      )}
      {(state === "failed" || showCheck) && (
        <div className={styles.notice} role="status" data-analysis-error={state === "testing" ? undefined : reason}>
          {showCheck && recipient ? (
            <LazyScope ns="settings" fallback={t("读取工具状态…", "Checking tool status…")}>
              <ToolCheck who={recipient} name={name(recipient)} testing={state === "testing"} onTest={() => void run(mode, "test")}
                onCancel={cancel} onConfigure={() => configure(true)} />
            </LazyScope>
          ) : (
            <>
              {recipient && <b>{name(recipient)}</b>}
              <p>{description(reason, t)}</p>
              <div className={styles.tools}>
                {reason !== "offline" && (
                  <button type="button" data-review-tool onClick={() => void run(mode, "review")}>
                    {t("核对工具状态", "Review tool status")}
                  </button>
                )}
                <button type="button" data-reader-configure onClick={() => configure(true)}>
                  {t("配置 AI 工具", "Configure AI tools")}
                </button>
              </div>
            </>
          )}
          {mode === "image" && recipient?.text === "verified" && state === "tool" && (
            <small>
              {t(
                "也可另选「仅文字解读」，不会自动发送。",
                "You can choose Text only separately. Nothing is sent automatically.",
              )}
            </small>
          )}
        </div>
      )}
      {configuring && <ReaderSettings who={recipient} onReturn={() => {
        configure(false);
        void run(mode, "review");
      }} />}
    </>
  );
  return {
    buttons,
    status,
    insight,
    setInsight,
    reviewed,
    setReviewed,
    tool: source && name(source),
    dimensions,
    startVision: () => void run("image", "analyze"),
    visionDisabled: !ready || busy,
  };
}
