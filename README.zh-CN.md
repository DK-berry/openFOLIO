<div align="center">

<img src="desktop/assets/brand/openfolio-icon-master.png" alt="openFOLIO — 折光棱镜 Signal Prism" width="84" height="84" />

<h1>openFOLIO</h1>

<p>
  <strong>你的本地优先开源科研雷达与文献精读工作台。</strong><br />
  <sub>你的本地开源科研雷达。 · Your local-first research radar.</sub>
</p>

<p>
  <a href="README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong>
</p>

<p>
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><img src="https://img.shields.io/badge/Release-v0.16.0-18181b?style=flat-square" alt="版本 v0.16.0" /></a>
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><img src="https://img.shields.io/badge/Platforms-macOS%20Apple%20Silicon%20%26%20Windows%20x64-0066cc?style=flat-square" alt="支持 macOS Apple Silicon 与 Windows x64" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-15803d?style=flat-square" alt="MIT 开源协议" /></a>
  <img src="https://img.shields.io/badge/Local--First-Zero%20Telemetry-0f766e?style=flat-square" alt="本地优先 零遥测" />
</p>

<p>
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><strong>下载桌面安装包</strong></a> &nbsp;·&nbsp;
  <a href="docs/TROUBLESHOOTING.md">安装与排障指南</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">更新日志</a>
</p>

<br />

<img src="docs/showcase/hero-bilingual-tour.gif" alt="openFOLIO v0.16.0 实机演示：侧栏一键中英切换、智能文献刷流、双文并排精读三行差异卡与手边二维研究桌面" width="100%" />

</div>

---

## 为什么选择 openFOLIO？

- **一座工作台贯通科研全链路**：顶刊顶会追踪、截稿放榜日历、双栏 PDF 精读、全库视觉图鉴、原页可核阅读计划、二维研究桌面与可核验 AI 管家合而为一。
- **100% 本地优先、数据完全自主**：SQLite 数据库与 PDF 附件全部存于本机，免注册账号、无云端锁定、零遥测，并内置独立代际无损升级与一键回退。
- **零门槛自由接入 AI，也支持纯零 AI**：直接复用本机已登录的官方 CLI，或接入任意 OpenAI / Anthropic / DeepSeek / OpenRouter API，或本地 **Ollama**，不配任何模型同样完整可用。
- **原生中英双语与可信精读保护**：全站 22 个业务域界面、浏览器扩展、导出模板与 AI 输出语言一键切换（`English ↔ 简体中文`），结合开箱零门槛首篇找论文引导与自动 PDF 身份验真防错件保护。

---

## 核心功能全景

### 1. 智能文献雷达、截稿日历与每日热点

- **跨学科刊会自由追踪**：自由管理任意学科顶刊与顶会，支持定时巡检、`2000–当前年份` 动态历史补档、截稿倒计时（北京时间 UTC+8）与 `.ics` 一键导出。
- **破茧一文与学术热点**：每日置顶一篇跨学科启发佳作，搭配多源前沿动态与会议放榜跟踪，帮你跳出信息茧房。

| 顶会截稿与放榜追踪 | 破茧一文与每日学术热点 |
| :---: | :---: |
| <img src="docs/showcase/en-radar-venues.png" alt="跨学科顶会截稿倒计时、里程碑与放榜追踪面板（纸白浅色模式）" width="100%" /> | <img src="docs/showcase/en-pulse-serendipity.png" alt="每日跨学科破茧一文置顶与学术热点流（纸白浅色模式）" width="100%" /> |

---

### 2. 沉浸式 PDF 精读、视觉图鉴与二维研究桌面

- **随手即得的原位精读工具**：划词一键弹出**原位速解**，纯点击查看**引文轻瞥**与跨篇**库内回响**，双文并排自动提炼**核心问题 / 核心方法 / 关键结论三行差异卡**。
- **从图表剪藏到组会演示**：框选论文架构图、曲线、数据表或公式自动汇入**我的文献 → 图鉴**（`列表 | 卡片 | 图鉴`），拖入**手边二维研究桌面**分区连线、自动起草提纲，一键开启纯净**演示模式**。

<p align="center">
  <img src="docs/showcase/reader-gallery-desk.gif" alt="从精读到汇报全流程：PDF 划词原位速解、引文轻瞥、全库视觉图鉴与灯箱、手边二维研究桌面与一键演示" width="100%" />
</p>

<p align="center">
  <img src="docs/showcase/en-reader-parallel.png" alt="PDF 双文并排精读与居中悬浮的三行核心差异对照卡" width="100%" />
</p>

---

### 3. 可核验阅读计划与可恢复 AI 科研管家（Steward 2.0）

- **基于 PDF 原页的阅读计划（`/reading-plans`）**：从近期收藏论文中核验物理 PDF 原文页码，审卡确认研究问题分组，先预览编辑草稿、再按勾选显式加入阅读任务，并支持重启查回执与按行无损撤销。
- **断点可续的科研工单**：跨篇文献对比与方法审计按步骤持久化执行，遇到证据缺口自动停在**待你拍板（Needs-You）**审批卡，重启应用也能无缝接续。
- **可回 PDF 原页证据表与透明记忆**：点击表格任意单元格直接核对原文逐字引文并跳回对应 PDF 页码，支持 `.md` / `.csv` 导出，科研偏好记忆逐条透明可改可撤。

<p align="center">
  <img src="docs/showcase/steward-work-items.gif" alt="Steward 2.0 可恢复科研工单、待决拍板卡、三列可回原页证据表与原文引文溯源窗格" width="100%" />
</p>

---

### 4. 原生双语界面与本地研究生态

- **无缝中英双语切换**：侧栏与设置页（`跟随系统 / 简体中文 / English`）双向实时同步，跨标签页联动、桌面原生首选项持久化，并配套双语 `openFOLIO Connector` 浏览器扩展。
- **无感 PDF 自动入库**：配合 Chromium 扩展或只读监听 `~/Downloads` 下载目录，自动按 DOI/题名核对匹配并附着本地 PDF（含 SHA-256 校验）。

<p align="center">
  <img src="docs/showcase/zh-workspace-overview.png" alt="openFOLIO 原生简体中文纸白工作台：完整中文侧栏导航、文献刷流卡片与中英双语切换条" width="100%" />
</p>

---

## 30 秒快速上手

### 桌面端安装包（推荐）

前往 [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases/latest) 直接下载 **macOS（Apple Silicon `.dmg`）** 或 **Windows（`x64 .exe`）** 独立安装包——底层基于 Tauri 2 与内置 Node 24 引擎，开箱即用，无需配置开发环境。

> [!TIP]
> **开源社区安装包首次打开提示**：macOS 将 `openFOLIO.app` 拖入「应用程序」后，右键选择「打开」（或在「系统设置 → 隐私与安全性」点「仍要打开」）；Windows SmartScreen 弹窗点「更多信息 → 仍要运行」。详细步骤与常见问题见 [安装与排障指南](docs/TROUBLESHOOTING.md)。

### 从源码运行

需要 **Node.js 24 LTS**（或 `>= 22`）。

```bash
git clone https://github.com/DK-berry/openFOLIO.git && cd openFOLIO
npm ci
npm run dev
```

启动后在浏览器访问 `http://127.0.0.1:13210`。

---

## 文档导航、社区与开源协议

| 文档 | 说明 |
| :--- | :--- |
| [CHANGELOG.md](CHANGELOG.md) | 版本演进记录、`v0.16.0` 核心变更与独立代际安全升级/回退指南 |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | 桌面端首次打开放行、AI 通道配置、PDF 自动匹配与文库恢复排障 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 本地开发约定、验收门禁与 PR 协作指南 |
| [SECURITY.md](SECURITY.md) | 本地优先隐私边界与安全漏洞负责任披露流程 |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | 开源社区行为准则 |
| [Issues](https://github.com/DK-berry/openFOLIO/issues) · [Releases](https://github.com/DK-berry/openFOLIO/releases) | 缺陷反馈、需求建议与桌面安装包下载 |

`v0.16.0` 内置预设、初始刊会目录与展示样例严格保持**全学科中性**，面向自然科学、工程、医学、计算与社会科学等所有研究领域。

本项目基于 [MIT License](LICENSE) 开源。
