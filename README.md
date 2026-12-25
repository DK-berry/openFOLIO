<div align="center">

<img src="desktop/assets/brand/openfolio-icon-master.png" alt="openFOLIO — Signal Prism" width="112" height="112" />

<h1>openFOLIO</h1>

<p>
  <strong>Your local-first research radar.</strong><br />
  <sub>你的本地开源科研雷达。</sub>
</p>

<p>
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0066cc?style=flat-square" alt="MIT License" /></a>
  <a href="https://github.com/DK-berry/openFOLIO/releases"><img src="https://img.shields.io/github/v/release/DK-berry/openFOLIO?include_prereleases&style=flat-square&label=Release&color=18181b" alt="Latest Release" /></a>
  <a href="https://github.com/DK-berry/openFOLIO/releases"><img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-18181b?style=flat-square" alt="macOS and Windows" /></a>
  <img src="https://img.shields.io/badge/Stack-Tauri%202%20%2B%20Next.js%20%2B%20Node%2024-15803d?style=flat-square" alt="Tauri 2 + Next.js + Node 24" />
  <img src="https://img.shields.io/badge/Privacy-Local--First%20%C2%B7%20Zero%20Telemetry-0f766e?style=flat-square" alt="Local-First Zero Telemetry" />
</p>

<p>
  <a href="#why-openfolio">Why openFOLIO</a> ·
  <a href="#core-features">Features</a> ·
  <a href="#60-second-quick-start">Quick Start</a> ·
  <a href="#architecture--privacy-boundary">Architecture &amp; Privacy</a> ·
  <a href="#build-from-source">Build from Source</a> ·
  <a href="https://github.com/DK-berry/openFOLIO/releases">Releases</a>
</p>

<br />

<img src="docs/screenshots/hero-triage.png" alt="openFOLIO immersive paper triage workspace with Signal Prism sidebar" width="100%" />

</div>

---

## Why openFOLIO?

Researchers spend hours every week bouncing between journal tables of contents, preprint feeds, static reference managers, browser PDF tabs, and cloud AI wrappers. Your reading queue fragments, deadlines slip, and your annotations end up scattered across proprietary silos.

**openFOLIO** brings the entire literature lifecycle into one local-first desktop workbench—no account required, no cloud lock-in, and zero telemetry. Powered by **Tauri 2**, an embedded **Node 24 LTS** engine, and **SQLite**, it launches out of the box with no local dev setup.

| Capability | openFOLIO | Traditional Reference Managers | Cloud AI PDF Readers |
| :--- | :--- | :--- | :--- |
| **Storage & Ownership** | Local SQLite + OS Keychain + encrypted `.folio` snapshots; no sign-up | Local library, often tied to proprietary sync quotas | Cloud-hosted; requires account and uploads PDFs by default |
| **AI Flexibility** | **Dual-mode**: reuse official CLI logins (Antigravity, Codex, Gemini, Claude) *or* API keys / local **Ollama**; full library works with no AI | Plugin-dependent, manual API setup | Fixed cloud models behind per-seat subscriptions |
| **Venue Radar & Backfill** | 60-second topic match → verified venue suggestions (OpenAlex / Crossref) + dynamic 2000–present backfill | Manual RSS / browser saving only | Upload-only; no systematic venue tracking |
| **Research Workbench** | 7 integrated views: Triage, Backfill, 8-column Library, PDF Reader + AI Q&A, Pulse, Deadlines (`.ics`), Insights | Reference storage & citation formatting | Single-document chat |
| **Interaction Design** | Calm Apple HIG interface; zero mandatory keyboard shortcuts | Dense legacy toolbars | Chat-first web layout |

---

## Core Features

### What’s new in v0.7.0

- **Start with a balanced feed.** A new library follows two journals in each of six fields spanning computing and AI, medicine and life sciences, physics and general science, engineering and materials, economics and social sciences, and mathematics, statistics and the environment.
- **Backfill from 2000 through the current year.** Select one year or a range, review annual coverage and resume missing work.
- **Follow Steward 2.0 as it works.** Inspect the plan, expand tool activity chips and approve changes. Open a comparison or brief in the artifact canvas, then export it or save it to a paper’s notes.
- **Review research memory.** Inspect the preferences used in prompts, accept or dismiss suggestions, and edit, disable or delete saved memories.
- **Route Fast and Deep separately.** Choose among eight channels across the four CLI accounts, three API providers and local Ollama listed below.
- **Update from the app.** One click downloads the installer. The desktop shell and engine each check SHA-256 before installation can proceed. On community builds, finish the installation in Finder or the Windows installer.

### 1. 60-Second Onboarding: Dual-Mode AI & Verified Venue Radar

Describe your research interests in English, Chinese, or both. openFOLIO pairs your chosen model (or built-in local catalog) with live OpenAlex and Crossref lookups to verify journal and conference suggestions—including ISSNs and source IDs. Venues without an automated ISSN match remain toggleable for manual tracking.

<p align="center">
  <img src="docs/screenshots/dual-mode-ai.png" alt="Dual-mode AI setup with official CLI accounts and API/Ollama" width="49%" />
  <img src="docs/screenshots/onboarding-ai-venues.png" alt="Concurrent verification of 24 cross-disciplinary venues during onboarding" width="49%" />
</p>

| AI Mode | Supported Providers | Credential & Privacy Model |
| :--- | :--- | :--- |
| **Account CLI Mode (Zero API Key)** | Google Antigravity (`agy`), OpenAI Codex (`codex`), Gemini CLI (`gemini`), Claude Code (`claude`) | Reuses your local official CLI session in an isolated temporary directory; credentials are never written to openFOLIO config files |
| **API Key & Local Models** | DeepSeek, Google Gemini, OpenAI-compatible endpoints, and fully local **Ollama** | API keys are stored exclusively in **macOS Keychain** or **Windows Credential Manager**—never persisted in plaintext |
| **Offline / No-AI Mode** | Built-in local catalog & rules | Manage your entire library, read PDFs, highlight, take notes, and export BibTeX/Markdown with no model configured |

<details>
<summary><strong>More onboarding &amp; network details</strong></summary>

- **Automatic system proxy inheritance**: Detects static macOS (`scutil`) and Windows proxy settings while keeping loopback traffic (`127.0.0.1`, `localhost`, `::1`) strictly direct.
- **Transparent tracking rule**: openFOLIO tracks only publicly indexed titles and abstracts. It never bypasses publisher paywalls or auto-downloads paid PDFs.
- **Real-time verification feedback**: Live connectivity timers for CLI accounts and streaming 3-step progress during concurrent venue checks.

</details>

---

### 2. Built-In PDF Reader, Page-Grounded AI Q&A & Auto-Saved Notes

Read local PDFs side by side with structured Markdown notes and a paper-aware AI assistant. Ask methodological or ablation questions and jump directly back to the exact cited page and passage (`p.1`, `p.2`).

<p align="center">
  <img src="docs/screenshots/reader-ai.png" alt="Split-pane PDF reader with highlights, vector figures, and page-grounded AI Q&A" width="100%" />
</p>

<details>
<summary><strong>Reader &amp; annotation capabilities</strong></summary>

- **Native PDF.js rendering**: Smooth 2× Retina canvas rendering, soft-paper / original tone toggle, page-width zoom, outline drawer, and in-document text search.
- **Text highlights &amp; region clipping**: Highlight passages or crop figures and equations straight into your notes or send them to the AI assistant for explanation.
- **Auto-saved structured notes**: Built-in split editor/preview with revision-safe persistence, quick reading templates, and one-click export to **Obsidian `.md`**, **Markdown**, and **BibTeX (`.bib`)**.
- **openFOLIO Connector extension**: Send legally accessed publisher PDFs from your institutional Chrome or Edge browser directly to the local desktop app over `127.0.0.1` using a short-lived session pairing code (see [extensions/folio-connector/README.md](extensions/folio-connector/README.md)).

</details>

---

### 3. Conference Deadlines, Release Radar & Full Research Workbench

Beyond daily paper triage, openFOLIO tracks CCF-calibrated conference timelines (abstract deadline, full paper deadline, rebuttal, notification, acceptance rate) with one-click `.ics` calendar export, alongside venue coverage audits, an 8-column library, academic pulse, and co-authorship graphs.

<p align="center">
  <img src="docs/screenshots/venues-insights.png" alt="Conference deadlines, acceptance rates, release watch toggles, and .ics calendar export" width="100%" />
</p>

<details>
<summary><strong>Explore all 7 integrated workspaces</strong></summary>

1. **Triage (`/triage`)**: Dual Swipe-card and List modes with relevance ranking, one-sentence takeaways, cross-domain transfer notes, and negative feedback.
2. **Historical Backfill (`/backfill`)**: Systematic 2000–present backfill per tracked venue with dynamic year-range picker and annual coverage ledgers.
3. **My Library (`/library`)**: 8-column sortable table, custom collections, 1–3 star importance ratings, reading progress, and multi-source online search.
4. **PDF Reader (`/reader/[id]`)**: Split-pane PDF viewer, region crops, auto-saved Markdown notes, and page-grounded AI Q&A.
5. **Academic Pulse (`/pulse`)**: Daily cross-disciplinary **"Serendipity Paper"** ("今日破茧一文") plus curated community and conference news.
6. **Venues &amp; Deadlines (`/venues`)**: Venue coverage health, CCF-calibrated deadline countdowns, acceptance-rate tracking, release watches, and `.ics` export.
7. **Academic Insights (`/insights`)**: Venue-by-year heatmaps, prolific author breakdowns, and interactive co-authorship graphs.

</details>

---

## 60-Second Quick Start

### 1. Download Desktop Installer

Download the official release for your platform from [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) and verify its `SHA-256` checksum:

- **macOS 13+ (Apple Silicon)**: Open `openFOLIO_0.7.0_arm64.dmg`, drag **openFOLIO** to `Applications`, and launch.
- **Windows 10 / 11 (x64)**: Run the NSIS installer `openFOLIO-0.7.0-windows-x86_64-setup.exe` (uses the system **WebView2 Runtime**; if absent, the bootstrapper may fetch WebView2 online).

> [!NOTE]
> **First-launch OS prompts on unsigned / preview builds**: Until full notarization and Authenticode signing are active on a release tag, macOS Gatekeeper or Windows SmartScreen may warn about an unidentified developer. Verify the release tag and `SHA-256` checksum from [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) first—on macOS, allow openFOLIO via **System Settings → Privacy & Security → Open Anyway**; on Windows, select **More info → Run anyway** only if you trust the verified release artifact. Never disable system-wide security protections.

### 2. Configure in 3 Steps

1. **Enter your research topic** (e.g., *Multimodal Computer Vision, Climate Modeling, Biomedical Imaging*).
2. **Choose your AI mode**—pick a detected local CLI account (`agy` / `codex` / `gemini` / `claude`), configure an API key / local Ollama, or skip AI to run completely offline.
3. **Confirm tracked venues**—choose from the verified venue suggestions and jump straight into your daily triage queue.

---

## Architecture & Privacy Boundary

openFOLIO runs as a native **Tauri 2** desktop shell that supervises an ephemeral **Node 24 LTS + Next.js** engine bound strictly to a random `127.0.0.1` loopback port with a per-launch 256-bit session token (`HttpOnly` same-origin exchange).

```mermaid
flowchart LR
  Shell["Tauri 2 Native Shell (Rust)"]
  Keychain["OS Keychain / Credential Manager"]
  Engine["Local Engine (Node 24 + Next.js on 127.0.0.1)"]
  DB["SQLite (app.db) + Local PDFs + Encrypted .folio"]
  AI["Dual-Mode AI (Official CLI / API / Local Ollama)"]
  Meta["Public Metadata APIs (OpenAlex / Crossref / OpenReview)"]

  Shell -->|"stdin/stdout pipe + 256-bit session token"| Engine
  Shell <-->|"API keys & backup key"| Keychain
  Engine <-->|"Local-only read/write"| DB
  Engine -.->|"On-demand prompts"| AI
  Engine -.->|"On-demand metadata & venue checks"| Meta
```

### Honest Privacy & Network Boundary

We do not claim "magical zero-network AI." Here is the exact boundary between what stays on your machine and what leaves it when you trigger online features:

| Data / Action | Where It Lives / Goes | Default Behavior |
| :--- | :--- | :--- |
| **Library DB, PDFs, Highlights, Notes** | Strictly on local disk (`~/Library/Application Support/openFOLIO` on macOS, `%APPDATA%\openFOLIO` on Windows) | Local-only; never uploaded to openFOLIO servers (there are none) |
| **API Keys &amp; Backup Keys** | OS Keychain (macOS) / Credential Manager (Windows) | Never written to disk in plaintext |
| **Encrypted `.folio` Backups** | User-selected local folder or cloud-sync folder (iCloud Drive / OneDrive / Google Drive) | Opt-in; verified via checksum + `SQLite integrity_check` before atomic restore |
| **Venue Radar, Search &amp; Deadlines** | Queries public OpenAlex, Crossref, OpenReview, or official conference feeds | On-demand / user-configured sync; sends venue IDs, ISSNs, or search queries |
| **Cloud AI Models / Official CLIs** | Sends the selected prompt, abstract, or PDF excerpt to the provider you chose | Opt-in; use local **Ollama** or No-AI mode to keep prompts 100% local |
| **Update Checks &amp; Downloads Watcher** | Checks read public GitHub release metadata. Starting an update fetches the package and `SHA256SUMS.txt`. The watcher reads local PDFs. | Both **manual / off by default** on new desktop libraries |

For full IPC contracts, process supervision, and atomic backup rollback procedures, see [FULL-DESKTOP-ARCHITECTURE.md](desktop/docs/FULL-DESKTOP-ARCHITECTURE.md) and [IPC-CONTRACT.md](desktop/docs/IPC-CONTRACT.md).

---

## Build from Source

Prerequisites: **Node.js 24 LTS (Krypton)**, **npm**, and (for desktop packaging) **Rust stable** plus platform WebView/Tauri 2 build tools.

```bash
# 1. Install dependencies and start the local dev server (127.0.0.1:13210 only)
npm ci
npm run dev

# 2. Run typecheck, zero-warning lint, and unit tests
npm run typecheck
npm run lint
npm test

# 3. Build the standalone desktop engine bundle (requires Node 24 LTS)
cd desktop
npm ci
npm run build
```

<details>
<summary><strong>Full desktop packaging &amp; Rust verification commands</strong></summary>

```bash
# Inside desktop/
npm run typecheck
npm run lint
npm test

# macOS Apple Silicon DMG
bash package-mac.sh

# Windows x64 NSIS installer
npm run tauri build -- --bundles nsis --ci

# Rust checks inside desktop/src-tauri/
cargo fmt --check
cargo test --release --locked
cargo clippy --release --all-targets --locked -- -D warnings
```

See [RELEASE-SIGNING.md](desktop/docs/RELEASE-SIGNING.md) for signing and verification details.

</details>

---

## Contributing, Security & License

- **Repository**: [DK-berry/openFOLIO](https://github.com/DK-berry/openFOLIO)
- **Issues &amp; Feature Requests**: [GitHub Issues](https://github.com/DK-berry/openFOLIO/issues)
- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md) for PR guidelines, local synthetic-data rules, and icon pipeline steps.
- **Security &amp; Vulnerability Disclosure**: See [SECURITY.md](SECURITY.md) for private reporting channels and data-handling policies.
- **License**: Original openFOLIO source code and the **Signal Prism** brand assets are released under the [MIT License](LICENSE). Third-party components and upstream attributions are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
