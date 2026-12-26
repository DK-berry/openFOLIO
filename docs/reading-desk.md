# 继续阅读与手边

精读把位置留在本机。手边只收用户明确放入的内容。可以从待审阅或文库放入整篇，在精读中放入当前页，也可以用 PDF 选区旁的「放到手边」。刷流和列表里的这一步不会收藏论文、修改星级或分拣。

侧栏「继续阅读」直达最近主动翻阅的论文。小屏、收起侧栏后和精读时可从顶栏打开手边。在连读中展开上下文，点「回到原文」可以核对单页及选区，点「返回连读」回到同一段。上移、下移和移除只改引用，最近一次移除可当场撤销。演示按当前顺序展示有效条目。选段只显示明选的文字，整页会显示该页本身，整篇只显示题名与出处。请在当面讲解前检查所选内容，原 PDF 页面本身可能含有署名等信息。退出后回到原处。

演示在独立的本机页面 `/present` 打开。刷新、前进后退、切到后台、断线重连、按 Esc 或在同一标签页打开其他工作区页面后，画面暂停。演示期间即使临时存储失效，当前窗口也会保留遮罩和退出入口。点「继续演示」重新核对当前材料，点「退出演示」才返回个人界面。原件失效时停止展示。如果文库已经切换，退出回到待审阅，不会沿用上一库的论文编号。

## 从真实产品到本地阅读

下列项目用于理解行为和失败情形。代码、图标、文案和样式独立实现，未引入上游组件或依赖。许可链接指向相应仓库或实现文件，文档仅作阅读参考。

| 一手材料 | 采用与取舍 | 核对的许可 |
| --- | --- | --- |
| [Home Assistant 的首页](https://www.home-assistant.io/dashboards/dashboards/) | 明确留下的内容有固定入口。待审阅仍是首屏，巡检建议不会挤掉手边。 | [前端 Apache-2.0](https://github.com/home-assistant/frontend/blob/dev/LICENSE.md) |
| [Krita 随手调色板](https://docs.krita.org/en/reference_manual/popup-palette.html) | 在选择原句的位置复用选区工具，不引入额外工具层或快捷键。 | [调色板实现 LGPL-2.0-only](https://github.com/KDE/krita/blob/master/libs/ui/kis_popup_palette.cpp) |
| [Navidrome 队列错位报告](https://github.com/navidrome/navidrome/issues/6297) | 把删去前一项作为回归用例。连读停留项用独立标识，顺序单独保存。 | [GPL v3](https://github.com/navidrome/navidrome/blob/master/LICENSE) |
| [Zed 多文件片段](https://zed.dev/docs/multibuffers)及[锚点实现](https://github.com/zed-industries/zed/blob/main/crates/multi_buffer/src/multi_buffer.rs) | 选段组成连续阅读面。按需取上下文，原 PDF 保持只读。 | [multi_buffer GPL-3.0-or-later](https://github.com/zed-industries/zed/blob/main/crates/multi_buffer/Cargo.toml) |
| [QGIS 空间书签](https://docs.qgis.org/latest/en/docs/user_manual/map_views/map_view.html) | 位置必须能解释其坐标。PDF 使用附件摘要、页码和归一化矩形，列表按论文与相对位置返回。 | [书签实现 GPL-2.0-or-later](https://github.com/qgis/QGIS/blob/master/src/core/qgsbookmarkmanager.cpp) |
| [AFFiNE 页面模式](https://docs.affine.pro/core-concepts/elements-of-affine/page-mode) | 整理一次，连读与演示共用顺序。保留线性阅读。 | [一般部分 MIT，后端、原生模块与第三方另计](https://github.com/toeverything/AFFiNE/blob/canary/LICENSE) |
| [OBS Studio 预览与输出](https://obsproject.com/kb/obs-studio-overview)及[主窗口模式切换](https://github.com/obsproject/obs-studio/blob/master/frontend/widgets/OBSBasic.cpp) | 演示单独渲染观众可见内容。没有推流或投屏步骤。 | [GPL v2](https://github.com/obsproject/obs-studio/blob/master/COPYING) |
| [Ghost 预览](https://ghost.org/help/publishing-content/) | 直接检查观众看到的页面，退出保留个人阅读现场。 | [MIT](https://github.com/TryGhost/Ghost/blob/main/LICENSE) |

## 数据边界

- 当前引擎会话由本机服务生成。手边读取、修改、上下文、精读位置及带会话的 PDF 读取校验来源和会话。放入选文和发起带搜索词的请求前再次核对当前库。文库和待审阅的界面查询通过请求头发送，原本地 JSON 查询接口仍兼容。
- 旧库增加三张表，沿用既有阅读位置表。引用按论文或待审阅记录级联删除。常用视图回程只用当前标签页、当前引擎内的短期筛选和定位状态。浏览器地址仅需已有论文或视图标识。选文、队列、PDF 进度与缩放保存在本库数据库，云盘备份只在外发暂存副本中剔除这组阅读数据。原库和桌面更新前的本机完整回退副本保留这些数据。
- 进度区分主动翻页与初始化、引文预览、面板设置。并发编辑校验修订号，迟到的阅读写入按阅读会话和顺序拒绝。原件换版后失效的选段不参加演示，原位置不会套用到新版。
- 演示页面只按指定条目读取，独立于笔记、聊天和手边管理界面。当前标签页的临时交接记录只含会话、条目标识、来源页类型、必要的返回标识与卷动位置。未记入标题、查询、选文或本机路径。演示地址不带参数。
- 在浏览器中替换、上传 PDF 或提交论文修改前，先核对页面原属引擎。服务端在处理请求正文前再次检查。未携带浏览器来源信息的本机 JSON 客户端沿用既有接口。在「上传本地 PDF」的补充信息中可填 DOI，以便核对已有版本。不会从参考文献里猜测论文的 DOI。
- 每库最多 80 项。选文最多 2000 个字符、48 个区域，解析文件按 8 MiB 限制读取。来源需匹配原件摘要、论文和页码。若解析文本缺少字形或错误断词，最多读取 8 MiB 原件，重新核对摘要并用阅读器同款 PDF.js 读取指定页。此时只接受唯一匹配，核对失败不会入列，重复句不猜测上下文。上下文只在展开时读取。演示不调模型，也不发起外部查询。

## 复验

使用隔离的临时库、独立下载目录和空的模拟用户环境。先运行 `npm run typecheck`、`npm run lint`、`npm run check:neutral`、`vitest run --maxWorkers=1` 和 `npm run build`。以下命令使用项目本地 Playwright，测试配置自动创建隔离库与端口。要求分别运行的套件需要各自的初始数据。

```sh
export PLAYWRIGHT_PRODUCTION=1 FOLIO_DISABLE_LLM=1 FOLIO_DISABLE_SCHEDULERS=1
export FOLIO_READER_TEST_PDF="$SAMPLES/1706.03762.pdf"
export FOLIO_SECOND_TEST_PDF="$SAMPLES/1810.04805.pdf"
node_modules/.bin/playwright test tests/e2e/desk.spec.ts --workers=1
node_modules/.bin/playwright test tests/e2e/reader-citations.spec.ts --workers=1
node_modules/.bin/playwright test tests/e2e/source-integrity.spec.ts --workers=1
```

两份可选公开样本来自 [arXiv 1706.03762](https://arxiv.org/pdf/1706.03762) 和 [arXiv 1810.04805](https://arxiv.org/pdf/1810.04805)。仓库不分发附件。未提供公开样本时，手边测试使用动态生成的测试 PDF。真实引文定位测试需要第一份公开样本。模拟的 JSON 与选区 SSE 上游用独立库单独运行，只连接测试进程的回环服务。

手工复验时，先从未读常用视图滚到靠后的论文，进入精读，选择右侧面板、缩放并跳第 7 页，刷新后返回。切换卡片并用浏览器后退重复。选择两篇论文的不同原句，轮流核对原文四次，再删除前一项、撤销、重排、重启。用同一端口切到空库，尝试从旧页放入选区，再回原库检查停留项与页内偏移。用同 DOI 不同附件验证导入冲突和显式换版。最后在 390px 触屏与桌面浅深主题下核查撤销、演示、退出和网络记录。
