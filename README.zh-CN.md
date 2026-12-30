<div align="center">

<img src="desktop/assets/brand/openfolio-icon-master.png" alt="openFOLIO — 折光棱镜 Signal Prism" width="84" height="84" />

<h1>openFOLIO</h1>

<p>
  <strong>你的本地优先开源科研雷达与文献精读工作台。</strong><br />
  <sub>你的本地开源科研雷达。 · Your local-first research radar.</sub>
</p>

<p>
  <a href="README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong>
</p>

<p>
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><img src="https://img.shields.io/badge/Release-v0.19.1-18181b?style=flat-square" alt="版本 v0.19.1" /></a>
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><img src="https://img.shields.io/badge/Platforms-macOS%20Apple%20Silicon%20%26%20Windows%20x64-0066cc?style=flat-square" alt="支持 macOS Apple Silicon 与 Windows x64" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-15803d?style=flat-square" alt="MIT 开源协议" /></a>
  <img src="https://img.shields.io/badge/Local--First-Zero%20Telemetry-0f766e?style=flat-square" alt="本地优先 零遥测" />
</p>

<p>
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><strong>下载桌面安装包</strong></a> &nbsp;·&nbsp;
  <a href="docs/TROUBLESHOOTING.md">安装与排障指南</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">更新日志</a>
</p>

<br />

<img src="docs/showcase/zh-feed.png" alt="新版 Mamba 论文卡片显示五个视角、摘要中的结论原句和 PDF 第 3 页的模型图预览" width="100%" />

</div>

## 从五个视角刷论文

关注期刊和会议，跟踪截稿与放榜时间，在「待审阅」里浏览新论文。想重读收藏过的文章，切到「文库回刷」，可以逐篇刷，也可以从列表直接打开。

- **概览**会突出能从摘要中找到的结果与结论原句。在卡片内滚动，就能看完摘要。
- **模型、实验、公式**帮你从本地 PDF 中找架构图、实验数据和公式。横滑对比同一篇论文里的多张图表，点「原页」回到 PDF 核对，返回后接着看。
- **灵感**会标出论文与你研究方向的共同关键词。从侧栏打开「科研画像」，填入研究主线、理论框架和常用方法。画像保存在本机，使用在线模型时，相关内容可能会发给所选服务。

## 从上次读到的地方继续

「今日」从本机读取上次读到的 PDF 页码、下一篇待审阅论文，以及本机已缓存的每日一文标题。默认启动页是「待审阅」，也可以勾选「启动时打开今日」。即使暂停定时更新，打开「学术热点」仍会尝试联网刷新。

![在「今日」继续阅读 Mamba、查看下一篇待审阅论文或打开学术热点](docs/showcase/zh-today.png)

## 对着原图、实验表和公式读

打开 PDF 页面的「图表精读」，无需提前剪藏。同一个符号在公式里出现两次，想知道它们分别在哪儿？点选其中一次，就能在原式中看到对应位置。如果找到相关原句，还可以点页码跳回 PDF。

![Mamba 第 8 页公式中第二个 gₜ 在原式中高亮，旁边列出同页的相关原句](docs/showcase/zh-reader-formula.png)

| 手动标出路径，逐步看图 | 点选数值，回看原表 |
| :---: | :---: |
| ![在 Mamba 图 3 中手动标出一条路径，选中第 3 步 SSM 对照原图](docs/showcase/zh-reader-figure.png) | ![选中 Mamba 表 1 最后一行的 99.8，原表中对应数值同步高亮](docs/showcase/zh-reader-table.png) |

本机识别可能漏掉箭头、读错分栏或找不到公式。公式识别依赖 PDF 文字层，不做 OCR。用「重框」缩小范围，再对照原文核实。

## 先实测 AI 工具，再决定如何分工

导入、阅读和批注 PDF 都不需要配置 AI。打开「偏好与设置 → AI 工具」，可接入支持的 API 或本机 Ollama 模型。桌面版还可发现受支持的命令行工具。可以用一个工具处理所有任务，也可以给「速译与筛选」和「精读与助手」分别指定工具。

能力实测由你主动发起。测试只发送随机短码，适用时还会发送一张合成色块图，可能消耗额度。测试不发送论文，也不改变当前分工。文字和识图结果分开显示，有效期为 24 小时，到期不会自动复测。

![离线模式下的 AI 工具设置，显示连接管理和当前任务分工](docs/showcase/zh-ai-tools.png)

需要 AI 辅助精读时，先核对接收工具，再单独确认发送内容。「仅文字解读」发送提取的文字、候选符号、图注与少量邻近原文。「视觉解读」发送裁图、图注与少量邻近原文。对照 PDF 后再决定是否采用推演，采用后可撤销。

## 忘了题名，也能凭印象找

在**我的文献**里试试**凭印象找**，比如输入「structured SSMs」。也可以从一段话、一个选区或一张图出发，找相似结构、方法来源、后续改进和跨学科迁移线索。点**并排看原页**，对照两篇论文中的具体位置。

探索从本地文库开始。想扩大范围，可以点「查公开来源」，核对检索词后再发送。只有确认过的检索词会发往检索服务。

| 从原文探索库内线索 | 并排重读两篇论文 |
| :---: | :---: |
| ![从 Mamba 图 1 探索相似结构，找到另一篇论文第 18 页的图 4](docs/showcase/zh-reader-explore.png) | ![并排核对 Mamba 第 3 页的模型图与 Transformers are SSMs 第 18 页的图注](docs/showcase/zh-compare-pages.png) |

## 决定哪些兴趣影响推荐

展开论文卡片里的推荐解释，可以看到排序依据。标注收藏原因、调整某个主题的权重，或随时暂停学习。临时探索中主动放到**手边**的内容会保留，这段探索不会改变长期兴趣。

## 在本机管理文库

论文、笔记和附件保存在本机，无需注册账号。离线时仍可阅读、检索文库、安排阅读计划和在手边整理剪藏。侧栏可切换简体中文和英文。

追踪论文和刷新快报可能联网。可在「学术热点」暂停定时更新。启用云盘备份或在线 AI 时，相关数据会发往所选服务。需要翻译文库中的摘要时，发送前会请你确认。

## 快速上手

从 [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases/latest) 下载 **macOS Apple Silicon 版 DMG** 或 **Windows x64 安装包**，用同一版本的 `SHA256SUMS.txt` 核对文件。首次打开遇到问题时，请参阅[安装与排障指南](docs/TROUBLESHOOTING.md)。

**从 0.18 升级？** 先备份文库并保留旧版。0.19 在独立副本中工作，回到原库请用 0.18。详见[保留的内容与需要重新开启的功能](docs/TROUBLESHOOTING.md#4-backups)。

从源码运行需安装 Node.js 24 LTS，然后执行以下命令。

```bash
git clone https://github.com/DK-berry/openFOLIO.git && cd openFOLIO
npm ci
npm run dev
```

启动后在浏览器中打开[本地工作台](http://127.0.0.1:13210)。

## 文档导航、社区与开源协议

| 文档 | 说明 |
| :--- | :--- |
| [CHANGELOG.md](CHANGELOG.md) | 版本记录、v0.19.1 更新要点与升级回退说明 |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | 桌面端首次打开放行、AI 工具实测、PDF 自动匹配与文库恢复排障 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 本地开发约定、验收门禁与 PR 协作指南 |
| [SECURITY.md](SECURITY.md) | 本地优先隐私边界与安全漏洞负责任披露流程 |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | 开源社区行为准则 |
| [Issues](https://github.com/DK-berry/openFOLIO/issues) · [Releases](https://github.com/DK-berry/openFOLIO/releases) | 缺陷反馈、需求建议与桌面安装包下载 |

本项目基于 [MIT License](LICENSE) 开源。截图中的论文摘录与图表来自 Albert Gu 和 Tri Dao 的 [Mamba](https://arxiv.org/abs/2312.00752v2) 与 Tri Dao 和 Albert Gu 的 [Transformers are SSMs](https://arxiv.org/abs/2405.21060v1)，均按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权。界面中有局部裁切、高亮与手动标记。
