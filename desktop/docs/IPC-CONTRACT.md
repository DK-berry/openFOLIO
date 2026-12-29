# openFOLIO 0.18.0 接口契约

适用于完整引擎的 WebView。原 0.4 静态壳 invoke 命令已退役。组件使用同源相对路径和 fetch，无需读取原生密钥或端口。开发环境可用 GET /api/desktop 判断运行模式。

## 壳和引擎之间的私有协议

- Rust 启动 Resources/engine/node 或 engine/node.exe 执行 boot.cjs。工作目录为 engine。服务仅绑定 HOSTNAME=127.0.0.1 与动态 PORT，数据目录由 FOLIO_DATA_DIR 指定。
- stdin 首行是 JSON，字段 OPENFOLIO_SESSION_TOKEN 为 64 个十六进制字符，keys 按 deepseek、gemini、openai 映射到 {apiKey,keyBaseUrl}，backup 为独立备份密钥。未配置项可缺省。该行只在私有管道内存在，不允许输出或转发。
- stdout 中以 OF: 开头的 JSON 行为控制消息。listening 携带 pid 和 proxy。vault 携带 seq、id、value（绑定对象或 null），仅接受上述三种模型 ID，Rust 通过 stdin 返回 {seq,ok}。30 秒未确认视为失败。done 仅供隔离冒烟使用。不要记录原始管道。
- 壳持 Bearer 启动令牌检查 GET /api/health，200 响应为 {"ok":true,"database":"sqlite"}。专用空白 GET /_launch 页面由原生脚本调用 POST /_session，204 后浏览器携带每次启动独立的 HttpOnly、SameSite=Strict 会话并转入 /triage。重复交换、错误 Host、未授权 API、网页跨源调用返回 401。绝不把令牌放入 URL、前端状态或日志。
- 扩展只可带本次 X-Folio-Connector 凭据调用 /api/connector/health、/api/connector/import、/api/publishers/downloads。允许扩展 Origin 的受限 OPTIONS 预检，不返回业务数据。配对码为动态端口、点号、独立随机凭据。扩展仅用 chrome.storage.session，应用重启后重新配对。

## 私有 OF v2 与桌面接口

所有 v2 操作经本地会话 API 发出。WebView 的 Tauri capabilities 保持空数组。引擎经 stdout 发送 OF 帧，形如 `{"v":2,"seq":1,"op":"check_update"}`。Rust 只接受固定操作和整型序号，通过 stdin 回发同序号的 progress、result 或 error 帧。系统恢复帧为 `{"v":2,"kind":"resumed"}`，由现有调度入口按上海时段去重。

- 导入使用同源 `/api/desktop/import` 下的接口。POST inspect 打开系统目录选择器，返回有效期 5 分钟的 sourceHandle、版本、计数。POST start 传 sourceHandle，得到 jobId。GET status?jobId=… 轮询到 ready 后使用 runId。POST cancel 传 jobId。POST activate 或 rollback 传 runId，收到 restartRequired 后重启。新库默认暂停定时器。GET status 不带 jobId 可查询当前 runId、jobsPaused 和 pendingReview。POST resume 传 `{runId,confirm:true}` 并重启，仅恢复正常调度。旧任务保持隔离。
- 更新使用 `/api/desktop/update`。POST check 获取 runId、版本、更新说明及目标包。POST download 传 runId，读取 SSE，事件按 `src/shared/desktop-update.ts` 验证。GET status 查询 phase。POST cancel 取消当前下载。仅 verified 事件产生有效期 10 分钟的 installToken，POST install 只接受此凭证。先备份数据库，再由原生进程复核包并打开安装器。社区包校验用于发现传输损坏，不能证明发布者身份。
- 壳首次启动按系统首选语言选择本地启动页和错误页，首行的 uiLocale 形如 `{"preference":"system","locale":"en-US"}`。原根目录中的 ui-preferences.v1.json 仅保存版本与用户偏好，跟随系统时每次启动重新解析。文库切换、备份或升级均不复制此文件。
- GET /api/ui-locale 返回当前偏好与有效语言；PUT /api/ui-locale 接收 `{"preference":"system"}`（另可选 zh-CN、en-US）。桌面 v2 的 get_ui_locale 和 set_ui_locale 返回同一形状的 uiLocale，写入原子替换成功后再更新引擎快照。
- Rust 命令只允许 get_ui_locale、set_ui_locale、choose_library、check_update、download_update、verify_update、install_update、cancel_update。选择器路径、更新地址和校验清单均在可信后端处理。界面不得提交下载地址、可执行路径、命令或散列覆盖值。

## 构建更新包

CI 的 update-assets 作业仅归档两个平台的最终产物与 SHA256SUMS.txt。手工组装时将版本 V 对应的 `openFOLIO_V_arm64.dmg` 和 `openFOLIO-V-windows-x86_64-setup.exe` 放在独立空目录，执行 `node desktop/scripts/assemble-release.mjs <目录> <版本>`。正式发布标签为 v 加版本号。

签名渠道需要将 TAURI_SIGNING_PUBLIC_KEY 和 TAURI_SIGNING_PRIVATE_KEY 注入受保护的构建环境，运行 `npm run build:signed --prefix desktop`。打包后的 `openFOLIO-V-darwin-aarch64.app.tar.gz` 与 Windows 安装包均需同名 .sig。组装命令附加 `--signed` 生成 latest.json。平台签名与更新签名分开管理，所有打包及签名完成后才生成清单。签名构建拒绝降级到社区渠道。

## 桌面配置

GET /api/desktop 返回示意值。installed 只说明找到了程序，需 test 才能确认模型可用。独立 Web 模式仅返回 {"desktop":false}，桌面专用 POST 返回 404。

```json
{
  "desktop": true,
  "selection": {"mode":"api","model":"","effort":"low"},
  "accounts": [
    {"id":"agy","installed":true},
    {"id":"codex","installed":true},
    {"id":"gemini","installed":false},
    {"id":"claude","installed":false}
  ],
  "proxy":{"system":null,"effective":null,"override":""}
}
```

POST /api/desktop 使用 application/json。错误格式返回 400。业务响应为 {ok,elapsedMs,message?} 加下表字段。请求可用 AbortController 取消，连通性测试超时 18 秒。既不回传登录标识，也不回传模型原文。

| action | 其他输入 | 行为和附加响应 |
| --- | --- | --- |
| save | selection | 保存 desktop.json 并应用到后续 AI 请求 |
| login | account | agy login、codex login、gemini 或 claude auth login。成功仅表示官方登录终端已拉起 |
| models | 无 | 执行 agy models，返回 models 字符串数组 |
| test | selection | 官方账号低推理请求 OK，Codex 先做登录状态检查并返回 authMs。Ollama 查询本机模型清单。API 模式使用下方专用接口 |
| proxy | url | 空串自动、direct 直连或无认证信息的 HTTP(S) 代理源地址，保存到 proxy.txt，重启生效 |
| pair | 无 | 返回 code，限用户主动配对时显示 |

selection.mode 为 api、ollama、agy、codex、gemini、claude 之一。account 限后四项。model 可留空，Ollama 默认 llama3.2，账号默认由 CLI 选择。effort 为 low、medium 或 high，适用于 agy 和 codex。切换桌面模式后刷新 /api/desktop 缓存。账号模式优先于各角色 API 配置。

GET /api/models 返回 activeChat、activeReader、providers。PUT /api/models 接受原有角色选择和 providerUpdate，示例为 {"providerUpdate":{"id":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","clearKey":true}}。写入时以 apiKey 取代 clearKey，桌面模式仅通过原生凭据管道保存。GET 只返回配置状态及掩码。POST /api/models/test 与 /api/models/discover 继续支持临时设置。API provider 为 deepseek、gemini、openai，兼容端点使用 openai。/api/steward/chat 等原有接口继续使用共享配置。

## 追踪刊会

POST /api/desktop/recommend 接收 {"topic":"气候建模 / Climate modeling"}，去空白后 2–400 字符。使用 fetch 读 text/event-stream，按双换行拆帧并保留不完整尾部。tick 每 500 毫秒更新 elapsedMs。progress 按下表推进，error 带 message，取消请求会停止未完成的 CLI 与核验。

| step | 内容 | 建议反馈 |
| --- | --- | --- |
| 1 | proxy 布尔值 | 读取网络与代理 |
| 2 | mode 为模型名或 catalog | 按方向生成 15–25 个候选 |
| 3 | verified、checked、total，首帧含 generated，后续帧含 item | 并发核验，分别显示已检查和已核验数量 |
| 4 | rows、generated、verified、checked、total、verificationMs | 完成，显示总耗时和各条依据 |

每帧 progress 包含 elapsedMs，单位毫秒。generated 为模型实际返回数，0 表示无可用模型结果。合并本地目录和公开检索后最多 25 项。冷门方向若资料不足可少于 15，避免补入无关来源。最多 8 个候选并行，每项 OpenAlex 与 Crossref 竞速，单项限时 2100 毫秒。模糊查找后校验规范化全名与来源 ID 或 ISSN，已知会议可直接使用内置目录。

行字段为 title、abbr、kind、verified、evidence、issn?、sourceId?、preset?。evidence 包括 OpenAlex、Crossref、内置目录、待核验。初始 enabled 取 verified，未核验行仍可自行开启，ISSN 输入支持 X 校验位。只读元数据，绝不自动付费下载 PDF。

确认后按行 POST /api/venues（201）或 PATCH /api/venues/{id}（200）。例如：

```json
{"abbr":"PRL","fullName":"Physical Review Letters","kind":"journal","connectorType":"openalex","connectorConfig":{"issn":"0031-9007"},"enabled":true}
```

优先保留 preset 中 DBLP 等采集器，以及分级和主页。手动 ISSN 替换原检索标识，只有刊名可用时传 connectorConfig.byTitle=true，Crossref 以容器标题查找并精确过滤。可 POST /api/venues/{id}/validate 复查，返回 {ok,message,sampleCount?}。保存后刷新 /api/venues。界面参考 src/components/venues/recommend.tsx 和 src/components/settings/desktop.tsx。

## 更新、会话与恢复

- POST /api/desktop 的 check_update 动作无需额外字段。默认查询 DK-berry/openFOLIO 的最新正式版，OPENFOLIO_UPDATE_REPO 可覆写为 owner/repo。显式置空或格式无效时返回 available=false 和“当前为开发/私有预览版，未配置公开更新源”，不联网。有发布时返回 current、latest、available、releaseId、message，仅供手动更新。
- 启动 Bearer 仅用于交换前的 GET /api/health 和一次 POST /_session。交换后立即失效。其余工作区请求用 Cookie，扩展继续用独立凭据。普通日志不写入父进程控制管道。响应脚本仅允许同源和每请求 nonce，样式保留内联布局支持。
- PUT /api/backup 仅限桌面会话。提交 {"snapshot":"app-20260101-120000.sqlite.folio","confirm":true}。文件名必须在 GET 返回的 snapshots 中。成功返回 restartRequired=true、library。正在备份时返回 409，密钥或完整性检查失败返回 400，失败不更换活动文库。密钥不经 HTTP 接口传递。
