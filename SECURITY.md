# Security and privacy / 安全与隐私

**Do not post vulnerability details in public issues, pull requests or discussions.** For setup problems, start with the [FAQ](docs/TROUBLESHOOTING.md).

**请勿在公开议题、PR 或讨论中披露漏洞细节。** 安装和配置问题请先查[快速排障](docs/TROUBLESHOOTING.md)。

## Reporting privately / 私下报告

### English

1. Sign in to GitHub and open [Security → Advisories](https://github.com/DK-berry/openFOLIO/security/advisories). If **Report a vulnerability** is available, use that private form. If it is missing, use the [feature request form](https://github.com/DK-berry/openFOLIO/issues/new?template=feature_request.yml) only to request private reporting. Enter “Enable private reporting” in the required fields. Wait for a confirmed private channel before sharing details.
2. Include the version, installation source, OS, expected behavior, impact and minimal steps using synthetic data. Never attach real papers, libraries, raw logs, browser profiles, certificates, local paths, pairing codes or API keys. Maintainers will verify the impact in an isolated library and coordinate a fix and disclosure.
3. If a key or token may have leaked, revoke it with the provider immediately. Quit the app and replace the credential before resuming use.

### 简体中文

1. 登录 GitHub，打开[安全公告](https://github.com/DK-berry/openFOLIO/security/advisories)。如有 **Report a vulnerability**，请用该私密表单。若入口不可用，仅通过[功能建议表单](https://github.com/DK-berry/openFOLIO/issues/new?template=feature_request.yml)请求开通私报，必填项均可填写「请开启私密报告」。等维护者确认私密渠道后再提供详情。
2. 私下提供应用版本、安装来源、操作系统、预期行为、影响和合成数据下的最小复现步骤。不要附真实论文、文库、原始日志、浏览器资料、证书、个人路径、配对码或 API 密钥。维护者将在隔离文库核实影响，再协调修复与披露。
3. 如怀疑密钥或令牌泄漏，请立即在服务商处撤销，退出应用并更换凭据后再继续使用。

## Before updating / 更新前

Use the latest published [release](https://github.com/DK-berry/openFOLIO/releases) when checking whether a problem persists. Verify a backup of the old app and complete data root first. A matching SHA-256 digest checks the file against the published list. It does not authenticate the publisher. See [installation and rollback](docs/TROUBLESHOOTING.md).

复核问题时优先使用最新发布版，先核验旧应用与完整数据根目录的备份。更新检查读取公开 GitHub Releases。SHA-256 一致只能说明文件与清单相符，无法验证发布者身份。详见[安装与回退](docs/TROUBLESHOOTING.md)。

## What stays local and what can leave / 数据边界

- **Storage / 存储** — The OS account protects SQLite and attachments. Desktop backup encryption does not encrypt the active library. Model and backup keys live in the OS credential store and enter engine memory at runtime. Never log the startup pipe. / 本机 SQLite 与附件受系统账户保护。桌面备份加密不覆盖活动文库。模型和备份密钥由系统凭据库保管，运行时引擎会在内存中使用它们。请勿记录启动控制管道。
- **Network / 联网** — Tracking, metadata checks and news can contact external services. Selected models and official CLIs may receive task content, excerpts or clipped images. Check the provider and sync folder policies before using sensitive material. / 追踪、元数据核验和新闻可能联网。所选模型与官方 CLI 可能收到任务内容、摘录或剪藏图片。处理敏感材料前请核对服务商和同步目录的数据政策。
- **CLI accounts / 命令行账号** — Install only trusted CLIs. They reuse local sign-in. Tool restrictions depend on the vendor version and do not provide OS-level isolation. Gemini and Claude account modes still need device-specific verification. / 只安装可信 CLI。它们复用本机登录状态，工具限制依赖厂商版本，不能视作操作系统级隔离。Gemini 和 Claude 账号模式仍需相应平台实机验证。
- **PDFs / 附件** — Download monitoring starts off. When enabled, it reads the folder and candidate PDFs and keeps the originals. The extension can read the active page and download history. Pairing codes last for the browser session. Temporary match records in extension storage expire and are cleaned on restart or new registration. / 下载目录监听默认关闭。开启后读取目录与候选 PDF，保留原文件。扩展可访问当前页面和下载记录。配对码只在浏览器会话中保存，匹配信息暂存扩展本地存储，重启浏览器或新登记时清理过期项。
- **Development / 本地开发** — The development server lacks the desktop credential bridge and startup authentication. Keep it on loopback and use synthetic data only. / 开发服务器没有桌面凭据桥和启动认证，请仅在本机回环地址使用合成数据。
