# Quick fixes and FAQ / 快速排障与常见问题

[macOS](#1-macos) · [Windows](#2-windows) · [AI Tools / AI 工具](#3-ai) · [Backups / 备份与回退](#4-backups) · [Language and PDFs / 语言与导入](#5-language-and-pdfs)

**Before opening an installer**, download it and `SHA256SUMS.txt` from the **same [official release](https://github.com/DK-berry/openFOLIO/releases)**. In the download folder, run the command below for your platform, replacing the example filename. Compare all 64 characters with the line for that exact file. Stop if they differ. The checksum alone cannot establish who published the file.

**运行安装包前**，从[官方发布页](https://github.com/DK-berry/openFOLIO/releases)的**同一个版本**下载安装包和 `SHA256SUMS.txt`。在下载目录执行对应命令，将示例文件名换成实际名称。逐位核对清单中同名文件的 64 位摘要，不一致就停止安装。校验值只能核对文件与清单是否一致，无法验证发布者身份。

## 1. macOS

**“Developer cannot be verified” or “app is damaged” / 无法验证开发者或应用已损坏**

```sh
shasum -a 256 "openFOLIO_0.19.1_arm64.dmg"
```

- **Unverified developer** — The example 0.19 package requires macOS 13 or later on Apple Silicon. Check the requirements for your release. Copy the app to Applications and try opening it once. If you trust the verified download and accept the signing status in the release notes, go to **System Settings → Privacy & Security → Open Anyway** for this app and confirm.
- **Damaged or malicious** — Stop. Delete a damaged download, download again and recheck the hash. If the alert persists or macOS warns of malware, do not run it. Leave Gatekeeper and quarantine protections on. See [Apple’s guide](https://support.apple.com/en-us/102445).

- **无法验证开发者** — 示例中的 0.19 安装包需要 macOS 13 或更高版本及 Apple 芯片，请以对应发布说明为准。将应用拖到「应用程序」，尝试打开一次。仅在信任来源、校验一致且接受该版签名状态时，进入「系统设置 → 隐私与安全性」，找到对应应用，点「仍要打开」并确认。
- **已损坏或有恶意软件警告** — 先停止。删除损坏的下载文件，重新下载并校验。仍报错或系统提示会损害电脑时请勿运行。保留系统安全与隔离保护，参阅 [Apple 指南](https://support.apple.com/zh-cn/102445)。

## 2. Windows

**“Windows protected your PC” / SmartScreen 拦截**

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath ".\openFOLIO-0.19.1-windows-x86_64-setup.exe"
```

The example installer is for Windows 10 or 11 on x64. If [SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) only warns about an unrecognized app, check the release’s signing notes and the filename under **More info**. Choose **Run anyway** only if the hash matches, you trust the source and your device policy allows it. Stop for a malware detection or policy block. If the button is missing on a managed PC, contact your administrator. Keep Defender and SmartScreen enabled.

示例安装包适用于 Windows 10 或 11 的 x64 设备。若只提示应用无法识别，先核对发布说明中的签名状态和「更多信息」下的文件名。仅当校验一致、来源可信且设备策略允许时，选择「仍要运行」。如检测到恶意软件或有策略拦截，请停止。受管理电脑上没有该按钮时请联系管理员，勿关闭 Defender 或 SmartScreen。

## 3. AI

**How do I connect a model? / 如何配置模型？**

Importing, reading and annotating PDFs work without AI. In the desktop app, open **Preferences → AI Tools**.

1. **Choose a tool** or open **Manage connections**. **Refresh local tools** looks for supported command-line tools and local models. Finding a tool does not confirm sign-in or image support.
2. **Test text and image reading** sends a random code and, where supported, a synthetic color chart. Text-only connections offer **Test text reading**. Up to two requests may use quota. No paper is sent. The results expire after 24 hours and are never refreshed automatically.
3. Check the results for the selected tool. Choose **Save and use for all tasks** to replace both assignments, or use **Advanced** to set separate tools for translation and triage, and for reading and the assistant. Testing alone leaves the assignments unchanged.

导入、阅读和批注 PDF 无需 AI。桌面端打开「偏好与设置 → AI 工具」。

1. 在「选择工具」中选择已有连接，或点「管理连接」添加。「刷新本机工具列表」查找支持的命令行工具和本地模型。找到工具不代表已经登录或支持识图。
2. 点「测试读文字和图片」发送随机短码，适用时还会发送一张合成色块图。仅支持文字的连接会显示「测试读文字」。测试最多发起两次请求，可能消耗额度，不发送论文。结果有效期为 24 小时，不会自动复测。
3. 核对所选工具的测试结果。点「保存并用于全部任务」替换两项分工，或在「高级设置」分别为「速译与筛选」「精读与助手」指定工具。单独测试不会改变当前分工。

| Provider / 服务 | Connection / 配置方法 |
| --- | --- |
| DeepSeek | **API Key / Local → DeepSeek**. Keep `https://api.deepseek.com`, enter your DeepSeek key and choose a model available to the account. / 「API 密钥 / 本地 → DeepSeek」，保留默认地址，填写对应密钥并选择账号可用的模型。 |
| OpenAI | **API Key / Local → OpenAI-compatible**. For OpenAI use `https://api.openai.com/v1` and an OpenAI API key. Do not send that key to another service. / 「API 密钥 / 本地 → OpenAI 兼容」，使用表中官方地址和 OpenAI API 密钥。不要将该密钥填给其他服务。 |
| Anthropic | Select **Official Account → Anthropic Claude CLI** and use the official CLI to sign in. This connection supports text only. / 在「官方账号登录 → Anthropic Claude CLI」选择已安装的官方命令行工具，通过该工具登录。此连接仅支持文字。 |
| Ollama | Start Ollama at `127.0.0.1:11434`. Run `ollama list` and select an installed model by its exact name under **API Key / Local → Ollama**. If empty, download a model first, e.g. `ollama pull llama3.2`. / 先启动本机 Ollama，确认 `127.0.0.1:11434` 可用。在「API 密钥 / 本地 → 本地 Ollama」选择已下载的完整模型名，列表为空时先拉取模型。 |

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
2. **Install alongside the old app** — Save drafts and quit every version. Make and verify a separate copy of the **entire data root**, including library selection files, database files, settings and attachments. Keep access to system credentials. Allow space for a full copy and a temporary database snapshot. Use the community installer to add **openFOLIO 0.19** alongside 0.18. Keep both apps. The signed in-app updater can replace an app only within the same series, such as 0.19.x.
3. **Check which library is open** — If you already have a 0.19 library, 0.19.1 reopens your current selection in `v0.19/`. On the first launch of the 0.19 series, the app upgrades a separate copy of the library selected in 0.18, including a restored library if that was selected. It looks for earlier versions only if `v0.18/` is absent. Before editing, check the app version and recent notes or PDFs. Changes in `v0.19/` and `v0.18/` do not sync.
4. **Set up backups and download monitoring again** — Choose a backup destination and enable automatic backups if wanted. Turn on Downloads folder monitoring separately. Copied background jobs are paused. Review automation settings and reconfirm subscriptions. Turning scheduling back on does not restart unfinished jobs. Create new work items as needed.
5. **Check AI connections** — A copied library does not transfer sign-ins. Under the same operating system user, the desktop app can reuse an API key from the system credential store only if the provider and service address match. If the key is missing or the address changed, verify the destination and enter the correct key again. Replacing or clearing a shared key can also affect the old app.
6. **Missing reading plans** — Tasks already created from plans carry over. Plans with source excerpts, submission requests and undo receipts stay in the original library. Use the previous app with that library to review them. Undoing a task there will not change the new copy.
7. **Rollback** — Quit 0.19 and back up the entire data root again, keeping your earlier backup. Reopen 0.18 with the same root to use the original library under `v0.18/`. To restore an older backup, use its matching app version. Never move the 0.19 database into an older folder or edit the library selection files by hand.
8. **Startup fails after an import or restore in 0.19** — If only the requested copy’s `app.db` is missing from its `restored-…` directory and the current database passes validation, startup stops and the app archives the request as `.failed-…`. The selection stays unchanged. Keep both libraries and the failed request. Quit and reopen, check the original library, then start a new import or restore from a verified source. If the current library or target directory is missing, permissions are insufficient, or a path is unsafe, startup will still stop. This recovery does not apply to upgrades from earlier versions.

**简体中文**

1. **日常备份** — 在「偏好与设置 → 备份、迁移与更新」中选择可信位置，保存目录，点「立即备份」，检查最近记录。恢复加密的 `.folio` 快照需要原系统凭据库中的密钥。快照会排除阅读位置等部分本机状态。
2. **新旧版并列安装** — 保存草稿，完全退出所有版本，另存并核验**完整数据根目录**，包括文库选择记录、数据库及配套文件、设置和附件。保留系统凭据，预留完整副本和数据库临时快照所需的空间。用社区版安装包单独安装 **openFOLIO 0.19**，保留 0.18 应用。应用内签名更新只允许在同一代内覆盖安装，例如从 0.19.0 更新到 0.19.1。
3. **确认当前文库** — 已有 0.19 文库时，0.19.1 继续打开 `v0.19/` 中原先选定的文库。首次启动 0.19 系列时，会把 0.18 选中的文库复制到 `v0.19/` 再升级。如果之前选的是恢复库，复制的就是恢复库。只有 `v0.18/` 目录不存在时才查找更早版本。编辑前请核对应用版本、最近的笔记或 PDF，以免改错库。两边的修改不会同步。
4. **重新设置备份和下载监听** — 重新选择备份目录，按需打开自动备份，另行开启下载文件夹监听。副本里的后台作业暂停，请检查自动任务设置并重新确认订阅。恢复调度也不会重启旧库未完成的作业，需要继续的工单请重新创建。
5. **核对 AI 连接** — 文库副本不会带走登录状态。使用同一系统用户时，只有服务和地址都匹配，桌面端才能复用系统凭据库中的 API 密钥。密钥缺失或地址有变时，先确认服务地址，再填写对应密钥。替换或清除共用的密钥也可能影响旧版。
6. **找不到旧阅读计划** — 计划已生成的阅读任务会保留。含原文摘录的计划、提交请求和撤销回执只留在原库，可用旧版打开原库查看。在原库撤销操作不会改变新版副本。
7. **跨代回退** — 退出 0.19，再次完整备份数据根目录，保留升级前的备份。用 0.18 打开同一根目录，继续使用 `v0.18/` 下的原库。恢复旧备份请使用对应的旧版应用。请勿把 0.19 的数据库移入旧版目录或手动更改文库选择记录。
8. **在 0.19 内导入或恢复后启动失败** — 若待切换副本的 `restored-…` 目录仍在，仅缺少 `app.db`，且当前数据库通过校验，应用会中止本次启动，将切换请求保留为 `.failed-…`，当前文库选择不变。请保留原库、失败副本和请求记录，完全退出再打开，核对原库后用已核验的来源重新导入或恢复。若当前库或目标目录缺失、权限不足或路径不安全，应用仍会拒绝启动。这项处理不适用于跨代升级。

If migration stops, use the matching older app to check its selected library first. / 迁移中断时先用对应旧版确认原文库。详见[桌面架构与迁移流程](../desktop/docs/FULL-DESKTOP-ARCHITECTURE.md)。

## 5. Language and PDFs

**Can I switch languages or bring my own PDFs? / 如何切换中英文、导入已有 PDF？**

- **Language** — Expand the sidebar. Near the theme switcher choose **中文**, **EN** or **Auto** to follow the system. The choice stays on this device when you switch libraries. Existing notes and paper titles keep their original language. Earlier versions may lack the switch. Check [Releases](https://github.com/DK-berry/openFOLIO/releases) for availability.
- **New paper** — Open **My library → Add paper → Upload local PDF**. Drop or choose one PDF (up to 50 MB), optionally add a DOI, then save or save and open. For an existing paper, open it in the reader and choose **Upload PDF**. If a different file is already attached, [check the version](source-integrity.md) before replacing it.

- **界面语言** — 展开侧栏，在主题切换处附近选择「中文」「EN」或「自动」（跟随系统）。切换文库不改变本机语言，已有笔记和论文题名保留原文。旧版可能没有此入口，可用版本以[发布页](https://github.com/DK-berry/openFOLIO/releases)为准。
- **导入 PDF** — 「我的文献 → 添加论文 → 上传本地 PDF」，拖入或选择一个不超过 50 MB 的文件，可在补充信息中填 DOI，点「先保存」或「保存并打开」。已有论文请进入精读页点「上传 PDF」。如已有不同附件，替换前请先[核对版本](source-integrity.md)。

## Still stuck? / 仍未解决？

[Search existing issues / 搜索已有议题](https://github.com/DK-berry/openFOLIO/issues?q=is%3Aissue) · [Report a bug / 报告故障](https://github.com/DK-berry/openFOLIO/issues/new?template=bug_report.yml) · [Security policy / 私下报告安全问题](../SECURITY.md)

Share only your OS, app version and steps with synthetic data. Omit private paths, credentials, papers and raw logs. / 只提供系统、应用版本和合成数据下的复现步骤，勿附个人路径、凭据、论文和原始日志。

More guides in Chinese / 更多中文指南 · [继续阅读与手边](reading-desk.md) · [补跑未完成的巡检](patrol-resume.md) · [版本与修订](source-integrity.md)
