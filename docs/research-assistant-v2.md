# 科研助手 V2 本地契约与验收样例

这批新增模块独立于现有入口。它们接收数据、返回预览或拟执行的动作，没有连接 HTTP、数据库、调度器、桌面 UI、模型、消息发送或记忆。所有示例仅用于离线回放。基线是公开版 v0.14.0 的 `fbbf1c2593e59ae4ec1c4ea7a1e511685077c4f6`。

## 入口与协议

|拟传入的 X-Folio-Work|创建|决定与读取|
|---|---|---|
|缺省或 `1`|沿用 `work/store.createRequest` 的 evidence_table 和 delta_digest、原指纹和预算默认值。最多 12 篇、3 列|沿用 `decisionRequest` 的空选择限制和 WorkItemSnapshotV1。列表仍只含 V1|
|`2`|严格校验 v=2 且仅接受 field_watch 或 reading_plan，拒绝私带文库、模型权限、预算和内部子工单|服务端先核对持久化版本和当前库，再分派 researchDecision。详情用 researchSnapshot，进度用 researchEvent|
|其他|workProtocol 抛出 UNSUPPORTED_WORK_VERSION|拒绝自动降级或执行未知工单|

仅 `src/server/research/assistant/protocol.ts` 直接导入旧工单解析器。客户端只需 `src/shared/research-{assistant,decisions,work}-v2.ts`。已有 v7 聊天流和 V1 工单路由未改。未来适配器必须从本地会话、当前物理库和服务端记录确定所有权，不能把请求头、ID、摘要或模型文字当作授权。

两条示例均可由 `researchIntent(message, zone)` 生成预览后补入 requestId。中英文模板和反例见 `tests/unit/research-assistant/intent.test.ts`。

```jsonl
{"v":2,"requestId":"req-a","template":"field_watch","spec":{"topic":"图检索","zone":"Asia/Shanghai","termMonths":null,"publicationWindow":"last_6_months","localTime":"17:00","includeExisting":true,"weekday":5,"skipRead":true,"sourceMode":"local"}}
{"v":2,"requestId":"req-b","template":"reading_plan","spec":{"limit":30,"order":"saved_desc","groupBy":"question","recommendCount":5}}
```

|原话|termMonths|publicationWindow|
|---|---|---|
|近半年发表|null|last_6_months|
|持续关注半年|6|any|
|近半年发表，持续关注半年|6|last_6_months|
|限定半年|同卡澄清|同卡澄清|

传入用户设备的 `Intl.DateTimeFormat().resolvedOptions().timeZone`，同机运行可用缺省值。卡片显式显示 IANA 时区、周五当地时间（默认 17:00，可改 HH:mm）、期限、论文窗口、是否包含启用前已有条目。入口对近半年发表默认包含已有条目，纯新增关注默认仅看启用后的条目。含糊时返回 needsReview，保留已明确字段，补全后重新校验。模板匹配有限，未命中留给原聊天。

## 纯函数与接入方

下列函数位于 `src/server/research/assistant/`。只有本地适配器可以提供标成可信的数据。前端提交的意图、候选、引文、编辑和决定逐一校验。

1. **领域预览与交付**。用 `watchCalendar` 得到 firstDay，再把该日期、本库投影、来源覆盖度和稳定的拟生效时刻交给 `watchPreview`。同一次确认复查使用同一个拟生效时刻。如果已错过首期，重算预览。方向必须启用，变更 revision 使旧预览无效。主题按题名和摘要字面匹配。coverage 为 complete、partial 或 failed，只有完整且无命中才称为空周。适配器负责按原周五的截止时刻截取候选、提供全库已读关联和当前规则的 baseline、delivered 历史。使用 `previewField` 在冻结和交付前各查一次。按库内 ID、明确雷达关联、规范 DOI/arXiv 合并，冲突进入待核。归档与已读分开排除，在读保留。不同 DOI 不能仅凭同题合并。
2. **周历**。规则期限从生效时刻起加六个本地日历月，右端不含。论文窗口按原定周五回退六个日历月，首尾日期均含。月末夹到目标月最后一天。年月精度跨边界归 unknown。使用真实原始精度，不把补出的 1 日当事实。DST 空缺按实际偏移量向后顺延，重叠选首次。把毫秒数注入 `dueFriday`，只补最近漏期，coalesced 表示额外合并的期数。持久层须将 [物理库, 规则, 当地周五日期] 唯一认领、推进 claimedThrough、创建子工单放入同一事务。恢复暂停规则时由适配器跳过暂停期。已取消、暂停和到期均无提案。
3. **收藏与依据**。在同一事务按收藏时间降序及 ID 升序取最新 30 条，向 `freezeRecent` 提供 `work/evidence.revision`。重开用 `restoreRecent` 检查库、顺序和摘要，不重新取最新收藏。适配器从 `work/evidence.material` 和已核验的附件产生 LocalMaterial。只有 `readerPages` 通过的解析页可供引用，页码从 1 开始。摘要禁止带页码。每次编辑、撤销和确认前重新加载材料，执行 `recommend`。每篇恰有一个主问题，候选在冻结集合内，通过库、版本、PDF 摘要值、页码及 `pageText/quoteIndex` 核对。该检查只证明短引位置，不证明自然语言结论。问题划分由上游提供。按有正文、覆盖新问题、未读或在读、冻结顺序依次优先，同一作品只占一个名额。可设 requirePdf 排除摘要。返回 picks、shortfall 和仅供服务端使用的 sources。
4. **编辑与授权**。把用户本地日期和 planRev 传给 `createDraft`，从下一工作日起排期，默认只跳过双休日。服务端保留旧版和编辑回执。按 `editDraft` 原子执行 move、update、replace、rename、regroup。换文重绑依据和目标，清空旧备注。`undoEdit` 只回退匹配当前摘要的编辑并递增 draftRev。草稿编辑不产生阅读任务。卡片可直接查看草稿，仅在启用规则或加入所选行时分别确认一次。
5. **确认与撤销**。用当前任务投影执行 `planPreview`，已有同篇 open 阅读任务沿用。预览返回 impact 和 binding。服务器加上 gateId、revision、itemId、planRev、state 和 expiresAt，内部另存 libraryScope。前端仅提交决定和行 ID。`decide` 复查当前版本、有效期、范围摘要、可选行及回执，同一已提交请求返回 none。可信入口须在同一写事务内重新校验、消费许可、写所选业务项、事件和回执。撤销只给 `planTaskUndo` 传本库、同工单、服务端保存且未消费的回执，stamp 由持久任务全部字段生成。仅对本次创建且仍开放、版本和指纹都未变的任务返回可删除 ID。实际条件删除、回执重放及并发控制属于持久层。
6. **状态**。`readSnapshot` 不返回已过期决定。事件只含白名单键、计数和不透明 ID。适配器按 (itemId, seq) 去重，游标失效时读取一致快照和 latestSeq。错误按 researchFailure 返回本地化键，输入校验错误映射为 INVALID_INPUT，冲突需刷新，只有 BUSY 可自动重试。不可向客户端转发原始异常、论文正文、私人路径或工具输入。

下列 JSONL 展示换文、决定、进度和失效错误。决定中的摘要仅为格式占位，实际必须来自当前 gate。完整可执行的样例在 `decision.test.ts`、`draft.test.ts`、`events.test.ts` 和 `protocol.test.ts`。

```jsonl
{"requestId":"edit-1","planRev":1,"expectedDraftRev":1,"ops":[{"op":"replace","rowId":"row1","paperId":"58"},{"op":"update","rowId":"row1","dueDate":"2025-04-16"}]}
{"requestId":"apply-1","gateId":"g-b","revision":2,"planRev":1,"draftRev":2,"choice":"apply_selected","selectedIds":["row1","row3"],"previewDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
{"v":2,"seq":42,"itemId":"w-b","kind":"draft_ready","planRev":1,"draftRev":1,"at":"2025-04-04T09:02:00Z","messageKey":"work.planReady","params":{"selected":30,"recommended":5,"missing":0},"refs":{"artifactId":"a-b"}}
{"error":{"code":"SOURCE_CHANGED","messageKey":"work.sourceChanged","retryable":false,"currentRevision":3}}
```

## 样本与验收边界

`tests/unit/research-assistant/sample.ts` 对应 [EMNLP 2024 主会论文集](https://aclanthology.org/volumes/2024.emnlp-main/) 的 30 个条目标识，核对锚点为 [178 第 2 页](https://aclanthology.org/2024.emnlp-main.178.pdf#page=2)、[527 第 2 页](https://aclanthology.org/2024.emnlp-main.527.pdf#page=2)、[943 第 2 页](https://aclanthology.org/2024.emnlp-main.943.pdf#page=2)、[924 第 3 页](https://aclanthology.org/2024.emnlp-main.924.pdf#page=3)、[159 第 2 页](https://aclanthology.org/2024.emnlp-main.159.pdf#page=2)。保留短引和物理页码，标题占位、页文本容器、收藏时间、哈希、任务和方向均为合成数据。问题分组是人工输入。测试无需网络、完整 PDF 或用户库。

以下 13 项均尚未完成端到端验收。左侧列出单元测试的具体边界，不能据此宣称已交付后台服务。

|编号|本批单元覆盖|合流后还要验收|
|---|---|---|
|A1 周历|上海 2025-01-31 16:00 至 07-31 16:00，26 个当地周五唯一提案，末期 07-25。覆盖跨年、闰年二月、DST 空缺与重叠|两个连接并发认领和真实唤醒|
|A2 范围与已读|30 条标识混入雷达别名后只剩 178、527，发布前改已读只剩 178。改题名不重复投递|实际方向关联、全库状态重查和交付账落库|
|A3 窗口|2024-11 在 2025-04-04 入窗、05-02 待核、06-06 出窗，精确下界包含|真实来源日期精度及历史补日回归|
|A4 漏跑|漏三期只提议一次，合并两期。取消、到期、暂停不跑。区分失败和空周，保留 215 个候选|晚到项目截止、分页、暂停后恢复、失败重试和实际投递|
|A5 来源变化|变更方向版本使摘要变化，方向失效拒绝，旧决定与取消状态不通过|启用后自动暂停、不改变普通订阅和全局周报|
|B1 冻结与分组|0、3、29、30、31 条、同时间破平局、回放校验、主组覆盖和去重|离线问题提取、自动分组，人工复核至少 27/30 合理|
|B2 原页|5 处短引通过既有 readerPages 的合成解析对象，换页、版本和所有权错配拒绝。删减材料后仅 3/5|真实附件解析、原页跳转、理由语义、失效同步至详情和导出|
|B3 编辑撤销|改期、换文、移组、改名、撤销、旧版冲突。5 行拟新增 4 沿用 1，改动和完成各 1 项后仅 2 项可撤|跨窗口保存、重启、批写原子性、条件删除与重复撤销回执|
|X1 权限|错库、过期、越界选择、重复行、未知字段和自由文本授权被拒|真实双库切换、复制副本冻结和外发计数|
|X2 恢复|周次键、快照摘要、回执重放和事件结构|注入断电、旧租约、重放游标和未知用量的事务恢复|
|X3 双语与模型|中文和英文模板、仅本地的无模型计算、消息键约束|UI 与导出翻译、预算和双角色路由、无模型完整流程|
|X4 删除记忆|无新增单测，本批无记忆读写接口|禁用、删除、6 秒撤销、重启和旧会话回注|
|X5 代际|只测旧请求、旧决定限制和版本协商，未做迁移测试|真实 v0.15 样本、双 journal、升级中断、备份恢复和配套回退|

## 移植与复核

先在已验收的 v0.15 上核对 `shared/domain`、`identifiers`、`reader-source`、`work/store`、`work/evidence` 与 `research-tasks`。如 v0.15 已有对应功能，复用现有实现并保留行为测试。后续接口分工按以下顺序推进。

1. 存储负责人核实实际 journal、代际、库会话、复制冻结、租约、事件和回执。先回归 V1，未通过升级回退前不切换真实库。
2. 取证负责人统一身份、原始日期精度和附件页面验证，提供只读材料投影。领域分支仅接调度、补跑和交付账，阅读计划分支仅接问题提取、草稿持久化和任务写入。
3. Steward 负责人对接中英文同卡预览、授权、历史、记忆删除。路由负责人独立验证本地默认、可选模型限额和外发许可。最后在隔离库逐项完成上表。

复验命令使用项目锁定依赖，测试时应将 HOME、临时目录、缓存和数据目录指向独立的空目录。

```sh
npm run typecheck
node_modules/.bin/eslint --max-warnings=0 src/server/research/assistant src/shared/research-*-v2.ts tests/unit/research-assistant
TZ=Asia/Shanghai node_modules/.bin/vitest run tests/unit/research-assistant
TZ=America/New_York node_modules/.bin/vitest run tests/unit/research-assistant
```
