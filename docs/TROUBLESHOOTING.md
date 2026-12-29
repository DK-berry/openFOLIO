# Quick fixes and FAQ / 快速排障与常见问题

[macOS](#1-macos) · [Windows](#2-windows) · [AI models / 模型](#3-ai) · [Backups / 备份与回退](#4-backups) · [Language and PDFs / 语言与导入](#5-language-and-pdfs)

**Before opening an installer**, download it and `SHA256SUMS.txt` from the **same [official release](https://github.com/DK-berry/openFOLIO/releases)**. In the download folder, run the command below for your platform, replacing the example filename. Compare all 64 characters with the line for that exact file. Stop if they differ. The checksum alone cannot establish who published the file.

**运行安装包前**，从[官方发布页](https://github.com/DK-berry/openFOLIO/releases)的**同一个版本**下载安装包和 `SHA256SUMS.txt`。在下载目录执行对应命令，将示例文件名换成实际名称。逐位核对清单中同名文件的 64 位摘要，不一致就停止安装。校验值只能核对文件与清单是否一致，无法验证发布者身份。

## 1. macOS

**“Developer cannot be verified” or “app is damaged” / 无法验证开发者或应用已损坏**

```sh
shasum -a 256 "openFOLIO_0.18.0_arm64.dmg"
```

- **Unverified developer** — The example 0.18 package requires macOS 13 or later on Apple Silicon. Check the requirements for your release. Copy the app to Applications and try opening it once. If you trust the verified download and accept the signing status in the release notes, go to **System Settings → Privacy & Security → Open Anyway** for this app and confirm.
- **Damaged or malicious** — Stop. Delete a damaged download, download again and recheck the hash. If the alert persists or macOS warns of malware, do not run it. Leave Gatekeeper and quarantine protections on. See [Apple’s guide](https://support.apple.com/en-us/102445).

- **无法验证开发者** — 示例中的 0.18 安装包需要 macOS 13 或更高版本及 Apple 芯片，请以对应发布说明为准。将应用拖到「应用程序」，尝试打开一次。仅在信任来源、校验一致且接受该版签名状态时，进入「系统设置 → 隐私与安全性」，找到对应应用，点「仍要打开」并确认。
- **已损坏或有恶意软件警告** — 先停止。删除损坏的下载文件，重新下载并校验。仍报错或系统提示会损害电脑时请勿运行。保留系统安全与隔离保护，参阅 [Apple 指南](https://support.apple.com/zh-cn/102445)。

## 2. Windows

**“Windows protected your PC” / SmartScreen 拦截**

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath ".\openFOLIO-0.18.0-windows-x86_64-setup.exe"
```

The example installer is for Windows 10 or 11 on x64. If [SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) only warns about an unrecognized app, check the release’s signing notes and the filename under **More info**. Choose **Run anyway** only if the hash matches, you trust the source and your device policy allows it. Stop for a malware detection or policy block. If the button is missing on a managed PC, contact your administrator. Keep Defender and SmartScreen enabled.

示例安装包适用于 Windows 10 或 11 的 x64 设备。若只提示应用无法识别，先核对发布说明中的签名状态和「更多信息」下的文件名。仅当校验一致、来源可信且设备策略允许时，选择「仍要运行」。如检测到恶意软件或有策略拦截，请停止。受管理电脑上没有该按钮时请联系管理员，勿关闭 Defender 或 SmartScreen。

## 3. AI

**How do I connect a model? / 如何配置模型？**

AI is optional for importing, reading and annotating PDFs. In desktop **Preferences → AI models**, find the connection settings below the model assignments. Test the connection, save or apply the channel, then select it for both roles or assign Fast and Deep separately. Save the assignments.

导入、阅读和批注 PDF 无需模型。桌面端进入「偏好与设置 → AI 模型与路由」，在「模型智能分工」下方找到「通道授权与凭据管理」。先测试连通并保存或应用通道，再回到上方统一使用同一模型，或分别指定快速与深度模型，点「保存智能分工」。

| Provider / 服务 | Connection / 配置方法 |
| --- | --- |
| DeepSeek | **API key / Local → DeepSeek**. Keep `https://api.deepseek.com`, enter your DeepSeek key and choose a model available to the account. / 「API 密钥 / 本地 → DeepSeek」，保留默认地址，填写对应密钥并选择账号可用的模型。 |
| OpenAI | **API key / Local → OpenAI compatible**. For OpenAI use `https://api.openai.com/v1` and an OpenAI API key. Do not send that key to another service. / 「API 密钥 / 本地 → OpenAI 兼容」，使用表中官方地址和 OpenAI API 密钥。不要将该密钥填给其他服务。 |
| Anthropic | Install the official Claude Code CLI. Under **Official accounts → Anthropic Claude CLI**, sign in, test and apply the account. There is no separate Anthropic API key field. / 安装官方 Claude Code 命令行，在「官方账号登录 → Anthropic Claude CLI」完成官方登录，测试后点「应用此账号」。当前没有独立的 Anthropic API 密钥输入框。 |
| Ollama | Start Ollama at `127.0.0.1:11434`. Run `ollama list` and select an installed model by its exact name under **API key / Local → Ollama**. If empty, download a model first, e.g. `ollama pull llama3.2`. / 先启动本机 Ollama，确认 `127.0.0.1:11434` 可用。在「API 密钥 / 本地 → 本地 Ollama」选择已下载的完整模型名，列表为空时先拉取模型。 |

If a test fails, check the endpoint, model access, CLI sign-in or local service first. Never share keys or paste them into chat. Online models may receive text and clipped images. See [data boundaries](../SECURITY.md).

测试失败时先核对服务地址、模型权限、CLI 登录状态或本机服务。不要分享密钥或粘贴到聊天框。在线模型可能收到文本和剪藏图片，详见[数据边界](../SECURITY.md)。

## 4. Backups

**Where is my library? Can I roll back? / 文库在哪，如何备份与跨代回退？**

| Default desktop data root / 桌面默认数据根目录 | Path / 路径 |
| --- | --- |
| macOS | `~/Library/Application Support/openFOLIO` |
| Windows | `%APPDATA%\openFOLIO` |

If you set `OPENFOLIO_DATA_DIR`, use that root instead. / 如设置了 `OPENFOLIO_DATA_DIR`，请以该目录为准。

1. **Routine backup** — In Preferences, open the backup section, save a trusted destination and choose **Back up now**. Check the latest result. Encrypted `.folio` snapshots require the original OS credential store key to restore. They omit some local state such as reading position.
2. **Before upgrading** — Save drafts and fully quit every version. Preserve the old app and verify a separate copy of the **entire data root**, including selectors, SQLite sidecars, settings and attachments. Keep access to system credentials. Allow space for a full copy and a temporary database snapshot.
3. **Rollback** — For example, 0.18 creates a separate library under `v0.18/` from the selected 0.17 library. Verify counts, notes and PDFs after migration. To go back, quit, save a separate copy of the new data, then reopen 0.17 with its original root. Changes do not merge. Never copy the new database over the old one or edit selectors.

**简体中文**

1. **日常备份** — 「偏好与设置 → 备份、迁移与更新」中选择可信位置，保存目录，点「立即备份」，检查最近记录。恢复加密的 `.folio` 快照需要原系统凭据库中的密钥。快照会排除阅读位置等部分本机状态。
2. **升级前** — 保存草稿，完全退出所有版本，保留旧应用，另存并核验**完整数据根目录**，包括入口指针、SQLite 配套文件、设置和附件。保留系统凭据，预留完整副本和数据库临时快照所需的空间。
3. **跨代回退** — 例如，0.18 会从 0.17 选中的文库创建独立的 `v0.18/` 副本。升级后核对数量、笔记和 PDF。回退时完全退出，另存新版数据，再用 0.17 打开原数据根目录。两边修改不会自动合并。不要用新数据库覆盖旧库，勿手改入口指针。

If migration stops, use the matching older app to check its selected library first. / 迁移中断时先用对应旧版确认原文库。详见[桌面架构与迁移流程](../desktop/docs/FULL-DESKTOP-ARCHITECTURE.md)。

## 5. Language and PDFs

**Can I switch languages or bring my own PDFs? / 如何切换中英文、导入已有 PDF？**

- **Language (0.14)** — Expand the sidebar. Near the theme switcher choose **中文**, **EN** or **Auto** to follow the system. The choice stays on this device when you switch libraries. Existing notes and paper titles keep their original language. Earlier versions may lack the switch. Check [Releases](https://github.com/DK-berry/openFOLIO/releases) for availability.
- **New paper** — Open **My library → Add paper → Upload local PDF**. Drop or choose one PDF (up to 50 MB), optionally add a DOI, then save or save and open. For an existing paper, open it in the reader and choose **Upload PDF**. If a different file is already attached, [check the version](source-integrity.md) before replacing it.

- **界面语言（0.14）** — 展开侧栏，在主题切换处附近选择「中文」「EN」或「自动」（跟随系统）。切换文库不改变本机语言，已有笔记和论文题名保留原文。旧版可能没有此入口，可用版本以[发布页](https://github.com/DK-berry/openFOLIO/releases)为准。
- **导入 PDF** — 「我的文献 → 添加论文 → 上传本地 PDF」，拖入或选择一个不超过 50 MB 的文件，可在补充信息中填 DOI，点「先保存」或「保存并打开」。已有论文请进入精读页点「上传 PDF」。如已有不同附件，替换前请先[核对版本](source-integrity.md)。

## Still stuck? / 仍未解决？

[Search existing issues / 搜索已有议题](https://github.com/DK-berry/openFOLIO/issues?q=is%3Aissue) · [Report a bug / 报告故障](https://github.com/DK-berry/openFOLIO/issues/new?template=bug_report.yml) · [Security policy / 私下报告安全问题](../SECURITY.md)

Share only your OS, app version and steps with synthetic data. Omit private paths, credentials, papers and raw logs. / 只提供系统、应用版本和合成数据下的复现步骤，勿附个人路径、凭据、论文和原始日志。

More guides in Chinese / 更多中文指南 · [继续阅读与手边](reading-desk.md) · [补跑未完成的巡检](patrol-resume.md) · [版本与修订](source-integrity.md)
