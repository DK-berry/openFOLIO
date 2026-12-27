import type { Assert, Catalog, Exact } from "../../core/types";
import type { Spec } from "./spec";

const messages = {
  interests: "研究方向",
  model: "连接大模型",
  track: "追踪刊会",
  accountFailed: "保存官方账号模式失败，请检查授权后重试。",
  ollamaFailed: "保存本地 Ollama 配置失败，请重试。",
  dev: "开发模式提示：当前非桌面钥匙串环境，密钥保存在本地开发目录",
  apiFailed: "启用 API 模型模式失败，请重试。",
  modelFailed: "保存模型配置失败，请检查密钥与接口地址后重试。",
  issn: "请检查 ISSN 格式与校验位（{value}），前 7 位数字，末位为数字或 X。",
  tracked: "已开启追踪 {total} 个刊会",
  trackFailed: "保存追踪刊会时遇到问题，请检查后重试。",
  label: "openFOLIO 3 步快速引导",
  title: "3 步快速引导",
  later: "稍后配置",
  steps: "引导步骤",
  stepOne: "第 1 步：告诉我们你的研究方向",
  intro:
    "我们将结合你选择的模型与 OpenAlex / Crossref 公开索引，为你推荐并并发核验 15–25 个核心追踪刊会。",
  areas: "研究方向（支持中英文混合）",
  areaField: "引导研究方向",
  placeholder: "例如：气候建模 / Climate modeling",
  privacy: "透明追踪承诺：",
  policy:
    "openFOLIO 仅追踪公开发表的论文标题与摘要目录，绝不自动付费下载 PDF；文库保存在本机；联网检索、云端大模型与云盘备份会按需发送相关内容。",
  stepTwo: "第 2 步：连接大模型（可选）",
  models:
    "支持 Google Antigravity、OpenAI Codex、Gemini CLI、Claude CLI 官方账号，以及系统钥匙串托管的 API 密钥与本地 Ollama；完成后可在设置中自由混搭快速 / 深度模型。",
  stepThree: "第 3 步：确认追踪刊会",
  verified:
    "已核验项默认开启；暂未查到 ISSN 的刊会也可直接手动开启追踪或补填 ISSN。",
  only: "仅追踪以上所选刊会（自动停用冷启动默认示例刊会）",
  skip: "跳过引导",
  next: "下一步：连接大模型",
  previous: "上一步",
  local: "暂不配置，本地目录匹配",
  saving: "保存配置中…",
  recommend: "推荐并并发核验刊会",
  cancel: "取消并返回",
  back: "返回调整",
  again: "重新推荐",
  progress: "正在保存…",
  start: "开始追踪选中的 {total} 个刊会",
  climate: "气候建模",
  climateTopic: "气候建模 / Climate modeling",
  economics: "宏观经济",
  economicsTopic: "宏观经济 / Macroeconomics",
  imaging: "医学影像 AI",
  imagingTopic: "人工智能医学影像分析 / Medical Imaging AI",
  energy: "能源与双碳政策",
  energyTopic: "能源转型与碳排放政策 / Energy Transition Policy",
} as const satisfies Catalog<Spec>;
export type Check = Assert<Exact<Spec, typeof messages>>;
export default messages;
