# Twitch and YouTube APIs

This document describes the public endpoints, headers, and payload formats used by `src/background/`.

---

## 1. Twitch GraphQL (`https://gql.twitch.tv/gql`)

- **Required header:** `Client-ID: kimne78kx3ncx6brgo4mv6wki5h1ko` (public Twitch web client ID).
- **Content-Type:** `application/json`.
- **Limitations:** expired or deleted VODs do not return data. Note that **subscriber-only VODs still expose storyboard thumbnails (`seekPreviewsURL`) and chat history (`VideoCommentsByOffsetOrCursor`)** via public GraphQL (only direct video/HLS stream playback is restricted to subscribers; `seekPreviewsURL` is only unavailable if Twitch omits it for that specific video).

### 1.1 Metadata and storyboards (`VideoStoryboardMetadata`)
Queries `video(id: $id)` requesting `id`, `title`, `lengthSeconds`, `seekPreviewsURL`, `animatedPreviewURL`, and `owner { id login displayName }`.

- `seekPreviewsURL` points to a CloudFront JSON manifest (e.g., `.../storyboards/<vodId>-info.json`).
- The JSON is an array of tiers containing `{ quality, width, height, cols, rows, count, interval, images }`.
- Paths in `images` may be relative to `seekPreviewsURL` and are resolved against the manifest base URL.

### 1.2 Chat history (`VideoCommentsByOffsetOrCursor`)
- **Dual strategy in `fetchChatPageRaw`:**
  1. Attempts a **persisted query** first (`sha256Hash: b70a3591ff0f4e0313d126c6a15ed4d71c798f0127b155a161708c818a976618`).
  2. If `PersistedQueryNotFound` is returned or the request fails, caches `persistedChatQueryDisabled = true` and falls back to an **inline GraphQL query** using `contentOffsetSeconds` only (with last-second overlap and deduplication in `fetchChatRange`), because Twitch returns `IntegrityCheckFailed` when `after: $cursor` is used in inline queries without `Client-Integrity`. Also requests `createdAt` to distribute sub-second offsets smoothly within each whole second.

### 1.3 Experimental Auto-Discovery queries (`searchTwitchChannelByName`, `findCandidateVods`)
- **`DiscoveryLookupUser` / `DiscoverySearchUsers`:** looks up sanitized login candidates via `user(login: $login)` (checking for available archives) and falls back to `searchUsers(userQuery: $query, first: 5)`.
- **`DiscoveryChannelVideos`:** paginates `user(login: $login) { videos(first: 50, type: $type, sort: TIME, after: $after) }` requesting `id`, `title`, `lengthSeconds`, `createdAt`, `broadcastType`, `previewThumbnailURL`, `resourceRestriction { type }`, and `game { id name }`. Queries `ARCHIVE` first (stopping once `createdAt` passes the lookback window) and falls back to `HIGHLIGHT` if no accessible archives are found.

---

## 2. YouTube storyboards & video context (`fetchYoutubeStoryboards`, `fetchYoutubeVideoContext`)

- Performs `GET https://www.youtube.com/watch?v=<youtubeId>` in the service worker.
- Extracts `"playerStoryboardSpecRenderer":{"spec":"..."}` and `"lengthSeconds":"..."` from the initial HTML.
- The `spec` string is pipe-delimited (`baseUrl | level0 | level1 | ...`), and each level is `#`-delimited:
  `width#height#count#cols#rows#intervalMs#name#sigh`.
- **Critical `sigh` encoding rule:** the `sigh` parameter contains special characters such as `$` and **must** be appended with `encodeURIComponent(sigh)`. Sending it unencoded causes **HTTP 403** responses from `i.ytimg.com`.
- YouTube storyboard sheets are served as `image/webp` from `https://*.ytimg.com/*`.
- **`fetchYoutubeVideoContext(youtubeId)`:** parses `ytInitialPlayerResponse` and `ytInitialData` from the same `/watch` HTML to extract `title`, `channelId`, `author`, `lengthSeconds`, `shortDescription`, `uploadDate`/`publishDate`, `category`, optional game box-art metadata (`RICH_METADATA_RENDERER_STYLE_BOX_ART`), direct Twitch VOD/channel links in the description, and Up Next / sidebar video IDs (`nextSuggestedVideoIds`).

---

## 3. Required permissions (`manifest.json`)

```json
"host_permissions": [
  "https://www.youtube.com/*",
  "https://gql.twitch.tv/*",
  "https://*.cloudfront.net/*",
  "https://*.jtvnw.net/*",
  "https://*.ytimg.com/*",
  "https://api.betterttv.net/*",
  "https://cdn.betterttv.net/*",
  "https://7tv.io/*",
  "https://cdn.7tv.app/*",
  "https://api.frankerfacez.com/*",
  "https://cdn.frankerfacez.com/*",
  "https://giphy.com/*",
  "https://*.giphy.com/*"
]
```

## 4. Badges and emotes (Twitch, BTTV, 7TV, and FFZ)

- **Twitch badges:**
  - Global: GQL query `badges { setID version imageURL(size: NORMAL) title }`.
  - Channel: GQL query `user(id: $channelId) { broadcastBadges { setID version imageURL(size: NORMAL) title } }` (overrides global badges on matching `setID/version`).
- **Native Twitch emotes:** extracted from `message.fragments[].emote.emoteID` and rendered via `https://static-cdn.jtvnw.net/emoticons/v2/<emoteID>/default/dark/1.0`.
- **BetterTTV (BTTV):**
  - Global: `https://api.betterttv.net/3/cached/emotes/global`
  - Channel + shared: `https://api.betterttv.net/3/cached/users/twitch/<channelId>`
  - Images: `https://cdn.betterttv.net/emote/<id>/1x`
- **7TV:**
  - Global: `https://7tv.io/v3/emote-sets/global`
  - Channel: `https://7tv.io/v3/users/twitch/<channelId>` (`emote_set.emotes`)
  - Images: `https:<host.url>/1x.webp`
- **FrankerFaceZ (FFZ):**
  - Global: `https://api.frankerfacez.com/v1/set/global`
  - Channel: `https://api.frankerfacez.com/v1/room/id/<channelId>`
  - Images: `https://cdn.frankerfacez.com/emoticon/<id>/1` (from `urls["1"]`)
- **GIPHY (Twitch chat GIFs):**
  - Twitch `VideoCommentsByOffsetOrCursor` stores GIPHY chat messages as plain-text bracketed titles (e.g., `[Frustrated Jason Segel GIF by NETFLIX]`) without a URL/ID field.
  - Resolved via `https://giphy.com/search/<slug>` (extracting the `og:image` / GIF ID) and rendered from `https://media.giphy.com/media/<id>/200w.webp` (full-size `giphy.webp` in the click modal).

Any new CDN domain (e.g., `cdn.frankerfacez.com`) will require adding it to `host_permissions` in `manifest.json` if fetched through the service worker.
