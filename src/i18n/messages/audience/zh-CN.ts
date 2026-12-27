import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  outline: "本节提纲",
  pageSuffix: "· 第 {page} 页",
  pageTitle: "{title} 第 {page} 页",
  presentation: "演示",
  exit: "退出演示",
  leaveFull: "退出全屏",
  full: "全屏",
  checking: "正在核对来源…",
  paused: "演示已暂停",
  ended: "演示已结束",
  changed: "原文已更改或不可用",
  resume: "继续演示",
  previous: "上一份",
  next: "下一份",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
