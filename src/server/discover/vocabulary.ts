// Each pattern describes one concept, including inflections likely to appear in a
// passage. The second field supplies whole tokens to the offline candidate index.
export const academic = {
  personality: [/人格|性格|\bpersonalit(?:y|ies)\b/iu, "personality personalities 人格 性格"],
  traits: [/特质|大五|\b(?:traits?|big five)\b/iu, "traits trait big five 特质 大五"],
  openness: [/开放性|经验开放|\bopenness\b/iu, "openness 开放性"],
  conscientiousness: [/尽责性?|责任心|严谨性|\bconscientiousness\b/iu, "conscientiousness 尽责 责任心"],
  extraversion: [
    /外向性?|外倾性?|\b(?:extr[ao]version|extr[ao]verts?|extr[ao]verted)\b/iu,
    "extraversion extroversion extraverted 外向 外倾",
  ],
  agreeableness: [/宜人性|亲和性|随和性|\bagreeableness\b/iu, "agreeableness 宜人性 亲和性 随和性"],
  neuroticism: [/神经质|情绪不稳定性|\bneuroticism\b/iu, "neuroticism 神经质"],
  emotion: [
    /情绪|情感|\b(?:emotions?|emotional|affect(?:ive)?|sentiment)\b/iu,
    "emotion emotional sentiment affective 情绪 情感",
  ],
  cognition: [/认知|\bcogniti(?:on|ve)\b/iu, "cognition cognitive 认知"],
  motivation: [/动机|\bmotivation(?:al)?\b/iu, "motivation motivational 动机"],
  teaching: [
    /教学|教导|教会|辅导|授课|指导|教(?=[\p{Script=Han}])|\b(?:teach(?:es|ers?|ing)?|taught|tutor(?:s|ing|ial)?|coach(?:ing)?|mentor(?:ing)?|instruction(?:al)?)\b/iu,
    "teaching teach teacher taught tutor tutors tutorial coach coaching mentor mentoring instruction 教学 辅导 指导",
  ],
  learning: [
    /学习|学生|学员|\b(?:learn(?:s|ed|ing|ers?)?|students?|pupils?)\b/iu,
    "learning learners students learner student 学习 学生",
  ],
  hint: [
    /提示|暗示|线索|引导|\b(?:hints?|cues?|prompts?|prompting|guidance)\b/iu,
    "hint hints cue cues prompt prompts prompting guidance 提示 引导",
  ],
  feedback: [/反馈|回馈|\bfeedback\b/iu, "feedback 反馈"],
  strategy: [/策略|\b(?:strateg(?:y|ies|ic)|polic(?:y|ies))\b/iu, "strategy strategies policy policies 策略"],
  interaction: [
    /交互|互动|\binteract(?:ions?|ive|ing)\b/iu,
    "interaction interactions interactive 交互 互动",
  ],
  dialogue: [
    /对话|会话|\b(?:dialogues?|dialogs?|conversations?)\b/iu,
    "dialogue dialogues conversation conversations 对话 会话",
  ],
  recursion: [/递归|\brecursi(?:on|ve(?:ly)?)\b/iu, "recursion recursive recursively 递归"],
  sorting: [/排序|\bsort(?:s|ed|ing)?\b/iu, "sorting sort sorted 排序"],
  tree: [/树|\btrees?\b/iu, "tree trees 决策树 二叉树 树形"],
  graph: [
    /图论|图结构|图算法|图遍历|图搜索|有向图|无向图|知识图谱|\bgraphs?\b/iu,
    "graph graphs 图论 图结构 图谱",
  ],
  algorithm: [/算法|\balgorithm(?:s|ic)?\b/iu, "algorithm algorithms algorithmic 算法"],
  complexity: [/复杂度|复杂性|\bcomplexity\b/iu, "complexity 复杂度 复杂性"],
  programming: [/编程|程序设计|\b(?:programming|coding)\b/iu, "programming coding 编程 程序设计"],
  image: [
    /图片|图像|影像|照片|\b(?:images?|pictures?|photos?|photographs?)\b/iu,
    "image images picture pictures photo photos photograph photographs 图片 图像 照片",
  ],
  description: [
    /描述|描写|叙述|\b(?:descriptions?|describ(?:e[ds]?|ing)|descriptive)\b/iu,
    "description descriptions describe described describing 描述 叙述",
  ],
  annotation: [
    /标注|标签|注释|\b(?:annotat(?:ions?|ed|ing)|label(?:s|led|ed|ling|ing)?)\b/iu,
    "annotation annotations annotated label labels labeling 标注 标签 注释",
  ],
  caption: [/图注|图说|字幕|\bcaption(?:s|ing)?\b/iu, "caption captions captioning 图注 字幕"],
  multimodal: [
    /多模态|跨模态|\b(?:multi|cross)[ -]?modal(?:ity)?\b/iu,
    "multimodal crossmodal multi modal 多模态 跨模态",
  ],
  sample: [/样本|抽样|采样|\bsampl(?:es?|ing)\b/iu, "samples sample sampling 样本 抽样 采样"],
  variance: [/方差|\bvariance\b/iu, "variance 方差"],
  deviation: [/标准差|\bstandard deviations?\b/iu, "standard deviation 标准差"],
  mean: [/均值|平均值|\b(?:means?|averages?)\b/iu, "mean means average 均值 平均值"],
  regression: [/回归|\bregressions?\b/iu, "regression regressions 回归"],
  causality: [/因果|\bcausal(?:ity|ly)?\b/iu, "causal causality 因果"],
  intervention: [/干预|\binterventions?\b/iu, "intervention interventions 干预"],
  controls: [/对照组?|\bcontrol (?:groups?|conditions?|arms?)\b/iu, "control group 对照"],
  experiment: [
    /实验|试验|\b(?:experiments?|experimental|trials?)\b/iu,
    "experiment experiments experimental trial trials 实验 试验",
  ],
  significance: [/显著性?|\bsignifican(?:ce|t(?:ly)?)\b/iu, "significance significant significantly 显著"],
  randomization: [
    /随机化?|\brandom(?:ly|i[sz](?:ed|ation))?\b/iu,
    "random randomized randomised randomization 随机",
  ],
} satisfies Record<string, [RegExp, string]>;
