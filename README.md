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
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><img src="https://img.shields.io/badge/Release-v0.19.0-18181b?style=flat-square" alt="Release v0.19.0" /></a>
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

<img src="docs/showcase/en-feed.png" alt="Mamba in Overview with five reading tabs, a finding from the original abstract and a preview of the diagram on page 3" width="100%" />

</div>

## Browse a paper from five angles

Follow journals and conferences, track deadlines and decisions, and open **Review** to browse new papers. Switch to **Library** to revisit saved papers as a feed or a list.

- **Overview** highlights results and conclusions when it can find them in the original abstract. Scroll within the card to read the rest.
- **Model**, **Experiments** and **Formulas** bring diagrams, measurements and equations into view when a local PDF is available. Swipe sideways to compare items in one paper. Select **Source** to check the PDF and return to the same view.
- **Inspiration** shows terms a paper shares with your research interests. Open **Research profile** in the sidebar to describe your research lines, theories and methods. Your profile is stored locally. Online models may receive relevant details when you use them.

## Start with the paper you left open

**Today** uses local data to show your last reading position, the next paper to review and the title of a cached Daily pick when available. Select **Open Today on startup** if you prefer it to the default **Review** page. Opening **Research pulse** tries to refresh online, even when its scheduled updates are paused.

![Today offers to resume Mamba, review the next paper and open Research pulse](docs/showcase/en-today.png)

## Check a figure, table or equation against the PDF

Open **Inspect** on a PDF page without clipping it first. If a symbol appears twice, select the occurrence you want. The reader highlights it in the original equation. When it finds related passages, click a page number to see the context.

![The second occurrence of gₜ highlighted in an equation on page 8 of Mamba alongside two passages from that page](docs/showcase/en-reader-formula.png)

| Mark a path and step through the diagram | Pick a value and check the original table |
| :---: | :---: |
| ![A manually traced path through Figure 3 of Mamba with the SSM step selected](docs/showcase/en-reader-figure.png) | ![The selected value 99.8 highlighted in the last row of Mamba’s Table 1](docs/showcase/en-reader-table.png) |

Local detection can miss an arrow, split a column incorrectly or skip a formula. Equation detection relies on the PDF text layer and does not use OCR. Use **Recrop** to narrow the selection and check it against the PDF.

## Choose and test an AI tool

You can import, read and annotate PDFs without AI. In **Preferences → AI Tools**, choose a supported API or a local Ollama model. The desktop app can also detect supported command-line tools. Use one tool for all tasks or assign translation and triage separately from reading and the assistant.

Start a sample test to check text and image reading separately. The tool receives a random code and, where supported, a synthetic color chart. Testing may use quota, sends no paper content and leaves your assignments unchanged. Results expire after 24 hours. You decide when to retest.

![AI Tools in offline mode with connection settings and current task assignments](docs/showcase/en-ai-tools.png)

For optional AI analysis in **Inspect**, check the recipient and confirm what to share. **Text only** sends extracted text, candidate symbols, the caption and nearby text. **Vision analysis** sends the crop, caption and nearby text. Compare the proposed interpretation with the PDF before applying it. You can undo it.

## Find a paper even when you forget its title

Try **Find from memory** in **My library** with a clue like “structured SSMs.” Start from a passage, a selection or a diagram to explore similar structures, method sources, later work and other fields. Open a match beside the starting page to compare the originals.

Exploration starts in your library. To look beyond it, choose **Search public sources** and check the terms before sending. Only the confirmed terms go to the search services.

| Explore related passages in your library | Compare the two original pages |
| :---: | :---: |
| ![Exploring similar structures from Mamba’s Figure 1 finds Figure 4 on page 18 of another paper](docs/showcase/en-reader-explore.png) | ![The diagram on page 3 of Mamba beside a matching caption on page 18 of Transformers are SSMs](docs/showcase/en-compare-pages.png) |

## Choose what shapes recommendations

Open the explanation on a paper to see why it appeared. Tag a reason for saving it, change the weight of a topic, or pause learning. During a temporary exploration, you can still save items to your **Desk** without changing long-term interests.

## Keep your library on your device

Your papers, notes and attachments stay in a local library. No account is required. Read, search saved papers, build reading plans and arrange clips on the Desk offline. Switch between English and Simplified Chinese in the sidebar.

Paper tracking and news refreshes can go online. Pause scheduled news updates in **Research pulse**. Cloud backups and online AI send relevant data to your chosen services when enabled. When a saved abstract needs a new translation, you’ll be asked to confirm before sending it.

## Get started

Download the **macOS Apple Silicon DMG** or **Windows x64 installer** from [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases/latest). Verify the file against `SHA256SUMS.txt` from the same release. See the [first-launch guide](docs/TROUBLESHOOTING.md) for installation help.

**Upgrading from 0.18?** Back up your library and keep the old app. Version 0.19 works on a separate copy. Use 0.18 to reopen the original. See [what carries over and what to set up again](docs/TROUBLESHOOTING.md#4-backups).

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
| [CHANGELOG.md](CHANGELOG.md) | Release history, v0.19.0 highlights, and guidance on upgrading and rolling back |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Desktop first-launch guide, AI tool checks, PDF matching, and library recovery |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development setup, verification gates, and pull request workflow |
| [SECURITY.md](SECURITY.md) | Local-first privacy boundaries and responsible vulnerability reporting |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | Community participation standards |
| [Issues](https://github.com/DK-berry/openFOLIO/issues) · [Releases](https://github.com/DK-berry/openFOLIO/releases) | Bug reports, feature requests, and packaged desktop installers |

Released under the [MIT License](LICENSE). Paper excerpts and figures in the screenshots come from [Mamba](https://arxiv.org/abs/2312.00752v2) by Albert Gu and Tri Dao and [Transformers are SSMs](https://arxiv.org/abs/2405.21060v1) by Tri Dao and Albert Gu, both licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The app shows crops, highlights and manual annotations.
