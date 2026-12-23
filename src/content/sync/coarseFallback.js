(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    LOG_PREFIX,
    SIG_GRID_W,
    SIG_GRID_H,
    TOP_CANDIDATES_TO_VERIFY,
    SPRITE_BATCH_SIZE,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const { sendBackgroundMessage, formatTimestamp, loadImageFromDataUrl } =
    TCS.utils;
  const { computeFrameSignature, compareSignatures } = TCS.sync.signature;
  const { waitForSeekAndFrame, drawCroppedToHashCanvas } =
    TCS.sync.videoSampler;

  async function findCoarseOffsetViaStoryboards(
    videoEl,
    targetFrames,
    vod,
    storyboard,
    effectiveInterval,
    abortId,
    onProgress
  ) {
    const { width, height, cols, rows, count, imageUrls } = storyboard;
    const framesPerSheet = cols * rows;

    const workCanvas = document.createElement('canvas');
    workCanvas.width = SIG_GRID_W;
    workCanvas.height = SIG_GRID_H;
    const ctx = workCanvas.getContext('2d', { willReadFrequently: true });

    const sbSignatures = [];
    let totalBytes = 0;
    let framesScanned = 0;
    const totalExpectedFrames = count || imageUrls.length * framesPerSheet;

    for (
      let batchStart = 0;
      batchStart < imageUrls.length;
      batchStart += SPRITE_BATCH_SIZE
    ) {
      if (TCS.state.syncAbortId !== abortId) {
        throw new Error(t('errorSyncCancelled', [], 'Sync cancelled.'));
      }

      const batchUrls = imageUrls.slice(
        batchStart,
        batchStart + SPRITE_BATCH_SIZE
      );
      const batchResults = await sendBackgroundMessage({
        type: 'FETCH_SPRITE_BATCH',
        urls: batchUrls,
      });

      for (let i = 0; i < batchResults.length; i++) {
        if (TCS.state.syncAbortId !== abortId) {
          throw new Error(t('errorSyncCancelled', [], 'Sync cancelled.'));
        }

        const sheetIndex = batchStart + i;
        const item = batchResults[i];
        if (!item || !item.dataUrl) continue;

        totalBytes += item.byteLength || 0;
        const spriteImg = await loadImageFromDataUrl(item.dataUrl);

        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const globalFrameIdx = sheetIndex * framesPerSheet + r * cols + c;
            if (count && globalFrameIdx >= count) break;

            const sx = c * width;
            const sy = r * height;
            if (
              sx + width > spriteImg.naturalWidth ||
              sy + height > spriteImg.naturalHeight
            ) {
              continue;
            }

            drawCroppedToHashCanvas(
              ctx,
              spriteImg,
              sx,
              sy,
              width,
              height,
              workCanvas.width,
              workCanvas.height
            );

            const frameData = ctx.getImageData(
              0,
              0,
              workCanvas.width,
              workCanvas.height
            );
            sbSignatures[globalFrameIdx] = computeFrameSignature(frameData);
            framesScanned += 1;
          }
        }

        const pct = Math.min(
          100,
          Math.round((framesScanned / Math.max(1, totalExpectedFrames)) * 100)
        );
        if (onProgress) {
          onProgress({
            framesScanned,
            totalExpectedFrames,
            pct,
            totalMb: (totalBytes / (1024 * 1024)).toFixed(2),
          });
        }
      }
    }

    if (framesScanned === 0) {
      throw new Error(
        t(
          'errorNoStoryboardFrames',
          [],
          'No storyboard frames could be analyzed.'
        )
      );
    }

    const allMatches = [];
    for (let idx = 0; idx < sbSignatures.length; idx++) {
      const sbSig = sbSignatures[idx];
      if (!sbSig || sbSig.avgLum < 6) continue;

      let localBestSim = -1;
      let localBestTime = targetFrames[0].captureTime;

      for (const tf of targetFrames) {
        const sim = compareSignatures(tf.sig, sbSig);
        if (sim > localBestSim) {
          localBestSim = sim;
          localBestTime = tf.captureTime;
        }
      }

      allMatches.push({
        idx,
        sampleTime: localBestTime,
        startOffset: Math.max(0, idx * effectiveInterval - localBestTime),
        singleSim: localBestSim,
      });
    }

    allMatches.sort((a, b) => b.singleSim - a.singleSim);

    const shortlist = [];
    for (const cand of allMatches) {
      if (shortlist.every((s) => Math.abs(s.idx - cand.idx) >= 2)) {
        shortlist.push(cand);
        if (shortlist.length >= TOP_CANDIDATES_TO_VERIFY) break;
      }
    }

    const duration = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
    const originalTime = videoEl.currentTime;
    const wasPaused = videoEl.paused;
    const verifiedCandidates = [];

    if (shortlist.length > 1 && duration > effectiveInterval + 10) {
      if (!wasPaused) videoEl.pause();
      try {
        for (const cand of shortlist) {
          if (TCS.state.syncAbortId !== abortId) {
            throw new Error(t('errorSyncCancelled', [], 'Sync cancelled.'));
          }

          let scoreSum = cand.singleSim;
          let checks = 1;
          const extraScores = [];

          for (const step of [1, 2]) {
            const nextSbIdx = cand.idx + step;
            const nextYtTime = cand.sampleTime + step * effectiveInterval;
            if (
              nextSbIdx < sbSignatures.length &&
              sbSignatures[nextSbIdx] &&
              nextYtTime < duration - 2 &&
              !TCS.adMonitor?.isAdShowing?.()
            ) {
              await waitForSeekAndFrame(videoEl, nextYtTime);
              if (TCS.adMonitor?.isAdShowing?.()) break;
              drawCroppedToHashCanvas(
                ctx,
                videoEl,
                0,
                0,
                videoEl.videoWidth,
                videoEl.videoHeight,
                workCanvas.width,
                workCanvas.height
              );
              const nextSig = computeFrameSignature(
                ctx.getImageData(0, 0, workCanvas.width, workCanvas.height)
              );
              const s = compareSignatures(nextSig, sbSignatures[nextSbIdx]);
              scoreSum += s;
              checks += 1;
              extraScores.push(Math.round(s * 100));
            }
          }

          verifiedCandidates.push({
            ...cand,
            verifiedSim: scoreSum / checks,
            checks,
            extraScores,
          });
        }
      } finally {
        if (!TCS.adMonitor?.isAdShowing?.()) {
          videoEl.currentTime = originalTime;
          if (!wasPaused) videoEl.play().catch(() => {});
        }
      }
    } else {
      for (const cand of shortlist) {
        verifiedCandidates.push({
          ...cand,
          verifiedSim: cand.singleSim,
          checks: 1,
          extraScores: [],
        });
      }
    }

    verifiedCandidates.sort((a, b) => b.verifiedSim - a.verifiedSim);
    const winner = verifiedCandidates[0];
    const confidence = Math.max(
      0,
      Math.min(100, Math.round(winner.verifiedSim * 100))
    );

    console.info(`${LOG_PREFIX} Sync diagnostics:`, {
      vodLengthSeconds: vod?.lengthSeconds,
      selectedTier: storyboard.quality,
      availableTiers: storyboard.availableTiers,
      storyboardCount: storyboard.count,
      rawInterval: storyboard.interval,
      effectiveInterval: Number(effectiveInterval.toFixed(4)),
      ytSamplesCaptured: targetFrames.map(
        (f) => `${f.captureTime}s (lum:${Math.round(f.sig.avgLum)})`
      ),
      bestFrameIndex: winner.idx,
      bestMatchedYtSample: `${winner.sampleTime}s`,
      calculatedStartOffset: formatTimestamp(winner.startOffset),
      confidence: `${confidence}%`,
      verifiedTopCandidates: verifiedCandidates.map((c) => ({
        frameIdx: c.idx,
        ytSample: `${c.sampleTime}s`,
        startOffset: formatTimestamp(c.startOffset),
        singleSim: `${Math.round(c.singleSim * 100)}%`,
        extraChecks: c.extraScores.map((s) => `${s}%`),
        finalScore: `${Math.round(c.verifiedSim * 100)}%`,
      })),
    });

    return {
      calculatedStartOffset: winner.startOffset,
      confidence,
      framesScanned,
      totalBytes,
    };
  }

  async function refineOffsetWithHLS(vodId, coarseOffsetSeconds, _targetHash) {
    try {
      const res = await sendBackgroundMessage({
        type: 'REFINE_OFFSET_HLS',
        vodId,
        coarseOffsetSeconds,
      });

      if (res && res.supported && typeof res.offsetSeconds === 'number') {
        return { offsetSeconds: res.offsetSeconds, refined: true };
      }
    } catch (err) {
      console.warn(`${LOG_PREFIX} HLS refinement fallback skipped:`, err.message);
    }

    return { offsetSeconds: coarseOffsetSeconds, refined: false };
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.coarseFallback = {
    findCoarseOffsetViaStoryboards,
    refineOffsetWithHLS,
  };
})();
