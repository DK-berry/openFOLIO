# openFOLIO v0.19.2-beta.1 (Pre-release / 预发布测试版)

## English

> **Pre-release preview**: This beta build targets desktop stability, cross-port persistence, Windows parity, and PDF/UI polish ahead of v1.0.0. It is published as a GitHub Pre-release and is not pushed to `v0.19.1` stable users via the in-app updater. Back up your data folder before testing.

- **Preferences and drafts survive desktop restarts.** Theme, triage view mode, library view mode, reader tone, highlight color, onboarding dismissal, and Desk canvas mode now persist across random desktop port restarts without a light-mode flash. Unsaved reading note drafts also persist locally in SQLite and remain excluded from backup snapshots.
- **Native shell, Windows, and backup hardening.** Consolidated API provider keys in the OS keychain to reduce repeated unlock prompts, surfaced a clear banner if keychain access is denied, added a same-generation single-instance lock, and replaced external archive tools with a built-in UTF-8 TAR implementation for reliable backups on Windows paths with spaces or non-ASCII characters. Backups now preserve venue logos, and pre-upgrade rollback snapshots keep only the latest two copies.
- **PDF diagram/formula inspection & responsive layouts.** Improved vector diagram node/edge extraction and formula ordering/superscripts, clearly flagged raster figures for optional visual inspection, made Research pulse cold-starts open instantly from local cache, tuned Review toolbars and abstract clamping for compact desktop windows (`1140×780` and `820×580` with automatic sidebar collapse below `960px`), and compacted text-only Desk canvas cards.
- **One-click redacted diagnostics.** Added a local-only Redacted Diagnostics Summary card under **Preferences → Backup & Updates** to inspect, copy, or export sanitized runtime and sync health metadata without API keys, local paths, usernames, paper titles, or notes.

## 简体中文

> **预发布测试说明**：本测试版面向 v1.0.0 前的桌面稳定性、跨端口持久化、Windows 体验与 PDF/排版细节加固，以 GitHub Pre-release 形式提供，不会推送给 `v0.19.1` 正式版用户。测试前仍建议先备份完整数据目录。

- **界面偏好与未保存笔记草稿在重启后完整留存。** 深色/浅色主题、待审阅视图（刷流/列表）、文库视图、阅读纸张色调、高亮色、新手引导关闭状态与手边「清单/桌面」模式现可跨桌面随机端口重启留存，不再出现主题首帧闪白；未提交的精读笔记草稿同步存入本地 SQLite，且加密备份自动剔除未提交草稿。
- **桌面外壳、Windows 与备份迁移加固。** 合并系统钥匙串中的模型凭据条目以减少重复授权弹窗，并在钥匙串拒绝读取时给出明确警示横幅；新增同代单实例互斥锁、更安全的端口重试与错误提示页；备份引擎改用内置纯 Node UTF-8 TAR 实现，修复 Windows 中文/空格路径与 CLI 探测问题，完整保留刊会图标并自动将升级回滚快照精简至最新 2 份。
- **PDF 图表/公式精读与多视口适配改进。** 显著提升矢量结构图节点/连线检出与复杂公式上标/排序还原精度，光栅图清晰提示可选视觉解读；「学术热点」离线/冷启动秒开缓存空态且支持非 AI 学科源；优化 `1140×780` 单行顶栏、`820×580` 侧栏自动收起与摘要防硬截断，并压缩手边桌面画布纯论文卡片留白。
- **一键脱敏诊断导出。** 在 **「偏好与设置 → 备份、迁移与更新」** 新增纯本地脱敏诊断摘要卡片，支持逐行预览、一键复制与导出 `.txt`（不包含 API 密钥、本机路径、用户名、论文标题或笔记，绝不自动上传）。

---

# openFOLIO v0.19.1

## English

Version 0.19.1 updates a development dependency used by ESLint. If you already use 0.19.0, the app reopens the selected library in `v0.19/` without copying it again. For the new features and instructions for upgrading from 0.18, see the 0.19.0 notes below.

## 简体中文

0.19.1 更新了 ESLint 使用的开发依赖。已使用 0.19.0 的用户会继续打开 `v0.19/` 中原先选定的文库，无需重新复制。本代新增功能和从 0.18 升级的方法见下方 0.19.0 说明。

---

# openFOLIO v0.19.0

## English

- **Review a paper without losing your place.** The title, authors and five views now sit across the top of the card. Overview highlights results and conclusions when it can identify them in the original abstract. Long abstracts scroll inside the card. The undo button stays within reach with the assistant open. When a saved abstract needs a new translation, you can check what will be sent before continuing.
- **Pick up where you left off.** Review remains the default. Opt into Today to resume a PDF, review the next paper or preview a cached Daily pick. Opening Research pulse can refresh online even when scheduled updates are paused. The sidebar now opens your local Research profile directly.
- **Check an AI tool before assigning it.** Preferences → AI Tools separates discovery, sample tests and saving. Run a text check and, where supported, an image check. Samples may use quota. No paper is sent by the test, and your assignments stay unchanged. Results expire after 24 hours. Retest manually after expiry or a change of connection.
- **Check the PDF behind an interpretation.** Follow branches in a diagram, compare cells with the original table and distinguish repeated symbols in an equation. The reader uses column boundaries to look for nearby passages. If the text layer or layout is unclear, recrop and check the original. For optional AI analysis, confirm the recipient and what to send separately from the sample test. Review the proposed interpretation against the PDF before applying it. You can undo it.

### Desktop upgrade and rollback

Quit the app and back up the [entire data folder](docs/TROUBLESHOOTING.md#4-backups). Install the community edition of 0.19 alongside 0.18. Keep both apps. Signed in-app updates only replace an app within the same series, such as 0.19.x.

- **Check the copy before editing.** On first launch, 0.19 copies the library selected in 0.18 into `v0.19/`. It looks for earlier libraries only if the 0.18 folder is absent. Check the app version, PDFs and recent notes.
- **Reading tasks carry over.** Plans with their source excerpts, submission requests and undo receipts stay in the original library. Use the previous app to review them there.
- **Review automatic tasks.** Copied background jobs and subscriptions start paused. Reconfirm subscriptions and create new work items for unfinished jobs. Set up backups and Downloads folder monitoring again.
- **Check your connections.** Under the same operating system user, saved API keys can be reused only for a matching provider and address. If a key is missing or the address changed, verify the destination and enter the key again. Changing a shared key can affect the old app.
- **To roll back**, quit 0.19, back up your new work and reopen 0.18 with the same data root. It uses the original library under `v0.18/`. Edits do not merge. Never replace the old database with the 0.19 copy.

## 简体中文

- **在同一张卡片上读完摘要、切换视角。** 题名、作者和五个视角移到卡片上方。「概览」在能从摘要识别结果与结论时突出显示原句。长摘要可在卡片内滚动，打开助手后也能翻篇和撤销滑动操作。文库中已收藏的论文需要新译文时，会先提示你确认发送摘要。
- **从上次读到的地方继续。** 启动时默认打开「待审阅」，也可以改为「今日」，接着读 PDF、查看下一篇待审阅论文或预览已缓存的每日一文标题。即使暂停定时更新，打开「学术热点」仍会尝试联网刷新。从侧栏可直接进入保存在本机的「科研画像」。
- **先实测 AI 工具，再决定如何分工。** 「偏好与设置 → AI 工具」把发现工具、样本测试和保存分开。可主动测试文字能力，支持图片的连接还可以测试识图。测试可能消耗额度，不发送论文，也不改变当前分工。结果有效期为 24 小时，到期或更换连接后可手动复测。
- **对照 PDF 核实解读。** 沿图中分支查看连线，点选表格单元格核对原值，区分同一符号在公式中出现的不同位置。查找附近原句时会区分分栏。文字层或版面不清时，可重框并核对原文。选用 AI 解读时，样本实测后仍需单独确认接收工具和发送内容。对照原图后再决定是否采用推演，采用后可撤销。

### 安全升级与成对回退

先退出应用，备份[完整数据目录](docs/TROUBLESHOOTING.md#4-backups)。安装 0.19 社区版时，请与 0.18 并列安装，保留旧版应用。应用内签名更新仅在同一代内覆盖安装，例如从 0.19.0 更新到 0.19.1。

- **编辑前先确认文库。** 0.19 首次启动时将 0.18 选中的文库复制到 `v0.19/`，只在副本上升级。只有 0.18 目录不存在时才查找更早的文库。请核对应用版本、PDF 和最近的笔记。
- **阅读计划已生成的任务会保留。** 含原文摘录的计划、提交请求和撤销回执只留在原库，可用旧版打开原库查看。
- **重新检查自动任务。** 副本中的后台作业和订阅默认暂停。请重新确认订阅，未完成的工单按需重新创建。备份和下载文件夹监听需要重新设置。
- **核对 AI 连接。** 使用同一系统用户且服务和地址匹配时，可复用已保存的 API 密钥。密钥缺失或地址变动时，请先核对地址，再填写对应密钥。更改共用密钥也可能影响旧版。
- **回退时**退出 0.19，另存新版工作，再用 0.18 打开同一数据根目录中的 `v0.18/` 原库。两边的修改不会合并，请勿用 0.19 的数据库覆盖旧库。

---

# openFOLIO v0.18.0

## English

- **Browse from five perspectives.** Switch between Overview, Model, Experiments, Formulas and Inspiration in a two-column feed. Browse the library as a list or a feed. Return from a source page to the same paper, perspective and slide.
- **Inspect PDF regions.** Open a diagram, table or equation directly from the feed without clipping it first. Trace steps, compare values or look up symbols in nearby text. Local layout estimates can miss labels or misread columns. Check the original, change the region type or adjust the crop. Optional visual analysis requires your consent to send a crop.
- **Find and compare sources.** Search local papers and saved clips with partial clues in English or Chinese. Start from a selected region or passage and open matching pages side by side. Matches are leads to check. A scan without a text layer may need a manually described clip.
- **Control recommendations.** See how an interest affects inbox ranking, tag save reasons, correct individual interests or pause learning. Undo a removed interest within six seconds. Temporary exploration keeps explicit saves and Desk items without recording long-term interests.

### Desktop upgrade and rollback

The desktop app (`org.openfolio.desktop.v018`) upgrades a separate library copy in `v0.18`, including storage for interest settings, signals and corrections. Back up before upgrading. To roll back, quit and reopen the previous app with its own library. Edits made in one copy stay there. The 0.17 app cannot open a 0.18 library.

## 简体中文

- **五视角刷论文**。在双栏界面切换概览、模型、实验、公式和灵感。文库回刷支持列表与刷流两种模式。从原页返回时会回到同一篇论文、同一视角和同一张图。
- **图表公式精读**。无需提前剪藏，可从刷流直接进入 PDF 对应区域，沿图解走一遍、比较表格数值或查找符号附近的定义。本地版面识别可能漏掉标签或读错分栏，可对照原图切换类型或重新框选。可选的视觉解读需经同意才会发送截图区域。
- **凭印象找与并排重读**。用中英文片段线索查找文库论文和剪藏，也可以从选区或段落继续探索，并排打开匹配的原页。匹配结果需要对照原文确认。没有文字层的扫描件可能需要手动剪藏并补充描述。
- **可纠正的兴趣推荐**。查看影响待看排序的依据，标注收藏原因、纠正单项兴趣或暂停学习。删除兴趣条目后六秒内可撤销。临时探索保留主动收藏与手边内容，期间的行为不会写入长期兴趣。

### 桌面升级与回退

桌面端（`org.openfolio.desktop.v018`）在独立的 `v0.18` 文库副本中升级，新增兴趣设置、信号与纠正规则的存储。升级前请先备份。回退时退出程序，用上一版应用打开它原来的文库。各副本后续编辑彼此独立，0.17 版无法打开 0.18 文库。

# openFOLIO v0.17.0 · Release candidate / 候选版

## English

### Side-by-side reading and feedback drafts

- **Read two PDFs together.** A verified Library Echo opens the matching passage in the read-only right pane. Repeated zooms keep the passage in view. Resizing preserves the selection on the left, while replacing the PDF clears it. Stale windows cannot annotate a different revision.
- **Keep valid drafts.** If a background refresh fails, retry to resume editing suggestions that still apply. Withdrawn suggestions disappear, and drafts stay separate across new suggestions, restarts and library changes. Turning off learning clears pending feedback suggestions.
- **Read later** lets you set a paper aside, undo the action or return it to your queue without giving negative feedback.

### Interface refinements across openFOLIO

- **Steadier controls.** Nested corners follow the same curve, lighter dividers clarify groups, and buttons keep their width as labels change. Loading indicators wait 300 ms before appearing and stay visible for at least 500 ms to avoid flicker.
- **Clearer feedback.** Popovers stay within the window, clipped text reveals its full wording on hover, and empty views suggest a next step. You have five seconds to undo a triage decision.
- **Easier conversation navigation.** Hover over a mark on the research assistant’s scrollbar to preview a turn, then click to jump. A curve changes shape across five activity states, and streamed replies appear in short, readable groups.
- **Reading and reordering.** The PDF selection toolbar slides into the available space. When you drag an item on the Desk or in a reading plan, nearby items move aside to show where it will land.

### Safe upgrades and paired rollback

The desktop app (`openFOLIO 0.17`, `org.openfolio.desktop.v017`) upgrades a separate copy under `v0.17/`, starting from the selected 0.16 library or the latest available earlier generation. Copied jobs and subscriptions are paused. Reading plans and their receipts stay in the original library.

To roll back, quit, back up your new work and reopen the original library with its matching app. Changes in the two libraries stay separate.

## 简体中文

### 双文并排精读与反馈草稿保护

- **双文并排精读**。从库内回响可在只读右栏打开核验过的对应段落，连续缩放时保持阅读位置。调整窗口大小会保留左栏选区，替换 PDF 会清空旧选区，旧窗口无法把标注写到其他版本。
- **保留有效草稿**。后台刷新失败后，重试即可继续编辑仍有效的反馈建议。已撤回的建议会消失，新建议、重启或切库后都不会继承旧草稿。关闭学习会清除待处理的反馈建议。
- **稍后看**。可以暂时搁置论文、撤销操作或将论文放回待看队列，暂缓阅读不会计入负反馈。

### 全站交互更新

- **控件更稳定**。内外圆角同心，分隔线变淡，分组更清晰。按钮切换文案时保持原宽。加载提示延后 300 毫秒出现，出现后至少显示 500 毫秒，减少闪烁。
- **反馈更清楚**。浮层会避开窗口边缘，只有被截断的文字才会在悬停时显示全文。列表为空时会提示下一步操作，分拣论文后有 5 秒可撤销。
- **快速回看对话**。科研助手滚动条按对话轮次标出刻度，悬停可预览，点击可跳转。数学曲线变换形态，区分五种处理状态，流式回复也会按短语或句子逐步显示。
- **划词和拖拽更顺手**。PDF 划词后，胶囊工具栏会根据可用空间滑入。拖动「手边」或阅读计划中的条目时，相邻条目会自动让位，显示落点。

### 安全升级与成对回退

桌面版（`openFOLIO 0.17`、`org.openfolio.desktop.v017`）从 0.16 选中的文库或最近可用的更早代际创建独立副本，只在 `v0.17/` 下升级。副本中的任务和订阅默认暂停。阅读计划及其回执只保留在原文库中。

回退前请退出新版，另存新增内容，再用对应旧版打开原库。两边修改互相独立，不会自动合并。

---

# openFOLIO v0.16.0 · Release candidate / 候选版

## English

### Interactive Reading Plans, unified PDF identity verification & evidence withdrawal safety

- **Verifiable Reading Plans (`/reading-plans`)**: Added a dedicated bilingual sidebar entry and live interactive workflow backed by formal `reading_plan*_v2` SQLite tables. Papers pass shared PDF front-matter heading, DOI, and arXiv verification before entering card review (rejecting cross-DOI, dual-DOI, or forged copies as `identity_conflict` / `page_mismatch`). Users approve research-question groups, preview and edit drafts with draft undo, grant explicit per-row selection permits before creating tasks, look up persisted submission receipts across restarts, and execute conditional 5-state per-row undo (`removed`, `reused`, `changed`, `done`, `missing`).
- **Research assistant withdrawal projection & late-response safety**: Projected Echo notes, highlights, and compare-brief matrix rows through a single verified source view; guarded opened artifact panels with `If-Match` / fingerprints so late responses cannot overwrite newer copies; rejected unbound Chinese and English free-text page claims during synthesis.
- **Unified physical page index (`pdfPageIndexVersion: 2`) & legacy compatibility**: Standardized physical page indexing (`version 2`) across PDF upload and intake while providing safe on-demand backfill for existing legacy ready papers without touching original PDFs, notes, highlights, or `pdfVersion`.
- **Standalone generation upgrade (`0.15 → 0.16`)**: Isolated `v0.16/` generation (`openFOLIO 0.16`, `org.openfolio.desktop.v016`, `engine_generation = 'v0.16'`) migrates an independent copy from `v0.15` (or earlier generations) with APFS copy-on-write attachment cloning on macOS, orphan plan-row cleanup on scrub/copy/import, lossless paired rollback, and older-engine rejection guards.

## 简体中文

### 可核验阅读计划、统一 PDF 身份核验与科研助手撤证保护

- **交互式阅读计划（`/reading-plans`）**：侧边栏新增中英双语「阅读计划 / Reading Plans」入口与正式 `reading_plan*_v2` SQLite 迁移账本。论文经统一共享 PDF 题头/DOI/arXiv 身份核验与物理页定位后进入审卡分组（异 DOI 错件、双 DOI 冲突与伪造副本仍严格拦截为 `identity_conflict` 或 `page_mismatch`），支持审卡建组、草稿预览编辑与撤销、受控勾选显式落库、重启后凭请求号查回执以及五态逐行精准撤销（已撤回 / 保留既有复用 / 保留人工改动 / 保留已完成 / 已不存在）。
- **科研助手撤证投影与迟到响应防护**：统一经 `sourceView` 投影库内回响笔记、高亮与双文对比矩阵；已开产物面板以 `If-Match` 与指纹防迟到响应覆写复制；综合输出阶段严格拒绝无原页绑定的中英文自由文本页码声明。
- **统一物理页索引（`pdfPageIndexVersion: 2`）与存量兼容**：PDF 上传与下载解析入库链路统一产出版本 2 物理页索引，并为旧版迁入且磁盘原件完好的存量论文提供安全的按需补建路径（不改动原磁盘 PDF、历史笔记、历史高亮或 `pdfVersion`）。
- **独立代际升级（`0.15 → 0.16`）**：`v0.16/` 独立代际（`openFOLIO 0.16`、`org.openfolio.desktop.v016`、`engine_generation = 'v0.16'`）支持 macOS 同卷 APFS 写时复制克隆、快照/拷贝/导入零孤儿行清理、无损成对回退及旧版引擎拒开保护。

---

# openFOLIO v0.15.0 · Release candidate / 候选版

## English

### Guided first-run reading, verified PDF identity & generation-safe annotations

- **Frictionless first-run paper discovery**: Start from an empty library with zero API keys—search by topic or DOI/arXiv ID, fall back to arXiv preprints only after all primary keyword sources fail (labeled clearly as preprint fallbacks), see actionable failure reasons (`403`, non-PDF, unverified copy), stop waiting without hijacking later navigation, upload a matching local PDF inline, and preserve search state cleanly on return to `/directions` without leaking across libraries.
- **Verified PDF attachment & journal integrity**: Inspect downloaded PDF front matter, heading DOIs, self-citations, and full author rows before attaching; retry alternate same-DOI OA locations automatically, display verified source/edition/preprint notices in the reader, preserve journal ISSNs across save paths, and protect existing copies with bilingual `409` confirmation and concurrency guards.
- **Generation-bound highlights & lazy legacy backfill**: Bind text highlights and area clips to the exact displayed PDF generation under a transactional publication lock (`409 SOURCE_CHANGED` on stale tabs, prechecked before creating clip directories), and lazily backfill missing `pdfSha256`/`pdfVersion` metadata on legacy ready papers on demand without modifying disk PDFs, notes, or existing highlights.
- **Standalone generation upgrade (`0.14 → 0.15`)**: Isolated `v0.15/` generation (`openFOLIO 0.15`, `org.openfolio.desktop.v015`) migrates an independent copy with APFS copy-on-write attachment cloning on macOS and lossless paired rollback.

## 简体中文

### 首用直达精读、PDF 身份验真与换版标注保护

- **零门槛首篇找论文与失败恢复闭环**：空库免密钥开箱可用，支持按主题词或 DOI/arXiv 编号检索；仅当主关键词检索源全部不可用时于剩余时限回退 arXiv 预印本（清晰标识预印本来源）；首选用件失败时展示可操作原因（站点拒绝、返回网页、身份核验未通过）、支持「停止等待」且迟到响应不抢切页、支持原位上传本地 PDF 与返回 `/directions` 保留关键词及候选状态（严格隔离文库会话不串库）。
- **PDF 原件身份验真与刊号/版本保护**：入库前核验 PDF 题头、自引 DOI 与完整作者行，自动顺延尝试同 DOI 备用 OA 链接并拒绝错件/零残件；阅读器明确标注已核验文件来源、版本与预印本页码提醒；全链路保留验证刊号（ISSN），并以双语 `409` 替换确认与并发锁保护已有原件与批注。
- **换版高亮/剪藏绑定与历史附件懒回填**：文本高亮与框选剪藏严格绑定阅读器当前展示的 PDF 版本并在写事务锁内复核（过期窗口返回 `409` 且框选前置校验不残留空剪藏目录）；对历史已就绪但缺少 `pdfSha256`/`pdfVersion` 元数据的旧论文按需懒回填，不改写磁盘原件、笔记与历史高亮。
- **独立代际升级（`0.14 → 0.15`）**：`v0.15/` 独立代际（`openFOLIO 0.15`、`org.openfolio.desktop.v015`）支持 macOS 同卷 APFS 写时复制克隆与无损成对回退。

---

# openFOLIO v0.14.0 · Release candidate / 候选版

## English

### Native bilingual workspace (`English ↔ 简体中文`)

- **Complete 22-domain localization**: All 22 application namespaces (3,152 keys per locale across shell, triage, library, figure gallery, PDF reader, parallel compare, pulse, scholars, venues, deadlines, backfill, memory, steward, work items, desk, and settings) plus the `openFOLIO Connector` browser extension (`_locales/zh_CN`, `_locales/en_US`, 51 keys per locale) switch cleanly between `English` and `简体中文` with zero stray untranslated chrome.
- **Persistent preferences & multi-tab sync**: Switch via the sidebar or the new Settings Language Card (`System / 简体中文 / English`). Web persists explicit choices via host-only HttpOnly `of_locale` cookies; desktop persists preferences atomically in `ui-preferences.v1.json` at the data root with bilingual splash/error pages and Rust v2 control channel sync.
- **AI output language & localized exports**: Request-level language snapshots align Steward, Quick Explain, Citation Glance, Parallel Compare, Figure Gallery captions (`captionEn` / `captionZh`), Desk outlines, Pulse summaries (`evidence.summaryEn`), and Obsidian / Markdown / CSV / ICS exports with the active language without rewriting previously saved papers or notes.
- **Standalone generation upgrade (`0.13 → 0.14`)**: Isolated `v0.14/` generation (`org.openfolio.desktop.v014`) migrates an independent copy with APFS copy-on-write attachment cloning and lossless paired rollback.
- **Flagship documentation & community templates**: Redesigned concise bilingual `README.md` / `README.zh-CN.md` with Paper White showcase PNGs and animated GIFs, added `docs/TROUBLESHOOTING.md`, `CODE_OF_CONDUCT.md`, and bilingual GitHub Issue/PR templates.

## 简体中文

### 全站原生中英双语体验（`English ↔ 简体中文`）

- **22 域与扩展 100% 双语覆盖**：全站 22 个业务命名空间（每语 3,152 键，覆盖工作台壳层、文献刷流、我的文献、全库图鉴、PDF 精读与双文并排、学术热点、学术洞察、刊会与截稿、历史补档、科研记忆、AI 管家工单、手边桌面与设置页）及 `openFOLIO Connector` 浏览器扩展（每语 51 键）均支持 `English ↔ 简体中文` 实时切换，英文界面零残留中文。
- **跨端持久化与多标签同步**：支持侧栏一键切换与设置页语言卡片（`跟随系统 / 简体中文 / English`）双向同步；Web 端通过 HttpOnly `of_locale` Cookie 持久化，桌面端于数据原根 `ui-preferences.v1.json` 原子落盘并贯通 Rust v2 通道与双语启动/错误页。
- **AI 输出语言快照与导出本地化**：Steward、原位速解、引文轻瞥、双文并排、全库图鉴图注（`captionEn` / `captionZh`）、手边提纲、学术热点（`evidence.summaryEn`）及 Obsidian / Markdown / CSV / ICS 导出按请求语言快照生成，不自动改写已入库原文与历史笔记。
- **独立代际升级（`0.13 → 0.14`）**：`v0.14/` 独立代际（`org.openfolio.desktop.v014`）支持同卷 APFS 写时复制克隆与无损成对回退。
- **旗舰双语文档与社区模板**：彻底重构极简聚焦核心功能的图文/动图版 `README.md` 与 `README.zh-CN.md`，新增 `docs/TROUBLESHOOTING.md`、`CODE_OF_CONDUCT.md` 及中英双语 GitHub Issue/PR 模板。

---

# openFOLIO v0.13.0 · Release candidate / 候选版

## English

### Reading and workspace recovery

- **Retry just the affected panel.** The app now has 13 rendering error boundaries. Four cover the app shell, workspace, reader and presentation. Nine isolate Steward, the scholar drawer, Desk, the board, the PDF viewer, the parallel pane, notes, the reading assistant and the figure lightbox. Choose **重试加载** on a failed panel. Stop screen sharing before returning to the workspace from a presentation.
- **Read large PDFs side by side.** PDF.js loads the second document directly from the local engine. Page visibility guides rendering, and discarded pages release canvas and PDF resources. The engine transfers private buffers to workers, supports cancelling queued inspections and budgets up to two active inspections and 64 MiB of reserved input across them.
- **Browse large collections.** Library and Gallery reveal rows in batches as you scroll. Clip thumbnails share a visibility observer and evict unused image URLs when the cache exceeds 80 entries. Desk batches drag updates by animation frame and reuses connector geometry. Work item views share a polling cache and suspend polling in hidden tabs.
- **Keep controls visible.** On supported browsers, notifications use the native popover layer above dialogs. Theme changes use shared layer, radius, glass and timing styles and respect reduced motion. Steward, Desk, the timeline, scholar graph and lightbox load on demand.

### Local engine and privacy

- **Library switches.** Protected browser requests use `libraryFetch` and `X-Library-Session`. Ordinary writes check the session before sending a body. This now covers tasks, Radar sync, scholars, news, memory, backfill, profiles and jobs. If the library changed, refresh before retrying. Radar and timeline views cancel superseded requests. A contract check compares 160 route modules and 235 explicit HTTP methods with their declared policies.
- **SQLite reads.** Unchanged boards and slides no longer need a write lock. Cached PDF text is read outside the write transaction. Radar uses indexed year ranges and reuses history and scholar lookups across pages. Moving a Desk card no longer rebuilds Gallery search. When the Library Echo API returns `warming: true`, the reader labels partial results and checks again up to three times. You can also choose **重新检索**.
- **Sleep and quit.** The social cache, backup scheduler and downloads watcher record due times to coalesce repeated wakes. On normal quit the engine stops taking work, waits for tracked tasks and attempts a SQLite checkpoint before acknowledging shutdown. A timeout still forces exit.
- **Local inspection.** The session-protected `GET /api/desktop/diagnostics` returns up to 256 in-memory events with fixed names and duration buckets. It excludes paths, paper titles, queries and secrets. `GET /api/desktop/storage-ledger` reports logical database and attachment bytes by generation and why copies are retained. It never deletes files. Shared blocks count toward each copy, so totals cannot predict free space after deletion.
- **Builds and checks.** Standalone tracing excludes repository docs, tests, desktop sources and unrelated SQLite binaries. The browser decodes HTML entities without bundling the full lookup table. Test runs isolate host model and schedule flags and give Desk and workspace scenarios separate libraries.

### Upgrade and rollback

1. This is a source candidate. Check [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) for published builds. Save drafts, quit every version and verify a backup of **the old app and its complete data root**, including selectors, SQLite sidecars, attachments and settings. Keep access to the original OS credentials. Install **openFOLIO 0.13** separately. Its application ID is `org.openfolio.desktop.v013`.
2. First launch reads `v0.12/entry/current` and the selected directory’s `active-library` to find the base or restored library. Only an absent generation permits fallback to 0.11, then 0.10, then the unversioned 0.9 library. A damaged selector, pending switch or unknown schema stops migration. Resolve it with the matching app. A single schema capability registry (`SchemaCapabilityRegistry`) defines the accepted migration history, tables and columns for each generation. The engine checks these requirements before upgrading an independent copy under `v0.13/`. It checks the source and the new library before publishing the new selector.
3. APFS copy-on-write lets same-volume attachments share blocks until edited. The files remain independently writable, with no hard links and SHA-256 verification on both sides. Allow room for a full byte copy if cloning is unavailable, plus a temporary SQLite snapshot. Check paper counts, notes, PDFs, clips and board layouts. Review paused jobs and confirm subscriptions again.
4. To roll back, quit 0.13, preserve a separate copy of the new data and reopen **0.12 with its original data root**. Each version keeps its own edits. Never replace an old database or edit selectors by hand.

## 简体中文

### 精读与工作区恢复

- **单独重试出错的面板。** 全应用共 13 处渲染错误边界。4 处覆盖全局、工作区、精读页和演示页，另 9 处分别保护管家、学者抽屉、手边、二维桌面、PDF 阅读器、双文并排副窗、结构化笔记、AI 精读助手和图表灯箱。面板出错时可点「重试加载」。演示中断后，请先停止屏幕共享再返回工作台。
- **并排阅读大 PDF。** PDF.js 直接从本机引擎加载第二篇论文，按可见页安排渲染，及时释放画布和 PDF 页面资源。引擎向工作线程移交独占缓冲区，排队中的检查可以取消。同时最多运行两项检查，合计预留的输入数据不超过 64 MiB。
- **浏览大型文库。** 文献和图鉴随滚动分批显示。剪藏缩略图共用可见性观察器，缓存超过 80 项时优先释放闲置图片地址。手边桌面按动画帧合并拖动操作，复用连线位置计算结果。工单视图共用轮询缓存，标签页隐藏时暂停轮询。
- **弹窗与主题。** 支持原生 Popover 的浏览器可在对话框上方显示提示。界面统一管理层级、圆角、磨砂效果和动效时长，切换主题时遵循系统的减少动态效果设置。管家、手边、演进时间线、学者图谱和灯箱按需加载。

### 本机引擎与隐私

- **切换文库。** 受保护的浏览器请求通过 `libraryFetch` 携带 `X-Library-Session`，常规写入会在发送正文前核对会话。本轮扩展到任务、雷达同步、学者、新闻、记忆、补档、个人档案和后台作业。遇到文库已切换提示，请刷新后重试。雷达和时间线会取消已被新请求取代的旧请求。契约测试逐项核对 160 个路由模块、235 个显式 HTTP 方法的策略声明。
- **SQLite 读取。** 浏览已同步的桌面和幻灯片无需写锁，缓存 PDF 解析文本的读取移到写事务外。雷达按年份范围走索引，翻页复用历史汇总和学者映射。移动手边卡片不再触发图鉴搜索索引重建。「库内回响」收到 `warming: true` 时，会提示本地索引仍在更新、结果可能不完整，并最多自动复查三次。也可点「重新检索」。
- **唤醒与退出。** 社交缓存、备份调度和下载目录监听记录下次运行时间，合并重复唤醒。正常退出时，引擎停止认领新任务，等待已跟踪的任务收尾，尝试执行 SQLite 检查点后再向桌面壳确认。超时仍会强制退出。
- **本机检查。** 两个只读接口均要求当前文库会话。`GET /api/desktop/diagnostics` 在内存中最多保留 256 条固定事件名和耗时区间，不记录路径、论文标题、查询内容或密钥。`GET /api/desktop/storage-ledger` 按代列出数据库与附件的逻辑字节数和副本保护原因，绝不自动清理。共享数据块会分别计入每个副本，因此不能据此推算可释放空间。
- **构建与验证。** Web 独立产物的文件追踪排除了仓库文档、测试、桌面端源码和无关平台的 SQLite 二进制文件。浏览器解码 HTML 实体无需打包完整对照表。测试隔离宿主机模型与调度开关，手边和工作区场景使用独立文库。

### 安全升级与成对回退

1. 本条介绍源码候选版，已发布的安装包以 [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) 为准。保存草稿，完全退出所有版本，备份并核验**旧应用与完整原数据根目录**，包括入口指针、SQLite 配套文件、附件和设置。保留原系统凭据。单独安装 **openFOLIO 0.13**，应用标识为 `org.openfolio.desktop.v013`。
2. 首次启动时只读解析 `v0.12/entry/current` 及所选目录的 `active-library`，定位基础库或恢复库。仅当对应代目录不存在时，才依次查找 0.11、0.10 和未分代的 0.9 原库。入口损坏、存在待切换请求或遇到未知架构时会停止迁移，请用对应版本处理。引擎依照统一的架构能力清单（`SchemaCapabilityRegistry`）逐代核验迁移历史、必需表和列，只升级 `v0.13/` 下的独立副本。源库一致性和新库健康检查通过后才发布新入口。
3. 同卷 APFS 附件采用写时复制，修改前可共享数据块。两端文件独立可写，分别核对 SHA-256，禁止硬链接。请为 SQLite 临时快照预留空间，不支持克隆时还需要完整副本的空间。升级后请核对文献数量、笔记、PDF、剪藏及桌面布局，检查已暂停的任务并重新确认订阅。
4. 回退时完全退出 0.13，另存新版数据，再用 **0.12 应用打开原数据根目录**。两版修改不会自动合并。请勿覆盖旧库或手动修改入口指针。

# openFOLIO v0.12.0 · Release candidate / 候选版

## English

### From a PDF figure to a presentation

1. In the PDF reader, choose **框选截图**, drag over a figure, table or formula and save the clip. Open **我的文献 → 图鉴** in `/library`. Older PNG clips appear alongside new ones. The reader keeps the original PNG when WebP encoding is unavailable, fails or produces a larger file.
2. Search for words you remember from a caption, tag, annotation, paper title, venue or year. Use the type filters to narrow the results. Open a clip to check the source page, edit its caption and up to five keywords or change its type. Automatic captioning and **补全图注** skip manual edits.
3. Choose **放到手边**, then **手边 → 桌面**. Drag papers, excerpts and clips into sections. Connect two cards using their edge dots and label the relationship. Select cards for **按主题自动摆群** or **生成本节提纲**. With no selection, these actions use the whole board. Edit the resulting outline and check the references. Page numbers come from page-linked sources.
4. Choose **开始演示** to open `/present`. Playback follows section order and card positions, with ungrouped cards last. Card selection only limits the scope of organizing. Review all cards, section titles and visible PDF content before sharing the presentation window. Stop sharing before choosing **退出演示**.

**Privacy and offline use.** Search uses a local, in-memory SQLite FTS5 index. With a compatible fast model configured, saving a clip can automatically send the cropped image, paper title and page to that provider for a Chinese caption. Organizing the board can send short card excerpts, captions, paper metadata and outline text. For sensitive material, disable models or choose a trusted local model before clipping. Without a model, new clips can stay pending. **补全图注** can use local annotations or source details, and local rules can still group cards and draft an outline.

**Encrypted backups.** Snapshots keep gallery metadata, manual captions, saved board layouts, active source cards for a saved board and editable outlines. Reading positions, removed cards and cached board operation results are excluded. Keep a full copy of the data root for rollback.

### Upgrade and rollback

1. Save drafts and quit all versions. Back up and verify **the original application and the complete data root** together, including generation folders, selectors, SQLite files and sidecars, PDFs, extracted text, clips and settings. Keep the original OS credentials available. Allow space for a full copy and a temporary SQLite snapshot. Keep **openFOLIO 0.12** separate from the old application. This entry describes the source candidate. Check the release page separately for published builds.
2. On first launch, the desktop engine reads `v0.11/entry/current` under the original data root. Its 32-character hexadecimal ID selects a directory whose `active-library` points to `base` or a restored library. The engine migrates an independent copy under `v0.12/` and publishes its selector only after consistency and health checks. A damaged selector or pending switch stops the upgrade. Resolve it with the matching old app. Only if the 0.11 directory is absent does the engine check 0.10, then 0.9 if 0.10 is absent. An empty library is created only when there is no earlier library.
3. Check paper counts, notes, sample PDFs, clips and Desk references. Copied jobs and watches are paused. Review schedules, recreate unfinished work items and confirm watch scopes in the new library.
4. To roll back, quit 0.12, save a separate full copy and open **0.11 with its original data root**. Each application keeps its own edits. Never downgrade a database in place or move selectors by hand. Switching a library within 0.12 does not change application versions.

## 简体中文

### 从 PDF 剪藏到组会演示

1. 在 PDF 精读中点「框选截图」，框住图表、数据表或公式并保存。打开「我的文献 → 图鉴」（`/library`），即可看到新剪藏和旧版 PNG 剪藏。无法编码 WebP、转换失败或文件没有变小时，保留原始 PNG。
2. 用记得的图注、标签、批注、论文标题、刊会或年份搜索，再按类型筛选。点开剪藏可跳回 PDF 原页、修改图注与分类，并编辑最多五个关键词。自动生成和「补全图注」会跳过人工修改。
3. 点「放到手边」，打开「手边 → 桌面」。把论文、摘录和剪藏拖入分区，依次点两张卡片边缘的圆点连线，写下关系。选中卡片后点「按主题自动摆群」或「生成本节提纲」。未选卡片时整理整个桌面。提纲卡可以编辑，有原页定位的材料会附上页码，汇报前请核对出处。
4. 点「开始演示」进入 `/present`。按分区顺序和区内卡片位置播放，未分组卡片排在最后。勾选卡片只限定整理范围，演示前请检查整个桌面、分区名称和 PDF 页面上的信息。只共享演示窗口，先停止共享，再点「退出演示」。

**隐私和离线使用。** 图鉴检索使用本机内存中的 SQLite FTS5 索引。配置兼容的快速模型后，保存剪藏可能自动将框选图片、论文标题和页码发送给所选服务生成中文图注。整理桌面时可能发送卡片中的简短摘录、图注、论文信息和提纲片段。处理敏感材料前，请先停用模型或选择可信的本地模型。无模型时，新剪藏可保留为待补全状态。「补全图注」可根据本地批注或来源信息生成基础说明，摆群和提纲也能使用本地规则完成。

**加密备份。** 快照保留图鉴元数据、手工图注、已保存的桌面布局及其在用来源卡片、可编辑提纲。阅读位置、已移除卡片和桌面操作结果缓存不进入快照。跨代回退仍需另存完整数据根目录。

### 安全升级与成对回退

1. 保存草稿并完全退出各版应用。成对备份并核验**旧应用和完整原数据根目录**，包括各代目录、入口指针、SQLite 数据库及配套文件、PDF、解析文本、剪藏与设置。保留原系统凭据。预留完整副本及 SQLite 临时快照所需的空间。**openFOLIO 0.12** 与旧应用分开存放。本条记录描述源码候选版，安装包以发布页实际提供的版本为准。
2. 首次启动时，桌面引擎只读解析原根目录中的 `v0.11/entry/current`，按 32 位十六进制标识定位代目录，再由 `active-library` 选择 `base` 基础库或恢复库。只在 `v0.12/` 下迁移独立副本，核验源库一致性并通过健康检查后才发布新入口。旧入口损坏或存在待切换请求时停止升级，请先用对应旧版处理。仅当 0.11 目录不存在时才检查 0.10，0.10 也不存在时再检查 0.9。确认没有历史文库后才新建空库。
3. 核对论文数量、笔记、抽样 PDF、剪藏和手边引用。副本中的任务和订阅暂停。请检查调度设置，在新库中新建未完成的工单，重新确认订阅范围。
4. 回退时完全退出 0.12，另存新版完整副本，再用 **0.11 应用打开原数据根目录**。两版编辑彼此独立，不会自动合并。禁止就地降级数据库或手改入口指针。0.12 内切换文库不会回退应用版本。

# openFOLIO v0.11.0

## English

### Steward and the PDF reader

- **Resume a work item.** Choose papers and up to three evidence columns in Steward → 工单. Work runs in steps while the app is open. If the evidence falls short and you require approval, the item waits under 待你拍板. Restarting the same library preserves the decision. You can accept the gaps, recheck the material or cancel. Duplicate decisions have one effect. An outdated decision refreshes the item for review.
- **Check an evidence table.** Click a cell to inspect the passage and return to its page when the current PDF still matches. Abstracts, missing evidence and changed attachments stay distinguishable. Export the table as Markdown or CSV. External calls are off by default for a new work item.
- **Follow changes.** In 订阅, preview a research direction, saved view or evidence table. Once enabled, committed changes feed a local digest, including a patrol that finishes after the last check. Viewing a delta leaves it pending. A change-summary work item can collect it. Preview and delta reads launch no patrols or model calls.
- **Read two papers together.** Click a recognized reference or a related paper to preview the library match. 库内回响 quietly finds up to four matches from other papers, notes, highlights and parsed text on this device. Open a second paper alongside the first and compare the question, method and conclusion. Select text for 速解, save the result to a note or prepare a follow-up in Steward. You decide when to send it. Explanations and comparisons can use the configured fast model, with a local fallback when unavailable.
- **Test time boundaries.** Patrol retry tests now advance the scheduling and completion clocks together and exercise cooldown and date boundaries.

### Upgrade and rollback

1. Save drafts, quit both versions and verify a backup of the **old application and complete original data root**. Keep all generation directories, selectors, SQLite files, PDFs, extracted text and settings. Allow space for a complete library copy and temporary SQLite snapshot. Install **openFOLIO 0.11** separately.
2. The first upgrade reads the active 0.10 library selected by `v0.10/entry/current`, including a restored selection. It works on an independent copy under `v0.11/`. If 0.10 history cannot be resolved, stop and check the original copy. Only an absent 0.10 history permits the older 0.9 or fresh-library path. Never edit selectors manually.
3. Verify paper counts, sample attachments, notes and history. Imported or restored pending jobs stay on hold. Recreate unfinished work items and confirm watch scopes again in the copy. A normal restart of the same library preserves open decisions.
4. To return to 0.10, quit 0.11, save a separate complete copy of the new data and open **the old application with its original library**. Edits do not merge. Never downgrade a database in place. The settings rollback control only appears for an eligible switch within the current version.

## 简体中文

### 科研管家与 PDF 精读

- **可续做的科研工单。** 在管家的「工单」里选择文献和最多三个核对维度。应用运行时会分步处理。若要求交付前确认缺口，工单会停在「待你拍板」。原文库重启后仍可选择保留缺口交付、重新核对或取消。重复提交只生效一次，版本过期会刷新供你重新核对。
- **可回原页的证据表。** 点击单元格预览出处，当前附件仍匹配时可回到 PDF 原页。摘要、证据缺口和附件变更会分别标明。可导出 Markdown 和 CSV。新工单默认不调用外部模型。
- **按变化增量跟进。** 在「订阅」里预览研究方向、常用视图或证据表的范围。启用后，文库提交变更时更新差量，包括上次检查后才完成的巡检。查看差量不会将它消耗掉，可新建「变更摘要」工单汇总。预览和查看均不会发起巡检或调用模型。
- **双文并排精读。** 点击可识别的正文引文或关联文献，轻瞥库内匹配结果。「库内回响」在本机从其他论文、笔记、高亮和已解析片段中找出最多四条相关记录。并排打开第二篇，按核心问题、核心方法、关键结论对照。划词点「速解」后可记入笔记，或带着未发送的草稿继续问管家。速解和对照可用已配置的快速模型，模型不可用时回落到本地材料。
- **巡检时钟边界测试。** 重试测试同步推进调度与完成时间，覆盖冷却期临界点和跨日场景。

### 安全升级与成对回退

1. 保存草稿，完全退出两版应用，备份并核验**旧应用和完整原数据根目录**，包括各代目录、选择指针、数据库及配套文件、PDF、解析文本和设置。预留完整文库副本及 SQLite 临时快照的空间，单独安装 **openFOLIO 0.11**。
2. 首次升级只读解析 `v0.10/entry/current` 所选的活动文库，支持基础库及已恢复的文库。新版在 `v0.11/` 下使用独立副本。若有 0.10 历史但无法确认活动库，请停止并核对原库。仅在没有 0.10 历史时才走 0.9 或空库路径。请勿手动修改指针。
3. 核对文献数量，抽查附件、笔记和历史。导入或恢复的副本会暂停待处理任务。未完成的工单需在副本中新建，订阅范围需重新确认。同一文库正常重启会保留待决事项。
4. 如需回到 0.10，完全退出 0.11，另存新版完整数据，再用**旧应用打开原来的完整文库**。两版修改不会自动合并，禁止就地降级数据库。设置里的回滚按钮只适用于当前版本内可撤销的文库切换。

# openFOLIO 0.10.0

## English

### What changed since 0.9.0

- **Pick up where you left off.** Save a library view such as unread papers with a PDF and at least two stars. The view follows changes in that library. Returning to a search restores the filter before fetching rows.
- **Read and present from the same sources.** Resume a PDF with its position, zoom and panels. Add papers, pages or selected passages to the reading desk (手边), reorder them and return from a source preview to the same control. Presentation mode shows only the chosen material. A whole page can include names or annotations printed in the PDF. Check it before sharing.
- **Pause before returning to private work.** Refresh, history navigation, connection changes and opening another workspace page in the presenting tab keep the presentation covered. Resume after checking the source, or choose 退出演示 to leave. A changed library or invalid ticket cannot reopen the previous paper. Share only the presentation window.
- **Check a citation against its PDF.** Reader answers and Steward briefs link to evidence in the current attachment. Previewing a source keeps your reading position. Earlier excerpts may become unavailable after replacement. Conflicting DOI or arXiv records stay separate, and importing different PDF bytes no longer silently replaces the current file.
- **Review changes before accepting them.** Inspect corrections, retractions and conflicting notices. You can check a single DOI with Crossref, accept or keep individual fields and undo the last field decision. Review Steward direction changes paper by paper. Undo applies where the assigned value still matches, including a value changed away and back.
- **Resume interrupted patrols.** Retry unfinished sources and missing scores in the same run, or explicitly start a full patrol. Triage keeps the first card in place as more results arrive. A refreshed Pulse keeps the previous archive readable while loading.
- **Keep edits with their library.** Notes, drafts, uploads and saved filters check their originating library. After a switch or restart, refresh and reopen Steward to review the current receipt before undoing an action. Save or copy any unsent drafts before changing libraries or upgrading. Older browser drafts may need manual recovery in the original profile. Old note clients must upgrade before writing.

### Upgrade and rollback

1. Save drafts, quit every version completely and allow room for a full library copy plus a temporary SQLite snapshot. Keep the **old application and complete old data root together**. Make and verify a separate copy first. Include the active-library pointer, all library directories, database and sidecar files, PDFs, extracted text, clips and settings. Keep the original OS credentials available. A database checkpoint alone omits attachments. Synced backup snapshots omit desk items and reading positions.
2. Verify the version, platform, signing status and SHA-256 against the matching release. Install **openFOLIO 0.10** beside the old version. On macOS keep both application names. On Windows use the separate default installation directory. Stop if prompted to replace or remove the old app. Use the 0.10 upgrade only with the versioned library layout. Under the configured `openFOLIO` root, 0.9 keeps its `active-library` selection and `app.db`. Version 0.10 works in `v0.10/`, where `entry/current` selects an independent library. Do not move pointers by hand or point either version at the other’s active library.
3. Use a copy of the previously active library. A requested switch takes effect only after startup checks succeed. If importing manually, use **Settings → 备份、迁移与更新 → 无损导入旧版文库**. Verify paper counts, sample PDFs, annotations, notes and history after restart. Review pending jobs before enabling schedules. Reconfigure sign-ins, download monitoring and automatic backup targets as needed. A data directory does not isolate system credentials or browser storage.
4. To roll back, save new drafts, quit the new app and save a separate copy of its complete data directory. Never downgrade either database in place. Open the **old app with its original data root** and verify the active library. The two copies do not merge later edits. Switching an import pointer inside the new root does not restore the old application.

## 简体中文

### 从 0.9.0 升级后有哪些变化

- **保存常用视图。** 例如把「未读、已有 PDF、两星以上」存成一个视图，文库变化时自动重新匹配。回到搜索页时先恢复筛选，再请求列表。
- **从阅读到演示。** 精读会记住位置、缩放和面板。把论文、整页或选段放到「手边」，按需要排序，核对原文后回到刚才的按钮。演示仅展示选中的材料，整页可能含有原文中的署名或批注，请先检查。
- **主动退出后再回到个人界面。** 演示期间刷新、前进后退、断线重连或在同一标签页打开其他工作区页面，画面保持遮盖。可以核对来源后继续，也可以点「退出演示」。文库变更或票据失效时不会重开先前的论文。共享屏幕时请只共享演示窗口。
- **核对引文与 PDF 版本。** 精读问答和管家简报按当前附件定位证据，预览引文保留原阅读位置。更换附件后旧选段可能失效。DOI 或 arXiv 编号冲突的记录分开保存，重复导入不同内容的 PDF 时保留原件并提示冲突。
- **逐项确认修订。** 查看更正、撤稿和互相矛盾的通知，按需向 Crossref 核查单篇 DOI。逐字段决定保留或采纳，可撤销上一次决定。管家批量调整方向时可逐篇勾选，撤销仅作用于当前值仍与应用结果相同的项目，包括改走又改回同一值的情况。
- **巡检可以接着跑。** 在同一轮补跑未完成的来源和缺失评分，也可明确选择重新巡检全部。待审阅加载下一页时保留首张卡片位置，学术脉搏刷新期间仍能阅读先前的归档。
- **按文库核对编辑。** 笔记、草稿、上传和常用视图会核对原属文库。切库或重启后，刷新再打开管家，核对当前文库中的回执后再撤销。切库或升级前先保存或复制未提交的草稿。旧草稿可能需要在原浏览器资料中手动找回。旧客户端需升级后才能写入笔记。

### 安全升级与成对回退

1. 保存草稿并完全退出所有版本，预留一份完整文库副本和 SQLite 临时快照所需的空间。**旧应用和完整旧数据根目录要成对保留**，先另做一份副本并核验。包括 `active-library` 指针、所有文库目录、数据库及其配套文件、PDF、解析文本、剪藏和设置。保留原系统凭据。单独的数据库快照缺少附件，云盘备份快照也不含手边条目和阅读位置。
2. 对照同一发布页核实版本、平台、签名状态及 SHA-256。两版分开安装。macOS 保留原应用名和独立的 **openFOLIO 0.10**，Windows 保留新版独立的默认安装目录。如提示覆盖或卸载旧应用，请停止。确认新版支持版本隔离后再升级。在配置的 `openFOLIO` 根目录下，0.9 沿用原 `active-library` 与 `app.db`，0.10 只在 `v0.10/` 下运行，通过 `entry/current` 选择独立文库。不要手动移动指针，也不要让任一版本打开另一版的活动库。
3. 使用原先实际活动文库的副本。切库请求在启动健康检查通过后才生效。手动导入时选择「设置 → 备份、迁移与更新 → 无损导入旧版文库」。重启后核对论文数量、抽样 PDF、批注、笔记和历史记录，再检查未完成任务并决定是否恢复调度。旧版登录会话、下载监听、自动备份目标不会自动迁入，请按需重新配置。独立数据目录不会隔离系统凭据或浏览器存储。
4. 回退时先保存新草稿，完全退出新版，另存新版完整文库副本。禁止对任一文库就地降级。用**旧应用配原来的完整旧数据根目录**启动并核对当前文库。两版后续改动各自保存，不会自动合并。新版中的导入回滚只切换新根目录内的指针。
