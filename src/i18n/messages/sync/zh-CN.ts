import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  offline: "因休眠或断网暂缓巡检，联网后将自动补跑。",
  completed: "上次巡检扫描 {scanned} 篇 · 新增 {added} 篇高相关",
  remaining: "部分完成，待补 {venues} 个来源、{scores} 篇评分",
  cancelled: "上次巡检已取消",
  retry: "上次巡检因休眠/断网或大面积失败中断，稍后将自动补跑。",
  recovery: "上次后台巡检被中断，可补跑未完成项。",
  failed: "上次后台巡检未完成，可补跑未完成项。",
  progress: "巡检进行中（已完成 {done}/{total} 源）",
  inserted: "上次巡检新增 {total} 篇高相关",
  tickError: "上次定时巡检未能启动，系统会自动重试。也可点击「立即巡检一次」。",
  news: "已执行热点更新",
  running: "放榜核对中",
  succeeded: "放榜核对完成",
  partial: "放榜核对部分完成",
  error: "放榜核对失败",
  daily: "每天",
  weekly: "每周{day}",
  note: "来自观察规则 · {id}",
  added: "新增 {total} 条阅读待办",
  digest: "过去七天精选 {total} 篇收藏文献",
  title: "{date} · 研究周报",
  unread: "待精读",
  queued: "已加入巡检队列",
  newsCount: "已整理 {total} 条动态",
  releaseCount: "检查了 {total} 个放榜节点",
  unfinished: "本次观察未完成",
  busy: "规则正在执行",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
