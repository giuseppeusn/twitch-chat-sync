# Synchronization algorithm — Twitch Chat Sync

This document describes the visual and temporal synchronization strategy implemented in `src/content/sync/` and `src/background/`, along with the rationale behind each design decision.

---

## 1. Problem solved

Medium and long YouTube VOD uploads or stream parts (e.g., 30m–3h30m+ chronological recordings, with at most forward edited cuts) are often extracted from 6h+ Twitch VODs. Because the extension targets chronological VODs rather than non-linear montages or intentional rewinds, valid segment offsets move forward monotonically in time. Comparing a single `<video>` frame against the Twitch storyboard fails on long VODs for two reasons:

1. **200-frame cap on Twitch storyboards:** on a ~6h20m VOD (`22842s`), Twitch generates only 200 thumbnails (`count: 200`), which yields **1 frame every ~115 seconds**. In fast-paced games, being 5 seconds away from a snapshot already changes the camera or scene, dropping isolated hashes to ~55–73% and causing false ties with other parts of the stream.
2. **Twitch `interval` rounding:** Twitch populates `interval` in the manifest using `Math.ceil(lengthSeconds / (count - 1))` (e.g., `22842 / 199 = 114.7839` → `115`). Around 3h45m (frame ~120), that `0.216s/frame` difference accumulates **`+26 seconds`** of linear drift.

---

## 2. Multi-stage pipeline (v2)

### Stage 1: anti-aliasing extraction (`computeSignatureFromRgba` / `extractStoryboardSignatures`)
When the YouTube video provides its own storyboard (`GET_YT_STORYBOARDS`, typically 1 frame every `10s`):

1. Downloads all Twitch storyboard thumbnails (preferring `high` when `<= 12` sheets) and up to `MAX_YT_STORYBOARD_FRAMES = 3600` YouTube frames (up to ~10h of video at `10s`/frame, downloading only the sheets needed for the actual video duration).
2. Calls `getImageData` **once per sprite sheet** and downscales each thumbnail to `16×16` using **area averaging (box filter)** with `EDGE_CROP_RATIO = 0.04`, eliminating aliasing from direct `drawImage` scaling across different resolutions (Twitch `220×124`, YouTube `80×45`/`160×90`, and `<video>` via an intermediate `128×72` buffer). Black frames (`avgLum < 6`) are discarded.

### Stage 2: double z-score global alignment + cut segmentation (`alignStoryboardsGlobal`)
1. **Double z-score matrix (`buildZScoreMatrix`):** converts the raw `twLen × ytLen` similarity matrix into row+column mean z-scores (clamped to `[-1.5, 6.0]`). Static overlays (webcams, HUDs, dark screens) inflate all similarities equally and are cancelled out, highlighting true matches.
2. **Interval auto-detection (`getCandidateTwIntervals`):** tests `[lengthSeconds / (count - 1), lengthSeconds / count, rawInterval]` (deduplicated) to prevent linear drift on long VODs, prioritizing `spanNm1` whenever the VOD hits Twitch's 200-frame storyboard cap (`count >= 200`) or `(count - 1) * raw > lengthSeconds`.
3. **Stouffer global scan (`scanGlobalOffsets`):** scans offsets with step `SYNC_GLOBAL_STEP_SEC = 2s` (down to `oMin = -Math.min(ytMax * 0.5, 1800)` to support intros or prior-VOD openings before the matched VOD starts at `00:00:00`) and linear interpolation across YouTube frames (`sampleMatrixRow`), scoring each offset via `sumZ / sqrt(n)` to avoid false peaks from short overlaps.
4. **Segment alignment — sparse Viterbi (`collectSparseCandidateOffsets` + `viterbiSparseOffsetPath` + `buildSegmentsFromPath`):**
   - Selects up to `80` candidate offsets from global peaks and a `z`-weighted histogram, running Viterbi dynamic programming in ~15ms (`O(ytLen × M)`).
   - Automatically detects **edited cuts** in the YouTube video, producing `state.syncSegments` (`[{ ytStart, ytEnd, offset }]`) and snapping boundaries to the sharpest scene cut (`findCutBoundary`). Continuous videos yield a single segment: adjacent segments within `8s` are fused, transient middle excursions (`A → B → A` where flanking offsets agree within `8s` and the middle drifts by `<= 25s`) are collapsed, and backward offset jumps (`prev.offset > cur.offset`, whether caused by local storyboard drift or a spurious false-positive segment on one side of a real segment) are collapsed in Stage 2 by adopting the stronger segment's offset and recomputing its evidence/anchors. Negative offsets are preserved without clamping to `0` so Stage 3 refinement and chat timestamps align accurately when the VOD starts mid-video. False forward edge cuts with storyboard jitter (`8s–30s`) are intentionally **not** pre-collapsed in Stage 2 (to avoid averaging real `10s–25s` cuts on long videos with coarse `ytInterval`); instead, Stage 3 (`refineOffsetWithVideoScan`) cross-checks secondary segments against their confirmed neighbor in `±1s` `<video>` resolution and merges them only if their refined offsets converge within `<= 6s`.
5. **Sub-sample parabolic refinement (`refineSegmentOffset`):** refines each segment offset using the weighted median of parabolic peaks from strong-evidence frames (`z >= 1.5`), bringing storyboard-to-storyboard precision to `±1–3s`.
6. **Competitor margin & strong-frame ratio validation (`alignStoryboardsGlobal` / `computeStoryboardConfidence`):** computes `margin` against the strongest unrelated offset (`> max(90s, 9 * ytInterval)` from all detected segments). If all top-6 peaks fall near detected segments, it falls back to scanning the full global score array (`scan.scores`) — or the lowest top peak if no unrelated offset exists — so fragmented false-positive segments cannot zero out the competitor. Confidence only uses the high-confidence blend when `margin >= 2.5`; below that, low strong-frame coverage (`totalStrongFrames / overlappingFrames < 0.30` on `>= 10` frames) scales confidence down so noisy wrong-VOD matches abort before Stage 3.

### Stage 3: multi-anchor player refinement (`refineOffsetWithVideoScan`)
With `ENABLE_VIDEO_SEEK_REFINEMENT = true`, while the YouTube `<video>` is paused under `#tcs-player-overlay` (with original position and playback state restored in `finally`):

1. Selects up to **3 well-spaced anchor frames** (`>= 60s` apart) with the highest z-scores for each detected segment (up to 6 segments, prioritizing the primary and current segments).
2. **Anchor 1** scans `±10s` (step `2s`) + `±1s` using `captureVideoFrameSignature` (`128×72` → `16×16` box filter); when an anchor confirms with high similarity (`sim >= 0.90`), subsequent anchors narrow to a `±2s` window (step `1s`) around that delta (otherwise scanning `±10s` independently so a single jittered thumbnail cannot lock the remaining anchors), taking the **median** of confirmed offsets (`sim >= 0.78`, consistency `<= 4s`; a single confirmed anchor requires `sim >= 0.88` when other anchors failed, or `>= 0.84` when only 1 anchor was tested). Secondary segments cross-check an adjacent segment's offset when either (a) the neighbor is already confirmed within `<= 30s` (`±3s`, step `1s`), or (b) there is a backward offset jump `<= 90s` relative to a stronger neighbor (`±10s` if unconfirmed, `±3s` if confirmed, requiring higher or equal `peakSim`/`confirmedCount`). Any adjacent segments whose refined offsets converge within `<= 6s` are merged back into a single segment (weighted average), and any backward offset jump (`prev.offset > cur.offset` by `<= 90s`, caused by local Twitch storyboard timestamp drift) is collapsed by adopting the stronger segment's offset (global refinement deadline: `30s`).
3. **Low-match extra-anchor pass & false-positive rescue:** if the initial 3 anchors fail confirmation or yield `peakSim < 0.91`, up to 3 additional spaced anchors across the segment are tested to maximize match quality; if the #1 global peak fails confirmation on `<video>`, the next 2 distinct peaks (`aligned.distinctTop`) are tested automatically. Whenever `<video>` evaluation runs without being skipped (`!fine.reason`) and confirms `0` segments (`0/1`, `0/2`, etc.), or when 3 or more segments are evaluated with insufficient confirmation coverage (`confirmed < evaluated / 2` and `confirmedAnchors < evaluated`), `matchConfidence` is scaled down proportionally (`0.2 + 0.8 * (confirmed / evaluated)`), preventing unconfirmed or fragmented wrong-VOD matches from passing with a high Stage 2 score.
4. Waits briefly (up to `5s`) for the active `<video>` element to report metadata (`readyState >= 1`, `videoWidth > 0`, `duration >= 15s`) so cold browser starts or fresh page loads do not prematurely skip Stage 3. If an ad is playing (`.ad-showing` / `.ad-interrupting`), storyboard alignment completes normally and Stage 3 waits via `TCS.adMonitor` (releasing the player overlay/lock so the user can skip the ad, and offering a **Finish without refining** button to finalize immediately with storyboard accuracy); mid-roll ads triggered during Stage 3, `splitVod`, or `coarseFallback` also bail out safely without poisoning signatures or restoring stale timestamps (`fineSkipReason` logs `ad-showing`, `ad-skipped-by-user`, or `ad-showing-mid-refinement` in diagnostics).

### Fallback for short clips (`captureYoutubeTargetFrames` + `findCoarseOffsetViaStoryboards`)
If YouTube returns no usable storyboard or the clip is too short (`< 1.5 * twInterval`):
- Captures up to `MAX_SAMPLE_FRAMES = 10` `<video>` samples distributed across `1.05 * effectiveInterval` (pigeonhole principle) and runs 2-phase temporal verification on the top 6 candidates.

---

## 3. Hybrid visual signature (`computeFrameSignature` / `compareSignatures`)

Each frame/thumbnail is reduced (via box filter in `computeSignatureFromRgba`) to a **`16×16`** grid (`SIG_GRID_W = 16`, `SIG_GRID_H = 16`):

- **45% NCC (`normGray`):** normalized cross-correlation (zero-mean, unit-norm luminance vector via dot product). Distinguishes the exact frame from other moments sharing the same webcam/layout.
- **35% dHash `8×8` (H+V, 128 bits):** computed over 2×2 blocks of the 16×16 grid (`64` horizontal + `64` vertical bits) and compared via Hamming distance using `popcount32`.
- **20% RGB L1:** normalized absolute difference across R, G, and B channels on the `16×16` grid.

---

## 4. Reference benchmark profile

- **YouTube clip:** duration `8968s`, `10s` storyboard interval, `898` frames
- **Twitch VOD:** `vodLengthSeconds: 22842`, `count: 200`, `rawInterval: 115`, `spanInterval: 114.7839s`
- **Expected behavior:** aligns around `~03:45:00` (`13499.5s` in Stage 2, within `<= 3s` before `<video>` refinement).

---

## 5. Automated regression suite (`scripts/test-sync.mjs`)

- **Command:** `node scripts/test-sync.mjs`
- **How it works:** loads `constants.js`, `i18n.js`, `signature.js`, `storyboard.js`, and `alignment.js` in pure Node.js (zero external dependencies) and runs `alignStoryboardsGlobal` offline against real extracted storyboard fixtures in `tests/fixtures/*.json`.
- **Assertions:** minimum `confidence`, segment count bounds, initial offset accuracy (`initialOffsetSec ± initialToleranceSec`), and expected forward cuts (`requiredCuts`).
