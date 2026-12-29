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
  <a href="https://github.com/DK-berry/openFOLIO/releases/latest"><img src="https://img.shields.io/badge/Release-v0.16.0-18181b?style=flat-square" alt="Release v0.16.0" /></a>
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

<img src="docs/showcase/hero-bilingual-tour.gif" alt="openFOLIO v0.16.0 live tour: instant English and Simplified Chinese toggle, Smart Radar triage, parallel PDF reading with 3-row diff card, and 2D Spatial Desk" width="100%" />

</div>

---

## Why openFOLIO?

- **One calm workbench for the full research loop**: Track journals and conferences, monitor deadlines, read PDFs side by side, collect visual figures, organize page-verified reading plans, map ideas on a 2D desk, and run verifiable AI evidence audits—all in one window.
- **100% local-first ownership**: SQLite database and PDF attachments stay on your machine with zero account, zero cloud lock-in, zero telemetry, and isolated generation upgrades with safe rollback.
- **Bring any AI—or none**: Reuse signed-in local CLIs, connect OpenAI / Anthropic / DeepSeek / OpenRouter APIs, run local **Ollama**, or use the entire workspace offline with **zero AI**.
- **Native bilingual experience & verified reading**: Switch seamlessly between `English` and `简体中文` across all 22 UI domains, the browser extension, exports, and AI output language—paired with guided first-run paper search and automatic PDF identity protection.

---

## Core Capabilities

### 1. Smart Radar, Deadlines & Daily Pulse

- **Interdisciplinary venue tracking**: Follow top journals and conferences across any field with scheduled daily patrols, `2000–present` historical backfill, and one-click `.ics` deadline calendars (Beijing time UTC+8).
- **Daily Cross-Domain Pick & Research Pulse**: Pin one serendipity classic outside your immediate niche each morning alongside curated conference and community highlights.

| Deadlines, Releases & Venue Tracking | Daily Cross-Domain Pick & Research Pulse |
| :---: | :---: |
| <img src="docs/showcase/en-radar-venues.png" alt="Interdisciplinary conference deadlines, countdowns, and release watches in Paper White light mode" width="100%" /> | <img src="docs/showcase/en-pulse-serendipity.png" alt="Pinned Daily Cross-Domain Pick above curated Research Pulse cards in Paper White light mode" width="100%" /> |

---

### 2. Deep PDF Reader, Visual Figure Gallery & 2D Spatial Desk

- **Inline reading companions**: Select any term or equation for **Inline Quick Explain**, peek at cited papers with **Pure-Click Citation Glance**, surface cross-paper **Library Echoes**, and read two PDFs side by side with a structured **3-row core delta card**.
- **From clipped figure to group seminar**: Crop diagrams, charts, tables, or formulas into **Library → Gallery** (`List | Cards | Gallery`), arrange clips and outlines with directional links on the **2D Spatial Desk**, and launch distraction-free **Present** mode in one click.

<p align="center">
  <img src="docs/showcase/reader-gallery-desk.gif" alt="Reading-to-presentation workflow: Inline Quick Explain, Citation Glance, Visual Figure Gallery with Lightbox, 2D Spatial Desk, and live Present mode" width="100%" />
</p>

<p align="center">
  <img src="docs/showcase/en-reader-parallel.png" alt="Side-by-side PDF reader comparing two papers with a floating 3-row Core problem, Core method, and Key findings card" width="100%" />
</p>

---

### 3. Verifiable Reading Plans & Resumable AI Research Steward

- **Page-Verified Reading Plans (`/reading-plans`)**: Verify physical PDF passages across recently saved papers, review and group shared research questions, preview and edit drafts, explicitly confirm selected reading tasks, and undo commits safely per row without overwriting manual edits.
- **Steward 2.0 Work Items**: Launch multi-paper evidence audits that run in checkpointed steps, pause at explicit **Needs-You Decision Gates** when human judgment is needed, and survive restarts cleanly.
- **Verifiable Evidence Tables & Transparent Memory**: Click any cell to inspect the verbatim PDF quote and jump straight back to the source page, export to `.md` / `.csv`, and inspect or edit every research-memory preference.

<p align="center">
  <img src="docs/showcase/steward-work-items.gif" alt="Steward 2.0 Resumable Work Items with Needs-You Decision Gate, 3-column Verifiable Evidence Table, and verbatim PDF source jump pane" width="100%" />
</p>

---

### 4. Native Bilingual & Local-First Ecosystem

- **Instant `English ↔ 简体中文` switching**: Toggle language from the sidebar or Settings (`System / 简体中文 / English`) with synchronized multi-tab state, persistent native desktop preferences, and localized `openFOLIO Connector` browser extension.
- **Frictionless PDF intake**: Pair the Chromium extension or enable read-only `~/Downloads` watching to match and attach downloaded PDFs automatically with SHA-256 verification.

<p align="center">
  <img src="docs/showcase/zh-workspace-overview.png" alt="Native Simplified Chinese workspace view showing full localized navigation, triage card, and bilingual sidebar switcher" width="100%" />
</p>

---

## 30-Second Quick Start

### Desktop App (Recommended)

Download the latest standalone installer for **macOS (Apple Silicon `.dmg`)** or **Windows (`x64 .exe`)** from [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases/latest)—built on Tauri 2 with an embedded Node 24 engine and zero developer setup.

> [!TIP]
> **First-launch OS prompt for community builds**: On macOS, drag `openFOLIO.app` into `Applications` and open via right-click → **Open** (or **System Settings → Privacy & Security → Open Anyway**); on Windows, click **More info → Run anyway** on SmartScreen. See [Troubleshooting & FAQ](docs/TROUBLESHOOTING.md) for step-by-step screenshots and notes.

### Run from Source

Requires **Node.js 24 LTS** (or `>= 22`).

```bash
git clone https://github.com/DK-berry/openFOLIO.git && cd openFOLIO
npm ci
npm run dev
```

Open `http://127.0.0.1:13210` in your browser.

---

## Documentation, Community & License

| Resource | Description |
| :--- | :--- |
| [CHANGELOG.md](CHANGELOG.md) | Release history, v0.16.0 highlights, and lossless generation upgrade / rollback notes |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Desktop first-launch guide, AI channel setup, PDF matching, and library recovery |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development setup, verification gates, and pull request workflow |
| [SECURITY.md](SECURITY.md) | Local-first privacy boundaries and responsible vulnerability reporting |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | Community participation standards |
| [Issues](https://github.com/DK-berry/openFOLIO/issues) · [Releases](https://github.com/DK-berry/openFOLIO/releases) | Bug reports, feature requests, and packaged desktop installers |

Built-in presets, starter catalogs, and showcase examples in `v0.16.0` are strictly **discipline-neutral** across natural sciences, engineering, medicine, computing, and social sciences.

Released under the [MIT License](LICENSE).
