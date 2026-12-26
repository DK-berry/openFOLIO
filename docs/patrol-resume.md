# 最新文献巡检的分项恢复

当部分来源无法连接或模型评分缺失时，可以在进度横幅或「会议与期刊」的巡检卡片中选择「补跑未完成项」。如果要检查上游刚更新的内容，选「重新巡检全部」。重连进度只读取任务状态。

## 调用量对照

基线为公开版 [6b890f7](https://github.com/DK-berry/openFOLIO/commit/6b890f71dd5f32abe8e3f792580865e789a9ec23)。使用独立 SQLite 和 10 个模拟自定义来源，每个来源成功时返回一篇不同论文。下表的加号区分首轮与补跑。论文篇次按提交给模型的候选数计算，含未收到响应的批次。

| 场景 | 基线来源调用 | 改后来源调用 | 基线模型批次 / 篇次 | 改后模型批次 / 篇次 | 改后论文结果 |
| --- | --- | --- | --- | --- | --- |
| 同时触发 20 次，来源 1、4、7 失败，重开库手动补跑 | 10 + 10 | 10 + 3 | 0 / 0 | 0 / 0 | 两版首轮均合并为 1 个任务，先入库 7 篇，再新增 3 篇 |
| 同样故障，由定时计划发起 | 10 + 0 | 10 + 3 | 0 / 0 | 0 / 0 | 基线停在 7 篇，改后补齐 10 篇。下一时段另抓 10 个来源 |
| 9 个完成、1 个挂起，租约过期后接管 | 10 + 10 | 10 + 1 | 0 / 0 | 0 / 0 | 10 篇，迟到的写入无效 |
| 10 篇分成 3、3、3、1，第 2 批断线，重开库 | 10 + 10 | 10 + 0 | 4 + 4 / 20 | 4 + 1 / 13 | 复用 7 篇模型评分，只补 3 篇。符合条件时更新本轮的规则卡片 |

生产构建在本地独立进程运行，Chromium 在 1280 像素宽度发起任务，断开进度轮询，重启后重连，再于 390 像素宽度查看错误并点击补跑。另以 20 次并发 HTTP 触发同一任务，9 个来源完成后强杀服务，重开同一临时库，待原租约自然过期后只重抓第 10 个。模拟模型第 2 批断线时，重启后从新窗口的巡检卡片补回 3 篇评分，旧窗口刷新后能跟随后继任务。小屏点击「重新巡检全部」则重新访问全部 10 个来源。浏览器测试还包含一个返回空集的关注学者逻辑源，表中仅统计自定义来源。实际 OpenAlex 可把多个来源合并为一次请求，关注学者也可能分批请求。

单测另外覆盖以下情况。

- 已成功的 9 份来源结果中，删除、改写和过期各一份，连同原失败项只补 4 个。若仍有 1 个失败，下次只补 1 个。无效 JSON 和被调换的评分也会单独失效。
- 同一 DOI 补入更完整的摘要，原有 9 篇中复用 8 篇评分，重评 1 篇。30 篇通过初筛时只选前 20 篇送评，补跑仍限于重排后的前 20 篇。
- 日期、来源配置、方向、画像、记忆、发现模式、模型、服务地址或可用性变化后，原 10 个来源全部重新采集。重启前新增来源时重建计划，11 个来源各采集一次。请求上限或范围不同的活动任务分开排队。
- 已收藏、忽略、暂缓或手工编辑过的记录保留原值。对没有启用方向的跨学科发现模式，仍执行原有准入、分散排序和每日 20 篇限制。

## 协议与边界

- `POST /api/patrol/trigger` 接续所跟踪的未完成巡检，`?fresh=1` 明确要求新一轮。普通 `POST /api/radar/sync` 启动独立请求。等价活动任务仍按原队列去重。成功后的下一轮、定时新时段都重新采集。
- `POST /api/jobs/{id}/retry` 只接续可重试的异步最新巡检，沿用原请求范围。如果已创建后继任务，重复点击返回后继票据。客户端从 `GET /api/jobs/{id}` 读取进度，按 `continuedBy` 跟随新任务。历史补档的年度、分片、分页收据与同步直传保持原流程。放榜观察等独立排程沿用各自的状态和时段。
- 开始巡检和补跑接口只接受本机应用请求。入队时另存请求摘要，接管和补跑时先核对请求，再按当前设置重建计划。排队期间更改配置后仍能跟随原任务找到后继任务。损坏的请求不会自动扩大为全部来源，旧版没有请求摘要的任务只在记录的来源和方向范围内恢复。指定方向全部停用后不会切为跨学科发现。
- 标题相同的论文有不同 arXiv 编号或不同出版 DOI 时分别保留。模拟首批两篇、补跑新增一篇、下一轮新增一篇，四篇在当前库中都有独立记录。
- 少数来源失败、部分页面或规则兜底允许先发布有效子集，可能返回 `status=succeeded, partial=true`。大面积失败或断网熔断仍可返回 `failed`。部分完成不计入完整成功时间，也不封存定时时段。联网预检失败等待 5 分钟，定时失败或部分完成等待 15 分钟，同一时段最多自动补跑 3 次。取消后该时段不再自动重开。
- `remainingVenues` 包括未启动和不完整的来源，`failedVenues` 只列已报告的失败。`remainingScores` 按前 20 篇中缺模型评分的论文计数。规则模式未启用模型时该数为零。`reusedVenues` 和 `reusedScores` 表示复用量。`scanned` 和 `scored` 包含重建的数据，`inserted` 和 `updated` 表示本次写入量。
- 同一任务接管或失败链内复用。输入摘要覆盖上海日期、规范化请求、来源计划及白名单、启用方向、发现模式、有效画像和记忆、关注学者、评分模型与路由。筛选或评分规则改变时需更新 `latest-v2`。评分另绑定合并后的标题、摘要、论文标识、来源及学者证据。发布前再次核对输入。上游静默改稿、同名模型更新或单纯凭证轮换可能无法识别，可主动重开一轮。
- 有效空集也属于成功。SQLite 的 `v3_cache` 保存结果并校验作用域、结构、摘要和期限。每次写入都在同一事务核对租约及尝试次数。完整成功或取消后清理该轮，遗留项 24 小时后过期。规则卡片只有在本轮创建、仍为 `new`、没有 AI 文案且存储内容与原始记录一致时才能补入评分。补跑不撤回已发布结果，也不挤占名额。
- 外部服务可能已经处理请求，但本地尚未提交结果。这个窗口、未完成批次及过期或失效的结果都可能导致再次调用和计费。上述统计使用模拟传输，未测真实费用、限流、磁盘物理损坏、跨设备并发或签名桌面安装包。

## 设计参考

对照以下固定版本的一手实现或测试及其许可。实现使用现有 SQLite 和本地执行器，没有引入这些项目的代码或运行依赖。

| 项目与许可 | 实现或测试 | 本项目的选择 |
| --- | --- | --- |
| LangGraph · [MIT](https://github.com/langchain-ai/langgraph/blob/b792412387b682fae4e5468f39e197d6bafccd52/LICENSE) | [把已成功节点的输出重新放入任务](https://github.com/langchain-ai/langgraph/blob/b792412387b682fae4e5468f39e197d6bafccd52/libs/langgraph/langgraph/pregel/_loop.py#L870-L890) | 采集结果和模型评分分别保存，补跑时重建候选集。 |
| BullMQ · [MIT](https://github.com/taskforcesh/bullmq/blob/6a251fa2018d0c6b2a4245adf109d0a854dfe4d4/LICENSE) | [提交时检查去重键和关联任务](https://github.com/taskforcesh/bullmq/blob/6a251fa2018d0c6b2a4245adf109d0a854dfe4d4/src/commands/includes/deduplicateJobWithoutReplace.lua#L1-L40) | 在原有 SQLite 写事务内复用活动任务，下一轮不受固定去重窗口限制。 |
| Temporal Go SDK · [MIT](https://github.com/temporalio/sdk-go/blob/291fbda94e3a1c34f4f2850bc9efb490f783ce6a/LICENSE) | [测试连续上报心跳时的合并行为](https://github.com/temporalio/sdk-go/blob/291fbda94e3a1c34f4f2850bc9efb490f783ce6a/internal/activity_test.go#L144-L172) | 心跳用于租约，另存实际输出才能判断恢复范围。 |
| Airflow · [Apache-2.0](https://github.com/apache/airflow/blob/efc5542fb6f026f4d302945b074145fdf7bd4e6f/LICENSE) | [only_failed 也选择上游失败的任务](https://github.com/apache/airflow/blob/efc5542fb6f026f4d302945b074145fdf7bd4e6f/airflow-core/src/airflow/serialization/definitions/dag.py#L1359-L1370) | 按完整计划减去有效结果，覆盖熔断后尚未发出的请求。 |
| Syncthing · [MPL-2.0](https://github.com/syncthing/syncthing/blob/3875bc41607eb4843d7d95deb607ac5fe5d6efde/LICENSE) | [在有限缓冲区上按订阅序号取事件](https://github.com/syncthing/syncthing/blob/3875bc41607eb4843d7d95deb607ac5fe5d6efde/lib/events/events.go#L499-L519) | 重新连接时按任务 ID 读快照，跟随后继任务。 |
| Nextflow · [Apache-2.0](https://github.com/nextflow-io/nextflow/blob/6d576f3581659ecc05f416636fcc40e7d9772bf2/COPYING) | [检查退出码、上下文和输出文件](https://github.com/nextflow-io/nextflow/blob/6d576f3581659ecc05f416636fcc40e7d9772bf2/modules/nextflow/src/main/groovy/nextflow/processor/TaskProcessor.groovy#L1010-L1084) | 命中键后还需检查结果结构、校验值和有效期。 |
| restic · [BSD-2-Clause](https://github.com/restic/restic/blob/c1812b9fb6f13c8ca8ba9edc47af12fb32da57ca/LICENSE) | [文件属性未变时仍检查内容块是否完整](https://github.com/restic/restic/blob/c1812b9fb6f13c8ca8ba9edc47af12fb32da57ca/internal/archiver/archiver.go#L529-L561) | 对候选证据和输出分别计算摘要，缺失时只补对应项。 |

## 复验

使用 Node.js 25.8.1、Next.js 16.5.1 和本机 Playwright Chromium 复验。全库 70 个单测文件共 924 项通过，含本次新增的 32 项。按锁文件安装依赖后可运行以下命令。巡检单测与浏览器脚本使用临时目录。浏览器脚本只启动本地独立服务，使用模拟上游并关闭常驻调度器，重启后由触发接口唤醒队列。

```sh
npm test -- tests/unit/patrol-resume.test.ts
npm test -- --maxWorkers=2
npm run typecheck
npm run lint
npm run check:neutral
npm run build
node tests/e2e/patrol-resume.mjs
```
