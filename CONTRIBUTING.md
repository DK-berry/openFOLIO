# 参与 openFOLIO

在 [DK-berry/openFOLIO](https://github.com/DK-berry/openFOLIO) 提交可复现的 Issue 或小范围 PR。说明用户影响、测试和兼容性。安全问题请走[私报渠道](SECURITY.md)。请确认有权按 MIT 贡献代码和图形，并保留依赖归属。

1. 使用官方 Node 24 LTS、npm、Rust stable（rustfmt、clippy）以及对应平台的 Tauri 2 构建工具。先阅读 [AGENTS.md](AGENTS.md) 和安装包内相关 Next 指南。
2. 根目录运行 `npm ci` 与 `npm ci --prefix desktop`。运行 `npm run typecheck`、`npm run lint`、`npm test` 和两层 `npm audit`。完整桌面步骤见[架构文档](desktop/docs/FULL-DESKTOP-ARCHITECTURE.md)。开发模式只用隔离目录和合成数据。
3. 修改图标后在 desktop 运行 `npm run icons` 重生平台资产。可用 `npm run icons -- /path/to/approved.jpg` 从已批准的 1024 方图重制母版。同步检查 16 px 扩展图、Dock、任务栏和启动页。
4. 提交前确认未包含本机代理、账号、路径、密钥、数据库、原始日志和构建产物。修改引擎、迁移、权限或 IPC 时附带回归测试并更新文档。CI 无需签名凭据，签名仅在受保护的打包工作流中进行。
