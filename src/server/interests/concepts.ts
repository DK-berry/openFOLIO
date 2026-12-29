import type { InterestAnchorKind, InterestFacet, FeedViewMode } from "@/shared/interests";

export type ConceptFamily = {
  key: string;
  facet: InterestFacet;
  labelZh: string;
  labelEn: string;
  patterns: readonly RegExp[];
  displayTerms: readonly string[];
};

/**
 * Discipline-neutral methodological, experimental, data, theoretical, and
 * problem archetypes spanning natural sciences, engineering, statistics,
 * medicine, social sciences, and computing.
 *
 * Enables cross-title and cross-discipline transfer when two papers from
 * unrelated fields share an underlying model mechanism, experimental design,
 * data structure, or mathematical formulation.
 */
export const CONCEPT_FAMILIES: readonly ConceptFamily[] = [
  // --- Model & Method ---
  {
    key: "contrastive-representation",
    facet: "model",
    labelZh: "对比表征学习",
    labelEn: "Contrastive representation",
    patterns: [
      /\bcontrastive\s+(?:learning|representation|pre-?training|loss|objective|alignment)\b/i,
      /\binfo[-\s]?nce\b/i,
      /\bsiamese\s+(?:network|encoder|architecture)\b/i,
      /\bself-supervised\s+representation\b/i,
      /\bmetric\s+learning\b/i,
      /对比学习|自监督表征|对比表征/u,
    ],
    displayTerms: ["contrastive learning", "InfoNCE", "self-supervised representation"],
  },
  {
    key: "state-space-sequence",
    facet: "model",
    labelZh: "状态空间序列建模",
    labelEn: "State-space sequence modeling",
    patterns: [
      /\bstate[-\s]?space\s+models?\b/i,
      /\bselective\s+state[-\s]?space\b/i,
      /\bmamba\b/i,
      /\bstructured\s+state[-\s]?space\b/i,
      /\blinear\s+recurren(?:ce|t)\b/i,
      /\bs4d?\s+layer\b/i,
      /状态空间模型|线性递推/u,
    ],
    displayTerms: ["state-space model", "linear recurrence", "Mamba"],
  },
  {
    key: "diffusion-flow-generative",
    facet: "model",
    labelZh: "扩散与流匹配生成",
    labelEn: "Diffusion & flow matching",
    patterns: [
      /\b(?:denoising\s+)?diffusion\s+(?:models?|probabilistic|process|prior|sampling)\b/i,
      /\bscore[-\s]?(?:matching|based\s+generative)\b/i,
      /\bflow\s+matching\b/i,
      /\brectified\s+flow\b/i,
      /扩散模型|流匹配|去噪扩散/u,
    ],
    displayTerms: ["diffusion model", "flow matching", "score matching"],
  },
  {
    key: "graph-message-passing",
    facet: "model",
    labelZh: "图消息传递与等变网络",
    labelEn: "Graph message passing & equivariance",
    patterns: [
      /\bgraph\s+(?:neural\s+networks?|attention|convolutional|transformer)\b/i,
      /\bmessage\s+passing\b/i,
      /\bequivariant\s+(?:graph|neural|network|gnn)\b/i,
      /\bspectral\s+graph\b/i,
      /图神经网络|消息传递|等变图/u,
    ],
    displayTerms: ["graph neural network", "message passing", "equivariant graph"],
  },
  {
    key: "causal-identification",
    facet: "model",
    labelZh: "因果识别与反事实估计",
    labelEn: "Causal identification & counterfactuals",
    patterns: [
      /\bcausal\s+(?:inference|discovery|identification|effect|forest|graph|contrast)\b/i,
      /\binstrumental\s+variables?\b/i,
      /\bdifference-in-differences\b/i,
      /\bpropensity\s+score\b/i,
      /\bdoubly\s+robust\b/i,
      /\bdebiased\s+machine\s+learning\b/i,
      /\bneyman[-\s]?orthogonal\b/i,
      /\binverse[-\s]?probability\s+weight(?:ed|ing)\b/i,
      /\bcounterfactual\s+(?:estimation|inference|prediction|outcome)\b/i,
      /\baverage\s+treatment\s+effect\b/i,
      /因果推断|工具变量|双重差分|双重稳健|反事实/u,
    ],
    displayTerms: ["causal inference", "doubly robust", "instrumental variable", "debiased ML"],
  },
  {
    key: "bayesian-uncertainty",
    facet: "model",
    labelZh: "贝叶斯与不确定性量化",
    labelEn: "Bayesian & uncertainty quantification",
    patterns: [
      /\bconformal\s+prediction\b/i,
      /\buncertainty\s+quantification\b/i,
      /\bvariational\s+inference\b/i,
      /\bbayesian\s+(?:optimization|inference|posterior|calibration|hierarchical)\b/i,
      /\bpredictive\s+calibration\b/i,
      /共形预测|不确定性量化|变分推断|贝叶斯优化/u,
    ],
    displayTerms: ["conformal prediction", "uncertainty quantification", "variational inference"],
  },
  {
    key: "sparse-low-rank",
    facet: "model",
    labelZh: "稀疏与低秩压缩",
    labelEn: "Sparse & low-rank compression",
    patterns: [
      /\blow-rank\s+(?:adaptation|approximation|factorization|decomposition|update)\b/i,
      /\bsparse\s+(?:attention|coding|recovery|approximation|moe|mixture)\b/i,
      /\b(?:structured|magnitude)\s+pruning\b/i,
      /\b(?:post-training|weight)\s+quantization\b/i,
      /\bcompressed\s+sensing\b/i,
      /低秩|稀疏注意力|剪枝|量化|压缩感知/u,
    ],
    displayTerms: ["low-rank adaptation", "sparse attention", "quantization"],
  },
  {
    key: "reinforcement-control",
    facet: "model",
    labelZh: "强化学习与序列控制",
    labelEn: "Reinforcement & sequential control",
    patterns: [
      /\breinforcement\s+learning\b/i,
      /\bpolicy\s+(?:optimization|gradient|iteration)\b/i,
      /\bmodel\s+predictive\s+control\b/i,
      /\boffline\s+(?:rl|reinforcement)\b/i,
      /\breward\s+modeling\b/i,
      /\bmarkov\s+decision\s+process\b/i,
      /强化学习|策略优化|模型预测控制/u,
    ],
    displayTerms: ["reinforcement learning", "policy optimization", "model predictive control"],
  },
  {
    key: "multimodal-fusion",
    facet: "model",
    labelZh: "多模态融合与对齐",
    labelEn: "Multimodal fusion & alignment",
    patterns: [
      /\bcross-modal\s+(?:alignment|fusion|attention|retrieval|representation)\b/i,
      /\bmultimodal\s+(?:fusion|alignment|representation|encoder|foundation)\b/i,
      /\bvision-language\b/i,
      /\baudio-visual\b/i,
      /多模态融合|跨模态对齐/u,
    ],
    displayTerms: ["cross-modal alignment", "multimodal fusion"],
  },
  {
    key: "retrieval-indexing",
    facet: "model",
    labelZh: "检索增强与近邻索引",
    labelEn: "Retrieval augmentation & indexing",
    patterns: [
      /\bretrieval-augmented\b/i,
      /\bdense\s+(?:retrieval|passage|index)\b/i,
      /\bapproximate\s+nearest\s+neighbor\b/i,
      /\bvector\s+(?:index|indexing|search)\b/i,
      /\bhybrid\s+retrieval\b/i,
      /检索增强|稠密检索|近邻索引/u,
    ],
    displayTerms: ["retrieval-augmented", "dense retrieval", "nearest neighbor"],
  },
  {
    key: "physics-informed-operator",
    facet: "model",
    labelZh: "物理先验与神经算子",
    labelEn: "Physics-informed & neural operators",
    patterns: [
      /\bphysics-informed\b/i,
      /\b(?:fourier\s+)?neural\s+operators?\b/i,
      /\bsurrogate\s+model(?:ing|s)?\b/i,
      /\bpde\s+solver\b/i,
      /\bpartial\s+differential\s+equations?\b/i,
      /物理信息|神经算子|代理模型|偏微分方程/u,
    ],
    displayTerms: ["physics-informed", "neural operator", "surrogate model"],
  },
  {
    key: "federated-privacy",
    facet: "model",
    labelZh: "联邦与差分隐私计算",
    labelEn: "Federated & differentially private methods",
    patterns: [
      /\bfederated\s+(?:learning|optimization|averaging)\b/i,
      /\bdifferential\s+privacy\b/i,
      /\bsecure\s+aggregation\b/i,
      /联邦学习|差分隐私|安全聚合/u,
    ],
    displayTerms: ["federated learning", "differential privacy"],
  },
  {
    key: "test-time-adaptation",
    facet: "model",
    labelZh: "测试时与域自适应",
    labelEn: "Test-time & domain adaptation",
    patterns: [
      /\btest-time\s+(?:adaptation|training|compute|scaling)\b/i,
      /\bdomain\s+adaptation\b/i,
      /\bcontinual\s+learning\b/i,
      /\bmeta-learning\b/i,
      /测试时自适应|域适应|持续学习|元学习/u,
    ],
    displayTerms: ["test-time adaptation", "domain adaptation", "continual learning"],
  },

  // --- Experimental Design ---
  {
    key: "controlled-ablation",
    facet: "experiment",
    labelZh: "对照消融与因子实验",
    labelEn: "Controlled ablation & factorial design",
    patterns: [
      /\bablation\s+(?:study|studies|experiments?|analysis)\b/i,
      /\brandomized\s+controlled\b/i,
      /\bfactorial\s+(?:design|experiment)\b/i,
      /\bsensitivity\s+analysis\b/i,
      /\bcontrolled\s+comparison\b/i,
      /消融实验|随机对照|因子实验|敏感性分析/u,
    ],
    displayTerms: ["ablation study", "randomized controlled", "factorial design"],
  },
  {
    key: "ood-distribution-shift",
    facet: "experiment",
    labelZh: "分布外与域偏移评测",
    labelEn: "OOD & distribution shift evaluation",
    patterns: [
      /\bout-of-distribution\b/i,
      /\bdistribution(?:al)?\s+shift\b/i,
      /\bdomain\s+shift\b/i,
      /\bzero-shot\s+transfer\b/i,
      /\bstress\s+test(?:ing)?\b/i,
      /\badversarial\s+robustness\b/i,
      /分布外|分布偏移|域迁移|鲁棒性评测/u,
    ],
    displayTerms: ["out-of-distribution", "distribution shift", "domain shift"],
  },
  {
    key: "longitudinal-field-design",
    facet: "experiment",
    labelZh: "纵向队列与实地实验",
    labelEn: "Longitudinal, cohort & field studies",
    patterns: [
      /\blongitudinal\s+(?:study|cohort|evaluation|trial|experiment)\b/i,
      /\bfield\s+(?:study|experiment|trial|deployment)\b/i,
      /\bcrossover\s+design\b/i,
      /\bwithin-subject\b/i,
      /\bprospective\s+(?:cohort|study|trial|validation)\b/i,
      /纵向研究|实地实验|队列研究|交叉设计|前瞻性验证/u,
    ],
    displayTerms: ["longitudinal study", "field experiment", "cohort study"],
  },
  {
    key: "scaling-efficiency-eval",
    facet: "experiment",
    labelZh: "扩展律与计算效率基准",
    labelEn: "Scaling laws & efficiency benchmarks",
    patterns: [
      /\bscaling\s+laws?\b/i,
      /\bcompute-optimal\b/i,
      /\blatency\s+(?:benchmark|profiling|reduction)\b/i,
      /\bmemory\s+footprint\b/i,
      /\bpareto\s+(?:frontier|optimal)\b/i,
      /扩展律|延迟基准|显存占用|帕累托前沿/u,
    ],
    displayTerms: ["scaling law", "latency benchmark", "memory footprint"],
  },
  {
    key: "external-replication",
    facet: "experiment",
    labelZh: "多中心与外部复现验证",
    labelEn: "External & multi-site replication",
    patterns: [
      /\breplication\s+study\b/i,
      /\bmulti-?center\s+validation\b/i,
      /\bexternal\s+validation\b/i,
      /\bstratified\s+cross-validation\b/i,
      /\breproducibility\s+(?:audit|study|benchmark)\b/i,
      /外部验证|多中心验证|复现研究|分层交叉验证/u,
    ],
    displayTerms: ["external validation", "multi-center validation", "replication study"],
  },

  // --- Data & Benchmarks ---
  {
    key: "synthetic-simulation-data",
    facet: "data",
    labelZh: "合成数据与仿真环境",
    labelEn: "Synthetic data & simulation",
    patterns: [
      /\bsynthetic\s+(?:data|dataset|corpus|samples?|generation)\b/i,
      /\bsimulation\s+(?:environment|benchmark|dataset)\b/i,
      /\bdigital\s+twin\b/i,
      /\bprocedural\s+generation\b/i,
      /合成数据|仿真环境|数字孪生/u,
    ],
    displayTerms: ["synthetic data", "simulation environment", "digital twin"],
  },
  {
    key: "spatiotemporal-data",
    facet: "data",
    labelZh: "时空与传感器序列数据",
    labelEn: "Spatiotemporal & time-series data",
    patterns: [
      /\btime[-\s]?series\b/i,
      /\bspatio-?temporal\b/i,
      /\btrajectory\s+(?:data|dataset|prediction)\b/i,
      /\bsensor\s+(?:stream|data|network)\b/i,
      /\bsatellite\s+(?:imagery|observations?)\b/i,
      /时间序列|时空数据|轨迹数据|传感器数据/u,
    ],
    displayTerms: ["time series", "spatiotemporal", "trajectory dataset"],
  },
  {
    key: "curated-benchmark-corpus",
    facet: "data",
    labelZh: "标注语料与开放基准",
    labelEn: "Curated datasets & open benchmarks",
    patterns: [
      /\bannotated\s+(?:dataset|corpus|benchmark)\b/i,
      /\bopen-source\s+(?:dataset|benchmark)\b/i,
      /\bcurated\s+(?:dataset|benchmark|corpus)\b/i,
      /\bbenchmark\s+(?:suite|dataset|collection)\b/i,
      /标注数据集|基准数据集|开放基准/u,
    ],
    displayTerms: ["annotated dataset", "benchmark suite", "curated corpus"],
  },
  {
    key: "noisy-imbalanced-data",
    facet: "data",
    labelZh: "噪声、缺失与长尾数据",
    labelEn: "Noisy, missing & long-tail data",
    patterns: [
      /\blabel\s+noise\b/i,
      /\bclass\s+imbalance\b/i,
      /\blong-tail(?:ed)?\s+(?:distribution|data|recognition)\b/i,
      /\bmissing\s+(?:data|values?|modalit(?:y|ies))\b/i,
      /\bweak\s+supervision\b/i,
      /噪声标签|类别不平衡|长尾分布|缺失数据|弱监督/u,
    ],
    displayTerms: ["label noise", "class imbalance", "missing data", "weak supervision"],
  },

  // --- Formula & Theory ---
  {
    key: "generalization-convergence-bound",
    facet: "formula",
    labelZh: "泛化界与收敛速率",
    labelEn: "Generalization & convergence bounds",
    patterns: [
      /\bgeneralization\s+(?:bound|error|gap)\b/i,
      /\bconvergence\s+(?:rate|guarantee|analysis)\b/i,
      /\bsample\s+complexity\b/i,
      /\bminimax\s+(?:optimal|rate|bound)\b/i,
      /\bregret\s+bound\b/i,
      /\bpac-bayes\b/i,
      /泛化界|收敛速率|样本复杂度|极小极大|遗憾界/u,
    ],
    displayTerms: ["generalization bound", "convergence rate", "sample complexity"],
  },
  {
    key: "optimization-objective",
    facet: "formula",
    labelZh: "优化目标与拉格朗日推导",
    labelEn: "Optimization objectives & Lagrangian formulations",
    patterns: [
      /\blagrangian\b/i,
      /\bprimal-dual\b/i,
      /\bbilevel\s+optimization\b/i,
      /\bproximal\s+(?:operator|gradient|method)\b/i,
      /\bvariational\s+(?:objective|formulation|bound)\b/i,
      /\bconvex\s+relaxation\b/i,
      /拉格朗日|原对偶|双层优化|近端算子|变分目标/u,
    ],
    displayTerms: ["Lagrangian", "primal-dual", "bilevel optimization", "variational objective"],
  },
  {
    key: "information-optimal-transport",
    facet: "formula",
    labelZh: "信息论与最优传输",
    labelEn: "Information theory & optimal transport",
    patterns: [
      /\bmutual\s+information\b/i,
      /\bkl\s+divergence\b/i,
      /\bwasserstein\s+(?:distance|metric|barycenter)\b/i,
      /\boptimal\s+transport\b/i,
      /\bevidence\s+lower\s+bound\b/i,
      /\brate-distortion\b/i,
      /互信息|KL\s*散度|最优传输|Wasserstein/u,
    ],
    displayTerms: ["optimal transport", "Wasserstein distance", "mutual information"],
  },
  {
    key: "spectral-geometric-symmetry",
    facet: "formula",
    labelZh: "谱理论与几何对称",
    labelEn: "Spectral analysis & geometric symmetry",
    patterns: [
      /\bspectral\s+(?:analysis|decomposition|gap|clustering|bias)\b/i,
      /\briemannian\s+manifold\b/i,
      /\blie\s+(?:group|algebra)\b/i,
      /\bpermutation\s+equivarian(?:ce|t)\b/i,
      /\bgauge\s+invarian(?:ce|t)\b/i,
      /\btopological\s+invariant\b/i,
      /谱分析|黎曼流形|李群|置换等变/u,
    ],
    displayTerms: ["spectral analysis", "Riemannian manifold", "permutation equivariance"],
  },

  // --- Research Problem ---
  {
    key: "mechanistic-interpretability",
    facet: "problem",
    labelZh: "机理可解释与特征归因",
    labelEn: "Interpretability & feature attribution",
    patterns: [
      /\bmechanistic\s+interpretability\b/i,
      /\bfeature\s+attribution\b/i,
      /\bexplainab(?:le|ility)\b/i,
      /\binterpretability\b/i,
      /\bsaliency\s+map\b/i,
      /机理可解释|特征归因|可解释性/u,
    ],
    displayTerms: ["interpretability", "feature attribution", "mechanistic interpretability"],
  },
  {
    key: "long-horizon-scalability",
    facet: "problem",
    labelZh: "长程依赖与扩展瓶颈",
    labelEn: "Long-horizon & scalability bottlenecks",
    patterns: [
      /\blong-range\s+dependenc(?:y|ies)\b/i,
      /\blong[-\s]?context\b/i,
      /\bquadratic\s+(?:complexity|bottleneck)\b/i,
      /\bmemory\s+bottleneck\b/i,
      /长程依赖|长上下文|二次复杂度|显存瓶颈/u,
    ],
    displayTerms: ["long-range dependency", "long context", "quadratic complexity"],
  },
  {
    key: "reliability-error-control",
    facet: "problem",
    labelZh: "可靠性与误报率控制",
    labelEn: "Reliability & error-rate control",
    patterns: [
      /\bfalse\s+discovery\s+rate\b/i,
      /\bselective\s+prediction\b/i,
      /\bhallucination\s+(?:mitigation|detection|reduction)\b/i,
      /\bfailure\s+modes?\b/i,
      /\babstention\b/i,
      /误报率控制|选择性预测|失效模式|幻觉缓解/u,
    ],
    displayTerms: ["false discovery rate", "selective prediction", "failure mode"],
  },

  // --- Findings & Insights ---
  {
    key: "empirical-tradeoff-law",
    facet: "finding",
    labelZh: "经验权衡与失效规律",
    labelEn: "Empirical tradeoffs & phase transitions",
    patterns: [
      /\bphase\s+transition\b/i,
      /\bnegative\s+results?\b/i,
      /\bfailure\s+analysis\b/i,
      /\bempirical\s+(?:trade-?off|law|phenomenon)\b/i,
      /\bdouble\s+descent\b/i,
      /相变|负结果|失效分析|经验权衡/u,
    ],
    displayTerms: ["phase transition", "failure analysis", "empirical tradeoff"],
  },
];

const FAMILY_BY_KEY = new Map(CONCEPT_FAMILIES.map((family) => [family.key, family]));

export function getConceptFamily(key: string): ConceptFamily | undefined {
  return FAMILY_BY_KEY.get(key);
}

const FACET_STRUCTURAL_PATTERNS: Record<InterestFacet, readonly RegExp[]> = {
  problem: [
    /\b(?:problem|challenge|bottleneck|limitation|open question|gap|motivation|trade-?off)\b/i,
    /核心问题|瓶颈|挑战|局限|动机/u,
  ],
  model: [
    /\b(?:architecture|framework|network|encoder|decoder|algorithm|estimator|layer|module|mechanism|pipeline|model)\b/i,
    /架构|框架|模型|算法|编码器|机制|方法/u,
  ],
  data: [
    /\b(?:dataset|corpus|benchmark|collection|annotation|samples?|cohort|observations?|repository|telemetry)\b/i,
    /数据集|语料|基准|样本|观测数据|标注/u,
  ],
  experiment: [
    /\b(?:experiment|ablation|evaluation|baseline|comparison|protocol|validation|randomized|trial|benchmarking|empirical)\b/i,
    /实验设计|消融|评测|对照|基线|验证/u,
  ],
  formula: [
    /\b(?:theorem|lemma|proof|bound|convergence|objective|loss|lagrangian|gradient|operator|equation|derivation|complexity|inequality)\b/i,
    /定理|引理|证明|推导|公式|损失函数|目标函数|收敛|复杂度/u,
  ],
  finding: [
    /\b(?:finding|reveal|demonstrate|outperform|insight|takeaway|implication|empirical\s+evidence|observe\s+that|show\s+that)\b/i,
    /发现|结论|启发|表明|实证结果/u,
  ],
};

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "of", "in", "on", "at", "by", "for",
  "with", "from", "to", "into", "onto", "over", "under", "via", "using", "use",
  "based", "this", "that", "these", "those", "our", "we", "they", "their", "its",
  "is", "are", "was", "were", "be", "been", "being", "can", "may", "will", "show",
  "shows", "paper", "study", "studies", "work", "approach", "approaches", "method",
  "methods", "model", "models", "result", "results", "data", "analysis", "novel",
  "new", "effective", "efficient", "high", "large", "small", "real", "world",
  "towards", "toward", "across", "between", "through", "without", "within",
  "however", "while", "where", "which", "when", "such", "also", "more", "most",
  "than", "very", "well", "many", "much", "both", "each", "other", "into", "have",
  "has", "had", "does", "do", "did", "not", "no", "non", "pre", "post",
  // Privacy / personal pronouns & conversational words excluded from concepts
  "i", "me", "my", "mine", "you", "your", "he", "him", "his", "she", "her",
  "note", "notes", "todo", "advisor", "meeting", "email", "password", "secret",
  "private", "draft", "comment", "comments",
  // Common Chinese stop words
  "关于", "基于", "研究", "分析", "方法", "使用", "通过", "进行", "本文", "模型",
  "提出", "一种", "用于", "问题", "结果", "实验", "数据", "可以", "我们", "以及",
  "具有", "同时", "并且", "其中", "对于", "能够", "实现", "提高", "改善",
]);

const PRIVATE_PATTERNS = [
  /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi,
  /https?:\/\/\S+/gi,
  /(?:\/Users\/|\/home\/|\/var\/|\/tmp\/|[A-Z]:\\)\S*/gi,
  /\b(?:sk-|ghp_|AIza|Bearer\s+)\S+/gi,
  /\b\d{5,}\b/g,
];

/**
 * Normalizes a short user-supplied or extracted concept into a stable key.
 * Strips URLs, emails, filesystem paths, and secret-like tokens.
 */
export function normalizeConceptKey(raw: string): string {
  let cleaned = raw.normalize("NFKC");
  for (const pattern of PRIVATE_PATTERNS) {
    cleaned = cleaned.replace(pattern, " ");
  }
  cleaned = cleaned
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 2 || cleaned.length > 64) return "";
  return cleaned;
}

/**
 * Maps an arbitrary short concept string to either a canonical cross-discipline
 * concept family or a sanitized custom concept key/label.
 * Returns null if the input looks like private prose, a path, an email, or empty.
 */
export function sanitizeConceptInput(
  raw: string,
  fallbackFacet?: InterestFacet,
): { conceptKey: string; conceptLabel: string; facet: InterestFacet } | null {
  let cleaned = raw.normalize("NFKC").replace(/[\r\n\t]+/g, " ").trim();
  for (const pattern of PRIVATE_PATTERNS) {
    cleaned = cleaned.replace(pattern, " ");
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 64) return null;
  // Reject full sentences / private notes (sentence punctuation or > 7 words).
  if (/[。！？!?；;]/.test(cleaned)) return null;
  const wordCount = cleaned.split(/\s+/).length;
  if (wordCount > 7) return null;

  for (const family of CONCEPT_FAMILIES) {
    if (
      family.key === cleaned.toLowerCase() ||
      family.labelZh === cleaned ||
      family.labelEn.toLowerCase() === cleaned.toLowerCase() ||
      family.patterns.some((p) => p.test(cleaned))
    ) {
      return {
        conceptKey: family.key,
        conceptLabel: family.labelZh,
        facet: fallbackFacet ?? family.facet,
      };
    }
  }

  const key = normalizeConceptKey(cleaned);
  if (!key || STOP_WORDS.has(key)) return null;
  const tokens = key.split(" ");
  if (tokens.every((t) => STOP_WORDS.has(t) || t.length < 2)) return null;

  return {
    conceptKey: key,
    conceptLabel: cleaned.slice(0, 48),
    facet: fallbackFacet ?? "model",
  };
}

/**
 * Infers the primary InterestFacet from view / anchor kind / safe text cues.
 */
export function inferFacetFromContext(options: {
  facets?: readonly InterestFacet[];
  view?: FeedViewMode;
  kind?: InterestAnchorKind;
  hintText?: string;
}): InterestFacet {
  if (options.facets?.length) return options.facets[0]!;
  if (options.view) {
    switch (options.view) {
      case "model":
        return "model";
      case "experiment":
        return "experiment";
      case "formula":
        return "formula";
      case "inspiration":
        return "finding";
      case "overview":
        break;
    }
  }
  const text = options.hintText ?? "";
  if (text) {
    for (const family of CONCEPT_FAMILIES) {
      if (family.patterns.some((p) => p.test(text))) return family.facet;
    }
  }
  switch (options.kind) {
    case "formula":
      return "formula";
    case "table":
    case "experiment":
      return "experiment";
    case "model":
    case "module":
      return "model";
    case "figure":
    case "area": {
      if (/\b(?:ablation|benchmark|result|accuracy|curve|table|comparison|error)\b|消融|对比|曲线|结果/i.test(text)) {
        return "experiment";
      }
      if (/\b(?:dataset|corpus|distribution|sample|data)\b|数据|分布|语料/i.test(text)) {
        return "data";
      }
      return "model";
    }
    case "text":
    case "selection": {
      let best: InterestFacet = "problem";
      let bestHits = 0;
      for (const [facet, patterns] of Object.entries(FACET_STRUCTURAL_PATTERNS) as Array<
        [InterestFacet, readonly RegExp[]]
      >) {
        const hits = patterns.reduce((n, p) => n + Number(p.test(text)), 0);
        if (hits > bestHits) {
          bestHits = hits;
          best = facet;
        }
      }
      return best;
    }
    default:
      return "problem";
  }
}

/**
 * Privacy-safe extraction from ephemeral client hintText (e.g. a figure caption,
 * formula label, or passage selection). NEVER returns raw prose or private text:
 * returns ONLY recognized canonical scientific/method families (max 3).
 */
export function extractSafeHintConcepts(
  hintText: string | undefined,
  fallbackFacet?: InterestFacet,
): Array<{ conceptKey: string; conceptLabel: string; facet: InterestFacet }> {
  if (!hintText?.trim()) return [];
  let scrubbed = hintText.normalize("NFKC").slice(0, 600);
  for (const pattern of PRIVATE_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, " ");
  }

  const found: Array<{ conceptKey: string; conceptLabel: string; facet: InterestFacet }> = [];
  const seen = new Set<string>();
  for (const family of CONCEPT_FAMILIES) {
    if (family.patterns.some((p) => p.test(scrubbed))) {
      const facet = fallbackFacet ?? family.facet;
      const key = `${facet}:${family.key}`;
      if (!seen.has(key)) {
        seen.add(key);
        found.push({
          conceptKey: family.key,
          conceptLabel: family.labelZh,
          facet,
        });
      }
      if (found.length >= 3) break;
    }
  }
  return found;
}

export type PaperConceptHit = {
  conceptKey: string;
  conceptLabel: string;
  conceptLabelEn?: string;
  facet: InterestFacet;
  inTitle: boolean;
  matchedTerm: string;
  isCanonical: boolean;
};

export type PaperInterestFeatures = {
  concepts: PaperConceptHit[];
  conceptMap: Map<string, PaperConceptHit>; // key: `${facet}::${conceptKey}`
  anyFacetConceptMap: Map<string, PaperConceptHit>; // key: conceptKey
  facetRichness: Record<InterestFacet, number>; // 0..1 structural evidence strength
  titleTokens: Set<string>;
};

const WORD_SEGMENTER = new Intl.Segmenter("en", { granularity: "word" });

function extractContentTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const part of WORD_SEGMENTER.segment(text.normalize("NFKC").toLowerCase())) {
    if (!part.isWordLike) continue;
    const w = part.segment;
    if (w.length < 3 || w.length > 28) continue;
    if (STOP_WORDS.has(w)) continue;
    if (!/^[\p{L}\p{N}-]+$/u.test(w)) continue;
    if (/^\d+$/.test(w)) continue;
    tokens.push(w);
  }
  return tokens;
}

function extractOpenBigrams(title: string, abstract: string): Array<{
  key: string;
  label: string;
  inTitle: boolean;
}> {
  const seen = new Map<string, { label: string; inTitle: boolean; count: number }>();
  for (const [isTitle, source] of [
    [true, title.slice(0, 320)],
    [false, abstract.slice(0, 1800)],
  ] as const) {
    if (!source) continue;
    const segments = source.split(/[,.;:()[\]{}?!\r\n]+/);
    for (const seg of segments) {
      const words = extractContentTokens(seg);
      for (let i = 0; i < words.length - 1; i++) {
        const a = words[i]!;
        const b = words[i + 1]!;
        if (a === b) continue;
        if (a.length < 3 || b.length < 3) continue;
        const key = `${a} ${b}`;
        const prev = seen.get(key);
        if (prev) {
          prev.count += 1;
          if (isTitle) prev.inTitle = true;
        } else {
          seen.set(key, { label: key, inTitle: isTitle, count: 1 });
        }
      }
    }
  }
  return [...seen.entries()]
    .filter(([, meta]) => meta.inTitle || meta.count >= 2)
    .sort((a, b) => Number(b[1].inTitle) - Number(a[1].inTitle) || b[1].count - a[1].count)
    .slice(0, 16)
    .map(([key, meta]) => ({ key, label: meta.label, inTitle: meta.inTitle }));
}

/**
 * Extracts structured, facet-attributed features from a paper's public title and abstract.
 * Used both when recording signals (to capture what concepts a saved paper embodies
 * for the chosen facet) and when scoring candidate papers in the recommendation feed.
 */
export function extractPaperInterestFeatures(
  title: string,
  abstract: string | null | undefined,
): PaperInterestFeatures {
  const safeTitle = (title ?? "").normalize("NFKC");
  const safeAbstract = (abstract ?? "").normalize("NFKC");
  const combined = `${safeTitle}\n${safeAbstract}`;
  const titleTokens = new Set(extractContentTokens(safeTitle));

  const concepts: PaperConceptHit[] = [];
  const conceptMap = new Map<string, PaperConceptHit>();
  const anyFacetConceptMap = new Map<string, PaperConceptHit>();

  const pushHit = (hit: PaperConceptHit) => {
    const composite = `${hit.facet}::${hit.conceptKey}`;
    if (!conceptMap.has(composite)) {
      conceptMap.set(composite, hit);
      concepts.push(hit);
    }
    if (!anyFacetConceptMap.has(hit.conceptKey)) {
      anyFacetConceptMap.set(hit.conceptKey, hit);
    }
  };

  for (const family of CONCEPT_FAMILIES) {
    let matchedTerm: string | null = null;
    let inTitle = false;
    for (const pattern of family.patterns) {
      const titleMatch = pattern.exec(safeTitle);
      if (titleMatch?.[0]) {
        matchedTerm = titleMatch[0].trim();
        inTitle = true;
        break;
      }
      const bodyMatch = pattern.exec(safeAbstract);
      if (bodyMatch?.[0]) {
        matchedTerm = bodyMatch[0].trim();
        break;
      }
    }
    if (matchedTerm) {
      pushHit({
        conceptKey: family.key,
        conceptLabel: family.labelZh,
        conceptLabelEn: family.labelEn,
        facet: family.facet,
        inTitle,
        matchedTerm,
        isCanonical: true,
      });
    }
  }

  // Open-vocabulary bigrams attributed to best-matching facet in surrounding sentence
  const sentences = combined.split(/(?<=[.!?。！？])\s+/);
  const openBigrams = extractOpenBigrams(safeTitle, safeAbstract);
  for (const bg of openBigrams) {
    if (anyFacetConceptMap.has(bg.key)) continue;
    // Skip if already subsumed by a matched canonical family term
    if (
      concepts.some(
        (c) =>
          c.isCanonical &&
          c.matchedTerm.toLowerCase().includes(bg.key.toLowerCase()),
      )
    ) {
      continue;
    }
    const hostSentence =
      sentences.find((s) => s.toLowerCase().includes(bg.key)) ?? safeTitle;
    const facet = inferFacetFromContext({ kind: "text", hintText: hostSentence });
    pushHit({
      conceptKey: bg.key,
      conceptLabel: bg.label,
      facet,
      inTitle: bg.inTitle,
      matchedTerm: bg.label,
      isCanonical: false,
    });
  }

  const facetRichness: Record<InterestFacet, number> = {
    problem: 0,
    model: 0,
    data: 0,
    experiment: 0,
    formula: 0,
    finding: 0,
  };
  for (const [facet, patterns] of Object.entries(FACET_STRUCTURAL_PATTERNS) as Array<
    [InterestFacet, readonly RegExp[]]
  >) {
    const patternHits = patterns.reduce((sum, p) => sum + Number(p.test(combined)), 0);
    const conceptHits = concepts.filter((c) => c.facet === facet && c.isCanonical).length;
    facetRichness[facet] = Math.min(1, patternHits * 0.35 + conceptHits * 0.45);
  }

  return {
    concepts,
    conceptMap,
    anyFacetConceptMap,
    facetRichness,
    titleTokens,
  };
}

/**
 * Estimates whether two papers have substantially different title wording
 * (e.g. different domain/topic framing) despite sharing an underlying method,
 * experimental design, data structure, or theoretical formulation.
 */
export function isCrossDisciplineMatch(
  candidateTitleTokens: ReadonlySet<string>,
  sourceTitles: readonly string[],
): boolean {
  if (!sourceTitles.length || candidateTitleTokens.size === 0) return false;
  let maxOverlap = 0;
  for (const title of sourceTitles) {
    const srcTokens = new Set(extractContentTokens(title));
    if (srcTokens.size === 0) continue;
    let shared = 0;
    for (const token of candidateTitleTokens) {
      if (srcTokens.has(token)) shared += 1;
    }
    const jaccard = shared / (candidateTitleTokens.size + srcTokens.size - shared);
    if (jaccard > maxOverlap) maxOverlap = jaccard;
  }
  return maxOverlap < 0.25;
}
