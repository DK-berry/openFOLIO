import { shanghaiDay } from "../db";

const TOPIC =
  /\b(?:AI|AIGC|AGI|LLMs?|artificial intelligence|machine learning|deep learning|neural networks?|(?:language|reasoning|foundation|world|multimodal|diffusion|open[- ]weight) models?|open[- ]weights?|quantized models?|agent (?:platform|evals?|benchmarks?|evaluation)|transformers?|agentic|AI agents?|coding agents?|GPT[\w.-]*|ChatGPT|OpenAI|Anthropic|Claude|Gemini|DeepSeek|Qwen|Llama|Mistral|DeepMind|Hugging Face|NVIDIA|CANN|GPUs?|CUDA|AI accelerators?|semiconductors?|inference (?:cost|engine|runtime|throughput)|data cent(?:er|re)s?|NeurIPS|ICML|ICLR|CVPR|ACL|EMNLP|AAAI|ACM CHI|CSCW|ICSE|SIGIR|WWW conference|Best Paper|genomics|clinical trial|astrophysics|materials science|economic research|environmental science|information retrieval|graph neural networks?)\b|人工智能|大模型|语言模型|推理模型|基座模型|世界模型|开源模型|开源权重|量化模型|模型权重|模型架构|模型安全|推理成本|机器学习|深度学习|神经网络|自然语言处理|多模态|智能体|强化学习|生成式\s*AI|算力|芯片|显卡|英伟达|加速器|半导体|智算中心|数据中心|通义千问|深度求索|顶会|最佳论文|生物医学|生命科学|物理学|经济学|材料科学|气候研究|信息检索|图神经网络|自然语言理解/i;

const CONSUMER_PRODUCT =
  /蔚来|广汽埃安|大众\s*ID\.|\b(?:ET5T|Aion Ray7|automaker|sedan|SUV|smartphone|iPhone|Galaxy S\d+|smartwatch|home appliance|washing machine|refrigerator)\b|新车|电动车|电动汽车|新能源汽车|轿车|汽车上市|智能座舱|手机|平板电脑|电视机|耳机|智能手表|空调|冰箱|洗衣机|家电/i;
const AUTOMOTIVE_BRAND =
  /梅赛德斯|奔驰|宝马|奥迪|比亚迪|理想|小鹏|问界|蔚来|保时捷|极氪|领克|小米汽车|特斯拉\s*Model|广汽埃安|大众\s*ID\.|\b(?:Mercedes[- ]?Benz|BMW|Audi|BYD|Porsche|NIO|XPeng|Li\s+Auto|Zeekr|Tesla\s+Model)\b/i;
const AUTOMOTIVE_LAUNCH =
  /上市|售价|起售|开售|预售|到店|新车|万元|官方指导价|配置|开卖|上新|优惠|定价/i;
const CONSUMER_LAUNCH_PRICE =
  /\d+(?:\.\d+)?\s*万元起|新车上市|官方指导价|上市[：:].*万元/;
const PRODUCT_LAUNCH =
  /蔚来|广汽埃安|\b(?:ET5T|Aion Ray7|sedan|SUV|reviews?|launch(?:es|ed)?|pricing|pre[ -]?orders?)\b|到店|预售|开售|上市|售价|发布|上新|评测|开卖|配置|优惠/i;
const CONSUMER_PROMOTION =
  /\b(?:sponsored|advertisement|promo code|discount|coupon|giveaway|buy now)\b|广告|优惠|抽奖|促销|软文|团购|限时抢购/i;
const AUTOMOTIVE_LISTING = /[-–—｜|]\s*(?:汽车之家|易车|懂车帝|太平洋汽车)\s*$/u;
const PLACEHOLDER =
  /^(?:AI\s*)?快讯[：:]|新动态(?:\s*(?:[：:]|\**$)|速览)|^(?:\W|\*)*(?:AI\s*(?:圈(?:今日重要事件)?|动态|行业动态|资讯|新闻|快讯|快报|updates?|news)|最新(?:动态|消息)|无摘要|暂无(?:摘要|内容)|no (?:summary|description)|untitled|Hacker News (?:front page|热议))(?:\p{P}|\s)*$/iu;
const INCOMPLETE_END =
  /(?:[，、；：]|[!?]?[.…]{2,}|…|[\p{Script=Han}]\s+[A-Z]|(?:和|与|及|并|包括|以及|针对)|\b(?:and|or|with|for|the|to|including))$/u;
const SENTENCE_END = /[。！？!?]+[”’」』）)]*|\.(?=\s+[A-Z\p{Script=Han}]|$)/gu;
const CLAUSE_END = /[，、；;：:]|,\s/gu;
const words = new Intl.Segmenter("zh", { granularity: "word" });
const summarySentences = new Intl.Segmenter("zh", { granularity: "sentence" });
const SUMMARY_END = /[。！？.!?]+(?=["'”’」』）)\]】]*$)/u;
const TRAILING_TIME =
  /(?:[，,;；]\s*|^)(?:在|于|自).{1,32}(?:之?后|之?前|期间|当中|中)$|(?:在|于).{0,22}(?:半|[\d零一二两三四五六七八九十几]+)\s*(?:个?月|年|周|天|小时|分钟)(?:之?后|之?前)$/u;
const DEGENERATE_TITLE =
  /^[A-Za-z][\w.+-]*(?:\s+[A-Za-z][\w.+-]*){0,3}\s*(?:最新|相关|系列|的)?\s*(?:研究|报告|论文|进展|动态|消息|资讯|更新|综述|解读|观察|分析|评测|盘点|汇总)$/u;
const PREDICATE_BEFORE_LOCATIVE =
  /(?:集中|应用|建立|体现|发生|出现|存在|表现|反映|依赖|基于|用于|处于|位于|落在|放在|置于|聚焦|立足|扎根|贯穿|融入|渗透|落实|部署|运行|测试|训练|评估|验证|安装|存储)(?:在|于)?$/u;
const PREDICATE_BEFORE_PREPOSITION =
  /(?:发布|推出|公布|公开|印发|出台|发表|撰写|提交|批准|通过|讨论|分析|介绍|解读|展示|宣布|披露|分享|更新|上线|签署|实施|采用|汇报)/u;
const PREDICATE_AFTER_PREPOSITION =
  /(?:展开|开展|进行|完成|提出|发布|分析|讨论|评估|测试|验证|提升|改善|解决|支持|帮助|提供|实现|推动|促进|加强|优化|构建|设计|开发|上线)/u;
const DANGLING_ENGLISH =
  /\b(?:and|or|with|for|the|a|an|to|of|by|from|in|on|at|including|following|after|before|during|because)\s*$/i;
const ENGLISH_ADJUNCT =
  /^(?:after|before|during|following|in|on|to|from|by|with|as|while|when|if|although)\b/i;
const ENGLISH_FINITE_VERB =
  /\b(?:is|are|was|were|has|have|had|will|can|could|would|should|must|said|says|show\w*|work\w*|launch\w*|releas\w*|develop\w*|announc\w*)\b/i;

function isDegenerateTitle(title: string) {
  const normalized = title.replace(/\s+/g, " ").trim();
  if (!normalized) return true;
  if (DEGENERATE_TITLE.test(normalized)) return true;
  let wordCount = 0;
  for (const part of words.segment(normalized))
    if (part.isWordLike) wordCount += 1;
  return wordCount < 3;
}

function endsWithDanglingPhrase(text: string) {
  const ending = text
    .trim()
    .replace(/["'”’」』）)\]】]+$/u, "");
  if (!ending) return false;
  const clauses = ending.split(/[，,；;：:]/u);
  const clause = clauses.at(-1)?.trim() ?? "";
  if (
    clauses.length > 1 &&
    clause &&
    /^(?:在|于|关于|针对|对于|围绕|至于|随着|根据|按照|依据|基于|通过)[^。；;!?！？\n]*$/u.test(
      clause,
    )
  )
    return true;
  const locative = /(?:在|于)\s*[^，。；,;!?！？\n]{1,30}[上中下里内]$/u.exec(ending);
  if (locative) {
    const before = ending.slice(0, locative.index + 1);
    if (!PREDICATE_BEFORE_LOCATIVE.test(before)) return true;
  }
  const relational =
    /(?:关于|针对|对于|围绕|至于)\s*[^，。；,;!?！？\n]{1,20}$/u.exec(ending);
  if (relational) {
    const before = ending.slice(0, relational.index).trim();
    const after = ending.slice(relational.index);
    if (
      !before ||
      (!PREDICATE_BEFORE_PREPOSITION.test(before) &&
        !PREDICATE_AFTER_PREPOSITION.test(after))
    )
      return true;
  }
  return false;
}

function completeSummaryPart(raw: string, max: number) {
  if (/(?:…|\.{2,})["'”’」』）)\]】]*$/u.test(raw)) return "";
  const body = raw.replace(SUMMARY_END, "").trimEnd();
  const ending = body.replace(/["'”’」』）)\]】]+$/u, "");
  if (
    /(?:…|\.{2,}|[，、；：,:;])$/u.test(ending) ||
    DANGLING_ENGLISH.test(ending) ||
    (ENGLISH_ADJUNCT.test(ending) && !ENGLISH_FINITE_VERB.test(ending))
  )
    return "";
  const withoutTime = body
    .replace(TRAILING_TIME, "")
    .replace(/[\s，、；：,:;]+$/u, "");
  if (!hasNewsDetail(withoutTime, 8)) return "";
  if (endsWithDanglingPhrase(withoutTime)) return "";
  const lastWord = [...words.segment(withoutTime)].at(-1)?.segment;
  if (
    lastWord &&
    /^(?:和|与|及|并|包括|以及|针对|关于|对于|围绕|在|于|称|表示|指出|认为|说|报道|透露)$/u.test(
      lastWord,
    )
  )
    return "";
  if (withoutTime.endsWith("的") && !/是.{1,20}的$/u.test(withoutTime))
    return "";
  const result =
    raw === body || body !== withoutTime
      ? withoutTime + (/\p{Script=Han}/u.test(withoutTime) ? "。" : ".")
      : raw;
  return result.length <= max ? result : "";
}

function shortenSummary(value: string, max: number) {
  // Segment before clipping so a mid-word or mid-clause cut cannot look complete.
  const sentences = [...summarySentences.segment(value)].map(({ segment }) => segment.trim());
  const first = sentences[0];
  if (!first) return "";
  return (
    sentences.map((sentence) => completeSummaryPart(sentence, max)).find(Boolean) ||
    [...first.matchAll(CLAUSE_END)]
      .reverse()
      .map(({ index }) => completeSummaryPart(first.slice(0, index).trim(), max))
      .find(Boolean) ||
    ""
  );
}

function normalize(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function completePrefix(
  value: string,
  max: number,
  boundaries: RegExp,
  before = false,
) {
  return [...value.matchAll(boundaries)]
    .map((match) =>
      value.slice(0, match.index + (before ? 0 : match[0].length)).trim(),
    )
    .filter(
      (prefix) =>
        prefix.length <= max &&
        prefix.length >= 8 &&
        !INCOMPLETE_END.test(prefix),
    );
}

export function shortenNewsText(raw: string, max: number, summary = false) {
  const value = normalize(raw);
  if (summary) return shortenSummary(value, max);
  const isTitle = max <= 48;
  if (isTitle && isDegenerateTitle(value)) return "";
  const sentences = completePrefix(value, max, SENTENCE_END);
  if (value.length <= max && !INCOMPLETE_END.test(value)) return value;
  const clause =
    sentences.at(-1) ?? completePrefix(value, max, CLAUSE_END, true).at(-1);
  if (clause) return isTitle && isDegenerateTitle(clause) ? "" : clause;
  // We cannot repair an already truncated source without a preceding boundary.
  if (INCOMPLETE_END.test(value)) return "";
  let prefix = "";
  for (const part of words.segment(value)) {
    const end = part.index + part.segment.length;
    if (end >= max) break;
    const candidate = value.slice(0, end);
    if (part.isWordLike && !INCOMPLETE_END.test(candidate)) prefix = candidate;
  }
  return prefix.length >= 8 && !(isTitle && isDegenerateTitle(prefix))
    ? prefix
    : "";
}

const GENERAL_RESEARCH_TOPIC =
  /\b(?:genomes?|genomics|transcriptomics|proteomics|oncology|immunology|immunity|biomedical|biomedicine|neuroscience|cancer|clinical trials?|epidemiology|public health|vaccines?|therapeutics|pharmacology|pathology|cell biology|molecular biology|climate|emissions|biodiversity|ecology|earth science|geoscience|oceanography|agriculture|quantum|cosmology|astrophysics|photonics|optics|physics|chemistry|catalysis|polymers?|solar energy|batteries|electrodes?|nanomaterials?|materials science|macroeconomic|microeconomic|monetary policy|fiscal policy|interest rates?|inflation|economics|finance|labou?r market|sociology|social inequality|public policy|governance|jurisprudence|bioethics|psychology|cognitive science|behavioral science|linguistics|archaeology|anthropology|mathematics|statistics|robotics|peer[- ]reviewed|meta[- ]analysis|cohort study|randomized trial|nature|science|lancet|nejm|pnas|jama|bmj)\b|单细胞|转录组|蛋白组|免疫|肿瘤|基因|生物医学|医学研究|临床试验|公共卫生|流行病|疫苗|药理|神经科学|天文|气候|碳排放|生物多样性|生态环境|地球科学|海洋科学|可再生能源|电池材料|电极材料|纳米材料|材料科学|量子|宇宙学|物理学|化学研究|催化|光子学|货币政策|财政政策|通胀|宏观经济|经济学|社会学|社会分层|公共政策|法学|伦理学|心理学|认知科学|语言学|历史学|考古学|人类学|数学研究|统计学/i;

function matchesExtraTerms(text: string, extraTerms?: readonly string[]) {
  if (!extraTerms?.length) return false;
  const hay = text.toLowerCase();
  return extraTerms.some((term) => {
    const cleaned = term.trim().toLowerCase();
    return cleaned.length >= 2 && hay.includes(cleaned);
  });
}

export function isRelevantNews(
  title: string,
  summary: string,
  extraTerms?: readonly string[],
  category?: string,
) {
  const text = title + " " + summary;
  if (CONSUMER_PROMOTION.test(title) || AUTOMOTIVE_LISTING.test(title)) return false;
  if (CONSUMER_LAUNCH_PRICE.test(text)) return false;
  if (AUTOMOTIVE_BRAND.test(title) && AUTOMOTIVE_LAUNCH.test(title)) return false;
  if (CONSUMER_PRODUCT.test(title) && PRODUCT_LAUNCH.test(title)) return false;
  if (TOPIC.test(text) || GENERAL_RESEARCH_TOPIC.test(text)) return true;
  if (matchesExtraTerms(text, extraTerms)) return true;
  // Preserve explicitly categorized cross-disciplinary or custom-discipline items
  // stored in the database once consumer/ad noise has been ruled out.
  if (category?.trim() && category.trim() !== "大厂与产业") return true;
  return false;
}

export function hasNewsDetail(text: string, minimum: number) {
  return (
    !PLACEHOLDER.test(text) &&
    (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= minimum
  );
}

const headlineSource = /\s+(?:[-–—|｜·])\s*(?:爱范儿|机器之心|量子位|雷峰网|新智元|钛媒体|36氪|澎湃新闻|腾讯新闻|新浪科技|知乎|IT之家|少数派|财联社|Reddit(?:\s*\/r\/\w+)?|Hacker News|Google News|TechCrunch|Ars Technica|The Verge|Reuters|BBC News)(?:\s*)$/i;

export function stripNewsSource(title: string, sourceName?: string) {
  const value = title.trim();
  const suffix = /\s+[-–—|｜·]\s*(.+)$/.exec(value);
  if (sourceName && suffix?.[1]?.trim().toLowerCase() === sourceName.trim().toLowerCase())
    return value.slice(0, suffix.index);
  return value.replace(headlineSource, "");
}

export function isFreshNews(publishedAt: string | null, day: string) {
  if (!publishedAt) return true;
  const timestamp = Date.parse(publishedAt);
  if (!Number.isFinite(timestamp)) return false;
  const publishedDay = shanghaiDay(timestamp);
  const earliest = new Date(Date.parse(day) - 2 * 86400_000).toISOString().slice(0, 10);
  return earliest <= publishedDay && publishedDay <= day;
}

function normalizedBriefing(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function repeatsHeadline(title: string, summary: string) {
  const a = normalizedBriefing(title);
  const b = normalizedBriefing(summary);
  if (a === b || b.includes(a) && b.length - a.length <= Math.max(6, a.length / 3)) return true;
  const pairs = (text: string) => {
    const chars = Array.from(text);
    return new Set(chars.slice(1).map((char, i) => chars[i] + char));
  };
  const left = pairs(a);
  const right = pairs(b);
  const shared = Array.from(left).filter((pair) => right.has(pair)).length;
  return shared * 2 >= 0.84 * (left.size + right.size);
}

export function hasBriefingQuality(
  title: string,
  summary: string | null | undefined,
  options?: { topicTerms?: readonly string[]; category?: string },
) {
  title = stripNewsSource(title);
  if (
    !summary ||
    (title.match(/\p{Script=Han}/gu)?.length ?? 0) < 2 ||
    (summary.match(/\p{Script=Han}/gu)?.length ?? 0) < 4 ||
    /hacker news (?:front page|discussion)|\b\d+\s+(?:points?|comments?)\s*[·|]/i.test(summary) ||
    repeatsHeadline(title, summary) ||
    !hasNewsDetail(title, 6) ||
    isDegenerateTitle(title) ||
    !hasNewsDetail(summary, 10) ||
    !isRelevantNews(title, summary, options?.topicTerms, options?.category)
  )
    return false;
  let wordCount = 0;
  for (const part of words.segment(title)) {
    if (part.isWordLike && ++wordCount === 2) return true;
  }
  return false;
}

// Stored archives can still contain commentary generated by the previous rules.
const TEMPLATE_COMMENTARY =
  /别急着为.{0,60}鼓掌|通稿讲愿景|这条消息，|^围绕[「“]|热度不等于定论|奖项只是注脚|官方口径先打|榜单数字别急着转发|融资消息听着提气|开源热度不等于可用|算力叙事再热|安全与监管承诺越漂亮|架构名字年年换|热点值得追，但别把发布稿当结论|媒体标题跑得比论文快|社区吵得凶未必是坏事|顶会开奖不只看标题|自家博客发自家进展|融资与发布都很热闹|新闻稿讲愿景，工程团队讲约束|别只看帖子标题|最佳论文往往赢在问题选得准|圈内热议常有回声室效应|大厂动作要听，但别被节奏带着走/;

export function cleanNewsCommentary(text: string) {
  const cleaned = normalize(text);
  return TEMPLATE_COMMENTARY.test(cleaned) || !hasNewsDetail(cleaned, 15)
    ? ""
    : cleaned;
}

const genericTerms = new Set([
  "社区",
  "消息",
  "发布",
  "模型",
  "新闻",
  "问题",
  "测试",
  "报告",
]);

export function hasCommentaryAnchor(commentary: string, briefing: string) {
  const support = briefing.toLowerCase();
  const shared = new Set<string>();
  for (const { segment, isWordLike } of words.segment(commentary)) {
    const term = segment.toLowerCase();
    if (!isWordLike || genericTerms.has(term) || !support.includes(term))
      continue;
    if (/^[a-z][\w.-]{3,}$/.test(term) || /^\p{Script=Han}{3,}$/u.test(term))
      return true;
    if (/^\p{Script=Han}{2}$/u.test(term)) shared.add(term);
  }
  return shared.size >= 2;
}
