# openFOLIO 第三方声明

openFOLIO 自研代码和原创品牌资产「折光棱镜 · Signal Prism」（母版、矢量及各端衍生图）按 [MIT](LICENSE) 授权。保留源码来源记录，项目从 Folio Community 清理快照 4cecd5e8718269eeddafa6b0dee67733c99051e3 迁入引擎。第三方代码、数据和图形各自的许可与署名继续有效。

| 组件 | 许可或来源 |
| --- | --- |
| Tauri、keyring、reqwest、serde_json | MIT 或 Apache-2.0，锁定版本见 desktop/src-tauri/Cargo.lock |
| Node.js 24 LTS | MIT 及发行包附带的第三方条款 |
| SQLite | [公共领域](https://www.sqlite.org/copyright.html) |
| Next.js、React、React DOM、SWR、better-sqlite3、Zod、Tailwind CSS、Vitest、ESLint | MIT |
| Drizzle ORM、PDF.js、Playwright / playwright-core、TypeScript | Apache-2.0 |
| Lucide | ISC，保留随包 Feather 声明 |
| Sharp、libvips | Apache-2.0、LGPL-3.0-or-later 等，仅用于构建或可选平台，桌面副本裁剪 |
| SPDX License List | CC0-1.0，供生成标准许可文本 |

构建脚本 desktop/notices.mjs 生成 NOTICES.txt 和 SBOM.json，记录目标平台 Cargo 图、内置 Node 版本及摘要、根 npm 锁文件全部版本和应用自身。standalone 标示独立模块，app-dependency 覆盖打入 JS 的直接依赖，lock 是保守清单，包含开发工具和其他平台可选项。清单不表示所有条目均以二进制形式分发。正文按编号去重，优先收录原包声明，另附 SPDX 标准文本。再分发时保留原有 LICENSE、NOTICE、版权和必要源代码材料。系统提供的 WKWebView、WebView2 与安装工具适用各自条款。

刊名和 ISSN 通过 [Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) 等来源核验，关键词为项目匹配规则。书目元数据、论文、PDF 和各模型服务适用提供方条款，本项目不额外授予这些内容的使用许可。
