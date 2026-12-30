# openFOLIO 0.19.1 全引擎桌面架构

## 运行路径

桌面端使用 Tauri 启动内置的 Node.js 引擎。安装名称为 `openFOLIO 0.19`，应用标识为 `org.openfolio.desktop.v019`。保留旧版安装与原始文库，按[升级与回退说明](../../CHANGELOG.md#安全升级与成对回退)分别使用各自的文库。

```text
Tauri 2 主进程 ── stdin/stdout 管道 ── Node boot.cjs → standalone server.js
  │                    │                           │
  ├─系统代理            └─ Keychain / Credential Manager
  ├─进程组或 Job Object                            ├─ SQLite / PDF / 备份
  └─系统 WebView ─── 认证的 127.0.0.1 随机端口 ────┼─ 公开元数据、调度与同步
                                                  └─ 官方 CLI / API / Ollama
```

1. Rust 通过 127.0.0.1:0 选择端口，拒绝 3210，以系统随机源生成每次启动独立的 256 位 OPENFOLIO_SESSION_TOKEN。壳从原根目录的 `ui-preferences.v1.json` 读取偏好（缺省跟随系统），根据有效语言选择包内启动页与错误页，并通过首个私有帧传入相同的语言。切换文库与恢复备份均不会覆盖此文件。释放临时端口后才启动内置 Node，只有管道收到该子进程的绑定通知才开始认证健康检查。若绑定失败则停止进入工作区。
2. Node 从白名单环境和私有管道取得配置。boot.cjs 在加载 Next 前安装 HTTP 请求保护，校验 Host、Origin、会话和扩展权限。Rust 直连检查 GET /api/health，成功后窗口在专用启动页以一次性交换取得 HttpOnly 同源会话。凭据不进入 URL、localStorage、命令行或构建文件。WebView 不开放系统命令。外部 HTTP(S) 链接由系统处理，本地阅读器在工作区打开。
3. 默认数据根目录为 macOS 的 `~/Library/Application Support/openFOLIO` 和 Windows 的 `%APPDATA%\openFOLIO`。`OPENFOLIO_DATA_DIR` 可指定绝对路径。首次启动时，桌面壳只向引擎提供 `v0.19/` 下的新目录。引擎只读解析 `v0.18/entry/current`，根据其中的 32 位十六进制标识打开对应代目录，再读取 `active-library`，复制选中基础库或恢复库的 SQLite 数据、附件和可迁移设置。仅当没有 `v0.18/` 目录时才依次检查 `v0.17/`、`v0.16/`、`v0.15/`、`v0.14/`、`v0.13/`、`v0.12/`、`v0.11/`、`v0.10/`、0.9 入口，确认没有历史文库后才建空库。旧代入口损坏或存在待定切换时停止升级，请先用对应版本确认文库。迁移只作用于副本，继承的任务与订阅暂停，须重新确认。已生成的阅读任务保留，绑定原库并包含原文的阅读计划与回执只留在原库。检查源文件一致性并通过健康检查后，才发布 `entry/current`。完成激活后开放工作区并启动后台任务。旧版入口保持不变。
4. 正常退出时，桌面壳发出 `drain`。引擎停止接单、定时器和下载监听，等待在途请求和后台任务完成，执行 `wal_checkpoint(PASSIVE)`，回复 `drained` 后退出。引擎等待上限为 4.5 秒，壳独立等待 5 秒。macOS 在独立进程组中启动 Node。壳异常退出时监护管道关闭并清理整个组。Windows 在发送启动配置前将 Node 加入带 KILL_ON_JOB_CLOSE 的 Job Object。推理 CLI 继承生命周期，显式发起的官方登录终端由用户控制。
5. macOS 读取 scutil 的静态 HTTPS/HTTP 代理。Windows 优先读用户 Internet Settings，再读 WinHTTP。系统未提供时尝试 HTTPS_PROXY。设置可指定无凭据 HTTP(S) 地址、direct 或自动模式，重启生效。引擎与 CLI 获得 HTTP_PROXY、HTTPS_PROXY、ALL_PROXY 和 NO_PROXY=127.0.0.1,localhost,::1。Node 使用 NODE_USE_ENV_PROXY，健康检查显式禁用代理。暂不解析 PAC 脚本。

## 分代回退和任务恢复

缓存清理、备份检查与下载巡检在当前文库的 `platform_due` 表保存下次执行时间，唤醒后每种到期任务只执行一轮。停止监听或关闭文库时同步移除回调。

`GET /api/desktop/diagnostics` 需当前文库会话。进程内仅保留最近 256 个事件的固定类型与七档耗时，不持久化路径、输入、异常正文、时间戳或密钥。

同卷附件优先写时复制。macOS 上如 Node 的强制克隆接口返回 ENOSYS，引擎调用系统 `/bin/cp -cn` 尝试原生克隆。不支持克隆时可以流式复制。两端始终保留独立文件及 SHA-256 校验。首次写入已共享的数据块仍会分配空间。

`GET /api/desktop/storage-ledger` 需当前文库会话。接口只读汇总数据库、旁路文件与附件的逻辑字节，按代展示当前选择、回退库和暂存副本。响应不含绝对路径、文件名或内部标识。共享块按每个副本计入逻辑字节，因此不能据此估算可释放空间。接口不会清理文件。

同一代内的导入和加密快照恢复都需要重启，通过健康检查后才切换到新副本。确认恢复后台调度后，历史未完成作业仍单独隔离。旧审批不再有效，需要在当前文库新建工单。重新启用订阅时，以当前文库内容建立基线。

跨代回退前请退出新版，完整另存数据根目录，再用旧版和原始目录配对启动。例如回到 0.18 时，使用原来的 0.18 应用和同一数据根目录，让它读取原有的 `v0.18/entry/current`。不要将 `v0.19/` 中的数据库复制到旧代目录。两边后续编辑独立保存，不自动合并。跨代安装需保留旧版应用，发布时不可向旧代签名更新通道提供覆盖安装包。

## 功能与入口

| 界面 | 引擎功能 |
| --- | --- |
| /triage、/backfill | 双模式待审阅、新入库优先、负反馈和历史补档 |
| /library、/reader/[id] | 八列表格、分组、星级、联网检索、PDF.js、笔记和 AI 精读 |
| /reading-plans | 基于物理 PDF 原页核验的阅读计划审卡、分组预览、受控勾选落库与逐行撤销 |
| /pulse | 破茧一文、热点和新闻 |
| /venues、/directions | 追踪刊会、覆盖审计、研究兴趣、CCF 校准的截稿和放榜日历、ICS |
| /insights、/scholars | 同一学术洞察组件、学者图谱与刊会交叉统计 |
| /settings | 账号、模型、代理、下载桥、扩展、同步健康和加密备份 |
| 全局助手 | Steward 流式对话、工具和确认流程 |

下载目录默认取用户 Downloads。新桌面文库默认关闭监听，可在设置启用只读监听，导入后原文件保留。扩展使用独立短期配对码。需要出版商授权的网页仍由用户自行登录。0.6 的新手入口设在空待审阅队列和刊会覆盖页，后续视觉工作可直接复用 [IPC 契约](IPC-CONTRACT.md)。

## 模型与隐私

初始为 API 模式，未配置可离线使用。桌面模式覆盖精读、评分、中文看点、热点、破茧一文、推荐与 Steward 使用的共享模型解析。API 模式保留原引擎聊天与精读的独立默认值。Ollama 使用回环 OpenAI 兼容接口。账号模式在空临时目录执行厂商 CLI，提示词经 stdin 传递。Antigravity 使用独立服务、沙箱、禁用斜杠命令和 stream-json。Codex 使用只读、临时会话、忽略项目和用户规则并关闭外部工具。CLI 的输出粒度取决于厂商，Codex 可按完整消息返回。官方 CLI 自行管理账号和自身数据。不要向云端模型提交未获授权的内容。

桌面模式下，API Key 连同允许的 Base URL 存入服务 org.openfolio.desktop.engine.v1 的系统凭据条目。ai-models.json 仅写入非秘密配置，目标变化时清除旧绑定。保存失败不降级为明文。独立 Web 开发模式保留社区版行为，请勿用其管理桌面凭据。备份使用独立的随机系统凭据，凭据库不可用时拒绝明文降级。请保留原系统凭据，跨设备恢复仍需安全转移备份密钥。

## 开发与构建

要求官方 Node 24 LTS、npm、Rust stable、macOS arm64 的 Xcode 命令行工具或 Windows x64 的 MSVC、SDK 和 WebView2。请在对应架构的干净检出上原生构建。仓库根部只允许示例环境文件。常规单测使用模拟网络，执行测试前清除外部代理环境变量。

```sh
npm ci
npm run typecheck
npm run lint
npm test
cd desktop
npm ci
npm run typecheck
npm run lint
npm run build
npm test
cd src-tauri
cargo fmt --check
cargo test --release --locked
cargo clippy --release --all-targets --locked -- -D warnings
```

desktop/build.mjs 通过 engine-files.mjs 统一 Windows 和 POSIX 分隔符，仅从 Next standalone 复制运行时入口、依赖及服务端产物，排除项目源码、追踪清单、构建记录与 source map，再补入静态资源、扩展、两套迁移、预置目录、当前平台 Node 和匹配的 better-sqlite3 二进制。Turbopack 的符号链接转为相对模块入口，移除绝对构建路径。无草稿模式且 Server Function 清单为空，打包时移除框架生成的闲置密钥。如果引入 Server Function，构建会停止，要求先处理密钥生命周期。打包前由实际运行时打开内存 SQLite。desktop/src-tauri/engine 为生成目录，不进 Git。

在 desktop 目录执行 bash package-mac.sh 制作并验证 DMG，在 Windows 执行 npm run tauri build -- --bundles nsis --ci。推送到 `main` 或推送 `v*` 标签时自动触发[双平台打包工作流](RELEASE-SIGNING.md)，也可在 Actions 中手动运行。Windows 的 WebView2 缺失时安装器可能需要联网。未签名或临时签名制品未完成公开分发验收。

## 复测与证据

- desktop/test/engine.mjs 用临时数据和模拟凭据管道启动内置 Node。检查未授权访问、同源交换、防重放、扩展权限、模型保存与清除、SSE 及手动追踪。仅在明确授权的机器上设置 OF_LIVE=1 运行，会通过官方账号发送合成请求。不得在 CI 使用真实账号。
- desktop/test/smoke.mjs 接收应用主程序路径，在独立空库执行首次启动、重启和强制结束。OPENFOLIO_SMOKE 仅与数据目录覆盖同时使用，跳过真实凭据和调度器。WebView 实际载入七页、检查工作区和设置控件，监视 HTTP 5xx，并检查壳与 Node PID 消失。Windows 无密钥验证与受保护打包共用 test/install-windows.ps1，在安装目录复查引擎文件，按每轮独立 WebView2 配置目录与进程父子关系采集就绪时的 WorkingSetSize，分别记录壳、Node、WebView2、全树及各 PID 的字节数。总和会重复计入共享页，属于单点采样。退出后最多等待 15 秒，已知后代或相同配置目录的 WebView2 仍存活则失败。

## 恢复与回滚

1. 新设备先通过系统工具迁移凭据服务 org.openfolio.desktop.engine.v1 的 backup 项。迁移能力依系统而异。原凭据丢失时不能恢复，验证前保留原机和文库。
2. 备份当前库，在设置中选择备份位置和加密快照。校验在本机完成，生成独立的 `restored-*` 目录。待切换请求写入 `next-library`，重启并通过健康检查后才更新新版目录内的 `active-library`。
3. 完全退出并重新启动，核对笔记、附件和剪藏。下载监听默认关闭。不要移动入口文件。回退版本前另存完整新版文库副本，再用原版应用打开原版文库。两版独立保存，不能就地降级。

## 打包核对

OPENFOLIO_NODE_BINARY 可指定官方 Node 24 LTS 可执行文件。未指定时按当前运行时、nvm 和 Homebrew 检查。构建日志记录版本和 SHA-256。系统架构、许可原文及原生 SQLite 必须匹配。运行 npx playwright install chromium --only-shell 后，在 desktop 设置 OF_BROWSER=1 运行 npm test 可验证精简后引擎的 SSR、深色模式、剪藏、PDF 和 404。打包审计应比较 app 文件总字节和 DMG 实际字节，核对 NOTICES 与 SBOM。
