<div align="center">

<img src="desktop/assets/brand/openfolio-icon-master.png" alt="openFOLIO — Signal Prism" width="84" height="84" />

<h1>openFOLIO</h1>

<p>
  <strong>Your local-first research radar &amp; reading workspace.</strong><br />
  <sub>Your local-first research radar. · 你的本地开源科研雷达。</sub>
</p>

<p>
  <strong>English</strong> &nbsp;·&nbsp; <a href="README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><img src="https://img.shields.io/badge/Release-v0.18.0-18181b?style=flat-square" alt="Release v0.18.0" /></a>
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><img src="https://img.shields.io/badge/Platforms-macOS%20Apple%20Silicon%20%26%20Windows%20x64-0066cc?style=flat-square" alt="macOS Apple Silicon and Windows x64" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-15803d?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Local--First-Zero%20Telemetry-0f766e?style=flat-square" alt="Local-First Zero Telemetry" />
</p>

<p>
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><strong>Download Desktop App</strong></a> &nbsp;·&nbsp;
  <a href="docs/TROUBLESHOOTING.md">Troubleshooting &amp; FAQ</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a>
</p>

<br />

<img src="docs/showcase/en-feed.png" alt="The Model view shows the second diagram from a sample PDF, its caption and a link to page 2" width="100%" />

</div>

## Browse a paper from five angles

Follow journals and conferences, track deadlines and browse new papers in your inbox. Switch to **Library** to revisit saved papers as a feed or a list.

The two-column studio layout keeps the paper title and five views on the left. Choose **Overview**, **Model**, **Experiments**, **Formulas** or **Inspiration**. Swipe across the right pane to see the next figure or table in the same paper. Select **Source** to open its exact spot in the PDF. Going back restores your place in the feed.

## Read the original figure, table or equation

Open a local PDF without clipping it first. Follow a path through a diagram, compare table values or select a symbol to find its definition nearby. Check the original alongside the result and adjust the crop if a label is missing.

![A selected step in a sample diagram with the input and output shown beside the original PDF](docs/showcase/en-reader-figure.png)

## Find a paper even when you forget its title

Try **Find from memory** in **My library** with a clue like “two sensors feeding into one box.” From a passage, a selection or a diagram, explore similar structures, method sources, later work and other fields. Open a match beside the starting page to compare the originals.

| Explore related passages in your library | Compare the two original pages |
| :---: | :---: |
| ![A local result with matching words and its page location](docs/showcase/en-reader-explore.png) | ![Matching regions highlighted in two sample PDFs](docs/showcase/en-compare-pages.png) |

## Choose what shapes recommendations

Open the explanation on a paper to see why it appeared. Tag a reason for saving it, change the weight of a topic, or pause learning. During a temporary exploration, you can still save items to your **Desk** without changing long-term interests.

## Keep your library on your device

Your papers, notes and attachments stay in a local library. No account is required. Read, search saved papers, build reading plans and arrange clips on the Desk offline. Online searches, cloud backups and optional AI services send relevant content to the services you choose. Switch between English and Simplified Chinese in the sidebar.

## Get started

Download the **macOS Apple Silicon DMG** or **Windows x64 installer** from [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases/latest). See the [first-launch guide](docs/TROUBLESHOOTING.md) for installation help.

To run from source, install Node.js 24 LTS and run the following commands.

```bash
git clone https://github.com/DK-berry/openFOLIO.git && cd openFOLIO
npm ci
npm run dev
```

Open [the local workspace](http://127.0.0.1:13210) in your browser.

## Documentation, Community & License

| Resource | Description |
| :--- | :--- |
| [CHANGELOG.md](CHANGELOG.md) | Release history, v0.18.0 highlights, and guidance on upgrading and rolling back |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Desktop first-launch guide, AI channel setup, PDF matching, and library recovery |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development setup, verification gates, and pull request workflow |
| [SECURITY.md](SECURITY.md) | Local-first privacy boundaries and responsible vulnerability reporting |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | Community participation standards |
| [Issues](https://github.com/DK-berry/openFOLIO/issues) · [Releases](https://github.com/DK-berry/openFOLIO/releases) | Bug reports, feature requests, and packaged desktop installers |

Released under the [MIT License](LICENSE).
