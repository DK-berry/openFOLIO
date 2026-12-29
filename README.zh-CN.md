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
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><img src="https://img.shields.io/badge/Release-v0.18.0-18181b?style=flat-square" alt="版本 v0.18.0" /></a>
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

<img src="docs/showcase/zh-feed.png" alt="示例论文的模型视角，右侧显示第 2 张原图、图注和第 2 页原文入口" width="100%" />

</div>

## 从五个视角刷论文

关注期刊和会议，跟踪截稿与放榜时间，在待看队列里浏览新论文。想重读收藏过的文章，切到**文库回刷**，可以逐篇刷，也可以从列表直接打开。

双栏阅读界面把论文标题和**概览、模型、实验、公式、灵感**五个视角放在左侧。在右侧横滑，就能接着看同一篇论文的下一张图或表。点**原页**跳到 PDF 对应位置，返回时仍停在刚才的论文、视角和那张图。

## 对着原图、实验表和公式读

有本地 PDF 就能按需查找图表，无需提前剪藏。可以沿图中箭头走一遍，比较表格中的数值，或点选公式符号查找附近的定义。原图始终在旁边，漏掉标签时可以重新框选。

![在示例论文中点选图中节点，对照 PDF 原图查看输入和输出](docs/showcase/zh-reader-figure.png)

## 忘了题名，也能凭印象找

在**我的文献**里试试**凭印象找**，比如输入「两个传感器汇入同一个模块」。也可以从一段话、一个选区或一张图出发，找相似结构、方法来源、后续改进和跨学科迁移线索。点**并排看原页**，对照两篇论文中的具体位置。

| 从原文探索库内线索 | 并排重读两篇论文 |
| :---: | :---: |
| ![局部探索结果标出匹配词和对应页码](docs/showcase/zh-reader-explore.png) | ![两份示例 PDF 并排显示并标出对应区域](docs/showcase/zh-compare-pages.png) |

## 决定哪些兴趣影响推荐

展开论文卡片里的推荐解释，可以看到排序依据。标注收藏原因、调整某个主题的权重，或随时暂停学习。临时探索中主动放到**手边**的内容会保留，这段探索不会改变长期兴趣。

## 在本机管理文库

论文、笔记和附件保存在本机，无需注册账号。离线时仍可阅读、检索文库、安排阅读计划和在手边整理剪藏。联网检索、云盘备份和可选的 AI 服务会按需把相关内容发送到你选择的服务。侧栏可切换简体中文和英文。

## 快速上手

从 [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases/latest) 下载 **macOS Apple Silicon 版 DMG** 或 **Windows x64 安装包**。首次打开遇到问题时，请参阅[安装与排障指南](docs/TROUBLESHOOTING.md)。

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
| [CHANGELOG.md](CHANGELOG.md) | 版本演进记录、`v0.18.0` 核心变更与独立代际安全升级/回退指南 |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | 桌面端首次打开放行、AI 通道配置、PDF 自动匹配与文库恢复排障 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 本地开发约定、验收门禁与 PR 协作指南 |
| [SECURITY.md](SECURITY.md) | 本地优先隐私边界与安全漏洞负责任披露流程 |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | 开源社区行为准则 |
| [Issues](https://github.com/DK-berry/openFOLIO/issues) · [Releases](https://github.com/DK-berry/openFOLIO/releases) | 缺陷反馈、需求建议与桌面安装包下载 |

本项目基于 [MIT License](LICENSE) 开源。
