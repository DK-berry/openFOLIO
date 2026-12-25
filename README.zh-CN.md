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
  <a href="#核心功能">核心功能</a> ·
  <a href="#60-秒快速上手">快速上手</a> ·
  <a href="#架构与隐私边界">架构与隐私</a> ·
  <a href="#本地开发与源码构建">源码构建</a> ·
  <a href="https://github.com/DK-berry/openFOLIO/releases">发行版下载</a>
</p>

<br />

<img src="docs/screenshots/hero-triage.png" alt="openFOLIO 沉浸式待审阅工作区与折光棱镜侧栏" width="100%" />

</div>

---

## 为什么选择 openFOLIO？

每周追踪新论文往往意味着在期刊目录、arXiv 订阅流、传统文献库、浏览器 PDF 标签页和云端 AI 网页之间反复切换——文献队列越积越散、顶会截稿容易错过、精读笔记和原始 PDF 也被锁在不同云端账号里。

**openFOLIO** 把完整的学术文献工作流收拢到一座本地优先（Local-First）的开源桌面工作台：无需注册账号、无云端绑定、零后台遥测。底层由 **Tauri 2** 驱动，随包内置 **Node 24 LTS**、Next.js 独立引擎与本地 **SQLite**，双击即用，无需本机配置任何开发环境。

| 对比维度 | openFOLIO | 传统文献管理软件 | 云端 AI 阅读器 |
| :--- | :--- | :--- | :--- |
| **数据归属与存储** | 本地 SQLite + 系统钥匙串 + 加密 `.folio` 快照；免登录、无云端存储配额 | 本地存储为主，跨端常受限于专有云空间配额 | 默认上传云端，强依赖账号登录 |
| **大模型接入方式** | **双模式**：支持复用本机官方 CLI 登录态（Antigravity / Codex / Gemini / Claude）*与* API 密钥 / 本地 **Ollama**；零模型也可离线完整使用 | 依赖第三方插件手动填密钥 | 绑定平台内置模型与按月订阅制 |
| **智能刊会雷达与补档** | 60 秒按研究方向自动匹配并并发核验推荐的刊会（OpenAlex / Crossref），支持 2000–当前年份动态区间历史补档 | 需手工维护 RSS 或逐篇网页抓取 | 仅支持单篇手动上传，无系统化刊会追踪 |
| **全链路科研工作区** | 7 大原生工作区：待审阅、历史补档、8 列我的文献、内置 PDF 精读与 AI、学术热点、截稿日历（`.ics`）、学术洞察 | 侧重文献归档与引文排版 | 侧重单篇对话问答 |
| **交互体验** | 克制的 Apple HIG 桌面排版，无强制快捷键负担 | 传统高密度菜单栏 | 聊天框驱动的网页界面 |

---

## 核心功能

### v0.7.0 新功能

- **六学科均衡发现**。新文库默认每类追踪两种期刊，覆盖计算机与 AI、医学与生命科学、物理与综合科学、工程与材料、经济与社会科学、数学统计与环境。
- **2000–当前年份动态补档**。选择单年或区间，按年查看覆盖情况，补齐缺失年份并从断点继续。
- **Steward 2.0**。查看执行步骤，展开工具胶囊核对结果，确认需要授权的操作。对比表和综述可在产物画布中查看、导出或存入论文笔记。
- **透明科研记忆**。预览模型将使用的偏好，接受或忽略候选记忆，随时编辑、停用或删除已保存的记录。
- **双角色、八通道模型路由**。为 Fast 与 Deep 分别选择下表中的四种官方 CLI 账号、三种 API 服务或本机 Ollama。
- **应用内一键更新**。点击下载后，桌面壳和引擎会独立校验 SHA-256。社区版通过校验后打开磁盘映像或 Windows 安装器，由用户完成安装。

### 1. 60 秒快速引导：双模式大模型 + 实时并发核验刊会追踪

输入中英文研究方向，openFOLIO 会结合大模型（或内置本地目录）与 OpenAlex / Crossref 公开索引，并发核验推荐的核心顶会与期刊（自动校验 ISSN 与来源 ID）；暂未自动查到 ISSN 的刊会同样开放开关，支持手动开启追踪或补填。

<p align="center">
  <img src="docs/screenshots/dual-mode-ai.png" alt="双模式大模型接入：官方 CLI 账号与 API 密钥、本地 Ollama" width="49%" />
  <img src="docs/screenshots/onboarding-ai-venues.png" alt="60 秒引导并发核验 24 个跨学科顶会与期刊" width="49%" />
</p>

| 接入模式 | 支持方式 | 凭据存储与隐私边界 |
| :--- | :--- | :--- |
| **模式一：官方 CLI 账号免密钥** | Google Antigravity（`agy`）、OpenAI Codex（`codex`）、Gemini CLI（`gemini`）、Claude Code（`claude`） | 直接在隔离临时目录复用本机官方 CLI 的登录态，凭据绝不写入 openFOLIO 配置文件 |
| **模式二：API 密钥与本地模型** | DeepSeek、Google Gemini、OpenAI 兼容接口，以及完全离线的 **Ollama** 本地模型 | API 密钥统一托管于 **macOS Keychain** / **Windows Credential Manager**，明文不落盘 |
| **零模型离线模式** | 内置本地目录与规则引擎 | 不配置任何大模型也能完整管理文献库、阅读 PDF、划线批注与导出 BibTeX / Markdown |

<details>
<summary><strong>展开查看代理继承与透明追踪细则</strong></summary>

- **自动继承系统代理**：自动读取 macOS（`scutil`）与 Windows 静态代理配置，同时强制保持本机回环流量（`127.0.0.1`、`localhost`、`::1`）直连。
- **透明追踪承诺**：openFOLIO 仅追踪公开发表的论文标题与摘要目录，**绝不**自动绕过权限或自动付费下载 PDF。
- **实时状态反馈**：官方账号连通测试带实时计时器，并发刊会核验全程流式展示 3 步进度与验证来源。

</details>

---

### 2. 左右分栏内置 PDF 精读、原文定位 AI 提问与自动保存笔记

在同一窗口左读 PDF、右写结构化笔记或随时向 AI 精读助手提问。回答自动附带可点击的原文页码引用卡片（`p.1`、`p.2`），一键跳回对应页与原文摘录。

<p align="center">
  <img src="docs/screenshots/reader-ai.png" alt="左右分栏内置 PDF 精读阅读器与带原文页码定位的 AI 问答" width="100%" />
</p>

<details>
<summary><strong>展开查看精读阅读器与剪藏能力</strong></summary>

- **原生 PDF.js 渲染**：2× Retina 清晰画布渲染、护眼柔光/原纸色调切换、自适应宽度缩放、左栏目录大纲与全文检索。
- **文本划词与图表框选剪藏**：划词高亮或直接框选图表与公式，一键插入精读笔记或发给 AI 助手结合当前页原文解读。
- **结构化笔记自动保存**：支持编辑/分栏预览与版本冲突保护，内置精读模板，支持一键导出 **Obsidian `.md`**、**Markdown** 与 **BibTeX（`.bib`）**。
- **openFOLIO Connector 浏览器扩展**：在已登录机构账号的 Chrome / Edge 页面一键将合法获取的论文 PDF 发送至本机桌面端（通过短期会话配对码经 `127.0.0.1` 传输，详见 [extensions/folio-connector/README.md](extensions/folio-connector/README.md)）。

</details>

---

### 3. 顶会截稿与放榜日历、学术洞察与 7 大全功能工作区

除每日新文筛选外，openFOLIO 还提供 CCF 校准的顶会时间轴（摘要截稿、正文截稿、Rebuttal、放榜通知、历年录用率）与一键 `.ics` 日历导出，覆盖刊会审计、8 列文献管理、学术热点与学者共著图谱。

<p align="center">
  <img src="docs/screenshots/venues-insights.png" alt="顶会截稿与放榜日历、录用率、放榜监控与 .ics 日历导出" width="100%" />
</p>

<details>
<summary><strong>展开查看全部 7 大科研工作区</strong></summary>

1. **待审阅（`/triage`）**：支持「刷流单卡」与「双栏列表」双视图，自动按研究方向打分并呈现一句话看懂、跨领域迁移启发与负反馈过滤。
2. **历史补档（`/backfill`）**：按已追踪刊会进行 2000–当前年份动态区间系统回填，逐年覆盖矩阵与缺口补齐清晰可查。
3. **我的文献（`/library`）**：8 列可排序文献表、自定义分组、1–3 星重要度评级、阅读进度记录与多源联网检索入库。
4. **PDF 精读（`/reader/[id]`）**：左右分栏阅读器、区域截图剪藏、自动保存 Markdown 笔记与页码定位 AI 问答。
5. **学术热点（`/pulse`）**：每日跨学科 **「今日破茧一文」** 推荐与学术圈/顶会动态追踪。
6. **会议与期刊（`/venues`）**：刊会覆盖审计、CCF 校准的截稿倒计时、放榜监控与 `.ics` 日历导出。
7. **学术洞察（`/insights`）**：刊会 × 年份矩阵热力图、高产学者分布与交互式学者合作关系图谱。

</details>

---

## 60 秒快速上手

### 1. 下载桌面端安装包

请仅从 [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) 获取对应平台的发行版，并核对 `SHA256SUMS.txt` 中的 SHA-256 校验值。v0.7.0 安装包分别为 `openFOLIO_0.7.0_arm64.dmg` 和 `openFOLIO-0.7.0-windows-x86_64-setup.exe`。

- **macOS 13+（Apple Silicon 芯片）**：打开 `.dmg`，将 **openFOLIO** 拖入「应用程序」后双击启动。
- **Windows 10 / 11（64 位 x64）**：运行 NSIS `.exe` 安装器（依赖系统 **WebView2 Runtime**，缺失时引导程序可能联网补装）。

> [!NOTE]
> **未公证 / 预览版本首次打开提示说明**：在正式公证与 Authenticode 代码签名完成前的预览构建中，macOS Gatekeeper 或 Windows SmartScreen 可能弹出「未知开发者」拦截提示。请先在 [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) 核对发布标签与 `SHA-256` 摘要；确认来源可信后，macOS 可前往 **系统设置 → 隐私与安全性 → 仍要打开** 放行，Windows 可在提示窗口选择 **更多信息 → 仍要运行**。请勿关闭系统级全局安全保护。

### 2. 三步完成初始化

1. **填写研究方向**：支持中英文混合（如「多模态计算机视觉、气候建模、生物医学影像」）。
2. **选择大模型方式**：一键选用本机已授权的官方 CLI 账号（`agy` / `codex` / `gemini` / `claude`），或切换至系统钥匙串托管的 API 密钥 / 本地 Ollama；也可以跳过大模型直接离线使用。
3. **确认追踪刊会**：勾选核验通过的顶会与期刊，即可进入每日待审阅流。

---

## 架构与隐私边界

openFOLIO 采用 **Tauri 2** 原生桌面壳监护内置 **Node 24 LTS + Next.js** 独立引擎的架构：引擎仅绑定随机 `127.0.0.1` 本机回环端口，并通过每次启动动态生成的 256 位会话令牌完成 `HttpOnly` 同源认证交换。

```mermaid
flowchart LR
  Shell["Tauri 2 原生桌面壳 (Rust)"]
  Keychain["系统钥匙串 / 凭据管理器"]
  Engine["内置本地引擎 (Node 24 + Next.js on 127.0.0.1)"]
  DB["本地 SQLite (app.db) + PDF 附件 + 加密 .folio 快照"]
  AI["双模式大模型 (官方 CLI / API / 本地 Ollama)"]
  Meta["公开学术元数据接口 (OpenAlex / Crossref / OpenReview)"]

  Shell -->|"stdin/stdout 私有管道 + 256 位会话令牌"| Engine
  Shell <-->|"API 密钥与备份主密钥"| Keychain
  Engine <-->|"纯本地读写"| DB
  Engine -.->|"按需发起推理请求"| AI
  Engine -.->|"按需巡检与元数据核验"| Meta
```

### 诚实的隐私与联网边界

我们绝不宣称「绝对断网还能跑云端 AI」。下表清晰列明哪些数据永不离开本机，哪些动作会按需联网：

| 数据或功能 | 存储位置 / 联网去向 | 默认行为 |
| :--- | :--- | :--- |
| **文献库 SQLite、PDF、批注与笔记** | 严格保存在本机目录（macOS：`~/Library/Application Support/openFOLIO`；Windows：`%APPDATA%\openFOLIO`） | 纯本地存储；openFOLIO 不设官方云端服务器 |
| **API 密钥与备份密钥** | macOS Keychain / Windows Credential Manager | 绝不以明文写入本地配置文件 |
| **桌面加密 `.folio` 备份** | 用户指定的本地目录或云盘同步目录（iCloud Drive / OneDrive / Google Drive） | 按需触发；恢复前在本机校验完整摘要与 `SQLite integrity_check`，通过后原子切换并保留原库以便回滚 |
| **刊会雷达、多源检索与截稿日历** | 请求公开的 OpenAlex、Crossref、OpenReview 或会议官方日历源 | 按需或按用户配置的同步触发，仅发送刊会 ID、ISSN 或检索词 |
| **云端大模型 / 官方 CLI 推理** | 将你发起的问题、摘要或所选 PDF 片段发送至你自行选定的模型服务商 | 按需触发；选用本地 **Ollama** 或关闭大模型即可实现推理全程不离本机 |
| **检查更新与下载目录监听** | 检查更新时读取公开的 GitHub Releases 元数据，启动更新后下载安装包和 `SHA256SUMS.txt`。下载监听仅读取本机 PDF | 新建桌面文库默认 **关闭监听、仅手动检查更新** |

完整的 IPC 契约、进程组生命周期监护与恢复回滚操作，请参阅 [FULL-DESKTOP-ARCHITECTURE.md](desktop/docs/FULL-DESKTOP-ARCHITECTURE.md) 与 [IPC-CONTRACT.md](desktop/docs/IPC-CONTRACT.md)。

---

## 本地开发与源码构建

环境要求：**Node.js 24 LTS（Krypton）** 与 **npm**；打包桌面壳另需 **Rust stable** 工具链及对应平台 WebView / Tauri 2 构建依赖。

```bash
# 1. 安装依赖并启动本地开发服务（仅监听 127.0.0.1:13210）
npm ci
npm run dev

# 2. 类型检查、零警告 Lint 与单元测试
npm run typecheck
npm run lint
npm test

# 3. 打包桌面端内置引擎与启动资源（锁定 Node 24 LTS）
cd desktop
npm ci
npm run build
```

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
