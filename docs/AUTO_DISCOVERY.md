# Experimental Auto-VOD Discovery (`docs/AUTO_DISCOVERY.md`)

> **Status:** Experimental (developed on branch `feat/auto-vod-discovery`).
> Designed to locate the matching Twitch VOD for a YouTube video **100% client-side**, with **zero new `host_permissions`** and **no changes** to the visual synchronization core (`signature.js`, `storyboard.js`, `alignment.js`, `refinement.js`).

---

## 1. Overview & Funnel Architecture

Auto-Discovery is triggered manually via the compact sparkle icon button (`.tcs-auto-btn`) next to the VOD URL input in `#tcs-root-panel`. It executes a bounded, progressive funnel in [src/content/sync/discovery.js](../src/content/sync/discovery.js):

```text
YouTube /watch HTML (ytInitialPlayerResponse + ytInitialData)
  │
  ├─► 1. Direct VOD link in description (twitch.tv/videos/<id>)
  │       └─► Found immediately → startSyncFlow()
  │
  ├─► 2. Part 1 → Part 2 continuation (state.lastSyncedSession)
  │       ├─► Current video is in previous Up Next list OR same YouTube channel
  │       └─► Visually test previous vodId first (~1–2s) → if confidence >= 60%, sync!
  │
  ├─► 3. Resolve Twitch channel login
  │       ├─► a) twitch.tv/<login> link in YouTube description
  │       ├─► b) Previous synced session's twitchLogin (same YouTube channel)
  │       ├─► c) Learned local cache (tcs_channel_map_v1[youtubeChannelId])
  │       └─► d) Twitch GQL channel lookup / searchUsers(ytContext.author)
  │
  ├─► 4. Metadata filtering & soft ranking (FIND_CANDIDATE_VODS)
  │       ├─► Paginate ARCHIVE videos (max 4 pages, stops past uploadDate - 45 days)
  │       ├─► Fallback to HIGHLIGHT videos (max 2 pages) if no ARCHIVE matched
  │       ├─► Hard filters: createdAt <= uploadDate + 36h, lengthSeconds >= ytLen * 0.80, non-sub-only
  │       └─► Soft score: previous/next VOD + date proximity + title overlap + duration match + optional game boost
  │
  └─► 5. Visual storyboard triage (max 5 candidates, 25s global timeout)
          ├─► Reuses extractStoryboardSignatures() + alignStoryboardsGlobal()
          ├─► Stops on first candidate with confidence >= 60% → startSyncFlow()
          └─► On timeout / no match → unlocks UI, displays reason alert + clickable top suggestions
```

---

## 2. Design Principles

### 2.1 Soft Ranking Instead of Hard Category Filtering
Game/category metadata on YouTube and Twitch is noisy (e.g., a *GTA 6* video categorized under *GTA 5*, or non-gaming videos under *Just Chatting*). Therefore:
- **Never discard a VOD because of game/category mismatch.**
- **Hard filters** are strictly limited to temporal impossibility (`createdAt > uploadDate + 36h` or outside the `45`-day window), impossible duration (`vodLen < ytLen * 0.80` for videos > 60s), and inaccessible subscriber-only VODs.
- **Ranking signals** combine:
  1. **Session continuity (`+120` / `+35` pts):** previous session's VOD (Part 1 → Part 2) or the next chronological VOD within 4 days.
  2. **Temporal proximity (`0..50` pts):** exponential decay from `ytUploadDate - vod.createdAt`.
  3. **Title token similarity (`0..30` pts):** accent-stripped, stopword-filtered keyword overlap (effective for *Just Chatting* and miscategorized games).
  4. **Full-VOD duration match (`+20` pts):** when `|vodLen - ytLen| / ytLen <= 0.12`.
  5. **Game match (`+10` pts, soft boost only):** applied when both YouTube (`RICH_METADATA_RENDERER_STYLE_BOX_ART`) and Twitch (`video.game.name`) match; never penalizes absence or mismatch.

### 2.2 Part 1 → Part 2 Continuity (`lastSyncedSession`)
Whenever any sync completes (manual, cached, or auto-discovered), `recordSyncedSessionForDiscovery(ytId, vodMeta)`:
1. Saves the learned mapping `youtubeChannelId → twitchLogin` in `localStorage` (`tcs_channel_map_v1`, max 200 entries).
2. Stores `state.lastSyncedSession` in memory with `youtubeId`, `youtubeChannelId`, `nextSuggestedVideoIds` (extracted from YouTube's autoplay/Up Next and sidebar results), `vodId`, `twitchLogin`, and `vodCreatedAtMs`.
3. On the next video, if it matches `nextSuggestedVideoIds` or shares `youtubeChannelId`, the previous `vodId` is visually checked first before paginating Twitch.

### 2.3 Timeout, Cancellation & Failure Handling
Users must never be stuck in a loading state:
- **Global timeout:** `AUTO_DISCOVERY_TIMEOUT_MS = 25000` (25s), enforced via `Promise.race` on every async step.
- **Candidate budget:** `AUTO_DISCOVERY_MAX_CANDIDATES = 5` visual checks maximum.
- **Immediate cancellation:** The `Sync` button switches to `Cancel` (`.tcs-sync-cancel`) during discovery; clicking it or navigating away increments `state.syncAbortId` and immediately restores all controls.
- **Explicit failure states:**
  - `discovery_no_channel`: Twitch channel could not be identified (prompts user to paste a VOD URL once to learn the channel).
  - `discovery_sub_only`: Candidate VODs in the date range are subscriber-only.
  - `discovery_no_vods`: No VODs exist near the YouTube upload date (within the lookback window / scanned pages).
  - `discovery_timeout`: 25s limit reached; unlocks UI and shows any candidate VODs already gathered as 1-click suggestions (`.tcs-discovery-list`), each with an external-link icon (`.tcs-discovery-open-btn`) opening the Twitch VOD at the matched timestamp (`offset + currentTime`) so the user can visually verify it.
  - `discovery_no_match`: Candidates were tested but none reached `AUTO_DISCOVERY_MIN_CONFIDENCE` (`60%`); shows ranked suggestions with external timestamp links for verification and 1-click manual sync.

---

## 3. Tuning Constants (`src/content/constants.js`)

| Constant | Default | Purpose |
| :--- | :--- | :--- |
| `CHANNEL_MAP_STORAGE_KEY` | `'tcs_channel_map_v1'` | `localStorage` key for learned YouTube → Twitch channel mappings. |
| `CHANNEL_MAP_MAX_ENTRIES` | `200` | Maximum persisted channel mappings (LRU by `updatedAt`). |
| `AUTO_DISCOVERY_TIMEOUT_MS` | `25000` | Global timeout (ms) for the entire discovery flow. |
| `AUTO_DISCOVERY_MAX_CANDIDATES` | `5` | Maximum VODs visually evaluated per discovery run. |
| `AUTO_DISCOVERY_MIN_CONFIDENCE` | `60` | Minimum `alignStoryboardsGlobal` confidence (%) for auto-selection. |
| `AUTO_DISCOVERY_WINDOW_DAYS` | `45` | Lookback window (days before YouTube `uploadDate`) when paginating VODs. |

---

## 4. Known Limitations

- **Older or unavailable VODs:** While some channels keep archives/highlights for years, others expire or delete older VODs; additionally, the default scan checks up to 4 pages (`ARCHIVE`) / 2 pages (`HIGHLIGHT`) within `AUTO_DISCOVERY_WINDOW_DAYS = 45` days of the YouTube upload date.
- **Subscriber-only VODs:** Cannot be visually checked or synced without Twitch OAuth authentication.
- **Multi-streamer clip channels:** Channels that upload clips from many different streamers cannot rely on `tcs_channel_map_v1` unless the streamer link is in the video description.
- **Multi-day compilations:** Videos edited from several different broadcasts do not map to a single VOD.
