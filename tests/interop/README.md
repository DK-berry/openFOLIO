# 本地引擎跨版本验收

## 0.11 双核浏览器验收

在已安装根目录依赖和对应 Chromium 的工作树中运行以下两条命令。无需构建桌面安装包。测试使用生产构建生成的独立服务和合成 PDF，每例单独创建、关闭和清理临时文库，拦截对外连接。工单测试会在同一临时端口重启服务，核对决策、事件游标、原页与导出。其余两例覆盖订阅差量和双文精读。

```sh
npm run build
node node_modules/@playwright/test/cli.js test --config tests/interop/playwright.config.ts v011-dual-core.spec.ts
```

## 桌面内置引擎

从公开版仓库根目录运行。使用 Node 24 LTS、两层锁文件对应的依赖、Rust stable、当前平台的 Cargo 缓存和 Playwright 对应的 Chromium headless shell。首次准备依赖和浏览器需要本地缓存或网络。已有可信引擎产物时，验收只需要根目录依赖、Node 和浏览器。

```sh
export NEXT_TELEMETRY_DISABLED=1 CARGO_NET_OFFLINE=true
npm ci --offline --no-audit
npm ci --prefix desktop --offline --no-audit
npm run build --prefix desktop
node node_modules/@playwright/test/cli.js test --config tests/interop/playwright.config.ts
node node_modules/vitest/vitest.mjs run tests/unit/library-session.test.ts tests/unit/interop-patrol.test.ts tests/unit/v09-backend.test.ts
```

可用 [local-engine.spec.ts](./local-engine.spec.ts) 对照 [v0.8.0](https://github.com/DK-berry/openFOLIO/tree/1991050cb0070010940fc26947569eaba6d8d3ef) 和 [v0.9.0](https://github.com/DK-berry/openFOLIO/tree/6b890f71dd5f32abe8e3f792580865e789a9ec23)。例如在本地已有公开标签、依赖缓存齐备时，用以下命令临时构建旧版。只将可信的本机平台引擎目录传给 `OPENFOLIO_TEST_ENGINE`，其中的可执行文件将被运行。

```sh
(
  set -eu
  prior=$(mktemp -d)
  trap 'rm -rf "$prior"' EXIT
  git archive v0.8.0 | tar -x -C "$prior"
  (
    cd "$prior"
    npm ci --offline --no-audit
    npm ci --prefix desktop --offline --no-audit
    npm run build --prefix desktop
  )
  OPENFOLIO_TEST_ENGINE="$prior/desktop/src-tauri/engine" \
    node node_modules/@playwright/test/cli.js test --config tests/interop/playwright.config.ts local-engine.spec.ts
)
```

## 0.9.0、0.10.0 与 0.11.0 往返

本地已有公开标签 `v0.9.0` 和 `v0.10.0` 时，执行 `node tests/interop/desktop-upgrade.mjs` 即可离线检查源码版本。脚本分别用 0.10 的基础库和实际导入的恢复库升级，核对旧代整棵目录的文件摘要与两代各自的编辑。已有桌面引擎构建时还可执行 `OPENFOLIO_TEST_ENGINE=desktop/src-tauri/engine node tests/interop/desktop-upgrade.mjs`。脚本使用标签中的代码和临时合成库，检查首次复制中断、健康确认、重试、旧入口回退以及两版独立的笔记、问答与附件。另可为 Playwright 设置 `OPENFOLIO_PREVIOUS_ENGINE`，指向用上例方法从 v0.9.0 或 v0.10.0 构建的引擎，以核对真实旧版到当前版本的视图和 PDF。

## 演示隔离

[audience-navigation.spec.ts](./audience-navigation.spec.ts) 在隔离的独立引擎中使用两篇合成文献，只把其中一篇放入演示。覆盖播放和暂停期间的同标签页直接访问、站内重定向、刷新、前进后退、断线重连、同端口换库以及票据损坏、缺失和读写受限。逐帧与 DOM 变化检查遮罩，核对可见区、无障碍快照、私有 API 请求、显式退出和焦点恢复。无效票据只允许安全退出，不能恢复原来的私人路由。

## 文库会话回归

[library-session.spec.ts](./library-session.spec.ts) 对当前引擎执行更严格的检查。在三篇样本中搜索并离开页面，再把同一临时库补至 15,000 篇。恢复时按浏览器实际发出的 `GET /api/papers` 统计列表请求、返回行数和解码后 JSON 字节数。延迟目标请求，检查结果到达前不显示旧行或空状态。原有的分组请求只发一次，单独断言。

| 本机测量 | 列表请求 | 返回行数合计 | 字节数合计 |
| --- | ---: | ---: | ---: |
| v0.9.0 恢复关键词 | 2 | 15,002 | 7,587,664 |
| 修复后恢复关键词 | 1 | 2 | 993 |
| 无筛选列表对照 | 1 | 15,000 | 7,586,671 |

同一标签页复用回环端口时，分别刷新、点击站内链接、后退到文库，检查关键词、同 ID 论文、类别和总数。另测中文输入法组合、显式清空、乱序响应、损坏和禁用存储。旧版引擎预期无法通过全部会话回归。只对照大库恢复时，在上面的旧版命令中把 `local-engine.spec.ts` 换成 `library-session.spec.ts -g 'restoring a keyword'`。

界面把搜索词放在 `X-Folio-Query` 请求头中。旧版引擎的对照测试仍读取 URL 查询参数。若旧页面的分组请求收到 403，文库用无请求体的 HEAD 再核对会话。只有确认会话已变才重新加载整个文库页面。管家面板或编辑器打开时保留刷新提示，旧会话失效，须刷新后重读回执才能撤销。普通拒绝可原地重试。

文库先从 `GET /api/collections` 取得当前引擎的随机会话标识，再用 [library-session.ts](../../src/components/library/library-session.ts) 恢复筛选。每个引擎只打开一个文库，标识不含路径或账号。刷新或后退可恢复同一引擎的会话。引擎重启、切库及升级前没有归属标识的快照都按新会话处理。[常用视图](./library-views.md)随文库存放，按 ID 复用。随机标识仅用于会话隔离。

## 精读草稿与换库

[note-library.spec.ts](./note-library.spec.ts) 通过同一个浏览器上下文和回环端口重启引擎。两库的论文 ID、笔记 ID 和版本完全相同。回归覆盖 A → B → A、旧页重连、保存中途切库、旧客户端、手改冲突和草稿恢复。[note-library.test.ts](../unit/note-library.test.ts) 另验 SQLite 文件复制后的隔离。

- 首次打开精读页时，服务端在现有 `v3_cache` 中为数据库文件保存一个长期有效的随机 UUID。内部以设备号、文件号、创建时间的摘要区分副本。页面只取得 UUID，它用于校验归属，不提供访问权限。原文件重启后仍可认领同源草稿。换端口或浏览器配置会换存储空间。导入、还原到新文件、文件身份变化或清除该记录后，旧空间里的草稿不会自动跟随，应先在原环境保存或复制。
- `GET /api/papers/[id]/notes` 保留原响应体，用 `X-Note-Library` 响应头返回归属。客户端将最初的归属固定到页面、笔记缓存和本地草稿。发送正文前先用带原标识的 `HEAD` 核对。写入的 `PUT` 和 `PATCH` 必须在 JSON 中带 `libraryScope` 和 `expectedRevision`，创建时版本为 0。缺少条件返回 428，切库返回 412，均不返回另一库笔记。版本冲突返回 409 并保留草稿，用户可加载最新内容或显式覆盖。遇到 412 或 428 时切勿把旧正文换上新标识重试。
- 旧客户端可读，写入前必须升级。新客户端遇到不返回归属的旧引擎会停止保存。即使预检后回退，v0.9.0 的严格请求体校验也会拒绝新字段。无归属的旧格式草稿留在原浏览器，点击「查看旧草稿」可只读查看并手动复制。不会自动填入或删除。已禁用或写满的浏览器存储无法保证离页恢复。
- 验收升级时分别保留原应用和完整旧数据根目录，另给候选指定独立、不嵌套的绝对路径 `OPENFOLIO_DATA_DIR`。通过旧库导入选择原先实际活动的库，核对 WAL 快照与附件后激活，重启检查任务暂停和历史记录。回退时保留新库，退出候选，用旧应用打开完整旧库。新版写入不会同步回旧库。导入回退只切换目标根目录内的指针，更新器的数据库快照也不含全部附件。两个版本应隔离浏览器配置，避免旧客户端认领历史草稿。数据目录不会隔离桌面系统凭据，原生验收还需独立测试账号或隔离环境。

## 测量范围

- **隔离**。每个引擎用独立临时目录、合成凭据、独立 SQLite 和随机回环端口。测试等待子进程报告已监听，再通过 `/_session` 登录。进程不继承文库、模型、代理或用户目录设置。关闭调度和模型，启用桌面冒烟模式以跳过账号探测。浏览器拦截非测试源请求并禁用 Service Worker，引擎尝试主动建立 Node TCP 连接时以 81 退出。这些检查只覆盖测试进程的相应网络路径。
- **文库**。同一标签页在 A → B → A 间往返，两库故意使用相同论文 ID。验证搜索、2000 年与当前年筛选、返回后还原、PDF、引文和巡检状态。v0.8.0、v0.9.0 返回时都观测到空查询后再按关键词查询，当前引擎的会话回归另见上表。年份切换不额外请求论文列表。当前筛选存在 `sessionStorage`，不同端口对应不同源。重启后保留命名视图及旧库升级由[独立用例](./library-views.spec.ts)验证。
- **大库**。沿用 [v0.9.0 发布说明](https://github.com/DK-berry/openFOLIO/releases/tag/v0.9.0) 的 15,000 篇合成数据规模和串行热读口径。分别记录一次无筛选列表的解码字节数，以及命中两篇的关键词查询预热一次后连续 30 次的 HTTP P95，含客户端 JSON 解码。这里测的是一个查询，发布说明中的 30 组场景和指标阈值不能直接套用。两版无筛选请求均返回 15,000 篇。大库测试不渲染 15,000 行 DOM。[常用视图测试](./library-views.md)另测按 ID 恢复时的列表请求和返回行数。
- **精读**。上传合成双页 PDF，点击问答引文，核对第二页精确定位、历史持久化和重载。v0.8 的 JSON 结果与历史相等，v0.9 的 SSE 引文、完成事件和回合 ID 与历史一致。中止、断流和未完成回合不落库由 [v09-backend.test.ts](../unit/v09-backend.test.ts) 用可控上游验证。[reader-citations.spec.ts](../e2e/reader-citations.spec.ts) 另测重复原文、定位反馈、恢复视口、失败后按完整选区重试，以及管家首次生成与换版重生成后简报的来源和实际跳转。
- **巡检**。[interop-patrol.test.ts](../unit/interop-patrol.test.ts) 在当前源码上运行调度、队列和持久化，只替换来源响应。检查离线延迟到期前 1 毫秒与到期时、手动与定时触发合并、两源中一源失败、重开数据库、另一库不可见、按原任务补跑及重复论文保留原分拣状态。部分完成时保留原定时时段，补齐后结束。来源和评分的调用量、失效与重启测试见[分项恢复](../../docs/patrol-resume.md)。
- **桌面边界**。Chromium 直接访问打包后的 Node 引擎。原生 WebView、系统凭据、壳进程退出和升级流程需由[桌面测试](../../desktop/docs/FULL-DESKTOP-ARCHITECTURE.md)另验。[管家批量方向测试](../unit/steward-directions.test.ts) 验证单次授权、仅应用所选项和按当前方向值撤销。方向没有独立的修改版本，用户手改后又改回同值时仍会撤销，其他字段的修改不阻止撤销。

## 设计参考

下表第一列链接到核对过的实现、测试和许可。后两列是本项目的工程判断。测试独立编写，未引入上游代码、素材或服务。

| 上游事实 | 采用 | 取舍 |
| --- | --- | --- |
| Playwright 的[上下文路由](https://github.com/microsoft/playwright/blob/e37c0154b5ba3016ff215a628dd05238c6c993e7/packages/playwright-core/src/client/browserContext.ts#L245-L269)及[路由测试](https://github.com/microsoft/playwright/blob/e37c0154b5ba3016ff215a628dd05238c6c993e7/tests/library/browsercontext-route.spec.ts#L44-L97)展示了匹配顺序和页面路由优先级。[Apache-2.0](https://github.com/microsoft/playwright/blob/e37c0154b5ba3016ff215a628dd05238c6c993e7/LICENSE) | 在上下文统一限制浏览器目标，保留真实同源响应。 | 不用页面级回放替代引擎，否则无法核对数据库写入。 |
| Tauri 的[测试运行时](https://github.com/tauri-apps/tauri/blob/3da58562fd5bf671610d2d71d169665b44710498/crates/tauri/src/test/mod.rs#L298-L337)接收调用并回传结果，[协议测试](https://github.com/tauri-apps/tauri/blob/3da58562fd5bf671610d2d71d169665b44710498/crates/tauri/src/ipc/protocol.rs#L591-L650)核对请求体和头部。[Apache-2.0 或 MIT](https://github.com/tauri-apps/tauri/blob/3da58562fd5bf671610d2d71d169665b44710498/Cargo.toml#L44) | 将壳与引擎分开验收，保留真实启动帧、会话和 HTTP 协议。 | 不用模拟运行时推断系统 WebView 行为。 |
| Joplin 的[测试工具](https://github.com/laurent22/joplin/blob/f4f74e466dc4f94cf811ffc48c3ef2be7d231acc/packages/lib/testing/test-utils.ts#L286-L395)按客户端切换数据库和设置，[笔记测试](https://github.com/laurent22/joplin/blob/f4f74e466dc4f94cf811ffc48c3ef2be7d231acc/packages/lib/models/Note.test.ts#L35-L58)在每个用例重建状态。[库许可为 AGPL-3.0-or-later](https://github.com/laurent22/joplin/blob/f4f74e466dc4f94cf811ffc48c3ef2be7d231acc/packages/lib/package.json#L12) | 分库并使用相同 ID 作为反例，切回原库验证持久化。 | 保留同一个浏览器标签，避免清空客户端状态掩盖串库。 |
| Home Assistant 的[重试实现](https://github.com/home-assistant/core/blob/645fd911675c42207394b90971677c23d46378ea/homeassistant/config_entries.py#L836-L882)计算退避并安排回调，[重试测试](https://github.com/home-assistant/core/blob/645fd911675c42207394b90971677c23d46378ea/tests/test_config_entries.py#L2343-L2378)分别推进至边界前后。[Apache-2.0](https://github.com/home-assistant/core/blob/645fd911675c42207394b90971677c23d46378ea/LICENSE.md) | 传入确定的时间点，核对触发次数及真实持久化状态。 | 保留本项目时段、延迟和重试上限，不移植其他调度策略。 |
