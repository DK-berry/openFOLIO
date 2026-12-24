# 桌面打包与签名

[DK-berry/openFOLIO](https://github.com/DK-berry/openFOLIO) 向 `main` 推送提交或推送 `v*` 标签时，自动触发 [release.yml](../../.github/workflows/release.yml)。维护者也可在 Actions 中选择上述分支或标签手动运行。Windows 与 macOS 均检出触发提交，只上传保留 14 天的 Actions 产物。工作流只有 contents:read 权限，不建标签或 Release。发布负责人需在打包前同步应用版本、UI、锁文件与更新频道。

## 凭据配置

维护者应先在 GitHub 的 `desktop-signing` 环境设置审批人和部署限制，仅允许审核后的 `main` 和受保护的 `v*` 标签使用，再将凭据写入环境级 Secrets。启用分支和标签保护，复核工作流和签名脚本变更。仅使用一次性托管运行器，禁止在分叉、外部 PR 或可写共享运行器上使用分发凭据。

| 平台 | Secret | 内容 |
| --- | --- | --- |
| macOS | APPLE_CERTIFICATE | 单个 Developer ID Application 身份与私钥的加密 p12，整体 Base64 |
| macOS | APPLE_CERTIFICATE_PASSWORD | p12 密码 |
| macOS | APPLE_API_KEY_P8 | App Store Connect 团队 API 的 p8 文件整体 Base64 |
| macOS | APPLE_API_KEY_ID、APPLE_API_ISSUER | 对应 Key ID 与 Issuer UUID，权限限于所需公证操作 |
| Windows | WINDOWS_PFX_BASE64、WINDOWS_PFX_PASSWORD | 支持导入的 Authenticode 证书和私钥的加密 PFX 整体 Base64，以及对应密码 |

每端独立判断。该端全部未配置时保留临时签名 macOS 或未签名 Windows 预览，并在作业摘要及产物的签名记录中注明。配置不全、签名无效、公证不通过等情况会阻止上传。禁止将凭据写进仓库、构建配置、调试输出和验收附件。硬件或云端托管的不可导出密钥需对接签名服务，不能直接套用 PFX 流程。

### macOS

- 先用 `package-mac.sh` 校验干净提交和应用内嵌 SHA，运行临时签名安装副本冒烟。凭据只传入后续 `test/sign-macos.sh` 步骤。
- 将身份导入临时钥匙串，选择唯一 Developer ID Application，启用 hardened runtime 与时间戳。从内向外签名原生依赖、带 JIT 权限的 Node 可执行文件和应用。
- 应用压缩后提交 notarytool，要求 Accepted，装订并验证票据，运行 spctl。重制 DMG 后再次签名、公证、装订和校验，最后生成 SHA-256 与 macos-signing.txt。退出清理钥匙串及临时文件。
- 交付前另从私有草稿回下载最终 DMG，在带下载隔离标记的干净机器验证 Gatekeeper、挂载、安装副本、首次启动、钥匙串与重启。预签名阶段的冒烟数据不能代替最终包验收。

### Windows

- `test/build-windows.ps1` 通过临时 PFX 导入 CurrentUser 证书库，移除临时文件与密码环境变量，再将指纹、SHA-256 和时间戳设置传给 Tauri。校验主程序和安装包的签名状态、证书指纹与时间戳，退出删除导入的证书和私钥。保留 windows-signing.txt。单独核对卸载器和实际 SmartScreen 提示。
- 静默安装后核对 SHA 和安装体积。用临时文库实测首启、重启及强制退出，校验各路由、拒绝无票据访问并确认壳和 Node 退出。单独运行隔离凭据库测试和 Sidecar 协议测试。
- Windows 10/11 桌面另测干净安装、WebView2 缺失、中文路径、休眠恢复、大 PDF、反复取消、升级与卸载残留。

0.6 不自动检查更新、不下载远程可执行文件。早期静态壳的文库格式与完整 openFOLIO 不兼容，请单独留存旧版资料。

[ci.yml](../../.github/workflows/ci.yml) 在 PR、推送到 `main`、推送 `v*` 标签及手动触发时运行验证，不使用签名凭据。
