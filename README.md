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
  <a href="#visual-tour">Visual Tour</a> ·
  <a href="#core-capabilities">Capabilities</a> ·
  <a href="#60-second-quick-start">Quick Start</a> ·
  <a href="#architecture--privacy-boundary">Architecture &amp; Privacy</a> ·
  <a href="#build-from-source">Build from Source</a>
</p>

<br />

<img src="docs/screenshots/hero-steward-workbench.png" alt="openFOLIO workbench with Steward 2.0 step checklist, expandable tool pills, and docked 5-column research artifact comparison canvas" width="100%" />

</div>

---

## New in 0.11.0

- **Steward work items** resume in the same library after a restart. Decide how to handle gaps, inspect evidence cell by cell, return to a verified PDF page and export Markdown or CSV. Watch a research direction, saved view or evidence table for changes.
- **PDF reading** brings together click-to-preview citations, quiet matches from your local library, two papers side by side and a three-row comparison. Select text for a quick explanation and save it to your notes or draft a follow-up. Explanations and comparisons can use a configured model or fall back to local material.

**Upgrading from 0.10?** Save drafts, quit the old app and verify a backup of the old app and its entire data root. Allow space for a full copy and a temporary SQLite snapshot. Install **openFOLIO 0.11** separately. It copies the active library into `openFOLIO/v0.11/`. To roll back, save the new copy and reopen the old app with its original library. Changes do not merge. [Read the upgrade and rollback guide](CHANGELOG.md#upgrade-and-rollback).

## Why openFOLIO?

Researchers lose hours every week juggling journal feeds, conference proceedings, static reference managers, browser PDF tabs, and opaque cloud AI chats. Your reading queue fragments, deadlines slip, and notes end up locked inside proprietary silos.

**openFOLIO** unifies the complete literature lifecycle inside one calm, Apple HIG-inspired desktop workbench—**no account, no cloud lock-in, and zero telemetry**. Built on **Tauri 2**, an embedded **Node 24 LTS** engine, and local **SQLite**, it launches out of the box on macOS and Windows with zero developer setup.

| Capability | openFOLIO | Traditional Reference Managers | Cloud AI PDF Readers |
| :--- | :--- | :--- | :--- |
| **Storage &amp; Ownership** | Local SQLite, OS credential storage, encrypted `.folio` snapshots and verified copy import | Local DB often tied to proprietary sync storage quotas | Cloud-hosted; requires login and uploads PDFs by default |
| **Autonomous Research Assistant** | **Steward 2.0**: live step checklist, human-readable tool pills, docked Research Artifacts canvas (`.md` / `.csv` / save-to-notes), and explicit approval gates | None or ad-hoc plugins | Black-box single-document chat |
| **Transparent Research Memory** | Inspectable preference list with sources, dates, per-item toggle/edit/forget + Undo, confirmation suggestions, and read-only prompt preview | None | Hidden personalization or none |
| **Fast / Deep 8-Channel Routing** | Mix **4 official CLI logins** (Antigravity, Codex, Gemini, Claude), **3 Keychain APIs** (DeepSeek, Gemini, OpenAI), and **local Ollama**; full app works offline with no AI | Manual single-provider plugins | Locked to vendor cloud models |
| **2000–Present Radar &amp; Backfill** | 6-field balanced starter catalog, 60-second OpenAlex/Crossref venue verification, dynamic `2000–present` backfill with 27-year coverage popover | Manual RSS or browser clipping only | Manual upload only |
| **Interaction Craft** | Light &amp; Dark Apple HIG themes, responsive down to `820×580`, zero mandatory keyboard shortcuts | Dense legacy chrome | Browser-tab sprawl |

---

## Visual Tour

### 1. Autonomous Steward 2.0 + Research Artifacts Canvas *(Hero above)*

Ask openFOLIO Assistant to compare multiple papers, audit methodology limitations, or summarize recent arrivals. Every multi-step run surfaces a collapsible **Live Step Checklist**, plain-language **Tool Activity Pills**, and a docked **Research Artifacts Canvas** where comparison tables and literature briefs can be copied, exported to `.md` / `.csv`, saved directly into a paper’s notes, or queried further.

---

### 2. Immersive Triage &amp; Dynamic `2000–Present` Historical Backfill

Triage new arrivals in a warm paper-card stream (with Dark Mode *Obsidian Studio*) complete with one-sentence takeaways, cross-domain transfer ideas, reading-list actions, and negative feedback—or sweep back to **2000** per tracked venue with a 3×9 annual coverage matrix popover and logarithmic citation evolution timeline.

<p align="center">
  <img src="docs/screenshots/triage-immersive-dark.png" alt="Dark mode immersive paper triage card with Liquid Glass vertical action rail and clean venue metadata" width="49%" />
  <img src="docs/screenshots/backfill-2000-coverage.png" alt="Dynamic 2000-2026 historical backfill with 3x9 annual coverage popover over the evolution timeline" width="49%" />
</p>

---

### 3. Split-Pane PDF Reader, Frosted Selection Capsule &amp; Streaming Page-Grounded Q&amp;A

Read local PDFs in crisp 2× Retina rendering with an eye-friendly soft-paper tone in Dark Mode, an external `p.1` page badge that never touches paper headers, and a **single-row macOS frosted selection capsule** for one-click fluorescent highlights, instant **"Ask AI about this passage"** true SSE streaming (with mid-stream stop preserving drafts), or quoting to notes—paired with GFM Markdown tables, pixel-exact reload position resume, and compact `[p.1 ↗]` / `[p.2 ↗]` source jump pills.

<p align="center">
  <img src="docs/screenshots/reader-ai-dark.png" alt="Dark mode PDF reader with single-row frosted selection capsule, external p.1 badge, soft-paper vector figure, and streaming page-grounded AI Q&A table" width="100%" />
</p>

---

### 4. macOS Sequoia Grouped Settings, Sub-Topic Memory &amp; Verified Updates

Manage preferences across a **macOS Sequoia 5-group layout** with unified Apple HIG selectors—splitting lightweight tasks (**Fast** model—such as local **Ollama**) from deep synthesis (**Deep** model—such as an official CLI login or API key) while inspecting **Transparent Research Memory** with sub-topic negative-feedback suggestions (protecting your core research direction, with inline editing) and safe cleanup of unused legacy migration copies. Track CCF-calibrated conference deadlines and release watches with `.ics` export, and download updates directly inside the app with rate-limit-resilient direct fallback and independent **SHA-256 verification** by both the native shell and engine.

<p align="center">
  <img src="docs/screenshots/ai-routing-memory.png" alt="macOS Sequoia 5-group Settings with unified Apple HIG selectors mixing local Ollama and official accounts alongside Transparent Research Memory drawer with sub-topic suggestion" width="49%" />
  <img src="docs/screenshots/venues-update-sheet.png" alt="Conference deadlines timeline with native in-app Update Sheet showing verified SHA-256 badge" width="49%" />
</p>

---

## Core Capabilities

<details open>
<summary><strong>7 integrated local workspaces + Research Tasks &amp; Active Watch Rules</strong></summary>

1. **Triage (`/triage`)**: Dual Swipe-card and List modes with relevance scoring, Chinese takeaways, transfer notes, 6.5s Undo on save/dismiss, and one-click Add to Reading List.
2. **Historical Backfill (`/backfill`)**: Dynamic `2000–current year` range selector, 3×9 annual coverage popover, missing-year resume, and interactive Evolution Timeline.
3. **My Library (`/library`)**: 8-column sortable table (sticky actions on narrow windows), collections, 1–3 star ratings, reading progress, BibTeX/Markdown export, and online DOI/PMID/arXiv search.
4. **PDF Reader (`/reader/[id]`)**: Native PDF.js 2× viewer, soft-paper Dark Mode, single-row frosted selection capsule (one-click highlights, Ask AI SSE streaming with mid-stream stop, quote to notes), region crops, revision-safe GFM table notes, zero-drift page resume, and persisted page-grounded Q&amp;A.
5. **Academic Pulse (`/pulse`)**: Non-blocking fast paint with daily cross-disciplinary **"Serendipity Paper"** ("今日破茧一文") and curated academic &amp; frontier briefings.
6. **Venues &amp; Deadlines (`/venues`)**: Cross-disciplinary venue coverage audits, 60-second concurrent OpenAlex/Crossref verification, CCF-calibrated deadline timelines, release watches, and `.ics` calendar export.
7. **Academic Insights (`/insights`)**: Latest-first 27-year venue × year heatmaps, prolific scholar rankings, and interactive co-authorship graphs.
8. **Tasks &amp; Active Watch Popover**: Lightweight toolbar popover combining your Reading List, 14-day submission reminders, custom research tasks ("Ask Assistant"), and scheduled patrol / release / weekly digest rules.

</details>

| AI Channel Mode | Supported Providers | Credential &amp; Privacy Model |
| :--- | :--- | :--- |
| **Official CLI Accounts (Zero Key)** | Google Antigravity (`agy`), OpenAI Codex (`codex`), Gemini CLI (`gemini`), Claude Code (`claude`) | Reuses your local official CLI session in an isolated directory; credentials are never written to openFOLIO config files |
| **API Keys &amp; Local Offline** | DeepSeek, Google Gemini, OpenAI-compatible APIs, and local **Ollama** (live tag discovery + custom model input) | Desktop app stores API keys exclusively in **macOS Keychain** or **Windows Credential Manager**—never persisted in plaintext; self-hosted Web dev mode recommends environment variables or an explicitly confirmed local `0600` config |
| **Offline / No-AI Mode** | Built-in 6-field catalog &amp; local rules | Full library, PDF reading, highlights, notes, deadlines, and exports work with zero AI configured |

---

## 60-Second Quick Start

### 1. Download Desktop Installer &amp; Verify SHA-256

For a first installation, get the official installer from [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) and verify its digest against `SHA256SUMS.txt`:

- **macOS 13+ (Apple Silicon)**: Open `openFOLIO_<version>_arm64.dmg`, drag **openFOLIO 0.11** into `Applications`, and launch that copy.
- **Windows 10 / 11 (x64)**: Run `openFOLIO-<version>-windows-x86_64-setup.exe` in its own **openFOLIO 0.11** directory. Setup may fetch **WebView2 Runtime** if it is missing.

> [!NOTE]
> **First-launch OS prompts on community / unsigned builds**: Until full notarization and Authenticode signing are enabled on a release tag, macOS Gatekeeper or Windows SmartScreen may warn about an unidentified developer. Always verify the release tag and `SHA-256` checksum from [GitHub Releases](https://github.com/DK-berry/openFOLIO/releases) first—on macOS, allow openFOLIO via **System Settings → Privacy &amp; Security → Open Anyway**; on Windows, select **More info → Run anyway** only for a verified release. Never disable system-wide security protections.

### 2. Initialize in 3 Guided Steps

1. **Describe your research focus** in English, Chinese, or both.
2. **Pick your AI setup**—reuse an authorized local CLI account, save a Keychain-hosted API key / local Ollama model, or skip AI entirely.
3. **Confirm verified venues**—optionally replace the balanced 6-field starter catalog in one click and enter your daily triage stream.

### 3. Check for updates

Open the update sheet to review release notes and download progress. The desktop shell and local engine each verify SHA-256 before opening the installer. Check the release's signing status separately. Stop if prompted to replace the old application. For rollback, keep the new library and reopen the original with its matching app.

---

## Architecture &amp; Privacy Boundary

openFOLIO runs as a native **Tauri 2** desktop shell supervising an ephemeral **Node 24 LTS + Next.js** engine bound strictly to a random `127.0.0.1` loopback port with a per-launch 256-bit session token (`HttpOnly` same-origin exchange).

```mermaid
flowchart LR
  Shell["Tauri 2 Native Shell (Rust)"]
  Keychain["OS Keychain / Credential Manager"]
  Engine["Local Engine (Node 24 + Next.js on 127.0.0.1)"]
  DB["SQLite (app.db) + Local PDFs + Encrypted .folio"]
  AI["Fast / Deep 8-Channel AI (Official CLI / API / Ollama)"]
  Meta["Public Metadata APIs (OpenAlex / Crossref / OpenReview)"]

  Shell -->|"stdin/stdout pipe + 256-bit session token"| Engine
  Shell <-->|"API keys &amp; backup key"| Keychain
  Engine <-->|"Local-only read/write"| DB
  Engine -.->|"On-demand prompts"| AI
  Engine -.->|"On-demand metadata &amp; venue checks"| Meta
```

### Honest Privacy &amp; Zero-Telemetry Boundary

We never collect analytics, device IDs, or usage telemetry, and we never claim "zero-network cloud AI." Every network boundary is explicit and opt-in:

| Data / Feature | Where It Lives / Goes | Default Behavior |
| :--- | :--- | :--- |
| **SQLite DB, PDFs, Highlights, Notes, Memory** | In your active local library. Version 0.11 uses `v0.11/` under the default data root at `~/Library/Application Support/openFOLIO` on macOS or `%APPDATA%\openFOLIO` on Windows | Local-only; openFOLIO operates zero cloud servers |
| **API Keys &amp; Backup Master Keys** | Desktop: macOS Keychain / Windows Credential Manager | Never written to disk in plaintext in desktop mode; self-hosted Web dev mode recommends environment variables or an explicitly confirmed local `0600` config |
| **Encrypted `.folio` Backups** | User-selected local folder or cloud-sync folder (iCloud Drive / OneDrive / Google Drive) | Opt-in. Desk items and reading positions stay on the device. Keep a complete local copy for rollback. |
| **Publication check** | Crossref receives the selected DOI | Triggered for one paper. Review the publisher’s notice before citing. |
| **Venue Radar, Search &amp; Deadlines** | Public OpenAlex, Crossref, OpenReview, or official conference feeds | On-demand / user-configured sync; sends only venue IDs, ISSNs, or queries—never bypasses paywalls |
| **Cloud AI / Official CLIs / Local Ollama** | Sends the selected prompt, abstract, or PDF excerpt to the provider you chose | Opt-in; choose local **Ollama** or No-AI mode to keep prompts 100% local |
| **Update Checks &amp; Downloads Watcher** | Reads public GitHub Release metadata &amp; `SHA256SUMS.txt` when triggered; watcher inspects only local PDFs | Both **manual / off by default** on new desktop libraries |

For full IPC contracts, process supervision, and atomic backup rollback details, see [FULL-DESKTOP-ARCHITECTURE.md](desktop/docs/FULL-DESKTOP-ARCHITECTURE.md) and [IPC-CONTRACT.md](desktop/docs/IPC-CONTRACT.md). Browser extension setup lives in [extensions/folio-connector/README.md](extensions/folio-connector/README.md).

---

## Build from Source

Prerequisites: **Node.js 24 LTS (Krypton)**, **npm**, and (for desktop packaging) **Rust stable** plus platform WebView/Tauri 2 build tools.

```bash
# 1. Install dependencies and start local dev server (127.0.0.1:13210 only)
npm ci
npm run dev

# 2. Verify neutrality guard, typecheck, zero-warning lint, and unit tests
npm run check:neutral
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

See [RELEASE-SIGNING.md](desktop/docs/RELEASE-SIGNING.md) for signing and checksum verification details.

</details>

---

## Contributing, Security &amp; License

- **Repository**: [DK-berry/openFOLIO](https://github.com/DK-berry/openFOLIO)
- **Issues &amp; Feature Requests**: [GitHub Issues](https://github.com/DK-berry/openFOLIO/issues)
- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md) for PR guidelines, synthetic-data standards, and icon asset pipelines.
- **Security &amp; Vulnerability Disclosure**: See [SECURITY.md](SECURITY.md) for private reporting channels and data-handling policies.
- **License**: Original openFOLIO source code and the **Signal Prism** brand assets are released under the [MIT License](LICENSE). Third-party components and upstream attributions are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
