export type FigureClipTypeV1 =
  | "architecture" // 架构 / 流程
  | "chart"        // 曲线 / 结果
  | "table"        // 数据表
  | "formula"      // 公式
  | "other";       // 其他

export type FigureCaptionStatusV1 =
  | "pending"
  | "ready"
  | "manual"
  | "failed";

export interface FigureClipItemV1 {
  id: string;            // 对应 highlight id（kind = "area"）
  paperId: string;
  paperTitle: string;
  paperShortTitle: string;
  venue?: string;
  year?: number;
  page: number;
  rect?: { x: number; y: number; width: number; height: number };
  imageUrl: string;      // 经校验的受控本地图片访问路径
  mimeType: string;      // image/webp 或 image/png
  width?: number;
  height?: number;
  byteSize?: number;
  clipType: FigureClipTypeV1;
  captionEn?: string;    // English projection, never stored in caption_zh.
  captionZh: string;     // 一句话精炼中文图注（空字符串表示尚待生成）
  tags: string[];        // 最多 5 个简洁关键词
  captionStatus: FigureCaptionStatusV1;
  noteExcerpt?: string;  // 用户在阅读器中附带的批注（若有）
  createdAt: string;
  updatedAt: string;
}

export interface FigureGalleryCountsV1 {
  all: number;
  architecture: number;
  chart: number;
  table: number;
  formula: number;
  other: number;
  uncaptioned: number;
}

export interface FigureGalleryResponseV1 {
  items: FigureClipItemV1[];
  counts: FigureGalleryCountsV1;
  total: number;
  query: string;
  clipType: FigureClipTypeV1 | "all";
  elapsedMs: number;
}

export interface UpdateFigureClipRequestV1 {
  captionEn?: string;    // Edit the English projection without replacing the Chinese original.
  captionZh?: string;    // 用户手工编辑后自动设为 captionStatus = "manual"，AI 永不覆盖
  clipType?: FigureClipTypeV1;
  tags?: string[];
}

export interface GenerateFigureCaptionResponseV1 {
  clip: FigureClipItemV1;
  offlineFallback: boolean;
  skippedManual?: boolean;
}

export interface BatchCaptionResponseV1 {
  processed: number;
  updated: number;
  skippedManual: number;
  offlineFallback: boolean;
}
