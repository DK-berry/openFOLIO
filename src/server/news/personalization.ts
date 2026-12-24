import { eq } from "drizzle-orm";
import type { NewsInteractionInput, NewsPreferenceProfile } from "@/shared/v5";
import type { Repository } from "../db";
import { newsItems, newsInteractions } from "../db/schema";

const vocabulary = [
  "OpenAI",
  "ChatGPT",
  "GPT",
  "DeepSeek",
  "Anthropic",
  "Claude",
  "Gemini",
  "Google",
  "Meta",
  "NVIDIA",
  "Hugging Face",
  "Mistral",
  "Llama",
  "Qwen",
  "LeCun",
  "DeepMind",
  "GPU",
  "CUDA",
  "LLM",
  "Agent",
  "Transformer",
  "JEPA",
  "RAG",
  "MoE",
  "机器人",
  "智能体",
  "大模型",
  "多模态",
  "架构",
  "模型",
  "推理",
  "训练",
  "开源",
  "教育",
  "教学",
  "科研",
  "芯片",
  "算力",
  "英伟达",
  "数据中心",
  "融资",
  "杨立昆",
  "世界模型",
  "强化学习",
  "人工智能",
  "通义千问",
  "深度求索",
];
const patterns = vocabulary.map((keyword) => ({
  keyword,
  pattern: new RegExp(
    /^[a-z]/i.test(keyword) ? "\\b" + keyword + "s?\\b" : keyword,
    "i",
  ),
}));
function keywords(text: string) {
  return patterns
    .filter(({ pattern }) => pattern.test(text))
    .map(({ keyword }) => keyword);
}

export function recordInteraction(
  repo: Repository,
  id: string,
  { action }: NewsInteractionInput,
) {
  const item = repo.db
    .select()
    .from(newsItems)
    .where(eq(newsItems.id, id))
    .get();
  if (!item) return;
  repo.db
    .insert(newsInteractions)
    .values({
      newsItemId: id,
      action,
      category: item.category,
      sourceName: item.sourceName,
      keywords: keywords(item.headlineZh + " " + (item.summaryZh ?? "")),
    })
    .run();
  return { ok: true as const, profile: getNewsPreferences(repo) };
}

const weights = {
  click: [1, 0.8],
  like: [2.5, 2],
  dismiss: [-2, -1.5],
} as const;
export function getNewsPreferences(
  repo: Repository,
  now = Date.now(),
): NewsPreferenceProfile {
  const categories = new Map<
    string,
    NewsPreferenceProfile["topCategories"][number]
  >();
  const terms = new Map<string, number>();
  let totalInteractions = 0;
  for (const row of repo.db.select().from(newsInteractions).all()) {
    totalInteractions++;
    const { category, action } = row;
    const age = Math.max(0, (now - Date.parse(row.createdAt)) / 86400000);
    // Full weight for two weeks, then a 14-day half-life.
    const decay = age <= 14 ? 1 : 2 ** (-(age - 14) / 14);
    const [catWeight, termWeight] = weights[action];
    const entry = categories.get(category) ?? {
      category,
      weight: 0,
      clicks: 0,
      likes: 0,
      dismisses: 0,
    };
    entry.weight += catWeight * decay;
    if (action === "click") entry.clicks++;
    else if (action === "like") entry.likes++;
    else entry.dismisses++;
    categories.set(category, entry);
    for (const word of row.keywords)
      terms.set(word, (terms.get(word) ?? 0) + termWeight * decay);
  }
  return {
    totalInteractions,
    topCategories: [...categories.values()].sort((a, b) => b.weight - a.weight),
    topKeywords: [...terms]
      .map(([keyword, weight]) => ({
        keyword,
        weight: Math.round(weight * 1000) / 1000,
      }))
      .sort((a, b) => b.weight - a.weight),
  };
}

export function newsAffinity(
  profile: NewsPreferenceProfile | undefined,
  category: string,
  text: string,
) {
  if (!profile?.totalInteractions)
    return { score: 0, personalizedReason: null };
  const base =
    profile.topCategories.find((c) => c.category === category)?.weight ?? 0;
  const words = keywords(text);
  const matches = profile.topKeywords.filter((k) => words.includes(k.keyword));
  const score = base + matches.reduce((sum, k) => sum + k.weight, 0);
  const preference =
    base > 0 ? category : matches.find((k) => k.weight > 0)?.keyword;
  return {
    score,
    personalizedReason:
      score > 0 && preference ? "符合你常看的「" + preference + "」偏好" : null,
  };
}
