// Editorial summaries of original studies, keyed to the linked paper version.
// These go through the same eligibility and history checks as indexed works.
export const SERENDIPITY_FALLBACK_CATALOG = [
  {
    title: "The Critical Importance of Retrieval for Learning",
    authors: ["Jeffrey D. Karpicke", "Henry L. Roediger III"],
    venue: "Science",
    year: 2008,
    doi: "10.1126/science.1152408",
    discipline: "认知科学与人类学习",
    abstract:
      "In a vocabulary experiment, students continued to study, retrieve, do both or stop after the first correct response. Continued retrieval practice improved delayed recall while continued exposure alone did not. Students failed to predict this difference.",
    originalityType: "实证发现",
    breakthroughMechanism:
      "单词首次答对后，继续回忆能提高延迟测验成绩，继续重读却没有同样效果。学生自己也没预测到这个差异。",
    whyNotSurvey: "实验在首次答对后分别操纵重读与提取机会。",
    transferIdea:
      "把达到相同初始准确率的样本随机分组，比较主动检索与重复展示在一周后对结果保持率的影响。",
  },
  {
    title:
      "Structured Latent Factor Analysis for Large-scale Data: Identifiability, Estimability, and Their Implications",
    authors: ["Yunxiao Chen", "Xiaoou Li", "Siliang Zhang"],
    venue: "arXiv",
    year: 2017,
    doi: "10.48550/arXiv.1712.08966",
    discipline: "心理测量与因果能力评估",
    abstract:
      "The authors develop structural identifiability criteria for latent traits measured with structured factor models. They relate recovery of individual factors to the design of item loadings when both the number of items and the sample size grow.",
    originalityType: "理论突破",
    breakthroughMechanism:
      "从题目允许加载哪些潜在因子出发，判断样本和题量一起增大时，哪些能力维度可以单独识别。",
    whyNotSurvey: "论文推导了测量设计与单个因子可识别性的关系。",
    transferIdea:
      "在合成数据上改变观测矩阵的稀疏度，比较各组恢复潜在因子的误差，找出难以区分的变量组合。",
  },
  {
    title:
      "To Trust or to Think: Cognitive Forcing Functions Can Reduce Overreliance on AI in AI-assisted Decision-making",
    authors: ["Zana Buçinca", "Maja Barbara Malaya", "Krzysztof Z. Gajos"],
    venue: "arXiv",
    year: 2021,
    doi: "10.48550/arXiv.2102.09692",
    discipline: "人机协作与认知卸载",
    abstract:
      "Participants made AI-assisted decisions under different interface designs. Requiring active deliberation reduced overreliance on erroneous recommendations relative to simple explanations. Participants tended to prefer less demanding designs.",
    originalityType: "实证发现",
    breakthroughMechanism:
      "把主动判断加入决策流程，比只解释 AI 建议更能减少盲从。参与者却更喜欢省力的界面。",
    whyNotSurvey: "研究用不同界面对照测量参与者接受错误建议的行为。",
    transferIdea:
      "随机改变建议的展示时机，比较两组在建议错误时的采纳率，同时记录判断耗时与最终准确率。",
  },
  {
    title: "RUDDER: Return Decomposition for Delayed Rewards",
    authors: [
      "Jose A. Arjona-Medina",
      "Michael Gillhofer",
      "Michael Widrich",
      "Thomas Unterthiner",
      "Johannes Brandstetter",
      "Sepp Hochreiter",
    ],
    venue: "arXiv",
    year: 2018,
    doi: "10.48550/arXiv.1806.07857",
    discipline: "因果推理与强化学习",
    abstract:
      "The authors propose a reinforcement learning method for delayed rewards. A sequence model predicts total return and changes in prediction redistribute credit to earlier decisions. Experiments test how this changes learning when rewards arrive late.",
    originalityType: "原创机制",
    breakthroughMechanism:
      "序列模型每读入一步就更新对总回报的预测。相邻预测的差值把期末才出现的奖励分配给此前的关键动作。",
    whyNotSurvey: "论文提出回报重分配算法并在延迟奖励任务上验证。",
    transferIdea:
      "把最终任务收益分配到各次决策，再随机移除高贡献步骤，检验收益变化能否由该分配方法预测。",
  },
  {
    title:
      "Test-Enhanced Learning: Taking Memory Tests Improves Long-Term Retention",
    authors: ["Henry L. Roediger III", "Jeffrey D. Karpicke"],
    venue: "Psychological Science",
    year: 2006,
    doi: "10.1111/j.1467-9280.2006.01693.x",
    discipline: "认知科学与人类学习",
    abstract:
      "In two experiments students read prose and then either studied again or practiced free recall without feedback. Restudy improved immediate performance, but retrieval practice led to better delayed recall after longer retention intervals.",
    originalityType: "实证发现",
    breakthroughMechanism:
      "改变测验间隔就会反转两种练习的排名。重读在即时测验上占优，几天后自由回忆组反而记得更多。",
    whyNotSurvey: "两项实验交叉比较了练习方式和测验间隔。",
    transferIdea:
      "用相同样本比较重复观测和间隔复测，在多个时间点记录误差，检验初期优势是否随时间消失。",
  },
  {
    title: "Consistent Estimators for Learning to Defer to an Expert",
    authors: ["Hussein Mozannar", "David Sontag"],
    venue: "arXiv",
    year: 2020,
    doi: "10.48550/arXiv.2006.01862",
    discipline: "人机协作与认知卸载",
    abstract:
      "The authors develop a cost-sensitive learning approach to decide whether to predict or defer to an expert. They establish consistency for a surrogate loss that incorporates observed expert decisions into classifier and rejector training.",
    originalityType: "原创机制",
    breakthroughMechanism:
      "把转交专家也当作一个可选动作，用专家在具体样本上的实际判断训练模型，让模型学会何时交接。",
    whyNotSurvey: "作者为转交决策构造了损失函数并论证了一致性。",
    transferIdea:
      "对比自动决策与人工复核两种策略，逐步改变复核成本，测量不同错误代价下的最优转交阈值。",
  },
  {
    title: "Variational Autoencoders and Nonlinear ICA: A Unifying Framework",
    authors: [
      "Ilyes Khemakhem",
      "Diederik P. Kingma",
      "Ricardo Pio Monti",
      "Aapo Hyvärinen",
    ],
    venue: "arXiv",
    year: 2019,
    doi: "10.48550/arXiv.1907.04809",
    discipline: "因果推理与强化学习",
    abstract:
      "The authors establish identifiability results for nonlinear ICA using a conditionally factorized latent prior. An observed auxiliary variable changes the prior, allowing latent components to be recovered up to specific transformations under suitable assumptions.",
    originalityType: "理论突破",
    breakthroughMechanism:
      "让可观测辅助变量改变潜变量的条件先验。在特定分布和变化条件下，作者证明隐成分可以恢复到限定的等价变换。",
    whyNotSurvey: "论文给出了非线性独立成分的可识别条件。",
    transferIdea:
      "在模拟数据上控制辅助变量的变化范围，比较不同噪声水平下源信号的恢复误差，检验可识别条件。",
  },
  {
    title:
      "Counterfactual Risk Minimization: Learning from Logged Bandit Feedback",
    authors: ["Adith Swaminathan", "Thorsten Joachims"],
    venue: "arXiv",
    year: 2015,
    doi: "10.48550/arXiv.1502.02362",
    discipline: "因果推理与强化学习",
    abstract:
      "The authors develop a counterfactual learning objective from logged bandit actions and the outcomes observed only for chosen actions. Their generalization bounds account for variance in propensity weighted losses and motivate a variance penalty.",
    originalityType: "原创机制",
    breakthroughMechanism:
      "日志只记录已选动作的结果。作者按动作被选中的概率加权，并在优化时惩罚高方差，限制罕见动作对策略的影响。",
    whyNotSurvey: "论文从泛化误差界推导出带方差惩罚的学习目标。",
    transferIdea:
      "记录各候选策略被选中的概率，在有共同支持的样本上比较策略收益，检验罕见事件对估计方差的影响。",
  },
  {
    title: "Dense Passage Retrieval for Open-Domain Question Answering",
    authors: ["Vladimir Karpukhin", "Barlas Oğuz", "Sewon Min", "Patrick Lewis", "Ledell Wu", "Sergey Edunov", "Danqi Chen", "Wen-tau Yih"],
    venue: "arXiv",
    year: 2020,
    doi: "10.48550/arXiv.2004.04906",
    discipline: "信息检索与问答",
    abstract: "The authors introduce a dual encoder for dense passage retrieval. Experiments compare question and passage embeddings against sparse lexical search. The learned retriever improved top-k accuracy across multiple question answering tasks.",
    originalityType: "原创机制",
    breakthroughMechanism: "分别编码问题与段落，再用向量内积寻找证据，段落向量可提前计算并复用。",
    whyNotSurvey: "作者训练了双编码器并与词项匹配方法直接对照。",
    transferIdea: "固定候选文档与查询，在同一批人工标注上比较关键词检索和向量检索的召回率与延迟。",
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
    title: "Enhancing the Locality and Breaking the Memory Bottleneck of Transformer on Time Series Forecasting",
    authors: ["Shiyang Li", "Xiaoyong Jin", "Yao Xuan", "Xiyou Zhou", "Wenhu Chen", "Yu-Xiang Wang", "Xifeng Yan"],
    venue: "arXiv",
    year: 2019,
    doi: "10.48550/arXiv.1907.00235",
    discipline: "时间序列与预测",
    abstract: "The authors propose convolutional attention and a sparse link pattern for time series forecasting. Experiments compare prediction errors at different horizons and show how selecting past positions reduced the memory required by attention.",
    originalityType: "原创机制",
    breakthroughMechanism: "卷积为每个时刻编码相邻变化，再按指数间隔连接历史位置，让长序列预测能利用更远的记录。",
    whyNotSurvey: "作者设计了稀疏连接方式并用真实序列检验预测效果。",
    transferIdea: "按时间留出未来样本，在相同内存预算下比较稠密和稀疏连接对短期与长期预测误差的影响。",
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
].map((paper) => ({ ...paper, externalUrl: "https://doi.org/" + paper.doi }));
