import type { RadarFeedItem } from "@/shared";

const fixedLines = new Set(
  [
    "模型评估比较不同算法的表现",
    "图分析定位网络中的关键节点",
    "过程奖励定位推理步骤对错",
    "关注学者近期公开研究论文",
    "关注学者最新成果，建议核对其方法与当前研究主线的契合度",
    "比较不同方法在同一数据集上的性能差异",
    "比较不同设置下的误差，区分即时增益与长期效果",
    "与当前研究无直接关联",
    "无直接关联",
    "暂无直接关联",
  ].map((line) => line.normalize("NFKC")),
);

export function isDegenerateRadarCopy(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return true;
  return raw
    .normalize("NFKC")
    .split(/\r?\n/)
    .some((line) => {
      const text = line
        .trim()
        .replace(
          /^(?:[-•*]\s*)?(?:\d+[.)、]\s*)?(?:(?:标题|钩子|一句话(?:看懂)?|核心结论|核心贡献|TLDR|做法|方法|发现|结论|结果|对你的启发)\s*:\s*)?/i,
          "",
        )
        .replace(/\s+/g, " ")
        .replace(/[。.!?]+$/u, "");
      return (
        fixedLines.has(text) ||
        /相关新进展$/u.test(text) ||
        /新进展\s*:\s*[\p{Script=Latin}\p{N} ._+&/'-]+$/u.test(text) ||
        /摘要缺失|无(?:可用|完整)?摘要|(?:暂缺|缺少|缺乏|未提供|暂无)(?:完整)?摘要|摘要(?:为空|未提供|暂缺|不可用)/u.test(
          text,
        ) ||
        /^题摘(?:报告了|围绕|聚焦|涉及|与启用)|^围绕[“"「].+给出方法设计与评估流程/u.test(
          text,
        ) ||
        /^论文关注[“"「]?.+/u.test(text)
      );
    });
}

export function hasHighRadarMatch(item: RadarFeedItem): boolean {
  const score = item.entryScore ?? item.aiScore ?? 0;
  return (
    (score >= 80 && Boolean(item.matchedScholarIds?.length)) ||
    (score >= 90 &&
      item.matchedDirectionIds.length > 0 &&
      Boolean(item.abstract?.trim()) &&
      !isDegenerateRadarCopy(item.aiTldr))
  );
}
