(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { LOG_PREFIX, VIDEO_SAMPLE_W, VIDEO_SAMPLE_H } = TCS.constants;
  const { t } = TCS.i18n;
  const { compareSignatures } = TCS.sync.signature;
  const {
    waitForSeekAndFrame,
    drawCroppedToHashCanvas,
    captureYoutubeTargetFrames,
    captureVideoFrameSignature,
    waitForVideoMetadataReady,
  } = TCS.sync.videoSampler;
  const { findCoarseOffsetViaStoryboards, refineOffsetWithHLS } =
    TCS.sync.coarseFallback;
  const { tryRecoverEarlyOpeningCut } = TCS.sync.earlyOpeningCut;
  const { refineSegmentCutBoundaries } = TCS.sync.cutBoundaryRefinement;

  function createVideoScanContext({
    videoEl,
    duration,
    twSigs,
    twInterval,
    abortId,
    deadline,
  }) {
    const canvas = document.createElement('canvas');
    canvas.width = VIDEO_SAMPLE_W;
    canvas.height = VIDEO_SAMPLE_H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const sigCache = new Map();
    const getVideoSigAt = async (sec) => {
      const timeSec = Math.max(1, Math.min(duration - 1, Math.round(sec)));
      if (sigCache.has(timeSec)) return sigCache.get(timeSec);
      if (TCS.state.syncAbortId !== abortId) {
        throw new Error(t('errorSyncCancelled', [], 'Sync cancelled.'));
      }
      if (Date.now() > deadline) {
        return null;
      }
      if (TCS.adMonitor?.isAdShowing?.()) {
        return null;
      }
      try {
        await waitForSeekAndFrame(videoEl, timeSec, 4500);
      } catch (seekErr) {
        if (TCS.state.syncAbortId !== abortId) throw seekErr;
        return null;
      }
      if (TCS.adMonitor?.isAdShowing?.()) {
        return null;
      }
      const sig = captureVideoFrameSignature(ctx, videoEl);
      sigCache.set(timeSec, sig);
      return sig;
    };

    const scanAnchor = async (twIdx, centerYt, halfWin, step) => {
      const anchorSig = twSigs[twIdx];
      if (!anchorSig) return null;
      let bestT = centerYt;
      let bestSim = -1;
      let consecutiveFailures = 0;
      const minT = Math.max(1, Math.floor(centerYt - halfWin));
      const maxT = Math.min(duration - 1, Math.ceil(centerYt + halfWin));
      for (let timeSec = minT; timeSec <= maxT; timeSec += step) {
        const sig = await getVideoSigAt(timeSec);
        if (!sig) {
          consecutiveFailures += 1;
          if (consecutiveFailures >= 3 && bestSim < 0) {
            return null;
          }
          continue;
        }
        consecutiveFailures = 0;
        const s = compareSignatures(sig, anchorSig);
        if (s > bestSim) {
          bestSim = s;
          bestT = timeSec;
        }
      }
      if (bestSim < 0) return null;
      if (step > 1) {
        for (const d of [-1, 1]) {
          const timeSec = bestT + d;
          if (timeSec >= 1 && timeSec <= duration - 1) {
            const sig = await getVideoSigAt(timeSec);
            if (!sig) continue;
            const s = compareSignatures(sig, anchorSig);
            if (s > bestSim) {
              bestSim = s;
              bestT = timeSec;
            }
          }
        }
      }
      return {
        twIdx,
        bestYt: bestT,
        bestSim,
        impliedOffset: twIdx * twInterval - bestT,
      };
    };

    const refineSingleOffset = async (
      baseOffset,
      anchors,
      initialHalfWin = 10
    ) => {
      const validAnchors = (anchors || []).filter((a) => {
        const est = a.twIdx * twInterval - baseOffset;
        return twSigs[a.twIdx] && est >= 3 && est <= duration - 5;
      });
      if (validAnchors.length === 0) return null;

      const results = [];
      let lockDelta = null;

      for (let idx = 0; idx < validAnchors.length; idx++) {
        const a = validAnchors[idx];
        const estYt = a.twIdx * twInterval - baseOffset;
        let r;
        if (lockDelta !== null) {
          r = await scanAnchor(a.twIdx, estYt - lockDelta, 2, 1);
          const confirmedSoFar = results.filter((x) => x.bestSim >= 0.78).length;
          if (r && r.bestSim < 0.76 && initialHalfWin > 3 && confirmedSoFar < 2) {
            r = await scanAnchor(a.twIdx, estYt, initialHalfWin, 2);
          }
        } else {
          const initialStep = initialHalfWin <= 3 ? 1 : 2;
          r = await scanAnchor(a.twIdx, estYt, initialHalfWin, initialStep);
          if (r && r.bestSim >= 0.9) {
            lockDelta = r.impliedOffset - baseOffset;
          }
        }
        if (r) {
          results.push(r);
          if (lockDelta === null) {
            const ok = results.filter((x) => x.bestSim >= 0.78);
            if (ok.length >= 2) {
              const prev = ok[ok.length - 2];
              const cur = ok[ok.length - 1];
              if (Math.abs(prev.impliedOffset - cur.impliedOffset) <= 4) {
                lockDelta =
                  (prev.impliedOffset + cur.impliedOffset) * 0.5 - baseOffset;
              }
            }
          }
        }
      }

      const confirmed = results.filter((r) => r.bestSim >= 0.78);
      if (confirmed.length === 0) {
        const maxSim = results.reduce((m, r) => Math.max(m, r.bestSim), 0);
        return { confirmed: false, peakSim: maxSim, results };
      }

      confirmed.sort((a, b) => a.impliedOffset - b.impliedOffset);
      const mid = Math.floor(confirmed.length / 2);
      const medianOffset =
        confirmed.length % 2 === 1
          ? confirmed[mid].impliedOffset
          : (confirmed[mid - 1].impliedOffset + confirmed[mid].impliedOffset) *
            0.5;

      const consistent = confirmed.filter(
        (r) => Math.abs(r.impliedOffset - medianOffset) <= 4
      );
      const sims = (consistent.length > 0 ? consistent : confirmed)
        .map((r) => r.bestSim)
        .sort((a, b) => a - b);
      const medianSim = sims[Math.floor(sims.length / 2)];

      const singleAnchorMinSim = results.length >= 2 ? 0.88 : 0.84;
      const isReliable =
        consistent.length >= 2 ||
        (confirmed.length === 1 && medianSim >= singleAnchorMinSim);
      return {
        confirmed: isReliable,
        offsetSeconds: Math.round(medianOffset),
        peakSim: medianSim,
        confirmedCount: consistent.length,
        results,
      };
    };

    const buildSpacedAnchors = (seg, baseOffset, existingAnchors, maxCount = 3) => {
      const segStart = Math.max(5, Number(seg.ytStart) || 0);
      const segEnd = Math.min(
        duration - 5,
        Number.isFinite(seg.ytEnd) ? seg.ytEnd : duration - 5
      );
      if (segEnd <= segStart) return [];
      const firstTw = Math.max(0, Math.ceil((baseOffset + segStart) / twInterval));
      const lastTw = Math.min(
        twSigs.length - 1,
        Math.floor((baseOffset + segEnd) / twInterval)
      );
      if (lastTw < firstTw) return [];

      const used = new Set((existingAnchors || []).map((a) => a.twIdx));
      const candidates = [];
      for (let i = firstTw; i <= lastTw; i++) {
        if (!used.has(i) && twSigs[i] && twSigs[i].avgLum >= 8) {
          candidates.push(i);
        }
      }
      if (candidates.length === 0) return [];

      const picked = [];
      const step = Math.max(1, Math.floor(candidates.length / maxCount));
      for (let k = 0; k < candidates.length && picked.length < maxCount; k += step) {
        const twIdx = candidates[k];
        picked.push({
          twIdx,
          estYtTime: twIdx * twInterval - baseOffset,
          z: 1.5,
        });
      }
      return picked;
    };

    return {
      getVideoSigAt,
      scanAnchor,
      refineSingleOffset,
      buildSpacedAnchors,
    };
  }

  function selectSegmentsToRefine(segments, originalTime) {
    const primarySeg = segments.reduce(
      (a, b) => (b.sumZ > a.sumZ ? b : a),
      segments[0]
    );
    const currentSeg =
      segments.find(
        (s) => originalTime >= s.ytStart && originalTime < s.ytEnd
      ) || segments[0];
    const segsToRefine = [];
    const seenSegs = new Set();
    for (const s of [primarySeg, currentSeg, ...segments]) {
      if (s && !seenSegs.has(s)) {
        seenSegs.add(s);
        segsToRefine.push(s);
        if (segsToRefine.length >= 6) break;
      }
    }
    return { primarySeg, segsToRefine };
  }

  async function refineSegmentsWithNeighbors({
    segsToRefine,
    segments,
    primarySeg,
    scanCtx,
    confirmedSegMap,
    stats,
  }) {
    const { refineSingleOffset, buildSpacedAnchors } = scanCtx;

    for (const seg of segsToRefine) {
      let res = await refineSingleOffset(seg.offset, seg.anchors);
      let segEvaluated = Boolean(res && res.results && res.results.length > 0);
      if (!res || !res.confirmed || res.peakSim < 0.91) {
        const baseOffset = res && res.confirmed ? res.offsetSeconds : seg.offset;
        const extraAnchors = buildSpacedAnchors(seg, baseOffset, seg.anchors, 3);
        if (extraAnchors.length > 0) {
          const extraRes = await refineSingleOffset(baseOffset, extraAnchors);
          if (extraRes && extraRes.results && extraRes.results.length > 0) {
            segEvaluated = true;
          }
          if (
            extraRes &&
            extraRes.confirmed &&
            (!res || !res.confirmed || extraRes.peakSim > res.peakSim)
          ) {
            res = extraRes;
          }
        }
      }

      const segIdx = segments.indexOf(seg);
      if (segIdx >= 0 && seg !== primarySeg) {
        const curOff = res && res.confirmed ? res.offsetSeconds : seg.offset;
        const adjCandidates = [
          { adj: segments[segIdx - 1], adjIdx: segIdx - 1 },
          { adj: segments[segIdx + 1], adjIdx: segIdx + 1 },
        ].filter(({ adj, adjIdx }) => {
          if (!adj) return false;
          const diff = Math.abs(curOff - adj.offset);
          if (diff < 4) return false;
          const isConfirmedNear =
            confirmedSegMap.has(adj) && Math.abs(seg.offset - adj.offset) <= 30;
          const isBackwardFromStronger =
            (adj.strongFrames || 0) > (seg.strongFrames || 0) &&
            diff <= 90 &&
            ((adjIdx > segIdx && curOff > adj.offset) ||
              (adjIdx < segIdx && adj.offset > curOff));
          return isConfirmedNear || isBackwardFromStronger;
        });

        for (const { adj } of adjCandidates) {
          const isAdjConfirmed = confirmedSegMap.has(adj);
          const halfWin = isAdjConfirmed ? 3 : 10;
          const neighborRes = await refineSingleOffset(
            adj.offset,
            seg.anchors,
            halfWin
          );
          if (
            neighborRes &&
            neighborRes.results &&
            neighborRes.results.length > 0
          ) {
            segEvaluated = true;
          }
          const simTolerance =
            isAdjConfirmed && Math.abs(seg.offset - adj.offset) <= 30 ? -0.03 : 0;
          if (
            neighborRes &&
            neighborRes.confirmed &&
            (!res ||
              !res.confirmed ||
              neighborRes.confirmedCount > res.confirmedCount ||
              (neighborRes.confirmedCount === res.confirmedCount &&
                neighborRes.peakSim >= res.peakSim + simTolerance))
          ) {
            res = neighborRes;
          }
        }
      }

      if (segEvaluated) {
        stats.evaluatedSegments += 1;
      }
      if (res && res.confirmed) {
        seg.offset = res.offsetSeconds;
        confirmedSegMap.set(seg, res);
        stats.anyRefined = true;
        stats.bestPeakSim = Math.max(stats.bestPeakSim, res.peakSim);
        stats.totalConfirmed += res.confirmedCount;
        stats.confirmedSegments += 1;
      }
    }
  }

  function mergeAdjacentSegmentsAfterRefinement(segments, confirmedSegMap) {
    for (let i = 1; i < segments.length; ) {
      const prev = segments[i - 1];
      const cur = segments[i];
      const diff = prev.offset - cur.offset;
      const isClose = Math.abs(diff) <= 6;
      const isBackwardJitter = diff > 6 && diff <= 90;
      if (isClose || isBackwardJitter) {
        const prevRes = confirmedSegMap.get(prev);
        const curRes = confirmedSegMap.get(cur);
        const wl = Math.max(
          1,
          (prevRes ? prevRes.confirmedCount * 10 : 0) +
            (prev.strongFrames || 0)
        );
        const wr = Math.max(
          1,
          (curRes ? curRes.confirmedCount * 10 : 0) + (cur.strongFrames || 0)
        );
        if (isBackwardJitter) {
          const curStronger =
            (cur.strongFrames || 0) > (prev.strongFrames || 0) ||
            ((cur.strongFrames || 0) === (prev.strongFrames || 0) &&
              (cur.sumZ || 0) >= (prev.sumZ || 0));
          prev.offset = curStronger ? cur.offset : prev.offset;
        } else {
          const mergedOffset =
            (prev.offset * wl + cur.offset * wr) / (wl + wr);
          prev.offset =
            prevRes || curRes
              ? Math.round(mergedOffset)
              : Math.round(mergedOffset * 10) / 10;
        }
        prev.ytEnd = cur.ytEnd;
        prev.strongFrames = (prev.strongFrames || 0) + (cur.strongFrames || 0);
        prev.sumZ = Math.round(((prev.sumZ || 0) + (cur.sumZ || 0)) * 10) / 10;
        prev.meanSim =
          ((prev.meanSim || 0) * wl + (cur.meanSim || 0) * wr) / (wl + wr);
        if (
          curRes &&
          (!prevRes || curRes.confirmedCount > prevRes.confirmedCount)
        ) {
          confirmedSegMap.set(prev, curRes);
        }
        segments.splice(i, 1);
      } else {
        i += 1;
      }
    }
  }

  async function tryAlternativeDistinctPeaks({
    segments,
    aligned,
    twSigs,
    twInterval,
    duration,
    scanCtx,
    stats,
  }) {
    if (
      stats.anyRefined ||
      segments.length !== 1 ||
      !Array.isArray(aligned.distinctTop)
    ) {
      return;
    }

    const altPeaks = aligned.distinctTop
      .filter((p) => Math.abs(p.offset - segments[0].offset) >= 25)
      .slice(0, 2);

    for (const alt of altPeaks) {
      const altAnchors = [];
      const stepTw = Math.max(1, Math.floor(duration / twInterval / 4));
      const firstTw = Math.max(0, Math.ceil((alt.offset + 15) / twInterval));
      const lastTw = Math.min(
        twSigs.length - 1,
        Math.floor((alt.offset + duration - 15) / twInterval)
      );
      for (
        let i = firstTw;
        i <= lastTw && altAnchors.length < 3;
        i += stepTw
      ) {
        if (twSigs[i] && twSigs[i].avgLum >= 8) {
          altAnchors.push({
            twIdx: i,
            estYtTime: i * twInterval - alt.offset,
            z: 1.5,
          });
        }
      }
      const res = await scanCtx.refineSingleOffset(alt.offset, altAnchors);
      if (res && res.confirmed && res.confirmedCount >= 2) {
        segments[0].offset = res.offsetSeconds;
        stats.anyRefined = true;
        stats.bestPeakSim = res.peakSim;
        stats.totalConfirmed = res.confirmedCount;
        stats.confirmedSegments = 1;
        break;
      }
    }
  }

  async function refineOffsetWithVideoScan(videoEl, aligned, twSigs, abortId) {
    const readiness = await waitForVideoMetadataReady(videoEl, abortId, 6000);
    if (readiness.status === 'aborted') {
      throw new Error(t('errorSyncCancelled', [], 'Sync cancelled.'));
    }
    if (readiness.status === 'ad-showing') {
      return { refined: false, peakSim: 0, reason: 'ad-showing' };
    }
    if (readiness.status !== 'ready') {
      return { refined: false, peakSim: 0, reason: readiness.status };
    }

    videoEl = readiness.videoEl;
    const duration = Number.isFinite(videoEl?.duration) ? videoEl.duration : 0;

    const twInterval = aligned.twInterval;
    const segments = aligned.segments || [];
    if (segments.length === 0) {
      return { refined: false, peakSim: 0, reason: 'no-segments' };
    }

    const originalTime = videoEl.currentTime;
    const wasPaused = videoEl.paused;
    if (!wasPaused) videoEl.pause();

    const deadline = Date.now() + 30000;
    const scanCtx = createVideoScanContext({
      videoEl,
      duration,
      twSigs,
      twInterval,
      abortId,
      deadline,
    });

    try {
      const { primarySeg, segsToRefine } = selectSegmentsToRefine(
        segments,
        originalTime
      );
      const stats = {
        anyRefined: false,
        bestPeakSim: 0,
        totalConfirmed: 0,
        confirmedSegments: 0,
        evaluatedSegments: 0,
        testedSegments: segsToRefine.length,
      };
      const confirmedSegMap = new Map();

      await refineSegmentsWithNeighbors({
        segsToRefine,
        segments,
        primarySeg,
        scanCtx,
        confirmedSegMap,
        stats,
      });

      mergeAdjacentSegmentsAfterRefinement(segments, confirmedSegMap);

      await refineSegmentCutBoundaries({
        segments,
        confirmedSegMap,
        twSigs,
        twInterval,
        duration,
        deadline,
        scanCtx,
      });

      await tryRecoverEarlyOpeningCut({
        segments,
        aligned,
        confirmedSegMap,
        twSigs,
        twInterval,
        duration,
        deadline,
        scanCtx,
        stats,
      });

      await tryAlternativeDistinctPeaks({
        segments,
        aligned,
        twSigs,
        twInterval,
        duration,
        scanCtx,
        stats,
      });

      let skipReason = null;
      if (TCS.adMonitor?.isAdShowing?.()) {
        skipReason = 'ad-showing-mid-refinement';
      } else if (!stats.anyRefined && stats.evaluatedSegments === 0) {
        skipReason = `seek-timeout(rs=${videoEl.readyState},w=${videoEl.videoWidth},conn=${videoEl.isConnected})`;
      }

      return {
        refined: stats.anyRefined,
        reason: skipReason,
        offsetSeconds: segments[0].offset,
        peakSim: stats.bestPeakSim,
        confirmedAnchors: stats.totalConfirmed,
        confirmedSegments: stats.confirmedSegments,
        evaluatedSegments: stats.evaluatedSegments,
        testedSegments: stats.testedSegments,
      };
    } catch (err) {
      if (TCS.state.syncAbortId !== abortId) throw err;
      console.warn(`${LOG_PREFIX} Video refinement skipped:`, err.message);
      return { refined: false, peakSim: 0, reason: err.message };
    } finally {
      try {
        if (!TCS.adMonitor?.isAdShowing?.()) {
          videoEl.currentTime = originalTime;
          if (!wasPaused) videoEl.play().catch(() => {});
        }
      } catch {
      }
    }
  }

  function computeFinalSyncConfidence(baseConfidence, fine) {
    let matchConfidence = Number(baseConfidence) || 0;
    if (!fine) return matchConfidence;

    const evalSegs = fine.evaluatedSegments || 0;
    const testedSegs = fine.testedSegments || 1;
    const confirmedSegs = fine.confirmedSegments || 0;
    const hasSufficientBoostCoverage =
      testedSegs <= 2 ||
      confirmedSegs * 2 >= testedSegs ||
      (fine.confirmedAnchors || 0) >= testedSegs;
    const hasSufficientEvalCoverage =
      evalSegs <= 2 ||
      confirmedSegs * 2 >= evalSegs ||
      (fine.confirmedAnchors || 0) >= evalSegs;

    if (fine.refined && hasSufficientBoostCoverage) {
      matchConfidence = Math.max(
        matchConfidence,
        Math.min(99, Math.round((fine.peakSim || 0) * 100))
      );
    }

    if (
      !fine.reason &&
      ((evalSegs >= 1 && confirmedSegs === 0) ||
        (evalSegs >= 3 && !hasSufficientEvalCoverage))
    ) {
      const coverage = evalSegs > 0 ? confirmedSegs / evalSegs : 0;
      matchConfidence = Math.round(matchConfidence * (0.2 + 0.8 * coverage));
    }

    return matchConfidence;
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.refinement = {
    waitForSeekAndFrame,
    drawCroppedToHashCanvas,
    captureYoutubeTargetFrames,
    captureVideoFrameSignature,
    refineOffsetWithVideoScan,
    computeFinalSyncConfidence,
    findCoarseOffsetViaStoryboards,
    refineOffsetWithHLS,
  };
})();
