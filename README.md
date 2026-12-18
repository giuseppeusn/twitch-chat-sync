# Twitch Chat Sync for YouTube

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-9146FF?style=flat-square)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)
[![100% Client-Side](https://img.shields.io/badge/Architecture-100%25%20client--side-blue?style=flat-square)](#how-it-works)
[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-ea4aaa?style=flat-square&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/giuseppeusn)

**English** | [Português (BR)](README.pt-BR.md) | [Español](README.es.md)

A Chrome extension (Manifest V3) that automatically discovers the exact start timestamp of a YouTube clip/highlight inside a Twitch VOD and renders the synchronized Twitch chat right next to the YouTube player — **100% client-side with zero backend**.

[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-Install-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/twitch-chat-sync-for-yout/kjpbiklnloecgfpondajpddpfnnpomge)
[![Download Release](https://img.shields.io/badge/GitHub_Release-Download_ZIP-9146FF?style=for-the-badge&logo=github&logoColor=white)](https://github.com/giuseppeusn/twitch-chat-sync/releases/latest)

---

## Features

- **Experimental auto VOD discovery:** automatically searches and ranks candidate Twitch VODs for the current YouTube video with one click on the **Auto** button.
- **Automatic visual synchronization:** compares YouTube and Twitch storyboards using a hybrid visual signature (NCC `16×16` + dHash `8×8` H+V + RGB L1) with double z-score normalization.
- **Edited cut detection:** uses sparse Viterbi dynamic programming to detect edited cuts in YouTube videos and keep the chat aligned across segments.
- **Multi-VOD split-stream support:** automatically detects stream interruptions and switches chat across consecutive Twitch VODs when a broadcast was split.
- **±1s multi-anchor refinement:** refines storyboard alignment against actual YouTube video frames for second-level accuracy.
- **Rich Twitch chat rendering:** supports Twitch global and channel badges, native Twitch emotes, **BetterTTV (BTTV)**, **7TV**, and **FrankerFaceZ (FFZ)** emotes, with clickable author/VOD links and emote preview.
- **Fine-tuning and playback controls:** per-segment manual offset adjustment (`-30s`, `-5s`, `-1s`, `+1s`, `+5s`, `+30s`), smart auto-scroll pause, and on-demand chat range loading.
- **Customizable UI:** Twitch-inspired dark mode panel with adjustable font size, live preview, timestamp toggle, subscription notice filter, and configurable sync video overlay (`Blur` or `Hide`).
- **7-day VOD cache:** automatically remembers the linked Twitch VOD, sync state, and manual offsets per YouTube video (with optional auto-clear when the video ends).
- **Multi-language support:** built-in Chrome i18n (`en`, `pt_BR`, `es`).

---

## Support the project

This extension is free, open-source, and has no ads or tracking. If you enjoy using it and want to help keep it maintained, updated with Twitch and YouTube changes, and improving over time, consider becoming a sponsor on [GitHub Sponsors](https://github.com/sponsors/giuseppeusn). You can also support the project by starring the repository, reporting bugs, or sharing it with friends.

[![Sponsor on GitHub](https://img.shields.io/badge/Sponsor-giuseppeusn-ea4aaa?style=for-the-badge&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/giuseppeusn)

---

## Installation

### Option 1: Chrome Web Store

<a href="https://chromewebstore.google.com/detail/twitch-chat-sync-for-yout/kjpbiklnloecgfpondajpddpfnnpomge">
  <img src="assets/badges/chrome-web-store-en.svg" alt="Download from the Chrome Web Store" height="58">
</a>

### Option 2: download the latest release

1. Download the latest `.zip` package from [GitHub Releases](https://github.com/giuseppeusn/twitch-chat-sync/releases/latest) and extract it.
2. Open Google Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the extracted folder.

### Option 3: clone the repository

1. Clone this repository:
   ```bash
   git clone https://github.com/giuseppeusn/twitch-chat-sync.git
   ```
2. Open Google Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the project root folder (`twitch-chat-sync`).

---

## How to use

1. Open any YouTube video (`/watch?v=...`).
2. Click the **Twitch Chat Sync** extension icon in the Chrome toolbar (or the chat toggle button in the YouTube player header) to open the chat panel.
3. Paste the Twitch VOD URL (e.g., `https://www.twitch.tv/videos/123456789`) or VOD ID — or click the **Auto** button to try experimental automatic VOD discovery.
4. Click **Sync** (or press `Enter`) and wait a few seconds while storyboards are aligned.
5. Enjoy the synchronized Twitch chat. Use the `-30s` / `+30s` buttons if you need minor manual adjustments.

---

## How it works

1. **Service worker (`src/background/`):** handles cross-origin requests to Twitch GraphQL (`gql.twitch.tv/gql`), YouTube watch pages, BTTV, 7TV, and FFZ APIs, converting sprite sheets and emote/badge images into data URLs to avoid CORS/CSP issues.
2. **Content script (`src/content/`):** extracts anti-aliased visual signatures from storyboards, runs global Stouffer alignment + sparse Viterbi segmentation, refines the offset against `<video>` frames, and renders the chat window in sync with `timeupdate` and `seeked` events.

For technical details, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/SYNC_ALGORITHM.md](docs/SYNC_ALGORITHM.md).

---

## Known issues

### Storyboard timeline drift on very long VODs (2–4 min offset)

- **When it happens:** Occasionally on very long Twitch VODs (e.g. 10h–15h+), the synced chat may appear shifted by a few minutes even though the visual match confidence is high (90%+). Longer YouTube videos (2h+) with multiple segments can also take noticeably longer to sync due to downloading ~800+ YouTube storyboard frames and running multi-anchor seeks across segments.
- **Why it happens:** Twitch caps VOD storyboards (`seekPreviewsURL`) at **200 frames** regardless of stream length, assuming linear spacing between thumbnails. On 10h–15h+ VODs, each thumbnail is spaced 3–4+ minutes apart, and stream discontinuities (disconnects/restarts, ad stitches, or re-muxed copyright-muted sections) can cause the storyboard's timestamp index to drift from the actual VOD video/chat clock. Because the extension matches YouTube frames against the Twitch storyboard, it accurately locks onto the storyboard timestamp — which itself is offset from the chat timeline.
- **Cases where this may appear:** Advanced timestamps (e.g. 10h+) in very long VODs, streams with mid-broadcast disconnects or ad breaks, and VODs containing muted/reprocessed segments before the target clip.
- **Why an HLS-based alternative is not used:** Validating offsets against the raw Twitch HLS stream (`.m3u8` / `.ts` via `PlaybackAccessToken`, `usher.ttvnw.net`, and `WebCodecs VideoDecoder`) would require pure-JS video demuxing without external libraries, downloading several megabytes of `.ts` segments instead of ~250–450 KB of sprite sheets (making sync much slower and heavier), relying on fragile private playback tokens, and breaking on subscriber-only VODs.
- **Workaround:** Use the **manual offset adjustment** in the extension panel; your adjustment is automatically saved per YouTube video.

---

## Project structure

```text
├── .github/FUNDING.yml        # GitHub Sponsors configuration
├── _locales/                  # Chrome i18n translations (en, pt_BR, es)
├── assets/icons/              # Extension icons (16, 32, 48, 128)
├── docs/                      # Architecture, sync algorithm, API & roadmap docs
├── src/
│   ├── background/            # MV3 service worker modules (ES modules)
│   ├── content/               # Content script modules (sync, chat, ui, player)
│   └── styles/                # Twitch-inspired dark mode stylesheet
├── manifest.json              # Chrome extension Manifest V3
├── LICENSE
└── README.md
```

---

## Reporting issues & feedback

**Twitch Chat Sync for YouTube** is currently maintained by a **single developer** and is constantly evolving. Because there is **zero telemetry or tracking** in the extension, real-world feedback and bug reports from users are the best way to uncover edge cases (like missed auto-discovery matches, undetected stream cuts, crashes/freezes, visual/UI glitches, or anything else) and make the extension better every day.

Whether it's a sync issue, a UI bug, performance/freezing, or a suggestion, your report is always welcome!

### How to report a problem

1. **Directly from the extension (recommended):**
   - If the extension detects a missed auto-discovery or a large manual adjustment (`±10s` or more), an alert banner will appear with **Report on GitHub** and **Copy report** actions.
   - You can also open **Settings → Report issue** at any time to:
     - **Report on GitHub:** opens a pre-filled issue with public video/VOD links and sync diagnostics.
     - **Copy diagnostics:** copies the full Markdown + JSON report (including recent `[TwitchChatSync]` console logs) to your clipboard.
     - **Download `.json`:** saves a complete `tcs-report-*.json` file (including recent logs) that you can drag and drop directly into a GitHub issue.
2. **Directly on GitHub:**
   - Open a new issue using the [Sync / Discovery Report template](.github/ISSUE_TEMPLATE/sync-report.yml) on [GitHub Issues](https://github.com/giuseppeusn/twitch-chat-sync/issues/new/choose) and include the YouTube URL, the Twitch VOD URL (if known), and the diagnostics JSON/file if available.

---

## Privacy

This extension operates **100% client-side**. No user data, watch history, or analytics are collected or sent to any third-party server. Settings and per-video VOD cache are stored locally in your browser.

---

## License

Licensed under the [MIT License](LICENSE).
