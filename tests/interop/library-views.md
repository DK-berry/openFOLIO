# 文库常用视图

在「我的文献」里组合关键词、分组、类别、年份、星级、阅读状态和 PDF 状态，选择排序后点「保存为视图」。例如，选「未读」「两星以上」「已有 PDF」后保存。下次点「常用视图」再选名称即可复用。「两星以上」包含二星和三星，原有二星选项仍只匹配二星。

视图按当前库重新计算，零匹配也能保存。改变条件后可更新原视图或另存。刷新带视图 ID 的页面会重新应用已保存的条件，未提交的修改会丢弃。清空筛选会回到全部文献。重命名和删除入口在「常用视图」列表中，删除只移除该视图。

## 数据和请求边界

- 每个 SQLite 文库独立保存 `library_views`。首次打开旧库时在原有迁移事务中增加表。记录只包含 UUID、名称、条件和时间戳。分组保存引用，移除分组后视图匹配零篇。无效 JSON、非法 ID、无效时间戳和缺失条件的行保留在库内，列表和直接访问统一跳过。分组和方向 ID 必须原样有效，不能裁剪。只缺排序字段时可按默认排序读取，原记录保持不变。未知视图需要用户显式返回全部文献。
- 未命名筛选仍使用 [library-session.ts](../../src/components/library/library-session.ts) 的单标签临时快照，只对同一引擎有效。刷新、后退、聚焦和重连均重新确认引擎。临时关键词查询和携带条件的操作在发送前用无请求体的 `HEAD /api/collections` 核对会话。若等待响应期间重新检查了文库，会再次核对，防止旧引擎迟到的响应放行筛选词。
- 命名视图的地址和首个列表请求只携带随机视图 ID。引擎查本库条件，用与普通查询共用的全文索引和星级谓词取匹配行，在 SQLite 中分组计数。客户端复用 [library-query.ts](../../src/components/library/library-query.ts) 的过滤和排序。临时调整视图时只提交变更的筛选字段用于预览，排序在本地完成。打开常用视图时计算命中数。管家修改或撤销文献方向时，已打开的视图列表也会更新。
- 当前视图内的操作完成后重新取数。视图可见时每 3 秒用一次 HEAD 检查 SQLite 变更，其他窗口写入后更新。该信号包含其他表的写入，可能触发一次额外的**按 ID**查询。未启用推送或后台全库轮询。
- 桌面引擎先检查回环地址、会话 Cookie 和浏览器来源。视图 API 在读取请求体和打开文库前再检查本机 Host、Origin、Fetch Metadata 和引擎标识。非浏览器本机客户端可省略浏览器来源头，需要从当前库的 `GET /api/collections` 取得并回传 `X-Library-Session`。该随机值隔离引擎会话，不代替桌面登录，也不防范能直接访问本地文件的进程。

## 复验

按[引擎测试说明](./README.md)构建当前引擎，然后运行以下命令。使用真实旧版时，将该说明示例中的归档版本改为 [v0.9.0](https://github.com/DK-berry/openFOLIO/tree/6b890f71dd5f32abe8e3f792580865e789a9ec23)，将旧引擎路径传入 `OPENFOLIO_PREVIOUS_ENGINE`。仅传入可信的本机引擎。未提供时，测试通过在临时库中移除新表来构造旧结构。

```sh
node node_modules/vitest/vitest.mjs run tests/unit/library-views.test.ts tests/unit/library-session.test.ts tests/unit/v07-import.test.ts
node node_modules/@playwright/test/cli.js test -c tests/interop/playwright.config.ts library-session.spec.ts library-views.spec.ts
```

[生产界面测试](./library-views.spec.ts)使用离线桌面引擎和 Chromium。下表统计刷新时的 `GET /api/papers` 及解码后的 JSON 大小。样本为 15,000 篇合成记录，视图响应另含条件和各选项数量。分组、无请求体的会话检查和视图菜单不计为论文列表。字节数随样本和版本而变。

| 场景 | 列表请求 | 返回论文 | 字节 |
| --- | ---: | ---: | ---: |
| 增加常用视图前，恢复临时关键词 | 1 | 2 | 993 |
| 增加常用视图后，恢复临时关键词 | 1 | 2 | 993 |
| 恢复关键词与两星以上视图 | 1 | 2 | 1,495 |
| 恢复仅两星以上视图 | 1 | 2 | 1,487 |

- 审批 8 篇中的 7 篇，手动将其中 1 篇改到其他方向，重启同一文库后撤销。正文和菜单的命中数从 0 增至 7、减至 6，重启后仍为 6，撤销后为 0。审批和撤销完成时保持菜单打开，验证计数无需手动刷新，8 篇文献和手改方向都保留。
- 同端口 A → B → A 复用浏览器标签。切换后先在旧页面触发聚焦或网络恢复，再单独刷新，检查没有旧关键词或条件发往新库。两库分别重启后检查各自视图。旧保存对话框不能向新库提交。另将旧库的会话检查响应延迟到新库重连之后，确认没有向新库发送预览条件。分组读取故障时，临时分组不取列表，命名视图不放宽条件。
- 另用真实 v0.9.0 引擎创建含两篇论文和一个合成 PDF 的库。升级、重启和删除视图后核对完整论文响应及 1,298 字节 PDF。非法来源、跨站或同站跨源、错误或缺少引擎标识的创建、修改和删除请求均被拒绝。路由单测另查请求体未消费、数据库未创建。
- 65 篇中分散的四个匹配项全部显示。改星和新增附件后再次核对。深色 390、768、1024 像素检查页面、视图栏、工具栏和对话框的水平溢出。窄屏表格保留内部横向滚动。原生系统 WebView 与安装包升级流程不在此测试范围。

## 上游交互参考

仅参考公开交互和实现思路。代码、样式、测试数据独立实现，沿用 [openFOLIO 的 MIT 许可](../../LICENSE)。

| 一手资料与许可 | 采用与取舍 |
| --- | --- |
| FreshRSS 的 [UserQuery 序列化](https://github.com/FreshRSS/FreshRSS/blob/3df84ae1488577da6c44ca9bfa61aa64255fc1f8/app/Models/UserQuery.php#L145-L162)及 [AGPL v3](https://github.com/FreshRSS/FreshRSS/blob/3df84ae1488577da6c44ca9bfa61aa64255fc1f8/LICENSE.txt) | 保存名称、搜索、状态与排序。只在本机文库复用，不提供公开订阅链接。 |
| Paperless-ngx 的[保存视图字段](https://github.com/paperless-ngx/paperless-ngx/blob/f42f20110a4b49cd436f78ffdd2b9e035ba23290/src-ui/src/app/data/saved-view.ts#L5-L24)、[修改提示](https://github.com/paperless-ngx/paperless-ngx/blob/f42f20110a4b49cd436f78ffdd2b9e035ba23290/src-ui/src/app/guards/dirty-saved-view.guard.ts#L16-L51)及 [GPL v3](https://github.com/paperless-ngx/paperless-ngx/blob/f42f20110a4b49cd436f78ffdd2b9e035ba23290/LICENSE) | 显示条件已修改，允许明确更新或另存。卡片和列表的显示偏好沿用原设置。 |
| Thunderbird 的[虚拟文件夹](https://github.com/mozilla/releases-comm-central/blob/2b1ace6364d73f7658243ad304e13fdf2c981257/mailnews/base/src/VirtualFolderWrapper.sys.mjs#L1-L72)、[保存搜索说明](https://support.mozilla.org/en-US/kb/using-saved-searches)及 [MPL 2.0](https://www.mozilla.org/en-US/MPL/2.0/) | 保留搜索范围和条件。删除视图只删除定义，分组仍管理实际成员。 |
| Karakeep 的[智能列表预览与计数](https://github.com/karakeep-app/karakeep/blob/634e73b8dd18b72759efe6ba551bf119863fdbe6/packages/trpc/models/lists.ts#L1069-L1098)、[列表说明](https://docs.karakeep.com/help/lists/)及 [AGPL v3](https://github.com/karakeep-app/karakeep/blob/634e73b8dd18b72759efe6ba551bf119863fdbe6/LICENSE) | 预览和计数使用同一组查询条件。沿用现有中文筛选控件和全文索引，无需新增查询语言。 |
