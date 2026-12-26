# 版本、修订和引用前核查

在「我的文献」中选择「论文操作 → 版本与修订」，或点精读页题名旁的「核对」。已有提示时直接点提示。弹窗先列出处、日期和通知链接，再列题名、作者、发表日期和摘要。每个字段可修订、保留、采纳和撤销上一次决定。即使选择保留，也可以稍后采纳。文献批选、精读引文和管家引用导出沿用同一份本地状态。提示不会阻止查看原文、定位引文或导出。

「核查本篇」只向 Crossref 的 `/works/{DOI}` 发起一次 GET。弹窗展示将发送的 DOI 和接收方。不会附带题名、作者、文库标识、笔记、附件、凭据或联系地址。请求不跟随重定向，限时 8 秒，响应上限 4 MB。只有返回 DOI 匹配才解析。未设置后台核查或批量上传。打开文库、弹窗和精读只读本地证据。检索和在线导入仍使用各自已请求的来源。

## 判定边界

- 同一 DOI 的大小写、解析器 URL、编码和前缀统一处理。相互冲突的 DOI 或 arXiv 标识保持分立。检索先比较有标识的候选，缺标识的结果仅在题名、首位作者和年份对应唯一组时补充信息。入库不会靠它连接两个版本。旧雷达题名别名只在没有其他所有者时复用。多个版本无法消歧时拒绝猜测。
- 只展示 Crossref 的 `has-preprint`、`is-preprint-of` 和 arXiv 明示的发表 DOI。版本各自拥有星级、笔记、批注和原件。无标识上传以规整后的题名和文件 SHA-256 共同区分。重复导入、连接器和自动下载遇到已有不同字节会保留原件并报冲突。精读中的主动替换仍受写入时版本检查约束，有页面批注时拒绝替换。每篇仍只有一个当前 PDF。
- 外部空字段不参与更新。每个字段保留一条当前建议、来源和一次撤销。相同来源和内容重复出现时沿用保留决定。不同来源或新值会更新建议，文库值只在用户编辑或采纳后变更。新建议抵达后撤销旧编辑会保留新建议。过期页面、其他文库或核查期间出现的修订不能被旧请求覆盖。
- [Crossref 说明](https://www.crossref.org/documentation/retrieve-metadata/retraction-watch/)中，原文的 `updated-by` 指向通知，通知的 `update-to` 指回原文。仅有后者时显示「更新通知」。撤稿、更正、关注、恢复和其他更新分别展示。撤稿与恢复有明确时间顺序时使用最新事件。相同记录发生类型矛盾、时间无法排序或来源互相抵触时提示「证据冲突，待核实」，保留双方记录。
- [OpenAlex 作品属性](https://help.openalex.org/data/works/attributes/)和[撤回数据说明](https://help.openalex.org/data/works/pulled/)表明标记可含上游推断。`is_retracted: true` 单独显示「撤稿标记」，有可信的 `pull_notice_works` 条目时可打开通知记录。`false`、查无结果、题名用词和 `is_pulled` 都不能证明正常或恢复。无匹配标识的证据不跨记录套用。
- 单篇核查结果与出版状态分别显示。失败、空响应和错误 DOI 均保留旧证据。获取时间未知、未来时间或超过 30 天时提示复核。每篇最多存 64 条结构化证据。Crossref 留存有日期的断言，OpenAlex 取较新的有效快照。无 DOI 时只能查看本地资料。证据用于查证，不能代替出版方裁定。

## 开源实现和取舍

仅对照行为与测试。实现使用仓库已有的 TypeScript、SQLite 和 UI 组件，没有移入下列项目的源码、数据集、图标或翻译。项目保持 [MIT](../LICENSE)，[原有第三方声明](../THIRD_PARTY_NOTICES.md)和依赖清单不变。

| 项目与许可 | 固定实现与测试 | 在这里的取舍 |
| --- | --- | --- |
| beets · [MIT](https://github.com/beetbox/beets/blob/c7422d1933b294f9d39ebd19ed47cc201473be1d/LICENSE) | [导入候选判重](https://github.com/beetbox/beets/blob/c7422d1933b294f9d39ebd19ed47cc201473be1d/beets/importer/tasks.py#L898-L920)从 duplicate_keys 构造查询，再排除同路径。[增加键后保留差异项](https://github.com/beetbox/beets/blob/c7422d1933b294f9d39ebd19ed47cc201473be1d/test/test_importer.py#L1634-L1644) | 把标识冲突放在题名相似度之前，文件另验字节。没有引入可配置的自动清理。 |
| MusicBrainz Picard · [GPL-2.0-or-later](https://github.com/metabrainz/picard/blob/61277272438e28b230a73f899e6f3777503e9c81/picard/file.py#L38-L54) | [复制元数据](https://github.com/metabrainz/picard/blob/61277272438e28b230a73f899e6f3777503e9c81/picard/file.py#L478-L505)保留原值和评分，[受保护字段](https://github.com/metabrainz/picard/blob/61277272438e28b230a73f899e6f3777503e9c81/picard/tags/preserved.py#L25-L58)与[测试](https://github.com/metabrainz/picard/blob/61277272438e28b230a73f899e6f3777503e9c81/test/tags/test_preserved.py#L35-L92)覆盖归一化和持久化。 | 人工修订独立于外部建议，星级和批注从不经过外部字段映射。 |
| Nextcloud Contacts · [AGPL-3.0-or-later](https://github.com/nextcloud/contacts/blob/2721deeb0226a1e263424e5d029b239691f7046f/src/components/ContactDetails/ContactDetailsProperty.vue#L1-L10) | [逐属性赋值](https://github.com/nextcloud/contacts/blob/2721deeb0226a1e263424e5d029b239691f7046f/src/components/ContactDetails/ContactDetailsProperty.vue#L348-L398)、[多值模型测试](https://github.com/nextcloud/contacts/blob/2721deeb0226a1e263424e5d029b239691f7046f/tests/javascript/models/contact.test.js#L12-L48)和[交互保存测试](https://github.com/nextcloud/contacts/blob/2721deeb0226a1e263424e5d029b239691f7046f/tests/javascript/e2e/contact.spec.ts#L12-L29) | 沿用按属性编辑的交互粒度，作者保留顺序。独立增加两值对照和撤销，不允许空响应执行删除。 |
| Zotero · [AGPL-3.0-or-later](https://github.com/zotero/zotero/blob/d2eb57063907a3dcbaba0f507463989e38339617/chrome/content/zotero/xpcom/retractions.js#L1-L23) | [引用提醒](https://github.com/zotero/zotero/blob/d2eb57063907a3dcbaba0f507463989e38339617/chrome/content/zotero/xpcom/retractions.js#L118-L154)和[测试](https://github.com/zotero/zotero/blob/d2eb57063907a3dcbaba0f507463989e38339617/test/tests/retractionsTest.js#L317-L353)区分状态和展示。[附件处理](https://github.com/zotero/zotero/blob/d2eb57063907a3dcbaba0f507463989e38339617/chrome/content/zotero/mergeItems.mjs#L137-L200)及[带批注附件测试](https://github.com/zotero/zotero/blob/d2eb57063907a3dcbaba0f507463989e38339617/test/tests/mergeItemsTest.js#L873-L905)区分文件、文本和注释。 | 在引用位置给出提示，按篇手动核查。附件按字节保守处理，不按文本合并。参考[关联条目](https://www.zotero.org/support/related)与[引用提示](https://www.zotero.org/blog/retracted-item-notifications/)。 |

[Crossref 版本原则](https://www.crossref.org/documentation/principles-practices/best-practices/versioning/)和[预印本关系建议](https://www.crossref.org/pdfs/preprint-ag-recommendations-2022-07.pdf#page=8)分别涉及作品版本与显式关系。同一 DOI 不能保证不同时点取得的文件相同。

## 样本与验证

### 公开接口实测

2026-12-26 仅请求公开样本。下表记录响应中的必要事实，仓库不附第三方原始 JSON 或 PDF。

| 样本 | 现场观察 |
| --- | --- |
| [Crossref 10.1148/85.3.474](https://api.crossref.org/works/10.1148/85.3.474) | `updated-by` 和 `update-to` 都有指向自身的 Retraction Watch 19937。2019-02-01 同时出现 `retraction` 和 `expression_of_concern`。隔离浏览器从未知状态点「核查本篇」后显示冲突，题名保留，远端题名作为建议。同一自指事件在界面只展示一次。 |
| [Crossref 原文](https://api.crossref.org/works/10.1016/s0140-6736%2897%2911096-0)与[通知](https://api.crossref.org/works/10.1016/s0140-6736%2810%2960175-4) | 原文 `updated-by` 含 2004-03-06 更正和 2010-02-06 撤稿，后者 DOI 的 `update-to` 指回原文。 |
| [OpenAlex 原文](https://api.openalex.org/works/https://doi.org/10.1016/s0140-6736%2897%2911096-0)与[通知](https://api.openalex.org/works/https://doi.org/10.1016/s0140-6736%2810%2960175-4) | 原文的 `is_retracted` 为真，通知链接含 W4245876183。通知自身的标记为假。 |
| [公开 PDF](https://arxiv.org/pdf/1706.03762v7) | 使用仓库已有的 SHA-256 固定样本，在隔离浏览器核对两处实际引文定位、返回和无额外位置写入。 |

### 历史案例与隔离模拟

[Crossref 对 19937 的历史说明](https://community.crossref.org/t/api-retraction-status-not-confirmed-at-retractiondatabase-org/15831)记录了从撤稿改为关注时追加断言的情况。单测用最少字段重建历史样本，交换数组次序后仍保留两条断言并提示冲突。实时用例另行请求，只有现场仍返回两类时才断言冲突。

合成回归测试覆盖两种冲突组合，包括 DOI 不同而 arXiv 相同，以及 DOI 相同而 arXiv 不同。两种情况下记录都保持分立，重复添加仍定位原记录。另测 A、B、C 同名同作者、B 无 DOI 的三种到达顺序，A 与 C 不互相吸收。其他用例覆盖过期修订、异库请求、空响应、异常通知、不同 PDF 字节和原笔记归属。

### 升级与回退

已入库证据保存在 `metadata_json.publicationEvidence`，字段状态保存在 `metadata_json.sourceReview`。未收藏的巡检记录在当前库的 `v3_cache` 暂存精简证据，写入一年到期时间。版本核查复用已有字段。其他功能会为文库增加表，请遵循[完整文库的成对回退步骤](../CHANGELOG.md#安全升级与成对回退)，保留旧应用和旧库。

仍需注意每篇只有一个当前附件，每字段只保留一次撤销。离线时不能确认出版方最新决定。自指 DOI 会打开来源提供的同一条目，可能没有独立通知页。上游后续更正不一定撤销旧断言，有矛盾时需人工查看来源。

## 复跑

在独立工作树和全新临时目录中，使用锁文件对应依赖与现有 Playwright 浏览器。运行前将 `PLAYWRIGHT_BROWSERS_PATH` 指向浏览器缓存。以下命令使用干净环境隔离账号、路径和凭据。测试配置会为每次浏览器运行创建独立文库并选取临时端口。先分别执行各文件，分诊场景需要空库。

```sh
work=$(mktemp -d)
mkdir -p "$work/data" "$work/downloads" "$work/cloud"
isolated() {
  env -i PATH="$PWD/node_modules/.bin:$PATH" HOME="$work" TMPDIR="$work/" \
    FOLIO_DB_PATH="$work/test.sqlite" FOLIO_DATA_DIR="$work/data" \
    FOLIO_DOWNLOADS_DIR="$work/downloads" FOLIO_CLOUD_STORAGE_DIR="$work/cloud" \
    NEXT_TELEMETRY_DISABLED=1 CIRCLE_NODE_TOTAL=2 RAYON_NUM_THREADS=2 "$@"
}
isolated npm run check:neutral
isolated npm run typecheck
isolated npm run lint
isolated env NODE_ENV=test vitest run --maxWorkers=1
isolated env FOLIO_DISABLE_SCHEDULERS=1 FOLIO_DISABLE_LLM=1 next build

browser_test() {
  isolated env PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH" \
    PLAYWRIGHT_PRODUCTION=1 FOLIO_DISABLE_SCHEDULERS=1 FOLIO_DISABLE_LLM=1 "$@"
}
for suite in source-integrity paper-search-add reader-citations triage steward reader
do
  browser_test playwright test --workers=1 "tests/e2e/$suite.spec.ts" --output="$work/$suite"
done
browser_test env FOLIO_READER_TEST_PROVIDER=1 FOLIO_DISABLE_LLM=0 \
  playwright test --workers=1 tests/e2e/reader-citations.spec.ts -g 'controlled provider' --output="$work/provider"
```

上面的模型测试仅启动回环模拟服务。以下两项可选，第一项会访问 Crossref 公开 DOI，第二项需要把已核对的公开 PDF 放在临时目录。默认测试跳过未启用的外部样本。

```sh
browser_test env FOLIO_TEST_CROSSREF=1 playwright test --workers=1 \
  tests/e2e/source-integrity.spec.ts -g 'opt-in live' --output="$work/live"
browser_test env FOLIO_READER_TEST_PDF="$work/reference-test.pdf" playwright test \
  --workers=1 tests/e2e/reader-citations.spec.ts -g 'public PDF' --output="$work/reader-public"
```

仓库默认生产测试配置使用 `next start`，会显示 standalone 提醒。最终复测也直接运行了构建出的独立服务。将 `.next/static` 复制到本次构建的 `.next/standalone/.next/static`，另存以下临时配置为 `$work/standalone.cjs`，在上述 Playwright 命令加 `--config="$work/standalone.cjs"`。它复用仓库的端口、临时库和健康探针。

```js
const path = require("node:path");
const root = process.cwd();
const base = require(path.join(root, "playwright.config.ts")).default;
module.exports = {
  ...base,
  testDir: path.join(root, "tests/e2e"),
  webServer: {
    ...base.webServer,
    cwd: root,
    command: "node .next/standalone/server.js",
    env: { ...base.webServer.env, HOSTNAME: "127.0.0.1", PORT: process.env.PLAYWRIGHT_PORT }
  }
};
```
