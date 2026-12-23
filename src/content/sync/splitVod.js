(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { LOG_PREFIX, AUTO_DISCOVERY_WINDOW_DAYS } = TCS.constants;

  const MIN_UNCOVERED_GAP_SEC = 20;
  const MIN_EVIDENCE_GAP_SEC = 90;
  const MAX_ADJACENT_VOD_GAP_SEC = 90 * 60;
  const MAX_ADJACENT_VOD_OVERLAP_SEC = 5 * 60;
  const MIN_SPLIT_SLICE_CONFIDENCE = 45;

  /**
   * Detects whether the primary aligned VOD leaves a significant uncovered
   * opening (offset <= -20s OR first strong evidence >= 90s into the video)
   * or ending (VOD ends >= 20s before YouTube ends OR last strong evidence
   * stops >= 90s before the end).
   * Returns null for normal single-VOD videos so they incur zero extra work.
   */
  function detectUncoveredVodGap(segments, vodLengthSeconds, ytDurationSeconds) {
    if (!Array.isArray(segments) || segments.length === 0) return null;
    const ytDur = Number(ytDurationSeconds) || 0;
    const vodLen = Number(vodLengthSeconds) || 0;
    if (ytDur <= MIN_UNCOVERED_GAP_SEC + 15) return null;

    const first = segments[0];
    if (first && Number.isFinite(first.offset)) {
      const negGapEnd =
        first.offset <= -MIN_UNCOVERED_GAP_SEC ? Math.round(-first.offset) : 0;
      const evidenceGapEnd =
        Number.isFinite(first.firstStrongYt) &&
        first.firstStrongYt >= MIN_EVIDENCE_GAP_SEC
          ? Math.round(first.firstStrongYt)
          : 0;
      const gapEndYt = Math.max(negGapEnd, evidenceGapEnd);
      if (gapEndYt >= MIN_UNCOVERED_GAP_SEC && gapEndYt < ytDur - 15) {
        return {
          type: 'opening',
          gapStartYt: 0,
          gapEndYt,
        };
      }
    }

    const last = segments[segments.length - 1];
    if (last && Number.isFinite(last.offset)) {
      const vodEndYt = vodLen > 0 ? Math.round(vodLen - last.offset) : ytDur;
      const evidenceEndYt =
        Number.isFinite(last.lastStrongYt) &&
        ytDur - last.lastStrongYt >= MIN_EVIDENCE_GAP_SEC
          ? Math.round(last.lastStrongYt)
          : ytDur;
      const gapStartYt = Math.min(vodEndYt, evidenceEndYt);
      if (
        gapStartYt > 15 &&
        ytDur - gapStartYt >= MIN_UNCOVERED_GAP_SEC
      ) {
        return {
          type: 'ending',
          gapStartYt,
          gapEndYt: Math.round(ytDur),
        };
      }
    }

    return null;
  }

  /**
   * Finds the immediately adjacent chronological VOD from the same channel
   * whose broadcast boundary sits within a tight window of the primary VOD
   * (typical of a stream drop and restart).
   */
  function findAdjacentSplitVod(
    primaryVod,
    gap,
    candidateVods,
    maxGapSec = MAX_ADJACENT_VOD_GAP_SEC
  ) {
    if (!primaryVod?.id || !gap || !Array.isArray(candidateVods)) {
      return null;
    }
    const fallbackCreatedAt =
      primaryVod.createdAt ||
      candidateVods.find((c) => c?.id && String(c.id) === String(primaryVod.id))?.createdAt ||
      null;
    if (!fallbackCreatedAt) return null;
    const primaryStartMs = Date.parse(fallbackCreatedAt);
    const primaryLenSec = Number(primaryVod.lengthSeconds) || 0;
    if (!Number.isFinite(primaryStartMs) || primaryLenSec <= 0) return null;
    const primaryEndMs = primaryStartMs + primaryLenSec * 1000;

    let best = null;
    let bestAbsDiff = Infinity;

    for (const cand of candidateVods) {
      if (!cand?.id || String(cand.id) === String(primaryVod.id)) continue;
      if (!cand.createdAt) continue;
      const candStartMs = Date.parse(cand.createdAt);
      const candLenSec = Number(cand.lengthSeconds) || 0;
      if (!Number.isFinite(candStartMs) || candLenSec <= 0) continue;
      const candEndMs = candStartMs + candLenSec * 1000;

      const diffSec =
        gap.type === 'opening'
          ? (primaryStartMs - candEndMs) / 1000
          : (candStartMs - primaryEndMs) / 1000;

      if (diffSec >= -MAX_ADJACENT_VOD_OVERLAP_SEC && diffSec <= maxGapSec) {
        const absDiff = Math.abs(diffSec);
        if (absDiff < bestAbsDiff) {
          bestAbsDiff = absDiff;
          best = cand;
        }
      }
    }

    return best;
  }

  /**
   * Builds a merged segment list combining the confirmed adjacent-VOD segment
   * with the primary VOD segments, attaching vodId/vodMeta to every segment.
   */
  function mergeSplitVodSegments(primarySegments, primaryVod, gap, adjSegment) {
    const primaryId = String(primaryVod.id);
    const primaryMeta = primaryVod;
    const base = primarySegments.map((s) => ({
      ...s,
      vodId: s.vodId || primaryId,
      vodMeta: s.vodMeta || primaryMeta,
    }));

    if (gap.type === 'opening') {
      if (base.length > 0 && base[0].ytStart < gap.gapEndYt) {
        base[0] = { ...base[0], ytStart: gap.gapEndYt };
      }
      return [adjSegment, ...base];
    }

    const lastIdx = base.length - 1;
    if (lastIdx >= 0 && (!Number.isFinite(base[lastIdx].ytEnd) || base[lastIdx].ytEnd > gap.gapStartYt)) {
      base[lastIdx] = { ...base[lastIdx], ytEnd: gap.gapStartYt };
    }
    return [...base, adjSegment];
  }

  async function resolveSplitCandidates(primaryVod, candidateVods, ytDuration) {
    if (Array.isArray(candidateVods) && candidateVods.length > 0) {
      return candidateVods;
    }
    const login = primaryVod?.channelLogin;
    if (!login) return [];
    const ytContext = TCS.state?.currentYtContext || null;
    try {
      const res = await TCS.utils.sendBackgroundMessage({
        type: 'FIND_CANDIDATE_VODS',
        twitchLogin: login,
        ytUploadDate: ytContext?.uploadDate || primaryVod.createdAt || null,
        ytDurationSeconds: ytDuration || 0,
        ytTitle: ytContext?.title || '',
        ytGame: ytContext?.game || null,
        windowDays: AUTO_DISCOVERY_WINDOW_DAYS,
      });
      return Array.isArray(res?.chronologicalVods) && res.chronologicalVods.length > 0
        ? res.chronologicalVods
        : Array.isArray(res?.candidates)
          ? res.candidates
          : [];
    } catch {
      return [];
    }
  }

  function extendOpeningBoundaryToVodEnd({
    adjTwSigs,
    adjTwInterval,
    fullOffset,
    adjEndYt,
    ytSigs,
    ytInterval,
    startYt,
  }) {
    const { compareSignatures } = TCS.sync.signature;
    let lastMatchYt = startYt;
    const iStart = Math.max(0, Math.floor((startYt + fullOffset) / adjTwInterval));
    const iEnd = Math.min(
      adjTwSigs.length - 1,
      Math.ceil((adjEndYt + fullOffset) / adjTwInterval)
    );
    for (let i = iStart; i <= iEnd; i++) {
      const twSig = adjTwSigs[i];
      if (!twSig || twSig.avgLum < 8) continue;
      const ytSec = i * adjTwInterval - fullOffset;
      if (ytSec <= startYt || ytSec > adjEndYt) continue;
      const centerJ = Math.round(ytSec / ytInterval);
      let bestSim = 0;
      for (let j = centerJ - 1; j <= centerJ + 1; j++) {
        if (j >= 0 && j < ytSigs.length && ytSigs[j]) {
          const s = compareSignatures(twSig, ytSigs[j]);
          if (s > bestSim) bestSim = s;
        }
      }
      if (bestSim >= 0.72) {
        lastMatchYt = Math.round(ytSec);
      }
    }
    if (lastMatchYt > startYt && adjEndYt - lastMatchYt <= adjTwInterval * 1.5) {
      return adjEndYt;
    }
    return lastMatchYt;
  }

  async function refineOpeningBoundaryWithVideo({
    videoEl,
    adjTwSigs,
    adjTwInterval,
    fullOffset,
    startYt,
    adjEndYt,
    abortId,
  }) {
    if (!videoEl || adjEndYt <= startYt || adjEndYt - startYt > 180) {
      return startYt;
    }
    const {
      waitForVideoMetadataReady,
      waitForSeekAndFrame,
      captureVideoFrameSignature,
    } = TCS.sync.videoSampler || {};
    const { compareSignatures } = TCS.sync.signature || {};
    if (!waitForVideoMetadataReady || !waitForSeekAndFrame || !captureVideoFrameSignature || !compareSignatures) {
      return startYt;
    }

    const readiness = await waitForVideoMetadataReady(videoEl, abortId, 2000);
    if (readiness.status !== 'ready') return startYt;
    const vid = readiness.videoEl;
    const duration = Number.isFinite(vid.duration) ? vid.duration : 0;
    if (duration <= 0) return startYt;

    const canvas = document.createElement('canvas');
    canvas.width = TCS.constants.VIDEO_SAMPLE_W;
    canvas.height = TCS.constants.VIDEO_SAMPLE_H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const originalTime = vid.currentTime;
    const wasPaused = vid.paused;
    if (!wasPaused) vid.pause();

    const deadline = Date.now() + 5000;
    let lastMatchedYt = startYt;
    let firstUnmatchedYt = null;

    try {
      const probeAt = async (sec, twSig) => {
        const tSec = Math.max(1, Math.min(duration - 1, Math.round(sec)));
        if (
          TCS.state.syncAbortId !== abortId ||
          Date.now() > deadline ||
          TCS.adMonitor?.isAdShowing?.()
        ) {
          return null;
        }
        try {
          await waitForSeekAndFrame(vid, tSec, 2500);
        } catch {
          return null;
        }
        if (TCS.adMonitor?.isAdShowing?.()) return null;
        const sig = captureVideoFrameSignature(ctx, vid);
        return sig ? compareSignatures(sig, twSig) : 0;
      };

      const iStart = Math.max(0, Math.floor((startYt + fullOffset) / adjTwInterval));
      const iEnd = Math.min(
        adjTwSigs.length - 1,
        Math.ceil((adjEndYt + fullOffset) / adjTwInterval)
      );
      let probes = 0;

      for (let i = iStart; i <= iEnd && probes < 6; i++) {
        if (TCS.state.syncAbortId !== abortId || Date.now() > deadline) break;
        const twSig = adjTwSigs[i];
        if (!twSig || twSig.avgLum < 8) continue;
        const ytSec = i * adjTwInterval - fullOffset;
        if (ytSec <= startYt + 1 || ytSec > adjEndYt) continue;

        probes += 1;
        let sim = await probeAt(ytSec, twSig);
        if (sim === null) break;
        if (sim >= 0.65 && sim < 0.78) {
          for (const d of [-1, 1]) {
            const s2 = await probeAt(ytSec + d, twSig);
            if (s2 !== null && s2 > sim) sim = s2;
          }
        }
        if (sim >= 0.78) {
          lastMatchedYt = Math.round(ytSec);
        } else {
          firstUnmatchedYt = Math.round(ytSec);
          break;
        }
      }
    } finally {
      try {
        if (!TCS.adMonitor?.isAdShowing?.()) {
          vid.currentTime = originalTime;
          if (!wasPaused) vid.play().catch(() => {});
        }
      } catch {
      }
    }

    if (firstUnmatchedYt !== null && firstUnmatchedYt > lastMatchedYt) {
      return Math.round((lastMatchedYt + firstUnmatchedYt) * 0.5);
    }
    if (lastMatchedYt > startYt && adjEndYt - lastMatchedYt <= adjTwInterval * 1.5) {
      return adjEndYt;
    }
    return lastMatchedYt;
  }

  async function tryFillSplitVodGap({
    primaryVod,
    segments,
    ytSigs,
    ytSb,
    ytDuration,
    videoEl,
    candidateVods,
    abortId,
  }) {
    const state = TCS.state;
    if (!primaryVod || !Array.isArray(segments) || !Array.isArray(ytSigs) || !ytSb) {
      return null;
    }

    const gap = detectUncoveredVodGap(segments, primaryVod.lengthSeconds, ytDuration);
    if (!gap) return null;

    const candidates = await resolveSplitCandidates(primaryVod, candidateVods, ytDuration);
    if (state.syncAbortId !== abortId) return null;

    const adjCand = findAdjacentSplitVod(primaryVod, gap, candidates);
    if (!adjCand) {
      console.info(
        `${LOG_PREFIX} Split-VOD gap (${gap.type} ${gap.gapStartYt}s-${gap.gapEndYt}s): no adjacent VOD found among ${candidates.length} candidates.`
      );
      return null;
    }

    let adjVodRes = null;
    try {
      adjVodRes = await TCS.utils.sendBackgroundMessage({
        type: 'GET_VOD_STORYBOARDS',
        vodId: String(adjCand.id),
      });
    } catch {
      return null;
    }
    if (state.syncAbortId !== abortId) return null;

    const { vod: adjVod, storyboard: adjTwSb } = adjVodRes || {};
    if (!adjVod || !adjTwSb || !Array.isArray(adjTwSb.imageUrls) || adjTwSb.imageUrls.length === 0) {
      return null;
    }

    const { computeEffectiveInterval, extractStoryboardSignatures } = TCS.sync.storyboard;
    const { alignStoryboardsGlobal } = TCS.sync.alignment;
    const { refineOffsetWithVideoScan } = TCS.sync.refinement;

    const ytInterval = Number(ytSb.interval) || 10;
    const jStart = Math.max(0, Math.floor(gap.gapStartYt / ytInterval));
    const jEnd = Math.min(ytSigs.length - 1, Math.ceil(gap.gapEndYt / ytInterval));
    const sliceYtSigs = ytSigs.slice(jStart, jEnd + 1);
    const gapLenSec = gap.gapEndYt - gap.gapStartYt;
    const adjEffTwInterval = computeEffectiveInterval(adjVod, adjTwSb);

    if (sliceYtSigs.length < 4 || gapLenSec < adjEffTwInterval * 1.5) {
      console.info(
        `${LOG_PREFIX} Split-VOD gap too short for storyboard align (${gapLenSec}s vs twInt=${adjEffTwInterval.toFixed(1)}s, VOD ${adjVod.id}).`
      );
      return null;
    }

    let adjTwExtracted = null;
    try {
      adjTwExtracted = await extractStoryboardSignatures(adjTwSb, abortId);
    } catch {
      return null;
    }
    if (state.syncAbortId !== abortId || !adjTwExtracted?.signatures) return null;

    let sliceAligned = null;
    try {
      sliceAligned = alignStoryboardsGlobal(
        sliceYtSigs,
        ytInterval,
        adjTwExtracted.signatures,
        adjVod,
        adjTwSb
      );
    } catch {
      return null;
    }

    if (!sliceAligned || sliceAligned.confidence < MIN_SPLIT_SLICE_CONFIDENCE) {
      console.info(
        `${LOG_PREFIX} Split-VOD candidate ${adjVod.id} rejected (slice conf=${sliceAligned?.confidence ?? 0}%).`
      );
      return null;
    }

    const rawSeg = sliceAligned.segments?.[0];
    if (!rawSeg) return null;

    const sliceStartSec = jStart * ytInterval;
    let fullOffset = Math.round((rawSeg.offset - sliceStartSec) * 10) / 10;
    let adjConfidence = sliceAligned.confidence;

    // Validate on <video> if player is available to prevent false-positive split attachments
    if (videoEl && TCS.constants.ENABLE_VIDEO_SEEK_REFINEMENT) {
      const fullAnchors = (rawSeg.anchors || []).map((a) => ({
        twIdx: a.twIdx,
        estYtTime: a.twIdx * sliceAligned.twInterval - fullOffset,
        z: a.z,
      }));
      const adjAlignedMock = {
        twInterval: sliceAligned.twInterval,
        segments: [
          {
            ytStart: gap.gapStartYt,
            ytEnd: gap.gapEndYt,
            offset: fullOffset,
            strongFrames: rawSeg.strongFrames || 0,
            sumZ: rawSeg.sumZ || 0,
            anchors: fullAnchors,
          },
        ],
        distinctTop: [],
        earlyCandidates: [],
      };
      const fine = await refineOffsetWithVideoScan(
        videoEl,
        adjAlignedMock,
        adjTwExtracted.signatures,
        abortId
      );
      if (state.syncAbortId !== abortId) return null;
      if (!fine.reason && (fine.evaluatedSegments || 0) >= 1 && (fine.confirmedSegments || 0) === 0) {
        console.info(
          `${LOG_PREFIX} Split-VOD candidate ${adjVod.id} rejected by Stage 3 video check (0/${fine.evaluatedSegments} confirmed).`
        );
        return null;
      }
      if (fine.refined && Number.isFinite(adjAlignedMock.segments[0].offset)) {
        fullOffset = adjAlignedMock.segments[0].offset;
        adjConfidence = Math.max(
          adjConfidence,
          Math.min(99, Math.round((fine.peakSim || 0) * 100))
        );
      }
    }

    let boundaryYt = gap.type === 'opening' ? gap.gapEndYt : gap.gapStartYt;
    if (gap.type === 'opening') {
      const adjEndYt =
        adjVod.lengthSeconds > 0
          ? Math.round(adjVod.lengthSeconds - fullOffset)
          : gap.gapEndYt;
      const adjLastStrongYt = Number.isFinite(rawSeg.lastStrongYt)
        ? Math.round(sliceStartSec + rawSeg.lastStrongYt)
        : null;
      const primaryFirstStrongYt = Number.isFinite(segments[0]?.firstStrongYt)
        ? Math.round(segments[0].firstStrongYt)
        : null;

      if (adjLastStrongYt !== null && primaryFirstStrongYt !== null && primaryFirstStrongYt >= adjLastStrongYt) {
        boundaryYt = Math.round((adjLastStrongYt + primaryFirstStrongYt) * 0.5);
      } else if (adjEndYt > 15) {
        boundaryYt = Math.min(gap.gapEndYt, adjEndYt);
      }
      if (adjEndYt > boundaryYt) {
        boundaryYt = extendOpeningBoundaryToVodEnd({
          adjTwSigs: adjTwExtracted.signatures,
          adjTwInterval: sliceAligned.twInterval,
          fullOffset,
          adjEndYt,
          ytSigs,
          ytInterval,
          startYt: boundaryYt,
        });
        if (
          adjEndYt > boundaryYt &&
          videoEl &&
          TCS.constants.ENABLE_VIDEO_SEEK_REFINEMENT
        ) {
          boundaryYt = await refineOpeningBoundaryWithVideo({
            videoEl,
            adjTwSigs: adjTwExtracted.signatures,
            adjTwInterval: sliceAligned.twInterval,
            fullOffset,
            startYt: boundaryYt,
            adjEndYt,
            abortId,
          });
          if (state.syncAbortId !== abortId) return null;
        }
      }
      if (adjEndYt > 15) {
        boundaryYt = Math.min(boundaryYt, adjEndYt);
      }
      boundaryYt = Math.max(15, Math.min(Math.round(ytDuration) - 15, boundaryYt));
    } else {
      const adjStartYt = Math.round(-fullOffset);
      const adjFirstStrongYt = Number.isFinite(rawSeg.firstStrongYt)
        ? Math.round(sliceStartSec + rawSeg.firstStrongYt)
        : null;
      const primaryLastStrongYt = Number.isFinite(segments[segments.length - 1]?.lastStrongYt)
        ? Math.round(segments[segments.length - 1].lastStrongYt)
        : null;

      if (adjFirstStrongYt !== null && primaryLastStrongYt !== null && adjFirstStrongYt >= primaryLastStrongYt) {
        boundaryYt = Math.round((primaryLastStrongYt + adjFirstStrongYt) * 0.5);
      } else if (adjStartYt > 15) {
        boundaryYt = Math.max(gap.gapStartYt, adjStartYt);
      }
      boundaryYt = Math.max(15, Math.min(Math.round(ytDuration) - 15, boundaryYt));
    }

    const effectiveGap =
      gap.type === 'opening'
        ? { ...gap, gapEndYt: boundaryYt }
        : { ...gap, gapStartYt: boundaryYt };

    const adjSegment = {
      ytStart: gap.type === 'opening' ? 0 : boundaryYt,
      ytEnd: gap.type === 'opening' ? boundaryYt : Infinity,
      offset: fullOffset,
      matchConfidence: adjConfidence,
      strongFrames: rawSeg.strongFrames || 0,
      sumZ: rawSeg.sumZ || 0,
      meanSim: rawSeg.meanSim || 0,
      vodId: String(adjVod.id),
      vodMeta: adjVod,
    };

    const merged = mergeSplitVodSegments(segments, primaryVod, effectiveGap, adjSegment);
    console.info(
      `${LOG_PREFIX} Split-VOD gap (${effectiveGap.type} ${effectiveGap.gapStartYt}s-${effectiveGap.gapEndYt}s) filled with VOD ${adjVod.id} (offset ${fullOffset}s, conf ${adjConfidence}%)`
    );
    return {
      gap: effectiveGap,
      adjVod,
      adjSegment,
      segments: merged,
    };
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.splitVod = {
    detectUncoveredVodGap,
    findAdjacentSplitVod,
    mergeSplitVodSegments,
    tryFillSplitVodGap,
  };
})();
