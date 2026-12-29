import { isModifier, qualifiers, qualify } from "./qualifiers";
import { academic } from "./vocabulary";

// Expand *concepts*, never particular titles. A hit must still be supported
// by a small local window. Metadata is only a tie breaker.
const concepts = {
  interval: [
    /时间(?:差|间隔|间距)|间隔时间|事件间隔|时间步长|\b(?:time[- ](?:gaps?|intervals?|lags?|differences?|deltas?)|elapsed time|time since (?:the )?(?:last|previous)|inter[- ]?(?:event|arrival|occurrence) (?:times?|intervals?)|recurrence intervals?|waiting times?|times? between (?:successive|consecutive))\b/iu,
    "time intervals interval gaps elapsed interarrival interevent recurrence waiting 时间 间隔",
  ],
  pair: [
    /双(?:分支|路|流|通道|塔)|两(?:个|条|路)?(?:分支|支路|路|通道|流)|\b(?:two|twin|dual|parallel)[ -]?(?:branch(?:es)?|towers?|paths?|streams?|channels?|arms?|encoders?)\b/iu,
    "branches branch streams dual 双分支 双流",
  ],
  gate: [
    /门控|门单元|门机制|\b(?:gated|gating|gate (?=unit|module|layer|activation|function)|(?:input|output|forget|update|reset) gates?|glu)\b/iu,
    "gated gating gate gates glu grn 门控",
  ],
  merge: [
    /融合|汇合|合并|拼接|\b(?:fus(?:ion|ed?|ing)|merg(?:e[ds]?|ing)|concatena\w+|combin(?:ed?|ing))\b/iu,
    "fusion combine merged concatenation 融合 拼接",
  ],
  residual: [
    /残差|跳跃连接|跳连|\b(?:residuals?|skip connections?|shortcut connections?)\b/iu,
    "residual shortcut skip 残差",
  ],
  static: [
    /静态(?:信息|特征|变量|输入|协变量)?|\bstatic (?:features?|covariates?|inputs?|variables?|encoders?|metadata|context)\b/iu,
    "static 静态",
  ],
  past: [
    /历史输入|过去|历史(?:信息|数据|变量)|\b(?:past|historical|history) (?:inputs?|data|variables?|observations?|features?)\b/iu,
    "past historical 过去 历史",
  ],
  future: [
    /未来|将来|\bfuture (?:inputs?|data|values?|variables?|observations?|features?|covariates?)\b/iu,
    "future 未来",
  ],
  forecast: [/预测|预报|\bforecast\w*\b/iu, "forecasting forecast 预测"],
  scaled: [/缩放点积|缩放积|scaled dot[- ]product|scaled attention/iu, "scaled dot product 缩放 点积"],
  multihead: [/多头注意|多头自注意|\bmulti[- ]?head\b/iu, "multihead heads 多头"],
  attention: [
    /注意力|\b(?:self[- ]|multi[- ]?head |scaled dot[- ]product )?attention\b/iu,
    "attention 注意力",
  ],
  memory: [
    /记忆(?:网络|模块|矩阵|单元|库)|\bmemory (?:networks?|modules?|matrix|cells?|slots?)\b/iu,
    "memory 记忆",
  ],
  ablation: [/消融|\bablation\b/iu, "ablation 消融"],
  decay: [/衰减|\b(?:decay\w*|attenuation)\b/iu, "decay attenuation 衰减"],
  distribution: [
    /概率分布|分布函数|\b(?:probability distribution|distribution function|density function)\b/iu,
    "distribution density 分布",
  ],
  uncertainty: [
    /不确定性|置信区间|\b(?:uncertaint\w+|confidence intervals?)\b/iu,
    "uncertainty confidence 置信 不确定",
  ],
  flow: [/流程图|工作流|\b(?:flow ?chart|workflow|pipeline)\b/iu, "flowchart workflow pipeline 流程"],
  heatmap: [/热[力度]?图|\bheat ?maps?\b/iu, "heatmap heat 热图 热力"],
  correlation: [
    /相关系数|相关矩阵|相关性|(?<=[正负])相关|\bcorrelat(?:ions?|ed)\b/iu,
    "correlation correlations correlated 相关",
  ],
  ...academic,
} satisfies Record<string, [RegExp, string]>;

const suggestions: Partial<Record<keyof typeof concepts, string>> = {
  pair: "two branch",
  gate: "gated",
  interval: "time interval",
  merge: "fusion",
  scaled: "scaled dot product",
  multihead: "multi head",
  heatmap: "heatmap",
  residual: "residual",
};
const ignore = new Set(
  (
    "from through and the are that for both how about between was this these those " +
    "there our here which can not their has all have each one using used based where its " +
    "present propose show shown paper method methods figure fig results model modeling modelling " +
    "equation table architecture data information new input network structure formula search find " +
    "time some values different left right page since given corresponding following over functions using also its step state " +
    "series same than more lines output inputs outputs first other shown value figure training layer layers features " +
    "diagram remember maybe saved like around think year graph similar study example previous " +
    "我们 这个 之前 一篇 一个 那个 好像 大概 记得 论文 里面 什么 找找 模型 结构 公式 图表 方法 如何 其中 建模"
  ).split(" "),
);

type Concept = keyof typeof concepts;
const keys = Object.keys(concepts) as Concept[];
// Activities, media and study design can occur in many unrelated papers.
// They remain searchable on their own, but cannot stand in for a named topic.
const context = new Set<Concept>([
  "teaching",
  "learning",
  "interaction",
  "strategy",
  "hint",
  "feedback",
  "dialogue",
  "image",
  "description",
  "annotation",
  "caption",
  "sample",
  "experiment",
  "controls",
  "algorithm",
  "significance",
  "randomization",
]);

function words(value: string) {
  const tokens = new Map<string, number>();
  const add = (token: string) => {
    if (!ignore.has(token) && token.length <= 44) tokens.set(token, (tokens.get(token) ?? 0) + 1);
  };
  for (const [word] of value.toLowerCase().matchAll(/[a-z][a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu)) {
    if (/^[a-z]/.test(word)) {
      if (!isModifier(word)) add(word);
    } else for (let i = 1; i < word.length; i++) add(word.slice(i - 1, i + 1));
  }
  return [...tokens].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).map(([term]) => term);
}

export function clues(raw: string, fromCaption = false) {
  const text = raw.normalize("NFKC").replace(/\s+/g, " ");
  const groups = keys.filter((k) => concepts[k][0].test(text));
  const terms = words(text).slice(0, 32);
  const phrases = terms
    .filter((word) => /^[a-z]/.test(word))
    .map((word) => ({
      word,
      re: new RegExp("\\b" + word + "s?\\b"),
    }));
  const year = text.match(/\b(?:19|20)\d\d\b/)?.[0];
  const kind = /公式|方程|equation|formula/i.test(text)
    ? "formula"
    : /表格|数据表|\btable\b/i.test(text)
      ? "table"
      : /图|figure|diagram|plot/i.test(text)
        ? "figure"
        : undefined;
  return {
    text,
    groups,
    topics: groups.filter((k) => !context.has(k)),
    terms,
    phrases,
    fromCaption,
    qualifiers: qualifiers(text, [...groups.map((k) => concepts[k][0]), ...phrases.map((p) => p.re)]),
    kind,
    year: year ? Number(year) : undefined,
    expanded: [...groups.map((k) => concepts[k][1]), ...terms].join(" "),
    suggestion: [
      ...new Set(groups.length ? groups.map((k) => suggestions[k] ?? concepts[k][1].split(" ")[0]) : terms),
    ]
      .slice(0, 5)
      .join(" "),
  };
}
export type Clues = ReturnType<typeof clues>;

export function match(q: Clues, raw: string, kind: string, paired = false) {
  const text = raw.normalize("NFKC").replace(/\s+/g, " ");
  const lower = text.toLowerCase();
  const groups = q.groups.flatMap((k) => {
    const found = text.match(concepts[k][0]);
    return found ? [{ k, term: found[0] }] : [];
  });
  const layout = paired && q.groups.includes("pair") && !groups.some((g) => g.k === "pair");
  const has = (key: Concept) => groups.some((g) => g.k === key);
  const matches = [
    ...q.phrases.filter((p) => p.re.test(lower)).map((p) => p.word),
    ...q.terms.filter((w) => !/^[a-z]/.test(w) && lower.includes(w)),
  ];
  const strong = groups.length + Number(layout);
  // A familiar translated concept plus an independent untranslated clue
  // (e.g. an acronym) can support an otherwise approximate mixed query.
  const independent = matches.some(
    (word) =>
      /^[a-z]/.test(word) &&
      !groups.some(({ k, term }) => term.toLowerCase().includes(word) || concepts[k][0].test(word)),
  );
  // An inferred name can span several concepts, only one of which is
  // visible in the selected module. Similarity may use that local evidence,
  // but a manual search still requires all explicit structural constraints.
  const sharedConcept = q.fromCaption && strong > 0 && matches.length > 0;
  if (
    q.groups.length &&
    !sharedConcept &&
    (!strong ||
      (q.topics.length && !q.topics.some(has) && !independent && !layout) ||
      (q.groups.length >= 3 && strong < 2 && !has("interval") && !independent && matches.length < 4) ||
      (q.groups.includes("scaled") &&
        !has("scaled") &&
        !(matches.includes("dot") && matches.includes("product"))) ||
      (q.groups.includes("gate") && !has("gate") && q.groups.length <= 3) ||
      (q.groups.includes("gate") &&
        q.groups.includes("residual") &&
        q.groups.length <= 3 &&
        !has("residual")) ||
      (q.groups.includes("pair") && q.groups.includes("gate") && !layout && !has("pair")))
  )
    return;
  if (!strong && matches.length < Math.min(2, q.terms.length)) return;
  if (!strong && !matches.length) return;
  const modifiers = qualify(q.qualifiers, text);
  const evidence = [...new Set([...groups.map((g) => g.term), ...modifiers.terms, ...matches])];
  const terms = evidence.filter(
    (term, i) =>
      !evidence.some(
        (other, j) =>
          j !== i &&
          (other.length > term.length || j < i) &&
          other.toLowerCase().includes(term.toLowerCase()),
      ),
  );
  return {
    terms: terms.slice(0, 7),
    layout,
    strong,
    score:
      groups.length * 7 +
      modifiers.score +
      Number(layout) * 3 +
      Math.min(10, matches.length * 2) +
      (has("interval") ? 3 : 0) +
      (has("scaled") ? 3 : 0) +
      (kind === q.kind ? 5 : 0),
  };
}
