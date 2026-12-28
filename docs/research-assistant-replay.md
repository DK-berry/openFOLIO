# 科研助手离线实测与回放

评价依据见[先行冻结的规程](research-question-evaluation.md)。本次只测独立模块、空白临时库和公开材料，没有接入调度、UI 或真实模型。此前的[第 0 批记录](research-assistant-v2.md)只反映当时的单元覆盖。

## B1 研究问题归组

**未过门槛。** 没有独立人工评分。即便所有程序归组均合理，主集仍不足 27/30。程序能找到可核对的字面依据，不足以自动判断论文是否真正回答同一问题。

样本固定为 [EMNLP 2024 主会](https://aclanthology.org/volumes/2024.emnlp-main/) 先前选定的 30 篇，另取 6 篇 arXiv 论文。交叉集按哈勃常数测量、风电短期预测、房价预测三个检索主题各取前两条公开结果，属于小型目的抽样。主集用于发现误归组并增补通用反例，不能当盲测。冻结算法后对交叉集跑同一入口，没有按交叉结果改算法。各批再以散列替换全部 ID，反转冻结顺序、调转材料顺序，逐条检查组 ID、理由和原句一致。

|材料|主集归组 / 待核|交叉集归组 / 待核|主集选用正文 / 摘要线索|交叉集选用正文 / 摘要线索|
|---|---|---|---|---|
|真实题名、摘要|6 / 24|0 / 6|0 / 30|0 / 5|
|加项目默认 PDF 解析，pdftotext -layout|6 / 24|0 / 6|0 / 30|0 / 5|
|加阅读器 PDF.js 文本层，首三页|14 / 16|4 / 2|17 / 13|3 / 3|

`groupQuestions` 使用题名、摘要和可用正文，不读人工分组。每个候选句限定 16 至 300 个字符，检查作者目标线索、否定、布局和原文命中。对中英文动词归一，再取与题名有交集的对象短语。同一动作与对象至少有两篇支持才分组。优先更具体的共同短语，无法确认的保留原文线索并归入待核。仅限本地预览，不能把待核线索直接作为推荐理由或任务授权。没有跨论文语义判定、自动翻译或完整的否定推理。

默认路径对双栏文本保守过滤，最终采用的线索全部来自摘要。独立的阅读器层测试提供额外正文线索，不能将它们当作默认路径已经核验过的摘录。两层分数不能相加或择优计入验收。Q5 的个性化代理与多代理对抗训练可能目标不同。Q3 包含研究负面结果的论文，不能从分组推断干预有效。两篇天文学样本用了不同的测量表述，均被保留待核。

|组|程序产生的英文问题|默认解析成员|阅读器层成员|
|---|---|---|---|
|Q1|How can we measure “long context”?|322、948|322、552、924、948|
|Q2|How can we select relevant “evidence”?|178、255|178、255|
|Q3|How can we reduce “Hallucination”?|439、740|105、159、439、740|
|Q4|How can we improve “factuality”?|—|583、887|
|Q5|How can we improve “agents”?|—|281、610|
|Q6|How can we predict “wind power”?|—|2310.02618、2502.11960|
|Q7|How can we predict “house price”?|—|2008.05880、2402.04082|

### 逐篇定位

同一行来自同一份 PDF。摘指来源摘要，p 指物理页。@ 后是应用 `pageText` 归一化后的 UTF-16 起点（从 0 起）和长度。待核①有目标词但没有可确认的共同归属，②有可核对原句但操作或对象不清楚，③缺少合格原句。短引能定位不代表问题归属合理。

|来源|默认解析|阅读器层|PDF SHA-256 前 12 位|
|---|---|---|---|
|[105](https://aclanthology.org/2024.emnlp-main.105/)|待核① 摘@404+111|Q3 p3@0+186|96ce08ad1920|
|[1088](https://aclanthology.org/2024.emnlp-main.1088/)|待核② 摘@0+300|待核① p1@2887+175|5e559dbd43cb|
|[1199](https://aclanthology.org/2024.emnlp-main.1199/)|待核② 摘@216+172|待核② 摘@216+172|7f8b9d36863e|
|[1236](https://aclanthology.org/2024.emnlp-main.1236/)|待核② 摘@626+136|待核① p2@3053+139|66e3b2c6f6d8|
|[1259](https://aclanthology.org/2024.emnlp-main.1259/)|待核① 摘@559+224|待核① 摘@559+224|0a5f3581f839|
|[159](https://aclanthology.org/2024.emnlp-main.159/)|待核② 摘@1158+160|Q3 p2@1799+165|2bb1fc0b469c|
|[178](https://aclanthology.org/2024.emnlp-main.178/)|Q2 摘@486+202|Q2 摘@486+202|48964ee4522c|
|[249](https://aclanthology.org/2024.emnlp-main.249/)|待核② 摘@404+294|待核① p2@2480+225|ee2181b58078|
|[255](https://aclanthology.org/2024.emnlp-main.255/)|Q2 摘@745+64|Q2 摘@745+64|73dea6497253|
|[281](https://aclanthology.org/2024.emnlp-main.281/)|待核② 摘@226+223|Q5 p3@3724+134|7f3e285bf5a3|
|[321](https://aclanthology.org/2024.emnlp-main.321/)|待核② 摘@426+142|待核① p2@1830+108|bdbc4967483f|
|[322](https://aclanthology.org/2024.emnlp-main.322/)|Q1 摘@435+160|Q1 摘@435+160|74c4b25053c6|
|[347](https://aclanthology.org/2024.emnlp-main.347/)|待核① 摘@1099+168|待核① p2@2350+155|441a57279588|
|[353](https://aclanthology.org/2024.emnlp-main.353/)|待核① 摘@756+190|待核① p2@1017+256|6e8f1278e222|
|[439](https://aclanthology.org/2024.emnlp-main.439/)|Q3 摘@758+145|Q3 摘@758+145|36901de4543b|
|[527](https://aclanthology.org/2024.emnlp-main.527/)|待核② 摘@313+244|待核① p2@1876+96|97900f549025|
|[552](https://aclanthology.org/2024.emnlp-main.552/)|待核① 摘@887+140|Q1 p2@2699+142|843eced44817|
|[58](https://aclanthology.org/2024.emnlp-main.58/)|待核② 摘@297+171|待核② 摘@297+171|be09cab66607|
|[583](https://aclanthology.org/2024.emnlp-main.583/)|待核② 摘@619+207|Q4 p2@2322+91|95344c4325b0|
|[610](https://aclanthology.org/2024.emnlp-main.610/)|待核① 摘@492+121|Q5 p2@1969+291|4068bb81a4bc|
|[740](https://aclanthology.org/2024.emnlp-main.740/)|Q3 摘@1222+265|Q3 摘@1222+265|cf4558f16df1|
|[751](https://aclanthology.org/2024.emnlp-main.751/)|待核① 摘@978+186|待核① 摘@978+186|03a8577ebb81|
|[813](https://aclanthology.org/2024.emnlp-main.813/)|待核① 摘@664+170|待核① 摘@664+170|851af70dadc3|
|[887](https://aclanthology.org/2024.emnlp-main.887/)|待核① 摘@962+251|Q4 摘@962+251|61e830fd60b1|
|[922](https://aclanthology.org/2024.emnlp-main.922/)|待核② 摘@0+153|待核① p2@226+285|352452fdcc7b|
|[924](https://aclanthology.org/2024.emnlp-main.924/)|待核① 摘@568+118|Q1 p2@145+187|3a43377fb412|
|[943](https://aclanthology.org/2024.emnlp-main.943/)|待核① 摘@232+153|待核① 摘@232+153|46e981acfd34|
|[948](https://aclanthology.org/2024.emnlp-main.948/)|Q1 摘@0+230|Q1 摘@0+230|b55057d431da|
|[981](https://aclanthology.org/2024.emnlp-main.981/)|待核① 摘@528+112|待核① p2@0+95|045d0bf27124|
|[993](https://aclanthology.org/2024.emnlp-main.993/)|待核① 摘@821+214|待核① p2@1446+148|3ec7e2767307|
|[1710.05835](https://arxiv.org/abs/1710.05835)|待核② 摘@1002+201|待核① p3@2894+98|092484465d79|
|[1806.10596](https://arxiv.org/abs/1806.10596)|待核② 摘@1389+167|待核② 摘@1389+167|01a8c38a377b|
|[2008.05880](https://arxiv.org/abs/2008.05880)|待核② 摘@0+87|Q7 p1@5119+115|c74cda9e22f3|
|[2310.02618](https://arxiv.org/abs/2310.02618)|待核③|Q6 p2@1122+181|2680d9c85112|
|[2402.04082](https://arxiv.org/abs/2402.04082)|待核① 摘@429+200|Q7 摘@429+200|8a635bf5581c|
|[2502.11960](https://arxiv.org/abs/2502.11960)|待核① 摘@0+170|Q6 摘@0+170|dd759047cdab|

### 已定位的页数偏差

[1199](https://aclanthology.org/2024.emnlp-main.1199.pdf#page=8) 的 PDF.js 和 pdfinfo 均报 10 页，项目默认解析得到 12 段。逐页运行 pdftotext 26.06.0，第 8 页输出含 3 个换页符，对应全量输出拆分后的第 8 至 10 段，物理第 9、10 页对应第 11、12 段。`src/server/pipeline/pdf.ts` 的 tryPdftotext 按换页符分割，publishPaperPdf 在有文本时写入 parsed.pageCount。现阶段保留该问题。后续须比对物理页数，遇到不一致时逐页重提取或停用该版页码。本条不是下列五篇原页样本之一。

## B2 五个真实原页

`tests/replay/steward-pages.ts` 在全新临时 SQLite 裸库串行执行 storeAndParsePaperPdf、material、verifyAttachment、verifyEvidence，再用真实 PDF.js 页面执行 readPageText、citationRects 和 readContext。每条都定位到一个非空矩形，并返回匹配上下文。按矩形裁看原页文字，五处均可读。每篇末页作为固定错页对照，核验和定位均拒绝。另测伪造短引、缺来源、用另一份真实 PDF 替换第一篇附件，旧引用未通过。只提供三篇有效材料时推荐 3 篇，缺口 2。未操作浏览器、未测 UI 点击、失效导出或推荐理由的语义支持。

|原页|已核短引|同一短引全部命中页|错页对照|指定页准确定位|
|---|---|---|---|---|
|[178 第 2 页](https://aclanthology.org/2024.emnlp-main.178.pdf#page=2)|helpful in addressing the user input|2|15|是|
|[527 第 2 页](https://aclanthology.org/2024.emnlp-main.527.pdf#page=2)|context influence, and semantic alignment|1、2|17|是|
|[943 第 2 页](https://aclanthology.org/2024.emnlp-main.943.pdf#page=2)|changes in context affect its decisions|2|12|是|
|[924 第 3 页](https://aclanthology.org/2024.emnlp-main.924.pdf#page=3)|the minimal quantity of information|3|11|是|
|[159 第 2 页](https://aclanthology.org/2024.emnlp-main.159.pdf#page=2)|little to no effect on object|1、2|15|是|

最初把前一页当作错页时，527 的原句在第 1 页也确实存在。复核所有页后发现 159 也一样。未提供指定页时这两条不能仅凭短引唯一回查。应保留工单绑定的来源版本、物理页和上下文，不可把同文异页当成用户批准的原位置。

### B2 修正后复核

[1199 原件](https://aclanthology.org/2024.emnlp-main.1199.pdf#page=8) 的 SHA-256 为 `7f8b9d36863e0f46bb57a9fafdfa3cf1f203e33798ae8f08b3c4c88af2fc044d`。pdfinfo 与 PDF.js 均为 10 个物理页。修正前临时库写入 12 页，第 8 页单独用 pdftotext -layout 提取时有 3 个分页符。表 6、表 7 和参考文献所在的物理第 8、9、10 页分别从原件取短引，见 tests/replay/steward-pages.ts。

新解析用物理页树校准总数。Poppler 结果不一致时，仅对有歧义的页段串行二分，到单页时只去掉末尾的结构分页符。初次读取和重读合计至多 17 次、25 MiB 标准输出和 20 秒。缺页、乱序的外部解析结果及多页整文 Markdown 不再补造页号。回退使用限额内的本地 PDF.js 物理页，不按 PDF 对象排列猜页。无法取得可靠文本时保留已确认的物理页数与空文本，标记 needs_review，阅读器和上下文拒绝用其举证。有效的纯空白页仍占据原位。未接通或评测外部解析服务。

两条本地路径各独立复核上表 5 处及新增 3 处。指定页的文本、原附件、几何位置及上下文均命中。页内同句重复且无定位上下文时拒绝，异页同文需要明确原页。verifyEvidence 只校验快照和本地材料，采纳正文前还须对当前库记录调用 confirmPhysicalQuote，按原件摘要和物理页单独查验。模拟旧缓存的第 11 段误指第 9 页时，后一步返回 needs_review。原件超过物理页复核上限 8 MiB、已替换或不可读时同样待核。旧缓存不回写，其他仅消费旧缓存的功能仍需另验。

复验第二条路径时可在独立测试进程内用绝对 Node 路径及空 PATH 运行同一页码脚本。该脚本在临时库按 v0.14 接口替换测试附件。与 v0.15 的 b466f8a 合流时须保留 checkReplacement 和事务复验，并让测试显式传入替换前观测的 replacementToken。生产上传及替换授权未在此更改。

## X4 隔离记忆

`tests/unit/research-assistant/memory.test.ts` 通过实际 memory-api、memoryState、researchContext 和两个空白临时库验证。提议接受前未生效，接受后生效，禁用后重开库仍从上下文排除且可见为禁用，旧版本修改返回 409。删除后立即从查询、导出和系统偏好消失。失效的文库会话标识返回 403，另一库用原 ID 撤销返回 409。同库 6000 ms 可撤销，重复撤销或 6001 ms 已过期返回 409，刷新 memoryState 后软删行不再存在。重启范围是关闭并重新打开数据库。

**4a70fb4 的旧会话回注未通过。** 请求构造使用注入的本地截获函数，只检查序列化内容，返回 503，不联系任何端点。删除后开启新会话不含测试标记，同一旧会话的用户消息仍带该标记。createSteward 读取最近 25 条用户与助手消息，researchContext 只过滤独立偏好。保留一项 `it.fails` 回归断言。修复后应移除标记，验收旧消息可查看但不再向后续推理提供已删偏好。需要定义旧消息、已接受建议、缓存和记忆之间的来源关系，或让新科研工单仅使用显式上下文。禁用和删除的版本前置、复制库中的同 ID 冲突、进程级重启、备份及冷却数据清理仍需独立验收。

### X4 后续修正及边界

记忆页承诺暂停使用、忘记和短时撤销，预览的是发给 AI 的记忆摘要。忘记不删除聊天、原文、独立的研究方向或资料。memory-api 在本库标记 deleted_at，memoryState 在超过 6000 ms 后可清理该行。researchContext 每次读取本库已接受、启用且未删除的来源。同文不同源独立生效。历史表没有偏好片段标识，建议表只记录 accepted_memory_id，没有原消息位置。不能在清理后从文本相等推断身份。

新请求由 stewardHistory 投影最近 25 条消息。历史中的明确记忆指令、偏好声明、可识别的偏好回显与本窗口中声明的独立原样复述均不再作为第二个偏好来源。有效偏好仍由当前库的系统上下文提供。当前消息按 ID 原样保留，聊天记录不改写。按句和分号分开处理，保护 Markdown 引文、缩进和围栏代码，避免在普通正文中匹配替换。对缺少来源的旧消息，这是有限的中英文启发式边界，可能漏掉隐式改写、跨句转述、引用中的自述，也可能略去相似措辞的普通声明。未承诺清除所有同文、其他缓存、备份或已经发出的请求。

将旧预期失败改成普通回归，并用假传输检查首轮实际请求和历史。在独立子进程中重开已清理的临时库，验证仍可打开旧聊天且请求不带可识别的已删偏好。后续需由 v0.15 合流方规划按库保存消息片段、来源种类和 ID、版本与派生引用的对应关系，绑定原消息版本，读取时校验来源存在及生效状态。删除后只留不可逆的关联标识，避免再存偏好副本。未在本批增加迁移或回填旧记录。

## 离线复验

先由公开来源准备只读缓存，测试本身不抓取资料。主集 `acl.json`、交叉集 `cross.json` 均为 JSON 数组。每行包含字符串 id、title、abstract，主集另需 doi。用上表中的条目号作 id。主集从 ACL 论文集页面取对应链接文本和 abstract 卡片内段落，移除标签、解码 HTML 实体、折叠空白。交叉集用 arXiv 题名和摘要区，去掉 Title 和 Abstract 标签。PDF 使用同页公开链接，文件名为 id 加 .pdf。数据、PDF 及临时数据库都不纳入提交。若原站更新，先对照文件摘要再比较结果。

使用项目锁定的依赖和独立 HOME、TMPDIR、FOLIO_DATA_DIR。以下命令在仓库根执行，OA_CACHE 指向已准备的缓存。Node 加载器来自当前锁文件中的 tsx。解析使用 pdftotext 26.06.0 和 pdfjs-dist 6.5.438，其他环境应核对实际采用的解析器。

```sh
for corpus in acl cross
do
  for layer in metadata parsed reader
  do
    node --require tsx/cjs tests/replay/steward-questions.ts "$OA_CACHE" "$corpus" "$layer"
  done
done
node --require tsx/cjs tests/replay/steward-pages.ts "$OA_CACHE"
node_modules/.bin/vitest run --maxWorkers=1 --no-file-parallelism tests/unit/research-assistant
```

每次回放输出机器记录，含来源摘要值、提取片段偏移和摘要值、组及待核原因。承载摘录的完整正文不写入记录。X4 修正后使用普通回归断言。组名本地化仅限自动生成的模板，原文术语不翻写。
