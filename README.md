<p align="center">
  <img src="desktop/assets/brand/openfolio-icon-master.png" alt="openFOLIO · Signal Prism" width="112" height="112" />
</p>

<h1 align="center">openFOLIO</h1>

<p align="center">
  <strong>你的本地开源科研雷达。</strong><br />
  <em>Your local-first research radar.</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0066cc.svg" alt="License: MIT" /></a>
  <a href="https://github.com/DK-berry/openFOLIO/releases"><img src="https://img.shields.io/badge/macOS-13%2B%20Apple%20Silicon-18181b.svg" alt="macOS 13+ Apple Silicon" /></a>
  <a href="https://github.com/DK-berry/openFOLIO/releases"><img src="https://img.shields.io/badge/Windows-10%2F11%20x64-18181b.svg" alt="Windows 10/11 x64" /></a>
  <img src="https://img.shields.io/badge/Runtime-Node%2024%20LTS-15803d.svg" alt="Node 24 LTS" />
</p>

<p align="center">
  <a href="https://github.com/DK-berry/openFOLIO">项目主页</a> ·
  <a href="https://github.com/DK-berry/openFOLIO/releases">发行版下载</a> ·
  <a href="desktop/docs/FULL-DESKTOP-ARCHITECTURE.md">架构文档</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a> ·
  <a href="SECURITY.md">安全与隐私</a>
</p>

---

**openFOLIO** 是一款面向研究者的本地优先（local-first）开源桌面科研工作台。输入你的研究方向，即可自动匹配并并发核验核心顶会与期刊，持续追踪公开发表的论文标题与摘要，在一处完成每日文献筛选、历史补档、PDF 精读剪藏、学术热点跟踪与学者图谱洞察。

桌面端由 **Tauri 2** 驱动，内置 **Node 24 LTS**、Next.js 独立引擎与本地 SQLite 数据库，开箱即用，无需本机配置任何开发环境。

## 核心功能一览

- **研究雷达与刊会核验**：输入中英文研究方向，结合大模型与 OpenAlex / Crossref 公开索引推荐并并发核验 15–25 个核心顶会与期刊；未自动查到 ISSN 的刊会同样支持手动开启追踪或补填。
- **每日待审阅与 2015–2026 历史补档**：按相关度排序高效筛选每日新论文，支持十年级历史回填、来源覆盖追踪与截稿倒计时（含 `.ics` 日历导出）。
- **本地 PDF 精读与图表剪藏**：原生流畅渲染本地 PDF，支持区域截图剪藏、文字高亮、Markdown 笔记导出以及基于原文页码定位的 AI 摘要与问答。
- **学术热点与学者洞察**：每日「今日破茧一文」与领域动态追踪，维护学者共著网络与主页外链。
- **openFOLIO Connector 浏览器扩展**：在日常已登录机构账号的 Edge / Chrome 浏览器中一键将合法获取的论文 PDF 发送至本机桌面端精读（详见 [Connector 配对指南](extensions/folio-connector/README.md)）。

## 双模式大模型接入

openFOLIO 支持灵活的双模式大模型配置，且**不配置任何模型也能完整管理本地文献、阅读 PDF 与记笔记**：

| 接入模式 | 支持方式 | 凭据存储与隐私 |
| --- | --- | --- |
| **模式一：官方 CLI 账号免密钥** | Google Antigravity（`agy`）、OpenAI Codex（`codex`）、Gemini CLI（`gemini`）、Claude Code（`claude`） | 直接复用本机官方 CLI 的登录态，凭据不写入 openFOLIO 配置文件 |
| **模式二：API Key 与本地模型** | DeepSeek、Gemini、OpenAI 兼容接口，以及完全离线的 **Ollama** 本地模型 | API 密钥统一托管于系统钥匙串 / 凭据管理器（macOS Keychain / Windows Credential Manager），明文不落盘 |

## 本地隐私边界与数据目录

- **透明追踪原则**：openFOLIO 仅追踪公开发表的论文标题与摘要目录，**绝不**自动绕过权限或自动付费下载 PDF。
- **诚实的联网边界**：文献库、PDF、批注与配置均保存在本机；仅在你触发联网检索/刊会巡检、调用云端大模型或使用云盘同步目录备份时，才会按需发送相应内容。请确认待提交给云端模型的论文或笔记具有合法分享权限。
- **按需更新与保守默认**：仅在你主动点击「检查更新」时匿名查询公开正式版元数据，不开启后台静默上报；桌面端新建文库默认关闭「自动监听下载目录」，需要时可在设置页手动开启。
- **默认本地数据目录**：
  - macOS：`~/Library/Application Support/openFOLIO`
  - Windows：`%APPDATA%\openFOLIO`

## 桌面加密备份与受控恢复

- 在「偏好与设置 → 数据备份」中可指定本地目录或云盘同步目录（如 iCloud Drive / OneDrive / Google Drive 同步文件夹）创建加密 `.folio` 快照，包含数据库、附件与脱敏设置。
- 恢复时需选择同一目录内的已登记加密快照并明确确认：桌面端会使用原系统凭据库密钥解密并校验完整性、文件摘要与 `SQLite integrity_check`，验证全部通过后才原子切换 `active-library` 并在完全重启后进入新的恢复副本，原库完整保留以便随时回滚。
- 跨机器迁移前请先安全备份并核对原系统凭据与快照；完整恢复与回滚步骤请参阅 [恢复与回滚文档](desktop/docs/FULL-DESKTOP-ARCHITECTURE.md#恢复与回滚)。

## 安装、本地开发与构建

### 桌面正式版安装

- 支持 **macOS 13+ Apple 芯片** 与 **Windows 10/11 x64（需 WebView2）**。
- 请仅从 [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) 获取正式发行版，并核对发布说明中的 `SHA-256` 校验值与系统签名；请勿将临时签名预览版视作正式公开安装包。

### 本地源码运行与构建

环境要求：**Node.js 24 LTS（Krypton）**；构建桌面壳另需 Rust 工具链与对应平台 WebView 依赖。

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

## 文档、贡献与开源许可

- 源码仓库：[https://github.com/DK-berry/openFOLIO](https://github.com/DK-berry/openFOLIO)
- 问题反馈：[https://github.com/DK-berry/openFOLIO/issues](https://github.com/DK-berry/openFOLIO/issues)
- 架构与验证：[FULL-DESKTOP-ARCHITECTURE.md](desktop/docs/FULL-DESKTOP-ARCHITECTURE.md) · [IPC-CONTRACT.md](desktop/docs/IPC-CONTRACT.md) · [RELEASE-SIGNING.md](desktop/docs/RELEASE-SIGNING.md)
- 贡献与安全：[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md)
- 开源许可：本项目原创代码与 Signal Prism 图标资产按 [MIT License](LICENSE) 开源；第三方组件与上游出处详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
