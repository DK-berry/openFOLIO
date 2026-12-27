import type { OutputContext } from "@/i18n/core/locale";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  DeskBoardStateV1 as Board, DeskBoardNodeV1 as Node,
  DeskBoardOrganizeRequestV1 as Request, DeskBoardOrganizeResponseV1 as Result,
} from "@/shared/desk-board-v1";
import type { Repository } from "../db";
import type { DeskEntry } from "@/shared/desk";
import { InvalidInput } from "../http";
import { fastAnswer, fastModel } from "../reader-companion/fast";
import { publicText } from "../research/work/public-text";
import { arrange, besideSelection } from "./layout";

type Card = {
  node: Node;
  title: string;
  text: string;
  direction?: string;
  venue?: string;
  citations: NonNullable<Node["citations"]>;
};
type Section = { title: string; cards: Card[]; summary?: string };
const line = (s: string, n: number) => publicText(s).replace(/\s+/g, " ").trim().slice(0, n);
function clipLabel(s: string, n: number) {
  const clean = publicText(s).replace(/\s+/g, " ").trim();
  if (clean.length <= n) return clean;
  const budget = Math.max(1, n - 1);
  let cut = clean.slice(0, budget);
  if (/[A-Za-z0-9]/.test(clean[budget] ?? "") && /[A-Za-z0-9]$/.test(cut)) {
    const space = cut.lastIndexOf(" ");
    if (space >= Math.floor(budget * 0.45)) cut = cut.slice(0, space);
  }
  return cut.replace(/[\s·\-:：,，;；]+$/, "") + "…";
}

export function materials(repo: Repository, board: Board, items: DeskEntry[], input: Request, output?: OutputContext): Card[] {
  const selection = new Set(input.selectedNodeIds);
  const byId = new Map(items.map((item) => [item.id, item]));
  const nodes = new Map(board.nodes.map((node) => [node.id, node]));
  const ids = board.presentationOrder.filter((id) => !selection.size || selection.has(id));
  if (selection.size && ids.length !== selection.size) throw new InvalidInput("请选择桌面中的卡片");
  // Fetch only the selected cards' grouping hints, not entire papers, PDFs,
  // abstracts or direction prompts. Older libraries can have missing metadata.
  const rows = repo.client.prepare(`
    WITH sources AS (
      SELECT d.id, CASE WHEN json_valid(p.metadata_json) THEN p.metadata_json END AS meta,
        CASE WHEN json_valid(p.direction_ids_json) AND p.direction_ids_json <> '[]'
          THEN p.direction_ids_json WHEN json_valid(r.matched_direction_ids_json)
          THEN r.matched_direction_ids_json END AS directions,
        r.venue_full_name AS journal, r.venue_id AS venueId
      FROM desk_entries d
      LEFT JOIN papers p ON p.id=d.paper_id OR p.radar_item_id=d.radar_id
      LEFT JOIN radar_items r ON r.id=coalesce(d.radar_id, p.radar_item_id)
      WHERE d.id IN (SELECT value FROM json_each(?))
    )
    SELECT s.id,
      (SELECT d.name FROM json_each(s.directions) dir JOIN directions d ON d.id=dir.value LIMIT 1) AS direction,
      coalesce(json_extract(s.meta,'$.venueAbbr'), json_extract(s.meta,'$.venue'), s.journal, v.abbr) AS venue
    FROM sources s LEFT JOIN venues v ON v.id=coalesce(json_extract(s.meta,'$.venueId'), s.venueId)
  `).all(JSON.stringify(ids)) as { id: string; direction: string | null; venue: unknown }[];
  const hints = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => {
    const node = nodes.get(id)!;
    if (node.kind === "synthesis_card") return {
      node, title: node.title || (output?.locale === "en-US" ? "Presentation outline" : "汇报提纲"), text: line(node.markdown ?? "", 360),
      citations: node.citations ?? [],
    };
    const item = byId.get(id)!;
    const info = hints.get(id);
    const direction = info?.direction || undefined;
    const venue = typeof info?.venue === "string" ? info.venue : undefined;
    const title = line(item.title, 4096);
    // Never reuse a replaced attachment's excerpt or page, or invent a page
    // number for a paper-level reference.
    const page = item.changed ? undefined : item.page ?? item.anchor?.page;
    const caption = output?.locale === "en-US" ? item.captionEn ?? item.captionZh : item.captionZh;
    const quote = item.changed ? "" : caption || item.anchor?.selection?.text;
    return {
      node, title, direction, venue, text: line(quote ?? "", 360),
      citations: item.paperId ? [{ paperId: item.paperId, paperTitle: title, page }] : [],
    };
  });
}

const words = {
  "zh-CN": new Intl.Segmenter("zh-CN", { granularity: "word" }),
  "en-US": new Intl.Segmenter("en-US", { granularity: "word" }),
};
function keywords(card: Card, en: boolean) {
  const tokens = [...words[en ? "en-US" : "zh-CN"].segment(card.title.slice(0, 180) + " " + card.text.slice(0, 140))];
  return new Set(tokens.filter((w) => w.isWordLike && w.segment.length >= 2 &&
    !/^(?:of|in|at|an|on|the|to|for|via|from|and|with|based|研究|分析|基于|\d+)$/i.test(w.segment))
    .map((w) => w.segment.toLowerCase()).slice(0, 24));
}

// Prefer shared metadata to incidental words. A label covering every remaining
// card cannot partition the selection; keep looking for a more specific one.
function cluster(cards: Card[], en: boolean): Section[] {
  const labels = new Map<string, { title: string; weight: number; members: Set<Card> }>();
  for (const card of cards) {
    function add(key: string, title: string, weight: number) {
      if (!labels.has(key)) labels.set(key, { title, weight, members: new Set() });
      labels.get(key)!.members.add(card);
    }
    if (card.direction) add("d:" + card.direction, (en ? "Topic · " : "方向 · ") + card.direction, 4);
    if (card.citations.length === 1) add("p:" + card.citations[0].paperId, (en ? "Paper · " : "论文 · ") + card.title, 3);
    if (card.venue) add("v:" + card.venue, (en ? "Venue · " : "刊会 · ") + card.venue, 2);
    for (const word of keywords(card, en)) add("k:" + word, (en ? "Keyword · " : "主题 · ") + word, 1);
  }
  const sections: Section[] = [];
  let rest = cards;
  while (rest.length) {
    const candidates = [...labels.values()].map((l) => ({
      ...l, cards: rest.filter((c) => l.members.has(c)),
    })).sort((a, b) => b.weight - a.weight || b.cards.length - a.cards.length);
    const split = sections.length < 3 && candidates.find((c) =>
      c.cards.length >= 2 && c.cards.length < rest.length);
    const part = split ? split.cards : sections.length ? rest : rest.slice(0, Math.ceil(rest.length / 2));
    const match = candidates.find((label) => part.every((c) => label.members.has(c)));
    const title = clipLabel(match?.title ?? ((en ? "Material · " : "材料 · ") + part[0].title), 24);
    sections.push({ title: sections.some((s) => s.title === title) ? clipLabel((en ? "More material · " : "补充材料 · ") + part[0].title, 24) : title, cards: part });
    rest = rest.filter((c) => !part.includes(c));
  }
  return sections;
}

function outlineSections(board: Board, cards: Card[], en: boolean): Section[] {
  const sections = new Map<string, Section>();
  for (const card of cards) {
    const id = card.node.groupId ?? "";
    const title = board.groups.find((g) => g.id === id)?.title || (en ? "Related material" : "相关材料");
    if (!sections.has(id)) sections.set(id, { title, cards: [] });
    sections.get(id)!.cards.push(card);
  }
  return sections.size > 1 || !sections.has("") ? [...sections.values()] : cluster(cards, en);
}

const planSchema = z.object({
  sections: z.array(z.object({
    title: z.string().trim().min(1).max(24),
    summary: z.string().trim().max(160).optional(),
    indexes: z.array(z.int().nonnegative()).min(1).max(160),
  })).min(1).max(4),
});

async function suggest(cards: Card[], input: Request, signal: AbortSignal, output?: OutputContext): Promise<Section[] | undefined> {
  const model = fastModel();
  if (!model) return;
  const size = Math.min(180, Math.floor(8000 / cards.length));
  const data = await fastAnswer(model, signal, planSchema,
    output?.locale === "en-US"
    ? "Return a sections array of 2 to 4 thematic groups, or 1 for a single card. Each group needs a short English title (24 characters maximum) and indexes. Use each input index exactly once. Do not include pages or citations." +
      (input.action === "draft_outline" ? " Use a logical presentation order and include a one-sentence English summary (up to 160 characters) grounded in each group's cards." : "")
    : "按主题返回 sections 数组，2 到 4 组，只有一张卡片时为 1 组。每组含简短中文 title 及 indexes 数组。" +
    "输入卡片的 index 须各出现一次。不要输出页码或引用。" +
    (input.action === "draft_outline" ? "按汇报逻辑排列，每组附一句基于材料的中文 summary。" : ""),
    {
      focus: input.focusPrompt,
      cards: cards.map((c, index) => ({
        index, title: line(c.title, size), text: line(c.text, size),
        direction: c.direction?.slice(0, 24), venue: c.venue?.slice(0, 24), page: c.citations[0]?.page,
      })),
    }, output,
  );
  if (!data || data.sections.length < Math.min(2, cards.length)) return;
  const used = data.sections.flatMap((s) => s.indexes).sort((a, b) => a - b);
  if (used.length !== cards.length || used.some((value, i) => i !== value)) return;
  return data.sections.map((s) => ({
    title: line(s.title, 24), summary: line(s.summary ?? "", 160),
    cards: s.indexes.map((index) => cards[index]),
  }));
}

function draft(board: Board, sections: Section[], en: boolean, focus?: string): Node {
  const cards = sections.flatMap((s) => s.cards);
  const citations = new Map<string, Card["citations"][number]>();
  const lines: string[] = [];
  for (const section of sections) {
    lines.push("## " + line(section.title, 80));
    if (section.summary) lines.push(section.summary);
    for (const card of section.cards) {
      for (const source of card.citations) {
        citations.set(JSON.stringify([source.paperId, source.page]), source);
      }
      const page = card.citations.length === 1 ? card.citations[0].page : undefined;
      const ref = en ? line(card.title, 100) + (page ? ", p. " + page : "") : "《" + line(card.title, 100) + "》" + (page ? "，第 " + page + " 页" : "");
      lines.push("- " + (card.text ? line(card.text, 160) + (en ? " (" + ref + ")" : "（" + ref + "）") : ref));
    }
    lines.push("");
  }
  return {
    id: "syn_" + randomUUID(), kind: "synthesis_card", width: 360,
    ...besideSelection(board, cards.map((c) => c.node), 360),
    title: line(focus || (en ? "Presentation outline" : "汇报提纲"), 120), markdown: lines.join("\n").trim(),
    citations: [...citations.values()].slice(0, 160), updatedAt: new Date().toISOString(),
  };
}

export async function organize(board: Board, cards: Card[], input: Request, signal: AbortSignal, output?: OutputContext): Promise<Result> {
  const en = output?.locale === "en-US";
  const { action } = input;
  if (!cards.length) return { action, board, summary: en ? "Add material to Desk first." : "请先将材料放到手边", offlineFallback: true };
  if (action === "draft_outline" && board.nodes.filter((n) => n.kind === "synthesis_card").length >= 80)
    throw new InvalidInput(en ? "Remove an outline card before adding another." : "提纲卡已满，请先移除一些");
  const plan = await suggest(cards, input, signal, output);
  const offlineFallback = !plan;
  if (action === "auto_cluster") {
    const sections = plan ?? cluster(cards, en);
    const arranged = arrange(board, sections.map((s) => ({ title: s.title, nodes: s.cards.map((c) => c.node) })));
    return {
      action, board: { ...board, ...arranged, mode: "board" }, offlineFallback, createdGroupCount: sections.length,
      summary: en ? `Organized ${cards.length} ${cards.length === 1 ? "card" : "cards"} into ${sections.length} ${sections.length === 1 ? "group" : "groups"}.` : `已将 ${cards.length} 张卡片整理为 ${sections.length} 个分区`,
    };
  }
  const createdSynthesisNode = draft(board, plan ?? outlineSections(board, cards, en), en, input.focusPrompt);
  return {
    action, board: { ...board, mode: "board", nodes: [...board.nodes, createdSynthesisNode] },
    offlineFallback, createdSynthesisNode, summary: en ? `Created an outline from ${cards.length} ${cards.length === 1 ? "card" : "cards"}.` : `已根据 ${cards.length} 张卡片生成汇报提纲`,
  };
}
