# Contributing to openFOLIO / 参与贡献

English and Simplified Chinese are both welcome. Please follow our [Code of Conduct](CODE_OF_CONDUCT.md).

欢迎用中文或英文参与，请遵守[社区行为准则](CODE_OF_CONDUCT.md)。

## Where to start / 从哪里开始

- **Help / 使用帮助** — Check the [FAQ](docs/TROUBLESHOOTING.md) and [Releases](https://github.com/DK-berry/openFOLIO/releases) first. Look for a fix for your version. / 先查快速排障与发布说明，确认问题是否已修复。
- **Bugs and ideas / 故障与建议** — [Search open and closed issues](https://github.com/DK-berry/openFOLIO/issues?q=is%3Aissue). Add a 👍 or new evidence to an existing thread. Otherwise [open one issue](https://github.com/DK-berry/openFOLIO/issues/new/choose) per problem. / 搜索全部议题。相同问题请点 👍 或在原帖补充新线索，未找到时一事一帖。
- **Security / 安全问题** — Follow the [private reporting instructions](SECURITY.md). Keep vulnerability details out of public threads and PRs. / 请按安全政策私下报告，勿在公开讨论或 PR 中披露漏洞细节。

## Local checks / 本地验证

Use Node.js 24 LTS and npm. Read [AGENTS.md](AGENTS.md) and the relevant guides in `node_modules/next/dist/docs/` after installing dependencies. Work with an isolated data directory and synthetic records.

使用 Node.js 24 LTS 与 npm。安装依赖后先读项目指引和本机 Next.js 对应指南。使用隔离数据目录和合成数据。

```sh
npm ci
npm ci --prefix desktop
npm run check:neutral
npm run typecheck
npm run lint
npm test
npm audit
npm audit --prefix desktop
```

For desktop work, install stable Rust with rustfmt and Clippy plus the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/). Follow the [desktop build guide](desktop/docs/FULL-DESKTOP-ARCHITECTURE.md). Validation does not require signing credentials.

桌面开发还需 Rust stable、rustfmt、Clippy 和对应平台的 Tauri 2 构建工具。请按桌面架构文档构建。验证无需签名凭据，签名仅在受保护的打包流程中进行。

## Opening a pull request / 提交 PR

- Keep the change focused. Explain user impact, compatibility and how to reproduce the result. Include regression tests and documentation for engine, migration, permission or IPC changes. / 每次聚焦一个改动，说明用户影响、兼容性和复验步骤。修改引擎、迁移、权限或 IPC 时补充回归测试和文档。
- Keep defaults and sample data useful across disciplines. For UI changes, align `en-US` and `zh-CN` keys and placeholders within the same namespace. Check both languages at narrow widths. / 默认值和示例保持中性通用。界面改动须对齐同一命名空间下中英文键名和占位符，并在窄窗核对两种语言。
- Inspect the staged diff, commit identity and screenshots. Use a [GitHub no-reply address](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address) if you want to keep your email private. Exclude keys, local paths, accounts, proxy settings, libraries, raw logs and build outputs. / 检查暂存差异、提交身份和截图。可用 GitHub 隐私邮箱。请勿提交密钥、本机路径、账号、代理配置、文库、原始日志或构建产物。
- Confirm you have the right to contribute code and artwork under [MIT](LICENSE). Preserve [third-party notices](THIRD_PARTY_NOTICES.md). / 请确认有权按 MIT 贡献代码和图形，保留第三方归属和许可说明。

For icon changes, run `npm run icons` in `desktop/`. To rebuild the master, use `npm run icons -- /path/to/approved.jpg` with an approved 1024 × 1024 image. Check the 16 px extension icon, Dock, taskbar and startup view.

修改图标后，请在 `desktop/` 重建平台资源。重制母版时使用获准的 1024 × 1024 方图，并检查 16 px 扩展图标、Dock、任务栏和启动页。
