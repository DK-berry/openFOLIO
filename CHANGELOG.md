# openFOLIO 0.10.0

## English

### What changed since 0.9.0

- **Pick up where you left off.** Save a library view such as unread papers with a PDF and at least two stars. The view follows changes in that library. Returning to a search restores the filter before fetching rows.
- **Read and present from the same sources.** Resume a PDF with its position, zoom and panels. Add papers, pages or selected passages to the reading desk (手边), reorder them and return from a source preview to the same control. Presentation mode shows only the chosen material. A whole page can include names or annotations printed in the PDF. Check it before sharing.
- **Pause before returning to private work.** Refresh, history navigation, connection changes and opening another workspace page in the presenting tab keep the presentation covered. Resume after checking the source, or choose 退出演示 to leave. A changed library or invalid ticket cannot reopen the previous paper. Share only the presentation window.
- **Check a citation against its PDF.** Reader answers and Steward briefs link to evidence in the current attachment. Previewing a source keeps your reading position. Earlier excerpts may become unavailable after replacement. Conflicting DOI or arXiv records stay separate, and importing different PDF bytes no longer silently replaces the current file.
- **Review changes before accepting them.** Inspect corrections, retractions and conflicting notices. You can check a single DOI with Crossref, accept or keep individual fields and undo the last field decision. Review Steward direction changes paper by paper. Undo applies where the assigned value still matches, including a value changed away and back.
- **Resume interrupted patrols.** Retry unfinished sources and missing scores in the same run, or explicitly start a full patrol. Triage keeps the first card in place as more results arrive. A refreshed Pulse keeps the previous archive readable while loading.
- **Keep edits with their library.** Notes, drafts, uploads and saved filters check their originating library. After a switch or restart, refresh and reopen Steward to review the current receipt before undoing an action. Save or copy any unsent drafts before changing libraries or upgrading. Older browser drafts may need manual recovery in the original profile. Old note clients must upgrade before writing.

### Upgrade and rollback

1. Save drafts, quit every version completely and allow room for a full library copy plus a temporary SQLite snapshot. Keep the **old application and complete old data root together**. Make and verify a separate copy first. Include the active-library pointer, all library directories, database and sidecar files, PDFs, extracted text, clips and settings. Keep the original OS credentials available. A database checkpoint alone omits attachments. Synced backup snapshots omit desk items and reading positions.
2. Verify the version, platform, signing status and SHA-256 against the matching release. Install **openFOLIO 0.10** beside the old version. On macOS keep both application names. On Windows use the separate default installation directory. Stop if prompted to replace or remove the old app. Use the 0.10 upgrade only with the versioned library layout. Under the configured `openFOLIO` root, 0.9 keeps its `active-library` selection and `app.db`. Version 0.10 works in `v0.10/`, where `entry/current` selects an independent library. Do not move pointers by hand or point either version at the other’s active library.
3. Use a copy of the previously active library. A requested switch takes effect only after startup checks succeed. If importing manually, use **Settings → 备份、迁移与更新 → 无损导入旧版文库**. Verify paper counts, sample PDFs, annotations, notes and history after restart. Review pending jobs before enabling schedules. Reconfigure sign-ins, download monitoring and automatic backup targets as needed. A data directory does not isolate system credentials or browser storage.
4. To roll back, save new drafts, quit the new app and save a separate copy of its complete data directory. Never downgrade either database in place. Open the **old app with its original data root** and verify the active library. The two copies do not merge later edits. Switching an import pointer inside the new root does not restore the old application.

## 简体中文

### 从 0.9.0 升级后有哪些变化

- **保存常用视图。** 例如把「未读、已有 PDF、两星以上」存成一个视图，文库变化时自动重新匹配。回到搜索页时先恢复筛选，再请求列表。
- **从阅读到演示。** 精读会记住位置、缩放和面板。把论文、整页或选段放到「手边」，按需要排序，核对原文后回到刚才的按钮。演示仅展示选中的材料，整页可能含有原文中的署名或批注，请先检查。
- **主动退出后再回到个人界面。** 演示期间刷新、前进后退、断线重连或在同一标签页打开其他工作区页面，画面保持遮盖。可以核对来源后继续，也可以点「退出演示」。文库变更或票据失效时不会重开先前的论文。共享屏幕时请只共享演示窗口。
- **核对引文与 PDF 版本。** 精读问答和管家简报按当前附件定位证据，预览引文保留原阅读位置。更换附件后旧选段可能失效。DOI 或 arXiv 编号冲突的记录分开保存，重复导入不同内容的 PDF 时保留原件并提示冲突。
- **逐项确认修订。** 查看更正、撤稿和互相矛盾的通知，按需向 Crossref 核查单篇 DOI。逐字段决定保留或采纳，可撤销上一次决定。管家批量调整方向时可逐篇勾选，撤销仅作用于当前值仍与应用结果相同的项目，包括改走又改回同一值的情况。
- **巡检可以接着跑。** 在同一轮补跑未完成的来源和缺失评分，也可明确选择重新巡检全部。待审阅加载下一页时保留首张卡片位置，学术脉搏刷新期间仍能阅读先前的归档。
- **按文库核对编辑。** 笔记、草稿、上传和常用视图会核对原属文库。切库或重启后，刷新再打开管家，核对当前文库中的回执后再撤销。切库或升级前先保存或复制未提交的草稿。旧草稿可能需要在原浏览器资料中手动找回。旧客户端需升级后才能写入笔记。

### 安全升级与成对回退

1. 保存草稿并完全退出所有版本，预留一份完整文库副本和 SQLite 临时快照所需的空间。**旧应用和完整旧数据根目录要成对保留**，先另做一份副本并核验。包括 `active-library` 指针、所有文库目录、数据库及其配套文件、PDF、解析文本、剪藏和设置。保留原系统凭据。单独的数据库快照缺少附件，云盘备份快照也不含手边条目和阅读位置。
2. 对照同一发布页核实版本、平台、签名状态及 SHA-256。两版分开安装。macOS 保留原应用名和独立的 **openFOLIO 0.10**，Windows 保留新版独立的默认安装目录。如提示覆盖或卸载旧应用，请停止。确认新版支持版本隔离后再升级。在配置的 `openFOLIO` 根目录下，0.9 沿用原 `active-library` 与 `app.db`，0.10 只在 `v0.10/` 下运行，通过 `entry/current` 选择独立文库。不要手动移动指针，也不要让任一版本打开另一版的活动库。
3. 使用原先实际活动文库的副本。切库请求在启动健康检查通过后才生效。手动导入时选择「设置 → 备份、迁移与更新 → 无损导入旧版文库」。重启后核对论文数量、抽样 PDF、批注、笔记和历史记录，再检查未完成任务并决定是否恢复调度。旧版登录会话、下载监听、自动备份目标不会自动迁入，请按需重新配置。独立数据目录不会隔离系统凭据或浏览器存储。
4. 回退时先保存新草稿，完全退出新版，另存新版完整文库副本。禁止对任一文库就地降级。用**旧应用配原来的完整旧数据根目录**启动并核对当前文库。两版后续改动各自保存，不会自动合并。新版中的导入回滚只切换新根目录内的指针。
