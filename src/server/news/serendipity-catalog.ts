// Editorial summaries of original studies, keyed to the linked paper version.
// These go through the same eligibility and history checks as indexed works.
export const SERENDIPITY_FALLBACK_CATALOG = [
  {
    "title": "The capacity of visual working memory for features and conjunctions",
    "authors": [
      "S. Luck",
      "E. Vogel"
    ],
    "venue": "Nature",
    "year": 1997,
    "doi": "10.1038/36846",
    "discipline": "认知科学与行为观测",
    "abstract": "In visual change detection experiments, participants retained objects that varied in colour and orientation. Results show that working memory capacity depended on the number of objects more strongly than on the number of features per object.",
    "originalityType": "实证发现",
    "breakthroughMechanism": "分开改变对象数量与特征数量，验证视觉工作记忆的容量更受对象数量限制。",
    "whyNotSurvey": "研究通过变化检测实验比较不同特征组合的表现。",
    "transferIdea": "在信息量相同的条件下改变视觉对象的组织方式，比较错误率与反应时的差异。"
  },
  {
    title:
      "Structured Latent Factor Analysis for Large-scale Data: Identifiability, Estimability, and Their Implications",
    authors: ["Yunxiao Chen", "Xiaoou Li", "Siliang Zhang"],
    venue: "arXiv",
    year: 2017,
    doi: "10.48550/arXiv.1712.08966",
    discipline: "统计建模与因果识别",
    abstract:
      "The authors develop structural identifiability criteria for latent traits measured with structured factor models. They relate recovery of individual factors to the design of item loadings when both the number of items and the sample size grow.",
    originalityType: "理论突破",
    breakthroughMechanism:
      "从指标允许加载哪些潜在因子出发，判断样本和变量数量一起增大时，哪些潜在维度可以单独识别。",
    whyNotSurvey: "论文推导了测量设计与单个因子可识别性的关系。",
    transferIdea:
      "在合成数据上改变观测矩阵的稀疏度，比较各组恢复潜在因子的误差，找出难以区分的变量组合。",
  },
  {
    title: "Communication-Efficient Learning of Deep Networks from Decentralized Data",
    authors: ["H. Brendan McMahan", "Eider Moore", "Daniel Ramage", "Seth Hampson", "Blaise Agüera y Arcas"],
    venue: "arXiv",
    year: 2016,
    doi: "10.48550/arXiv.1602.05629",
    discipline: "分布式系统与协同训练",
    abstract: "The authors propose federated averaging, where clients perform local training before a server combines model updates. Experiments on different data partitions show that extra local steps reduced the number of communication rounds.",
    originalityType: "原创机制",
    breakthroughMechanism: "客户端先独立训练多步，服务器再按数据量合并更新，以本地计算换取更少的通信轮次。",
    whyNotSurvey: "作者提出聚合算法并在多种数据划分下测量通信量。",
    transferIdea: "把同一批样本按来源划分给模拟客户端，比较不同本地更新步数下达到目标精度所需的总传输量。",
  },
  {
    title: "Adam: A Method for Stochastic Optimization",
    authors: ["Diederik P. Kingma", "Jimmy Ba"],
    venue: "arXiv",
    year: 2014,
    doi: "10.48550/arXiv.1412.6980",
    discipline: "数值优化与算法",
    abstract: "The authors introduce an adaptive method for stochastic optimization. The algorithm tracks two moving averages of gradient statistics and corrects for initialization bias. Experiments compare the resulting optimizer with existing alternatives.",
    originalityType: "原创机制",
    breakthroughMechanism: "分别跟踪梯度与梯度平方的滑动平均，校正初始偏差后为每个参数调整更新幅度。",
    whyNotSurvey: "论文给出具体更新公式并报告多个优化任务的结果。",
    transferIdea: "固定数据顺序和初始权重，对比是否校正初始偏差时前一百步的损失波动与最终验证误差。",
  },
  {
    "title": "Highly accurate protein structure prediction with AlphaFold",
    "authors": [
      "J. Jumper et al."
    ],
    "venue": "Nature",
    "year": 2021,
    "doi": "10.1038/s41586-021-03819-2",
    "discipline": "医学与生命科学",
    "abstract": "The authors introduce a protein structure prediction system that combines sequence relationships with spatial reasoning. Blind prediction experiments on previously unseen targets show improved accuracy relative to earlier computational models.",
    "originalityType": "实证发现",
    "breakthroughMechanism": "利用多序列比对与空间约束联合预测蛋白质结构，并通过盲测评估泛化能力。",
    "whyNotSurvey": "作者在独立盲测目标上逐一检验了结构预测误差。",
    "transferIdea": "界定干预前后的观测窗口，复核独立样本的结果。"
  },
  {
    "title": "Safety and Efficacy of the BNT162b2 mRNA Covid-19 Vaccine",
    "authors": [
      "F. Polack et al."
    ],
    "venue": "New England Journal of Medicine",
    "year": 2020,
    "doi": "10.1056/NEJMoa2034577",
    "discipline": "医学与生命科学",
    "abstract": "In a randomized trial the investigators compared a two-dose mRNA vaccine with a placebo. Results show fewer confirmed symptomatic cases during the prespecified observation window in the vaccine group than in the control group.",
    "originalityType": "实证发现",
    "breakthroughMechanism": "随机分组与预先规定的时间窗让两组症状病例率可以直接比较。",
    "whyNotSurvey": "研究通过随机对照试验收集并比较了新发病例。",
    "transferIdea": "界定干预前后的观测窗口，复核独立样本的结果。"
  },
  {
    "title": "Observation of Gravitational Waves from a Binary Black Hole Merger",
    "authors": [
      "LIGO Scientific Collaboration"
    ],
    "venue": "Physical Review Letters",
    "year": 2016,
    "doi": "10.1103/PhysRevLett.116.061102",
    "discipline": "物理与自然综合",
    "abstract": "Two distant interferometers recorded a transient strain signal. The results show a frequency evolution consistent with gravitational waves from a binary black hole merger, checked against numerical simulations and instrumental noise.",
    "originalityType": "实证发现",
    "breakthroughMechanism": "两个相距很远的探测器记录到相容的波形，再与数值相对论模拟核对。",
    "whyNotSurvey": "研究直接分析了干涉仪记录的瞬态信号与背景噪声。",
    "transferIdea": "对比独立仪器的观测，检验信号是否可重复。"
  },
  {
    "title": "Observation of a new particle in the search for the Standard Model Higgs boson with the ATLAS detector at the LHC",
    "authors": [
      "ATLAS Collaboration"
    ],
    "venue": "Physics Letters B",
    "year": 2012,
    "doi": "10.1016/j.physletb.2012.08.020",
    "discipline": "物理与自然综合",
    "abstract": "The ATLAS experiment combined independent decay channels in proton collisions at the LHC. Results show an excess near a common reconstructed mass, supporting a new particle in the Higgs boson search.",
    "originalityType": "实证发现",
    "breakthroughMechanism": "不同衰变通道在相近质量区间出现超出背景的事件，联合分析增强了证据。",
    "whyNotSurvey": "实验团队分析独立碰撞数据，逐通道估计背景与显著性。",
    "transferIdea": "对比独立仪器的观测，检验信号是否可重复。"
  },
  {
    "title": "Electric Field Effect in Atomically Thin Carbon Films",
    "authors": [
      "K. Novoselov et al."
    ],
    "venue": "Science",
    "year": 2004,
    "doi": "10.1126/science.1102896",
    "discipline": "工程与材料",
    "abstract": "In transport experiments on atomically thin carbon films, the investigators varied gate voltage and measured electrical response. Results show that both electron and hole conduction can be controlled in the isolated graphene sheet.",
    "originalityType": "实证发现",
    "breakthroughMechanism": "通过栅极电压调节载流子种类与密度，直接测量原子薄膜的双极性导电行为。",
    "whyNotSurvey": "研究制作了独立薄膜并测量其电输运响应。",
    "transferIdea": "固定样品组成，逐项改变工艺参数并记录性能变化。"
  },
  {
    "title": "Sequential deposition as a route to high-performance perovskite-sensitized solar cells",
    "authors": [
      "J. Burschka et al."
    ],
    "venue": "Nature",
    "year": 2013,
    "doi": "10.1038/nature12340",
    "discipline": "工程与材料",
    "abstract": "The authors introduce sequential deposition of precursors to control perovskite formation in a porous film. Device experiments show improved reproducibility and conversion performance in sensitized solar cells.",
    "originalityType": "实证发现",
    "breakthroughMechanism": "将前驱体的沉积分为两步以控制孔隙内结晶过程，降低器件间的性能波动。",
    "whyNotSurvey": "团队制备并测试了不同沉积流程下的太阳能电池。",
    "transferIdea": "固定样品组成，逐项改变工艺参数并记录性能变化。"
  },
  {
    "title": "Detection of human influence on twentieth-century precipitation trends",
    "authors": [
      "X. Zhang et al."
    ],
    "venue": "Nature",
    "year": 2007,
    "doi": "10.1038/nature06025",
    "discipline": "环境与地球系统",
    "abstract": "The authors compare observed precipitation changes across latitude bands with climate simulations using different forcings. Results show a detectable contribution from human influence to the spatial pattern of twentieth-century precipitation trends.",
    "originalityType": "实证发现",
    "breakthroughMechanism": "将降水变化按纬度分组，再用不同外部驱动下的模拟结果检验人类活动的影响。",
    "whyNotSurvey": "作者对降水观测和气候模拟中的空间信号进行了归因分析。",
    "transferIdea": "对齐观测站和模拟数据的时间尺度，逐区域核验趋势。"
  },
  {
    "title": "Open access and global participation in science",
    "authors": [
      "J. Evans and J. Reimer"
    ],
    "venue": "Science",
    "year": 2009,
    "doi": "10.1126/science.1154562",
    "discipline": "经济与社会科学",
    "abstract": "A longitudinal analysis links journal availability to international citation patterns. Results show that the association between open access and scientific participation varies across countries with different resources for research.",
    "originalityType": "实证发现",
    "breakthroughMechanism": "将可访问性变化与跨国引用记录对齐，比较不同资源条件下科研参与的差异。",
    "whyNotSurvey": "作者利用期刊开放时间与跨国引用序列检验关联。",
    "transferIdea": "分组观察制度变化前后参与人数与收益分布。"
  },
].map((paper) => ({ ...paper, externalUrl: "https://doi.org/" + paper.doi }));
