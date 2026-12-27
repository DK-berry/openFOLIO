<div align="center">

<img src="desktop/assets/brand/openfolio-icon-master.png" alt="openFOLIO — 折光棱镜 Signal Prism" width="112" height="112" />

<h1>openFOLIO</h1>

<p>
  <strong>你的本地开源科研雷达。</strong><br />
  <sub>Your local-first research radar.</sub>
</p>

<p>
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0066cc?style=flat-square" alt="MIT 开源协议" /></a>
  <a href="https://github.com/DK-berry/openFOLIO/releases"><img src="https://img.shields.io/github/v/release/DK-berry/openFOLIO?include_prereleases&style=flat-square&label=Release&color=18181b" alt="最新版本" /></a>
  <a href="https://github.com/DK-berry/openFOLIO/releases"><img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-18181b?style=flat-square" alt="支持 macOS 与 Windows" /></a>
  <img src="https://img.shields.io/badge/Stack-Tauri%202%20%2B%20Next.js%20%2B%20Node%2024-15803d?style=flat-square" alt="Tauri 2 + Next.js + Node 24" />
  <img src="https://img.shields.io/badge/Privacy-Local--First%20%C2%B7%20Zero%20Telemetry-0f766e?style=flat-square" alt="本地优先 零遥测" />
</p>

<p>
  <a href="#为什么选择-openfolio">为什么选择 openFOLIO</a> ·
  <a href="#旗舰界面一览">界面一览</a> ·
  <a href="#核心能力矩阵">核心能力</a> ·
  <a href="#60-秒快速上手">快速上手</a> ·
  <a href="#架构与零遥测隐私承诺">架构与隐私</a> ·
  <a href="#本地开发与源码构建">源码构建</a>
</p>

<br />

<img src="docs/screenshots/hero-steward-workbench.png" alt="openFOLIO 自主科研工作台：实时步骤清单、可折叠工具胶囊与停靠式 5 列研究产物对比画布" width="100%" />

</div>

---

## 0.13.0 候选版

本次[源码候选版](CHANGELOG.md#简体中文)重点改善大型文库浏览、PDF 内存占用和面板出错后的恢复。

- **连续阅读。** 双文并排时从本机引擎流式加载第二篇 PDF，及时释放闲置页面资源。文献和图鉴分批显示结果，移动手边卡片不再触发图鉴搜索索引重建。
- **局部恢复。** 面板出错时可点「重试加载」。全应用共 13 处渲染错误边界，覆盖 9 个独立面板以及全局、工作区、精读页和演示页。支持原生 Popover 的浏览器可在对话框上方显示提示。
- **恢复工作。** 后台维护合并重复唤醒，标签页隐藏时暂停工单轮询。受保护的浏览器写入会核对当前文库会话，降低旧标签页误写其他文库的风险。

**工程改进。** 手边桌面和演示页在数据未变化时无需获取写锁。雷达复用 SQLite 日期索引和查询结果。PDF 工作线程共享 64 MiB 输入预算。工作区按需加载大型面板，图鉴缩略图共用一个可见性观察器。架构能力清单按代声明必需表和列。测试逐项核对 160 个路由模块的 235 个显式 HTTP 方法，验证 `libraryFetch` 的文库会话处理，并隔离浏览器测试文库。

**从 0.12 升级前**，请保存草稿、完全退出各版应用，备份并核验旧应用与完整原数据根目录。单独运行 **openFOLIO 0.13**，新版只读解析 0.12 选中的基础库或恢复库，在 `v0.13/` 下升级独立副本。同卷 APFS 附件采用写时复制，修改前可共享数据块。请为 SQLite 临时快照预留空间，不支持克隆时还需要完整副本的空间。回退前另存新版数据，再用 0.12 应用打开原文库。两版修改不会自动合并。请先阅读[安全升级与成对回退指南](CHANGELOG.md#安全升级与成对回退)。

### 从 PDF 图表剪藏到组会演示

1. **框选图表。** 在 PDF 精读中点「框选截图」，框住示意图、曲线、数据表或公式并保存。旧版 PNG 剪藏仍可读取。新剪藏在编码器可用且文件更小时使用 WebP，否则保留原始 PNG。
2. **按印象找回。** 打开「我的文献 → 图鉴」（`/library`），用记得的图注、标签、批注、论文标题、刊会或年份跨论文检索，按类型缩小范围。点开剪藏即可跳回 PDF 原页。手工修改的图注不会被自动生成或批量补全覆盖。
3. **整理手边材料。** 点「放到手边」，打开「手边 → 桌面」。把图表、论文和摘录拖入分区，依次点击两张卡片边缘的圆点连线，标明关系。勾选卡片后点「按主题自动摆群」或「生成本节提纲」。提纲卡可编辑，有原页定位的材料会附上页码。未勾选卡片时，整理范围是整个桌面。
4. **直接演示。** 点「开始演示」进入 `/present`。按分区顺序和区内卡片位置播放，未分组的卡片排在最后。共享前请检查整个桌面的分区名称、图表和提纲。只共享演示窗口，先停止共享，再退出演示。

**剪藏敏感材料前，请先检查快速模型设置。** 配置兼容的模型后，保存剪藏可能自动将框选图片、论文标题和页码发送给所选服务。图鉴搜索使用本地 SQLite FTS5 索引。无模型时，「补全图注」可根据来源信息或批注生成基础说明，桌面也能在本地摆群和起草提纲。

## 为什么选择 openFOLIO？

每周追踪前沿文献往往意味着在期刊目录、预印本信息流、传统文献库、浏览器 PDF 标签页和云端黑盒 AI 网页之间反复切换——阅读队列越积越散、顶会截稿容易错过、批注与 PDF 也被困在各家云端账号里。

**openFOLIO** 将完整的学术文献生命周期收拢进一座遵循 Apple HIG 克制美学的本地优先（Local-First）开源桌面工作台：**免注册账号、无云端绑定、零后台遥测**。底层由 **Tauri 2** 驱动，内置 **Node 24 LTS**、Next.js 独立引擎与本地 **SQLite**，在 macOS 与 Windows 上开箱即用，无需本机配置开发环境。

| 对比维度 | openFOLIO | 传统文献管理软件 | 云端 AI 阅读器 |
| :--- | :--- | :--- | :--- |
| **数据归属与迁移** | 本地 SQLite、系统凭据库、加密 `.folio` 快照及可核验的旧库副本导入 | 本地库为主，跨端常受专有云配额限制 | 默认上传云端，强依赖账号登录 |
| **自主科研管家** | **Steward 2.0**：实时步骤清单、人话可折叠工具胶囊、独立研究产物画布（导出 `.md`/`.csv`/存入论文笔记）与改动审批确认 | 缺失或依赖零散插件 | 单文档黑盒聊天框 |
| **透明科研记忆** | 逐条透明展示偏好来源与日期，支持单条开关/编辑/遗忘撤销、待确认建议条与提示词只读预览 | 无 | 黑盒个性化或无 |
| **快速 / 深度 8 通道混搭** | 自由混搭 **4 种官方 CLI 登录**（Antigravity / Codex / Gemini / Claude）、**3 类钥匙串 API** 与**本地 Ollama**；零 AI 亦可离线完整使用 | 手动单渠道插件 | 锁定平台内置云模型 |
| **2000–当前年份补档** | 六学科均衡初始发现、60 秒 OpenAlex/Crossref 并发核验、动态 `2000–当前年份` 补档与 27 年覆盖率浮层 | 仅手工 RSS / 网页剪藏 | 仅手动单篇上传 |
| **桌面交互体验** | 暖白纸感 Light / 深邃石墨 Dark 双主题，`820×580` 窄窗全功能零溢出，无强制快捷键负担 | 传统高密度工具栏 | 浏览器标签页泛滥 |

---

## 旗舰界面一览

### 1. Steward 2.0 自主科研管家 + 独立研究产物画布 *（见顶部主图）*

让 openFOLIO 助手帮你检索本地文库、对照多篇论文约束机制与消融局限，或梳理近期高价值新文。多步科研任务自动呈现可折叠的**实时执行步骤清单**、清晰中文说明的**工具调用胶囊**，并在停靠式**研究产物画布**中生成可复制、可导出 `.md` / `.csv`、可一键存入指定论文精读笔记、且支持继续追问的结构化报告。

---

### 2. 沉浸式暗黑刷流 &amp; `2000–当前年份` 动态历史补档

在暖白纸感或深邃石墨（Dark Mode）下高效刷阅每日新论文——每张卡片凝练「一句话看懂」「对你的启发」与 Liquid Glass 竖排操作轨；需要系统回溯经典文献时，一键切换 `2000–2026` 自由年份区间，展开 **3×9 年度覆盖率磨砂浮层**，叠映在对数引用演进图谱之上，缺口年份一目了然。

<p align="center">
  <img src="docs/screenshots/triage-immersive-dark.png" alt="深邃石墨暗黑模式沉浸刷流界面，含整洁眉栏、中文看点与 Liquid Glass 竖排操作轨" width="49%" />
  <img src="docs/screenshots/backfill-2000-coverage.png" alt="2000-2026 动态历史补档：3x9 逐年覆盖率磨砂浮层与演进图谱" width="49%" />
</p>

---

### 3. 左右分栏内置 PDF 精读、磨砂划词浮层与真流式原文溯源问答

采用原生 PDF.js 2× Retina 渲染并支持暗黑模式护眼柔光纸面与外置防遮挡 `p.1` 页码眉标；选中任意片段即浮现**单排 macOS 磨砂划词胶囊**，一键荧光高亮、一键**「问 AI 这段话」真流式 SSE 问答**（支持随时停止并保留草稿）或摘录到笔记，并完整支持图表区域剪藏、GFM 表格笔记、零漂移续读与紧凑 `[p.1 ↗]` / `[p.2 ↗]` 可点击跳页胶囊。

<p align="center">
  <img src="docs/screenshots/reader-ai-dark.png" alt="暗黑柔光 PDF 精读工作台：单排磨砂划词浮层、外置 p.1 角标、双色高亮与矢量图、右侧真流式页码溯源 AI 问答表格" width="100%" />
</p>

---

### 4. macOS Sequoia 分组设置、子主题科研记忆与抗限流 SHA-256 更新

采用原生 **macOS Sequoia 五分组侧栏设置架构**与全站统一的 Apple HIG 下拉控件：轻松将日常轻量任务（**快速模型**，如本机免费 **Ollama**）与深度精读/多篇综述（**深度推理模型**，如官方 CLI 账号或 API 密钥）自由混搭，并支持安全清理未引用的旧版迁移副本；右侧透明科研记忆支持**子主题级负反馈微调**（仅降低细分主题权重，绝不误关主研究方向）。同时内置 CCF 校准顶会截稿雷达与抗限流直连回退的应用内更新——双端独立完成 **SHA-256 校验**。

<p align="center">
  <img src="docs/screenshots/ai-routing-memory.png" alt="macOS Sequoia 五分组侧栏设置与统一 Apple HIG 下拉控件，搭配右侧含子主题负反馈微调的透明科研记忆抽屉" width="49%" />
  <img src="docs/screenshots/venues-update-sheet.png" alt="顶会截稿与放榜时间线背景叠加原生应用内更新弹窗与绿色 SHA-256 校验通过徽标" width="49%" />
</p>

---

## 核心能力矩阵

<details open>
<summary><strong>展开查看本地科研工作区、精读待办与主动观察</strong></summary>

1. **待审阅（`/triage`）**：刷流单卡 / 双栏列表双视图、跨学科相关性打分、一句话看懂、迁移启发、6.5 秒撤销收藏/跳过与一键加入精读清单。
2. **历史补档（`/backfill`）**：`2000–当前年份` 动态起止区间、3×9 逐年覆盖率浮层、仅补齐缺口年份断点续跑与对数引用演进图谱。
3. **我的文献（`/library`）**：8 列可排序表格（窄窗右侧操作列粘性固定不裁切）、自定义分组、1–3 星重要度、阅读进度、BibTeX / Markdown 导出与多源在线检索（题目 / DOI / PMID / arXiv ID）。
4. **PDF 精读（`/reader/[id]`）**：2× Retina 阅读器、护眼柔光纸面、单排磨砂划词浮层（一键高亮 / 问 AI 真流式 SSE / 摘录到笔记）、图表框选、版本安全 GFM 表格笔记、零漂移续读与持久化页码溯源问答。
5. **学术热点（`/pulse`）**：首屏缓存秒开 + 非阻塞局部刷新，置顶每日跨学科 **「今日破茧一文」** 与前沿学术快报。
6. **会议与期刊（`/venues`）**：刊会覆盖审计、60 秒 OpenAlex/Crossref 并发核验、CCF 校准截稿与放榜时间轴、自动放榜监控与 `.ics` 日历导出。
7. **学术洞察（`/insights`）**：默认聚焦最新年份的 27 年刊会 × 年份热力图、高产学者排行与交互式学者合作关系图谱。
8. **顶栏「清单」与主动观察浮层**：将精读清单、14 天截稿提醒、自定义待办（「让助手处理」直达对话）与巡检/放榜/周报/高分方向观察规则收口在同一磨砂浮层中。
9. **全库视觉图鉴**在「我的文献」（`/library`）集中展示跨论文的区域剪藏，可按类型筛选、编辑图注并跳回 PDF 原页。
10. **「手边」二维研究桌面**支持拖拽卡片、标注连线、按主题分区和编辑提纲。从桌面启动 `/present`，按保存的布局演示。

</details>

| 接入通道 | 支持服务 | 凭据存储与隐私边界 |
| :--- | :--- | :--- |
| **官方 CLI 账号（免密钥）** | Google Antigravity（`agy`）、OpenAI Codex（`codex`）、Gemini CLI（`gemini`）、Claude Code（`claude`） | 在隔离目录复用本机官方 CLI 登录态，凭据绝不写入 openFOLIO 配置文件 |
| **API 密钥与本机离线** | DeepSeek、Google Gemini、OpenAI 兼容接口，以及支持自动探测标签与自由输入模型名的本地 **Ollama** | 桌面端通过 **macOS Keychain** / **Windows Credential Manager** 托管 API 密钥，明文绝不落盘；自托管 Web 开发模式建议使用环境变量或显式确认后的本机 `0600` 配置 |
| **零模型离线模式** | 内置六学科目录与本地规则引擎 | 不配置任何大模型也可完整使用文献库、PDF 精读、划线笔记、截稿日历与导出功能 |

---

## 60 秒快速上手

### 1. 下载桌面端安装包并核验 SHA-256

本文介绍 0.13.0 源码候选版。已发布的版本和可用安装包请以 [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) 为准，下载后核对同一发布页 `SHA256SUMS.txt` 中的摘要值。要从源码体验候选版，请参阅[本地开发与源码构建](#本地开发与源码构建)。

- 在 **macOS 13+（Apple Silicon 芯片）** 打开 `openFOLIO_<版本号>_arm64.dmg`，将带版本号的应用拖入「应用程序」，保留旧版。
- 在 **Windows 10 / 11（64 位 x64）** 运行 `openFOLIO-<版本号>-windows-x86_64-setup.exe`，使用独立安装目录。若系统缺少 **WebView2 Runtime**，引导程序可能联网补装。

> [!NOTE]
> **社区未公证构建首次启动提示说明**：在正式公证与 Authenticode 代码签名启用前的社区发行版中，macOS Gatekeeper 或 Windows SmartScreen 可能弹出「未知开发者」提示。请先在 [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) 核对发布标签与 `SHA-256` 校验和；确认文件完整可信后，macOS 前往 **系统设置 → 隐私与安全性 → 仍要打开** 放行，Windows 选择 **更多信息 → 仍要运行**。请勿关闭系统级安全保护。

### 2. 三步完成冷启动初始化

1. **填写研究方向**：支持中英文混合输入（例如：气候系统建模、生物医学影像、计算机视觉、能源经济学）。
2. **选择 AI 模式**：一键复用已登录官方 CLI 账号，或输入 API 密钥 / 本地 Ollama（自动安全写入系统钥匙串），也可跳过 AI 离线使用。
3. **勾选追踪刊会**：从并发核验结果中勾选目标刊会，可一键自动停用冷启动默认示例刊会，立即进入专属待审阅流。

### 3. 在应用内检查更新

在更新面板查看发布说明和下载进度。桌面壳与本地引擎分别核验 SHA-256 后才会打开安装程序。请另行核对发布页的签名状态。遇到覆盖旧应用的提示请停止。回退时另存新库，用旧应用打开原来的完整旧库。

---

## 架构与零遥测隐私承诺

openFOLIO 由原生 **Tauri 2** 桌面壳监护内置 **Node 24 LTS + Next.js** 引擎：引擎仅绑定随机 `127.0.0.1` 本机回环端口，并通过每次启动生成的 256 位随机令牌完成 `HttpOnly` 同源会话交换。

```mermaid
flowchart LR
  Shell["Tauri 2 原生桌面壳 (Rust)"]
  Keychain["系统钥匙串 / 凭据管理器"]
  Engine["内置本地引擎 (Node 24 + Next.js on 127.0.0.1)"]
  DB["本地 SQLite (app.db) + PDF 附件 + 加密 .folio 快照"]
  AI["快/深双角色 8 通道 AI (官方 CLI / API / 本地 Ollama)"]
  Meta["公开学术元数据接口 (OpenAlex / Crossref / OpenReview)"]

  Shell -->|"stdin/stdout 私有管道 + 256 位会话令牌"| Engine
  Shell <-->|"API 密钥与备份主密钥"| Keychain
  Engine <-->|"纯本地读写"| DB
  Engine -.->|"按配置发起推理和剪藏图注请求"| AI
  Engine -.->|"按需巡检与元数据核验"| Meta
```

### 诚实的隐私与联网边界

openFOLIO **零埋点、零遥测、零设备指纹上报**。联网行为取决于你的配置。保存剪藏或整理桌面前，请先核对所选的模型服务。

| 数据或功能 | 存储位置 / 联网去向 | 默认行为 |
| :--- | :--- | :--- |
| **SQLite 文献库、PDF、剪藏、笔记与手边材料** | 0.13 桌面端使用默认数据根目录下的 `v0.13/`，根目录为 macOS 的 `~/Library/Application Support/openFOLIO` 或 Windows 的 `%APPDATA%\openFOLIO` | 本地存储。图鉴检索按需在内存中建立索引。 |
| **本机诊断与空间账册** | 两个只读接口都要求当前文库会话。内存中最多保留 256 条事件名和耗时区间。账册按代统计数据库与附件大小。 | 不自动上传或清理。逻辑占用包含共享数据块。响应不含路径、标题、查询内容或凭据。 |
| **API 密钥与加密备份主密钥** | 桌面端：macOS Keychain / Windows Credential Manager | 桌面端明文绝不落盘；自托管 Web 开发模式建议使用环境变量或显式确认后的本机 `0600` 配置 |
| **加密 `.folio` 备份** | 用户自选本地目录或云盘同步目录 | 保留图鉴元数据、手工图注、已保存的桌面布局及其在用来源卡片和提纲。排除阅读位置、已移除卡片和桌面操作结果缓存。回退请另存完整本地副本。 |
| **图注生成与桌面整理** | 保存或补全图注时，快速模型可能收到框选图片、论文标题和页码。摆群和生成提纲时，可能发送简短摘录、图注、提纲片段和论文信息。 | 处理敏感内容前请选择可信的本地模型或停用模型。离线剪藏可保留为待补全状态。 |
| **核查本篇** | 仅将该篇 DOI 发给 Crossref | 手动发起。引用前请阅读出版方通知。 |
| **刊会雷达、多源检索与截稿日历** | 请求公开 OpenAlex、Crossref、OpenReview 或会议官方日历源 | 按需或定时触发，仅发送刊会 ID、ISSN 或检索词，绝不绕过付费墙 |
| **云端大模型 / 官方 CLI / 本地 Ollama** | 将当前提问、摘要或所选 PDF 片段发送至你自行选择的通道 | 按需触发；选用本地 **Ollama** 或无 AI 模式可实现推理全程 100% 留在本机 |
| **检查更新与下载目录监听** | 手动检查时匿名读取公开 GitHub Releases 元数据与 `SHA256SUMS.txt`；下载监听仅读取本机 PDF | 新建桌面文库默认 **关闭监听、仅手动检查更新** |

完整 IPC 契约、进程监护与原子恢复细则详见 [FULL-DESKTOP-ARCHITECTURE.md](desktop/docs/FULL-DESKTOP-ARCHITECTURE.md) 与 [IPC-CONTRACT.md](desktop/docs/IPC-CONTRACT.md)；浏览器扩展使用说明见 [extensions/folio-connector/README.md](extensions/folio-connector/README.md)。

---

## 本地开发与源码构建

环境要求：**Node.js 24 LTS（Krypton）** 与 **npm**；桌面端打包另需 **Rust stable** 工具链及对应平台 WebView / Tauri 2 构建依赖。

```bash
# 1. 安装依赖并启动本地开发服务（仅监听 127.0.0.1:13210）
npm ci
npm run dev

# 2. 运行中立性守卫、类型检查、零警告 Lint 与单元测试
npm run check:neutral
npm run typecheck
npm run lint
npm test

# 3. 打包桌面端内置引擎与启动资源（锁定 Node 24 LTS）
cd desktop
npm ci
npm run build
```

隔离运行 Playwright、0.9 至 0.12 各代往返升级以及 macOS 上的 APFS 克隆验证见[跨版本验收指南](tests/interop/README.md)。

<details>
<summary><strong>展开查看桌面端完整打包与 Rust 校验命令</strong></summary>

```bash
# 在 desktop/ 目录执行
npm run typecheck
npm run lint
npm test

# 构建 macOS Apple Silicon DMG
bash package-mac.sh

# 构建 Windows x64 NSIS 安装器
npm run tauri build -- --bundles nsis --ci

# 在 desktop/src-tauri/ 目录执行 Rust 检查
cargo fmt --check
cargo test --release --locked
cargo clippy --release --all-targets --locked -- -D warnings
```

签名与发布校验流程详见 [RELEASE-SIGNING.md](desktop/docs/RELEASE-SIGNING.md)。

</details>

---

## 贡献、安全与开源许可

- **源码仓库**：[DK-berry/openFOLIO](https://github.com/DK-berry/openFOLIO)
- **问题与建议**：[GitHub Issues](https://github.com/DK-berry/openFOLIO/issues)
- **参与贡献**：请参阅 [CONTRIBUTING.md](CONTRIBUTING.md)（含 PR 规范、合成测试数据要求与图标资产构建流程）。
- **安全与隐私**：安全漏洞请通过 [SECURITY.md](SECURITY.md) 中的私报渠道提交。
- **开源许可**：openFOLIO 自研代码与原创 **折光棱镜（Signal Prism）** 品牌资产按 [MIT License](LICENSE) 开源；第三方组件许可与上游出处详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
