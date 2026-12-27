export type DeskViewModeV1 = "list" | "board";

export type DeskBoardGroupToneV1 =
  | "neutral"
  | "blue"
  | "amber"
  | "emerald"
  | "violet";

export type DeskBoardNodeKindV1 =
  | "desk_item"      // 对应现有手边条目（论文 / 摘录 / 图表剪藏）
  | "synthesis_card"; // AI 合成或用户编辑的本节草稿 / 汇报提纲卡

export interface DeskBoardNodeV1 {
  id: string;              // desk_item 时与手边条目 ID 对齐；synthesis_card 为 syn_<uuid>
  kind: DeskBoardNodeKindV1;
  deskItemId?: string;     // kind === "desk_item" 时必填
  groupId?: string | null; // 所属分区 ID（可为空）
  x: number;
  y: number;
  width: number;           // 默认 280，范围 [220, 460]
  // 仅 synthesis_card 使用：
  title?: string;
  markdown?: string;
  citations?: Array<{
    paperId: string;
    paperTitle: string;
    page?: number;
  }>;
  updatedAt?: string;
}

export interface DeskBoardGroupV1 {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  tone: DeskBoardGroupToneV1;
  order: number;           // 演示排序权重
}

export interface DeskBoardEdgeV1 {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  label?: string;          // 简洁关系标签（<= 24 字，可选）
}

export interface DeskBoardViewportV1 {
  panX: number;
  panY: number;
  zoom: number;            // 范围 [0.4, 1.8]，默认 1
}

export interface DeskBoardStateV1 {
  revision: number;
  mode: DeskViewModeV1;
  viewport: DeskBoardViewportV1;
  nodes: DeskBoardNodeV1[];
  groups: DeskBoardGroupV1[];
  edges: DeskBoardEdgeV1[];
  presentationOrder: string[]; // 按空间分区与坐标计算的 /present 推荐展示序列（deskItemId 或 synthesis nodeId）
  updatedAt: string;
}

export interface SaveDeskBoardRequestV1 {
  expectedRevision: number;
  mode: DeskViewModeV1;
  viewport: DeskBoardViewportV1;
  nodes: DeskBoardNodeV1[];
  groups: DeskBoardGroupV1[];
  edges: DeskBoardEdgeV1[];
}

export interface DeskBoardOrganizeRequestV1 {
  action: "auto_cluster" | "draft_outline";
  expectedRevision: number;
  selectedNodeIds?: string[]; // 为空时作用于当前桌面全部节点
  focusPrompt?: string;       // 可选简短主题提示（<= 120 字）
  requestId: string;
}

export interface DeskBoardOrganizeResponseV1 {
  board: DeskBoardStateV1;
  action: "auto_cluster" | "draft_outline";
  createdGroupCount?: number;
  createdSynthesisNode?: DeskBoardNodeV1;
  offlineFallback: boolean;
  summary: string;
}
