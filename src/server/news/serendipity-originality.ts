type Evidence = {
  title: string;
  abstract?: string | null;
  venue?: string;
  topics?: string[];
};

const review =
  /\b(?:surveys?|(?:a|literature|systematic|scoping|comprehensive|narrative|integrative|umbrella|critical) review|meta analys[ie]s|overview of|state of the art review|bibliometric\w*|taxonomy of|research agenda|roadmap for|tutorial|primer on|handbook)\b|综述|述评|元分析|文献回顾/i;
const opinion =
  /\b(?:perspectives?|commentary|editorial|opinion|position paper|letter to the editor|book review|erratum|corrigendum|retraction)\b|社论|编者按|勘误|撤稿/i;
const synthesis =
  /\b(?:we|this (?:paper|article|work|study)) (?:systematically |critically )?(?:review|survey|summari[sz]e|synthesi[sz]e|catalogue?|map)s? (?:the |a |an )?(?:\d+ |published |prior |existing |previous |available |recent |current |empirical |research |key )*(?:literature|papers|publications|findings|studies|evidence|work|research|advances|approaches|methods|trends)|\b(?:prisma|review of (?:the )?(?:literature|research)|studies (?:were included|met (?:our |the )?inclusion criteria)|state of the art (?:in|of)|(?:reviews?|summari[sz]es?|synthesi[sz]es?) (?:the )?state of the art)\b/i;
const benchmarkTitle = /\b(?:benchmarks?|leaderboards?|data ?sets?)\b/i;
const benchmarkAbstract =
  /\b(?:benchmark suite|leaderboard|data ?set paper|a benchmark for|(?:introduce|propose|release|present)\w* (?:\w+ ){0,5}(?:data ?set|benchmark))\b/i;
const newTheory =
  /\b(?:introduce|develop|propose|derive|present)\w* (?:\w+ ){0,4}(?:theory|(?:causal|cognitive|psychometric|counterfactual) (?:\w+ ){0,2}(?:model|mechanism|estimator|framework))\b/i;
const excluded = /\b(?:retracted|withdrawn|expression of concern)\b|已撤回/i;
export function isExcludedCrossDomainPaper(text: string) {
  return excluded.test(text.replace(/[-‐‑–—]/g, " "));
}

export function classifyPaperOriginalityGate(paper: Evidence) {
  const normalize = (s: string) => s.replace(/[\s‐‑–—-]+/g, " ").trim();
  const title = normalize(paper.title);
  const abstract = normalize(paper.abstract ?? "");
  const text = title + "\n" + abstract;
  const reject = (reason: string) => ({ rejected: true, reason });
  if (
    review.test(text) ||
    /\b(?:review|state of the art)\b/i.test(title) ||
    synthesis.test(abstract) ||
    /^annual review of/i.test(paper.venue ?? "")
  )
    return reject("综述或文献整理");
  if (opinion.test(text)) return reject("观点、社论或更正");
  if (Array.from(abstract).length < 180) return reject("摘要不足 180 字符");
  if (isExcludedCrossDomainPaper(text)) return reject("存在撤回或可靠性警示");
  if (
    (benchmarkTitle.test(title) || benchmarkAbstract.test(abstract)) &&
    !newTheory.test(abstract)
  )
    return reject("仅提供数据或基准");
  return { rejected: false, reason: null };
}

export const SERENDIPITY_DISCIPLINES = [
  {
    name: "认知科学与行为观测",
    queries: [
      "working memory",
      "decision under risk",
      "metacognition",
      "cognitive load",
      "skill transfer",
      "active inference",
    ],
    pattern:
      /\b(?:visual perception|decision under risk|skill transfer|metacognit\w+|cognitive load|working memory|self[- ]regulation|active inference|delayed recall)\b/i,
    venue:
      /psychological science|cognitive psychology|psychological review|cognitive science/i,
    bridge: "比较短期与长期观测结果。",
  },
  {
    name: "统计建模与因果识别",
    queries: [
      "factor analysis",
      "latent variable identification",
      "causal identifiability",
      "longitudinal measurement",
      "counterfactual evaluation",
    ],
    pattern:
      /\b(?:psychometric\w*|item response|m?irt|latent (?:traits?|abilit\w+|factor\w*)|measurement invariance|longitudinal measurement|causal identifiability|counterfactual evaluation)\b/i,
    venue: /psychometrika|statistical measurement/i,
    bridge: "检验模型能否分别识别潜在变量。",
  },
  {
    name: "人机协作与认知卸载",
    queries: [
      "cognitive offloading",
      "human-AI complementarity",
      "calibrated trust",
      "overreliance on AI",
      "mixed-initiative decision making",
    ],
    pattern:
      /\b(?:human[-– ](?:ai|computer)|ai[- ]assisted|cognitive offloading|calibrated trust|trust calibration|over[- ]?reliance|mixed[- ]initiative|defer to an expert)\b/i,
    venue: /\b(?:chi|cscw|uist|human factors)\b/i,
    bridge: "改变信息展示时机，测量决策差异。",
  },
  {
    name: "因果推理与强化学习",
    queries: [
      "causal representation learning",
      "delayed feedback reinforcement learning",
      "credit assignment",
      "uncertainty-aware sequential decision making",
      "counterfactual risk minimization",
    ],
    pattern:
      /\b(?:causal (?:representation|inference|discovery|reasoning|effects?|models?)|counterfactual|nonlinear ica|reinforcement learning|delayed (?:feedback|rewards?)|credit assignment|sequential decision|contextual bandits?)\b/i,
    venue: /\b(?:neurips|iclr|icml|jmlr|uai)\b/i,
    bridge: "用干预记录估计不同策略的长期收益。",
  },
  {
    name: "信息检索与问答",
    queries: ["dense passage retrieval", "query expansion", "document ranking"],
    pattern: /\b(?:dense (?:passage )?retrieval|query expansion|document ranking|open.domain question answering)\b/i,
    venue: /\b(?:sigir|ecir|acl|emnlp)\b/i,
    bridge: "在相同候选集和时延约束下比较不同检索策略。",
  },
  {
    name: "分布式系统与协同训练",
    queries: ["federated learning", "distributed optimization", "decentralized training"],
    pattern: /\b(?:federated (?:learning|averaging)|decentralized (?:data|training)|distributed optimization)\b/i,
    venue: /\b(?:mlsys|osdi|sosp|aistats)\b/i,
    bridge: "固定计算预算并改变通信频率，测量收敛速度。",
  },
  {
    name: "时间序列与预测",
    queries: ["time series forecasting", "temporal point processes", "change point detection"],
    pattern: /\b(?:time.series forecasting|temporal point processes|change.point detection)\b/i,
    venue: /\b(?:kdd|icdm|iclr)\b/i,
    bridge: "按时间滚动划分训练集与验证集，比较不同预测窗口的误差。",
  },
  {
    name: "数值优化与算法",
    queries: ["stochastic optimization", "adaptive gradient methods", "variance reduction"],
    pattern: /\b(?:stochastic optimi[sz]ation|adaptive gradient methods?|variance reduction)\b/i,
    venue: /\b(?:icml|neurips|iclr|siam)\b/i,
    bridge: "保持初值与样本顺序一致，比较到达目标误差的迭代次数。",
  },
  {name:"医学与生命科学",queries:["protein structure", "mRNA", "vaccine", "clinical trial", "gene expression"],pattern:/\b(?:protein structure|mRNA|vaccine|clinical trial|gene expression)\b/i,venue:/cell|lancet|medicine/i,bridge:"界定干预前后的观测窗口，复核独立样本的结果。"},
  {name:"物理与自然综合",queries:["gravitational waves", "black hole", "higgs boson", "particle physics", "optics"],pattern:/\b(?:gravitational waves?|black hole|higgs boson|particle physics|optics)\b/i,venue:/physical review|physics letters/i,bridge:"对比独立仪器的观测，检验信号是否可重复。"},
  {name:"工程与材料",queries:["carbon films", "graphene", "perovskite", "solar cells", "composite materials"],pattern:/\b(?:carbon films?|graphene|perovskite|solar cells?|composite materials)\b/i,venue:/advanced materials|materials science/i,bridge:"固定样品组成，逐项改变工艺参数并记录性能变化。"},
  {name:"环境与地球系统",queries:["precipitation", "climate change", "ocean circulation", "atmospheric dynamics"],pattern:/\b(?:precipitation|climate change|ocean circulation|atmospheric dynamics)\b/i,venue:/geophys|climate/i,bridge:"对齐观测站和模拟数据的时间尺度，逐区域核验趋势。"},
  {name:"经济与社会科学",queries:["scientific participation", "open access", "social mobility", "market design", "income inequality"],pattern:/\b(?:scientific participation|open access|social mobility|market design|income inequality)\b/i,venue:/econometrica|economic review/i,bridge:"分组观察制度变化前后参与人数与收益分布。"},
] as const;

export type SerendipityDiscipline = (typeof SERENDIPITY_DISCIPLINES)[number];

export function matchesSerendipityDiscipline(discipline: string, text: string) {
  const field = SERENDIPITY_DISCIPLINES.find(
    (item) => item.name === discipline,
  );
  return (
    !!field &&
    !isExcludedCrossDomainPaper(text) &&
    field.pattern.test(text)
  );
}

const mechanism =
  /\b(?:propos\w+|introduc\w*|develop\w*|deriv\w+|novel|new|identify|establish|prove\w*)\b/i;
const finding =
  /\b(?:we (?:find|found|show|demonstrate)|results? (?:show|reveal|indicate)|improved|reduced|increased|outperformed|unexpected\w*|contrary)\b/i;
const proof =
  /\b(?:proof|prove\w*|theorem|bounds?|consistency|convergence|identifiability|necessary and sufficient)\b/i;
const empirical =
  /\b(?:experiments?|participants?|randomi[sz]\w+|controlled stud\w+|user stud\w+|longitudinal|real[- ]world|replicat\w+|trials?|simulations?|ablation)\b/i;

export function assessOriginality(paper: Evidence) {
  if (classifyPaperOriginalityGate(paper).rejected) return null;
  const abstract = paper.abstract ?? "";

  const fields = SERENDIPITY_DISCIPLINES.map((field) => {
    const title = field.pattern.test(paper.title);
    const body = field.pattern.test(abstract);
    const topic = !!paper.topics?.some((t) => field.pattern.test(t));
    const venue = field.venue.test(paper.venue ?? "");
    const weight =
      Number(title) * 6 + Number(body) * 3 + Number(topic) * 2 + Number(venue);
    return { field, weight, title, body, topic, venue };
  })
    .filter(
      ({ title, body, topic, venue }) =>
        (title || body || (topic && venue)),
    )
    .sort((a, b) => b.weight - a.weight);
  const match = fields[0];
  if (!match) return null;
  const method = mechanism.test(abstract);
  const result = finding.test(abstract);
  const theory = proof.test(abstract);
  const data = empirical.test(abstract);
  if (!(method || result) || !(theory || data)) return null;
  const scores = {
    originality: method && result ? 92 : method ? 82 : 76,
    transferability: match.title && match.body ? 90 : match.body ? 78 : 68,
    adjacentDistance: Math.min(98, 65 + match.weight * 3),
    rigor:
      theory && data
        ? 95
        : theory
          ? 85
          : /\b(?:randomi[sz]\w+|\d+ participants?|replicat\w+)\b/i.test(
                abstract,
              )
            ? 88
            : 74,
  };
  const reasons = {
    originality: method ? "摘要给出了方法或理论主张。" : "摘要报告了实证发现。",
    transferability: match.field.bridge,
    adjacentDistance:
      [
        match.title && "题名",
        match.body && "摘要",
        match.topic && "主题",
        match.venue && "刊会",
      ]
        .filter(Boolean)
        .join("、") +
      "指向" +
      match.field.name +
      "。",
    rigor:
      theory && data
        ? "同时有理论与实验依据。"
        : theory
          ? "给出理论论证。"
          : "有实证研究设计。",
  };
  return { discipline: match.field.name, scores, reasons };
}

export function merit(
  scores: NonNullable<ReturnType<typeof assessOriginality>>["scores"],
) {
  return (
    scores.originality * 0.35 +
    scores.transferability * 0.3 +
    scores.adjacentDistance * 0.15 +
    scores.rigor * 0.2
  );
}
