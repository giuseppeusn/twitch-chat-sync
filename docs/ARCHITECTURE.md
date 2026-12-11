# Architecture — Twitch Chat Sync for YouTube

## 1. Overview (Manifest V3, 100% client-side)

The extension operates without any intermediary server, splitting responsibilities between two isolated Chrome contexts:

- **`src/background/` (Service worker — ES modules):**
  - Executes all cross-origin requests allowed by `host_permissions` in `manifest.json`.
  - Converts sprite images (JPEG/WebP) into `data:<mime>;base64,...` URLs (`fetchSpriteBatch`) so the content script can draw them onto `<canvas>` and call `getImageData()` without tainted-canvas (CORS) errors.
- **`src/content/` (Content script on `https://www.youtube.com/*` — `globalThis.TCS` namespace):**
  - Manages the injected YouTube UI (`ui/`), visual signature computation and timeline alignment (`sync/`), chat loading and rendering (`chat/`), player event listeners (`player/`), local persistence (`storage.js`), and localization (`i18n.js`).

---

## 2. Message contract (`chrome.runtime.sendMessage`)

Every message between `src/content/` and `src/background/` resolves to `{ ok: true, data }` or `{ ok: false, error }`:

| `type` | Parameters | Return (`data`) | Purpose |
| :--- | :--- | :--- | :--- |
| `GET_VOD_STORYBOARDS` | `{ vodId }` | `{ vod, storyboard }` | VOD metadata + selected Twitch storyboard tier. |
| `GET_YT_STORYBOARDS` | `{ youtubeId, maxFrames }` | `{ durationSeconds, storyboard } \| null` | Extracts `playerStoryboardSpecRenderer` from the YouTube `/watch` page. |
| `FETCH_SPRITE_BATCH` | `{ urls: string[] }` | `Array<{ url, error, dataUrl, byteLength }>` | Downloads sprite sheets in parallel and converts them to data URLs. |
| `FETCH_CHAT_RANGE` | `{ vodId, startOffset, endOffset, cursor?, maxPages? }` | `{ messages, nextCursor, hasNextPage, lastOffset, pagesFetched }` | Paginates VOD chat comments via Twitch GraphQL. |
| `GET_CHAT_ASSETS` | `{ channelId }` | `{ badgesMap, emotesMap }` | Fetches Twitch global/channel badges and BTTV + 7TV + FFZ emotes. |
| `FETCH_IMAGE_DATA_URL` | `{ url }` | `string \| null` (Data URL) | Downloads a badge/emote in the service worker with caching (avoids YouTube CSP/origin blocks). |
| `REFINE_OFFSET_HLS` | `{ vodId, coarseOffsetSeconds }` | `{ supported, vodId, offsetSeconds, message }` | Modular hook reserved for future `.m3u8`/`.ts` refinement. |
| `GET_YT_VIDEO_CONTEXT` | `{ youtubeId }` | `{ youtubeId, title, channelId, author, lengthSeconds, shortDescription, uploadDate, category, game, directVodIds, twitchLogins, nextSuggestedVideoIds }` | Extracts YouTube video metadata, Twitch links, game card, and Up Next suggestions from `/watch`. |
| `SEARCH_TWITCH_CHANNEL` | `{ query }` | `{ id, login, displayName, source } \| null` | Resolves a YouTube channel name to a Twitch login via direct lookup + `searchUsers`. |
| `FIND_CANDIDATE_VODS` | `{ twitchLogin, ytUploadDate, ytDurationSeconds, ytTitle, ytGame, preferredVodId?, preferredAfterMs?, maxPages?, windowDays? }` | `{ channel, candidates, totalScanned, restrictedCount, usedHighlights }` | Lists and soft-ranks candidate Twitch VODs (`ARCHIVE`, with `HIGHLIGHT` fallback) within the upload date window. |

---

## 3. YouTube SPA lifecycle

YouTube navigates between videos without full page reloads (SPA):

1. `mountPanelIfWatchPage()` checks `window.location.pathname === '/watch'` and `getYoutubeVideoId()` (`?v=...`).
2. When switching to another video (`state.currentYoutubeId !== ytId`), `resetSessionState()` aborts in-flight syncs (`state.syncAbortId += 1`), clears messages/listeners, and resets the UI.
3. The `#tcs-root-panel` panel starts closed by default on every video (`state.isPanelVisible = false`) and toggles when clicking the extension icon (`chrome.action.onClicked` → `TOGGLE_CHAT_PANEL`), the YouTube masthead toggle button (`#tcs-header-toggle-btn`, shown next to the Create button on `/watch` pages unless `hideHeaderButton` is enabled), or the close button (`✕`). Only videos with an active entry in the per-video VOD cache (`tcs_vod_cache_v1`) remain open automatically when revisited or reloaded (unless explicitly closed on that video). When visible outside Theater Mode, it prepends to `#secondary #secondary-inner` (or `#secondary`) at `100%` of YouTube's default sidebar width without altering YouTube's `#columns`, `#primary`, or `#secondary` dimensions, and dynamically matches `#movie_player` height via `ResizeObserver` (in Theater Mode, CSS docks the `340px` panel on the right next to `#full-bleed-container` without modifying YouTube's Theater Mode state). In Fullscreen Mode (`tcs-fullscreen-floating`), the panel mounts inside `document.fullscreenElement` as a floating, draggable, and 8-direction resizable window (enforcing `240×200px` minimum dimensions and saving `fullscreenRect`), automatically returning to its docked side position when exiting fullscreen.
4. **Safe bootstrap & coalesced DOM observation:** Initialization waits until `document.readyState === 'complete'` (or `window.load` / `yt-navigate-finish`, with a bounded fallback) and YouTube's watch shell (`ytd-watch-flexy` + `#movie_player` / `video.html5-main-video`) is present before starting the `MutationObserver` on `document.body` and injecting UI elements. The observer ignores mutations inside the extension's own DOM nodes, guards against re-entrant self-mutations, and coalesces bursts into a single `150ms` reconciliation pass; `notifyYoutubePlayerResize()` is debounced and only fires when the panel actually mounts, moves, or unmounts. Observed events: `yt-navigate-finish`, `fullscreenchange`, `resize`, and the throttled `MutationObserver`.
5. Text inputs stop propagation of `keydown`/`keyup`/`keypress` (`e.stopPropagation()`) to avoid triggering YouTube player shortcuts (`k`, `f`, `j`, `l`, space).
6. During synchronization (`state.isSyncing`), an overlay (`#tcs-player-overlay`, defaulting to a blurred backdrop or a solid black screen when `syncOverlayMode` is set to `'hide'`) covers `#movie_player` to block mouse interactions and a capture-phase listener (`setKeyboardLock`) blocks YouTube keyboard shortcuts while displaying live progress.

---

## 4. Chat pipeline and rendering

- **In-memory structure:** `state.chatMessages` stores objects sorted by `offsetSeconds`:
  `{ id, offsetSeconds, createdAtMs, author, color, badges, fragments, isSubscription, text }`, deduplicated via `state.chatMessageIds` (`Set`).
- **Visual assets:** `state.badgesMap` and `state.emotesMap` store Twitch badges and BTTV/7TV/FFZ emotes for inline rendering.
- **Settings menu (`state.settings`):** persisted in `localStorage` (`tcs_settings_v1`), allowing proportional font-size adjustment (`11px`–`20px`) with live preview, `syncOverlayMode` (`"blur"` by default, or `"hide"` for a black screen over the video during sync), toggles for Twitch/BTTV/7TV/FFZ emotes, message timestamps, hiding subscription notices (`hideSubscriptions`), high-contrast username colors (`readableColors`, enabled by default), hiding the YouTube header toggle button (`hideHeaderButton`, disabled by default), clearing the per-video cache automatically when playback ends (`clearCacheOnVideoEnd`, enabled by default), `compactMode` (hiding sync input/status/VOD metadata/manual controls while keeping alerts and chat visible; only applied while `state.isSynced` is `true` so the header stays open when unsynced without overwriting the saved preference), and Fullscreen chat-box appearance options (`fullscreenBgEnabled`, `fullscreenBgColor`, `fullscreenBgOpacity`, `fullscreenTextOpacity`, `fullscreenTextOutline`, `fullscreenHideControls`, `fullscreenRect`).
- **Per-video VOD cache (`tcs_vod_cache_v1`):** upon a successful sync, the VOD URL/ID, `manualAdjustment`, `panelVisible`, `calculatedOffset`, `syncSegments`, `matchConfidence`, and `vodMeta` are stored in `localStorage` keyed by `youtubeId` with a **7-day** TTL (`VOD_CACHE_TTL_MS`, max 200 entries with automatic cleanup). Returning to a synced video restores its saved `panelVisible` state and restores the sync directly via `restoreSyncFromCache()` (fetching only chat messages and channel assets without re-running storyboard alignment; legacy cache entries without sync data fall back to `startSyncFlow()`), while unsynced videos always start with the panel closed. When `clearCacheOnVideoEnd` is enabled and playback reaches `ended`, the `localStorage` entry is removed while keeping the active in-memory session (`TCS.state`) intact so seeking backward still works until the user navigates away or reloads.
- **Experimental Auto-VOD Discovery (`tcs_channel_map_v1`, `.tcs-auto-btn`, `.tcs-discovery-list`):** clicking the compact sparkle icon button triggers `TCS.sync.discovery.runAutoDiscovery()`, which resolves the Twitch channel (from description links, learned `youtubeChannelId -> twitchLogin` mappings, or Twitch GQL search), checks Part 1 → Part 2 continuity (`state.lastSyncedSession`), soft-ranks candidate VODs, and visually triages up to 5 candidates within a 25s global timeout (falling back to clickable suggestions on timeout or low confidence). See [docs/AUTO_DISCOVERY.md](AUTO_DISCOVERY.md).
- **Clear/switch VOD, VOD metadata & direct timestamp links:** a clear button (`✕`) resets the active sync and removes the current video's auto-sync cache; a **Clear VOD history** button in Settings (with confirmation modal) clears `tcs_vod_cache_v1`; the synced streamer name (linking to `https://www.twitch.tv/<channel>`) and VOD title (linking to `https://www.twitch.tv/videos/<vodId>`) are shown above the status bar; and both the controls-bar VOD clock (`.tcs-vod-time`) and each chat message timestamp (`.tcs-chat-time`) link directly to `https://www.twitch.tv/videos/<vodId>?t=XXhYYmZZs`.
- **Version update alert (`tcs_last_seen_version_v1`):** the first time the panel is opened on a new extension version (`chrome.runtime.getManifest().version`), an `info` alert banner (`.tcs-alert-info`, cyan) is displayed with the version number, a link to GitHub Releases, manual close button, and an auto-close countdown progress bar (`INFO_ALERT_DURATION_MS = 10000`, paused on hover).
- **Effective Twitch timestamp:**
  `twitchCurrentTime = getSegmentOffsetAt(youtubeVideo.currentTime) + getManualAdjustmentAt(youtubeVideo.currentTime) + youtubeVideo.currentTime`, where `getSegmentOffsetAt()` and `getManualAdjustmentAt()` query the active segment in `state.syncSegments` (falling back to `state.calculatedOffset` and `state.manualAdjustment` when no segments exist).
- **Player synchronization:**
  - `timeupdate` and a `requestAnimationFrame` loop while playing: incremental updates (`renderChatForCurrentTime(false)`).
  - `seeked`: immediate reconstruction of the visible window (`renderChatForCurrentTime(true)`).
- **Lookup and DOM windowing:**
  - `findLastMessageIndexAtOrBefore(twitchTime)` uses binary search $O(\log n)$.
  - Renders at most `MAX_RENDERED_MESSAGES = 150` DOM nodes to keep the page responsive in active chats.
- **Initial sync at any timestamp:** clicking **Sync** starts downloading chat from `currentTwitchTime - 20`, allowing mid-video synchronization.
- **Range tracking and on-demand loading (`loadedChatRanges`):** `state.loadedChatRanges` tracks downloaded `[start, end]` intervals. Seeking or using manual fine-tuning triggers `ensureChatLoadedForTime()` when moving outside cached ranges (with `pendingChatSeekTime` queuing consecutive jumps).
- **Continuous prefetch:** `prefetchMoreChatIfNeeded()` fetches the next `CHAT_PREFETCH_WINDOW_SEC = 600` seconds when fewer than `120s` remain in the active block.
- **Manual fine-tuning (`-30s`, `-5s`, `-1s`, `+1s`, `+5s`, `+30s`):** updates `manualAdjustment` on the active segment in `state.syncSegments` (or global `state.manualAdjustment` when unsegmented), persists the updated segments to `tcs_vod_cache_v1`, re-renders immediately, and loads the corresponding range if needed.
- **Smart auto-scroll:** pauses automatically when `scrollHeight - scrollTop - clientHeight > 32` and reveals the floating `.tcs-resume-scroll` button.
