import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  INVALID_INPUT: "参数不合法",
  NOT_FOUND: "请求的资源不存在或已被移除",
  CONFLICT: "内容已变更，请刷新后重试",
  DATABASE_BUSY: "数据库繁忙，请稍后重试",
  UNSUPPORTED_MEDIA_TYPE: "请使用 JSON 请求体",
  UPDATE_UNAVAILABLE: "更新服务暂时不可用",
  LIBRARY_CHANGED: "文库已切换，请刷新后重试",
  SOURCE_CHANGED: "附件已变更，请重新生成",
  BODY_TOO_LARGE: "请求体过大",
  INVALID_JSON: "无法解析 JSON",
  FORBIDDEN_LOCAL: "请在本机应用内操作",
  LOCALE_SAVE_FAILED: "无法保存语言偏好",
  QA_FAILED: "论文问答暂时不可用",
  download: "导出失败，请刷新文库后重试",
  unavailable: "服务暂时不可用（HTTP {status}），请稍后重试",
  denied: "无权访问该资源（HTTP {status}）",
  failed: "请求失败（HTTP {status}），请重试",
  invalid: "服务端返回了无效响应（HTTP {status}），请稍后重试",
  clipUrl: "剪藏图片地址无效",
  noteRead: "暂时无法读取笔记",
  noteSave: "保存失败",
  clipRead: "无法读取剪藏图片，请稍后重试",
  clipFormat: "剪藏图片格式无效",
  ALREADY_QUEUED: "该论文已在精读清单中",
  MEMORY_CHANGED: "记忆已被更新，请刷新后重试",
  desk_boardConflict: "桌面已在别处更新，已同步最新版本",
  desk_invalid: "桌面响应无效，请重新加载",
  desk_notSaved: "未能确认桌面已保存",
  desk_arrangeFailed: "未能确认整理结果，请重试",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
