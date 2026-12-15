(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    LOG_PREFIX,
    SIG_GRID_W,
    SIG_GRID_H,
    TARGET_CAPTURE_SECOND,
    MAX_SAMPLE_FRAMES,
    TOP_CANDIDATES_TO_VERIFY,
    EDGE_CROP_RATIO,
    VIDEO_SAMPLE_W,
    VIDEO_SAMPLE_H,
    SPRITE_BATCH_SIZE,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const { sendBackgroundMessage, formatTimestamp, loadImageFromDataUrl } =
    TCS.utils;
  const {
    computeFrameSignature,
    computeSignatureFromRgba,
    compareSignatures,
  } = TCS.sync.signature;

  function waitForSeekAndFrame(videoEl, targetTime, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(
            new Error(
              t(
                'errorSeekTimeout',
                [],
                'Timed out waiting for YouTube player to load frame at 00:05.'
              )
            )
          );
        }
      }, timeoutMs);

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        if (typeof videoEl.requestVideoFrameCallback === 'function') {
          let rvfcDone = false;
          const fallback = setTimeout(() => {
            if (!rvfcDone) {
              rvfcDone = true;
              resolve();
            }
          }, 180);
          videoEl.requestVideoFrameCallback(() => {
            if (!rvfcDone) {
              rvfcDone = true;
              clearTimeout(fallback);
              resolve();
            }
          });
        } else {
          setTimeout(() => requestAnimationFrame(() => resolve()), 120);
        }
      };

      const onSeeked = () => {
        if (videoEl.readyState >= 2) {
          finish();
        } else {
          videoEl.addEventListener('loadeddata', finish, { once: true });
          videoEl.addEventListener('canplay', finish, { once: true });
          videoEl.addEventListener('canplaythrough', finish, { once: true });
        }
      };

      const cleanup = () => {
        videoEl.removeEventListener('seeked', onSeeked);
        videoEl.removeEventListener('loadeddata', finish);
        videoEl.removeEventListener('canplay', finish);
        videoEl.removeEventListener('canplaythrough', finish);
      };

      if (!videoEl.isConnected) {
        reject(new Error('Video element disconnected.'));
        return;
      }

      if (
        Math.abs(videoEl.currentTime - targetTime) < 0.2 &&
        videoEl.readyState >= 2
      ) {
        finish();
        return;
      }

      videoEl.addEventListener('seeked', onSeeked, { once: true });
      videoEl.currentTime = targetTime;
    });
  }

  function drawCroppedToHashCanvas(ctx, source, sx, sy, sw, sh, dstW, dstH) {
    const padX = sw * EDGE_CROP_RATIO;
    const padY = sh * EDGE_CROP_RATIO;
    ctx.drawImage(
      source,
      sx + padX,
      sy + padY,
      Math.max(1, sw - padX * 2),
      Math.max(1, sh - padY * 2),
      0,
      0,
      dstW,
      dstH
    );
  }

  async function captureYoutubeTargetFrames(videoEl, effectiveInterval) {
    const playerContainer = document.querySelector('.html5-video-player');
    if (playerContainer && playerContainer.classList.contains('ad-showing')) {
      throw new Error(
        t(
          'errorAdShowing',
          [],
          'An ad is playing on YouTube. Wait or skip the ad and try again.'
        )
      );
    }

    if (!videoEl || videoEl.readyState < 1 || !videoEl.videoWidth) {
      throw new Error(
        t('errorPlayerNotReady', [], 'YouTube video player is not ready yet.')
      );
    }

    const originalTime = videoEl.currentTime;
    const wasPaused = videoEl.paused;
    const duration = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;

    const baseTime =
      duration > 0 && duration < TARGET_CAPTURE_SECOND + 1
        ? Math.max(0, duration / 2)
        : TARGET_CAPTURE_SECOND;

    const maxSpan = Math.max(
      0,
      Math.min(effectiveInterval * 1.05, duration - baseTime - 2)
    );
    const sampleCount =
      maxSpan < 10
        ? 1
        : Math.min(MAX_SAMPLE_FRAMES, Math.max(3, Math.ceil(maxSpan / 12) + 1));

    const sampleTimes = [];
    if (sampleCount === 1) {
      sampleTimes.push(baseTime);
    } else {
      const step = maxSpan / (sampleCount - 1);
      for (let i = 0; i < sampleCount; i++) {
        sampleTimes.push(Math.round((baseTime + i * step) * 10) / 10);
      }
    }

    if (!wasPaused) {
      videoEl.pause();
    }

    const canvas = document.createElement('canvas');
    canvas.width = SIG_GRID_W;
    canvas.height = SIG_GRID_H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const frames = [];
    try {
      for (const timePoint of sampleTimes) {
        await waitForSeekAndFrame(videoEl, timePoint);
        drawCroppedToHashCanvas(
          ctx,
          videoEl,
          0,
          0,
          videoEl.videoWidth,
          videoEl.videoHeight,
          canvas.width,
          canvas.height
        );
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const sig = computeFrameSignature(imageData);
        frames.push({ captureTime: timePoint, sig });
      }
    } finally {
      videoEl.currentTime = originalTime;
      if (!wasPaused) {
        videoEl.play().catch(() => {});
      }
    }

    const nonBlack = frames.filter((f) => f.sig.avgLum >= 8);
    return nonBlack.length > 0 ? nonBlack : frames;
  }

  function captureVideoFrameSignature(ctx, videoEl) {
    ctx.drawImage(videoEl, 0, 0, VIDEO_SAMPLE_W, VIDEO_SAMPLE_H);
    const pixels = ctx.getImageData(0, 0, VIDEO_SAMPLE_W, VIDEO_SAMPLE_H).data;
    return computeSignatureFromRgba(
      pixels,
      VIDEO_SAMPLE_W,
      VIDEO_SAMPLE_H,
      0,
      0,
      VIDEO_SAMPLE_W,
      VIDEO_SAMPLE_H
    );
  }

  function isAdShowing() {
    const playerContainer = document.querySelector('.html5-video-player');
    return Boolean(
      playerContainer && playerContainer.classList.contains('ad-showing')
    );
  }

  function resolveActiveVideoEl(videoEl) {
    if (videoEl && videoEl.isConnected) return videoEl;
    return document.querySelector('video.html5-main-video') || videoEl || null;
  }

  function waitForVideoMetadataReady(videoEl, abortId, timeoutMs = 6000) {
    const inspect = (allowMetadataOnly = false) => {
      if (TCS.state.syncAbortId !== abortId) {
        return { status: 'aborted' };
      }
      if (isAdShowing()) {
        return { status: 'ad-showing' };
      }
      const el = resolveActiveVideoEl(videoEl);
      const duration = Number.isFinite(el?.duration) ? el.duration : 0;
      const minReadyState = allowMetadataOnly ? 1 : 2;
      if (el && el.readyState >= minReadyState && el.videoWidth > 0 && duration > 0) {
        if (duration < 15) {
          return { status: 'video-too-short', videoEl: el };
        }
        return { status: 'ready', videoEl: el };
      }
      return { status: 'pending', videoEl: el };
    };

    const initial = inspect(false);
    if (initial.status !== 'pending') {
      return Promise.resolve(initial);
    }

    return new Promise((resolve) => {
      let settled = false;
      let listenedEl = initial.videoEl;
      const events = [
        'loadedmetadata',
        'loadeddata',
        'canplay',
        'canplaythrough',
        'durationchange',
        'resize',
      ];

      const detach = (el) => {
        if (!el) return;
        for (const ev of events) {
          el.removeEventListener(ev, check);
        }
      };

      const attach = (el) => {
        if (!el) return;
        for (const ev of events) {
          el.addEventListener(ev, check);
        }
      };

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(poll);
        detach(listenedEl);
        resolve(result);
      };

      const check = () => {
        const res = inspect();
        if (res.status !== 'pending') {
          finish(res);
          return;
        }
        if (res.videoEl !== listenedEl) {
          detach(listenedEl);
          listenedEl = res.videoEl;
          attach(listenedEl);
        }
      };

      attach(listenedEl);
      const poll = setInterval(check, 150);
      const timer = setTimeout(() => {
        const res = inspect(true);
        if (res.status === 'pending') {
          const el = res.videoEl;
          const diag = el
            ? `rs=${el.readyState},w=${el.videoWidth},d=${Number.isFinite(el.duration) ? Math.round(el.duration) : el.duration},p=${el.paused}`
            : 'no-el';
          finish({
            status: `video-not-ready(${diag})`,
            videoEl: el,
          });
        } else {
          finish(res);
        }
      }, timeoutMs);
    });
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

    const canvas = document.createElement('canvas');
    canvas.width = VIDEO_SAMPLE_W;
    canvas.height = VIDEO_SAMPLE_H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const deadline = Date.now() + 30000;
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
      try {
        await waitForSeekAndFrame(videoEl, timeSec, 4500);
      } catch (seekErr) {
        if (TCS.state.syncAbortId !== abortId) throw seekErr;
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
        offsetSeconds: Math.max(0, Math.round(medianOffset)),
        peakSim: medianSim,
        confirmedCount: consistent.length,
        results,
      };
    };

    try {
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

      let anyRefined = false;
      let bestPeakSim = 0;
      let totalConfirmed = 0;
      let confirmedSegments = 0;
      let evaluatedSegments = 0;
      let testedSegments = segsToRefine.length;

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

      const confirmedSegMap = new Map();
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
            const simTolerance = isAdjConfirmed && Math.abs(seg.offset - adj.offset) <= 30 ? -0.03 : 0;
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
          evaluatedSegments += 1;
        }
        if (res && res.confirmed) {
          seg.offset = res.offsetSeconds;
          confirmedSegMap.set(seg, res);
          anyRefined = true;
          bestPeakSim = Math.max(bestPeakSim, res.peakSim);
          totalConfirmed += res.confirmedCount;
          confirmedSegments += 1;
        }
      }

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
                ? Math.max(0, Math.round(mergedOffset))
                : Math.max(0, Math.round(mergedOffset * 10) / 10);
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

      const firstSeg = segments[0];
      if (
        firstSeg &&
        firstSeg.ytStart === 0 &&
        firstSeg.offset > 30 &&
        Array.isArray(aligned.earlyCandidates) &&
        aligned.earlyCandidates.length > 0 &&
        Date.now() < deadline - 4000
      ) {
        const firstConfirmedRes = confirmedSegMap.get(firstSeg);
        const firstConfirmedYt =
          firstConfirmedRes?.results
            ?.filter((r) => r.bestSim >= 0.78)
            ?.reduce((minT, r) => Math.min(minT, r.bestYt), Infinity) ??
          Infinity;
        const maxOpenCheckYt = Math.min(240, firstConfirmedYt - 15, duration - 5);
        let openingMatchesMain = maxOpenCheckYt < 8;
        let checkedOpenTwIdx = -1;

        if (!openingMatchesMain) {
          let twIdx0 = Math.max(0, Math.ceil((firstSeg.offset + 5) / twInterval));
          while (twIdx0 < twSigs.length) {
            const estYt = twIdx0 * twInterval - firstSeg.offset;
            if (estYt > maxOpenCheckYt) break;
            if (twSigs[twIdx0] && twSigs[twIdx0].avgLum >= 8) {
              checkedOpenTwIdx = twIdx0;
              const already = firstConfirmedRes?.results?.find(
                (r) => r.twIdx === twIdx0 && r.bestSim >= 0.78
              );
              if (already) {
                openingMatchesMain = true;
              } else {
                const quickSig = await getVideoSigAt(estYt);
                if (
                  quickSig &&
                  compareSignatures(quickSig, twSigs[twIdx0]) >= 0.82
                ) {
                  openingMatchesMain = true;
                } else {
                  const openCheck = await scanAnchor(twIdx0, estYt, 3, 1);
                  if (openCheck && openCheck.bestSim >= 0.78) {
                    openingMatchesMain = true;
                  }
                }
              }
              break;
            }
            twIdx0 += 1;
          }
        }

        if (!openingMatchesMain && checkedOpenTwIdx >= 0) {
          for (const cand of aligned.earlyCandidates) {
            if (Date.now() >= deadline - 2000) break;
            if (cand.offset >= firstSeg.offset - 30) continue;
            const earlyAnchorMap = new Map();
            for (const a of cand.anchors || []) {
              earlyAnchorMap.set(a.twIdx, a);
            }
            const firstEarlyTw = Math.max(
              0,
              Math.ceil((cand.offset + 3) / twInterval)
            );
            for (
              let k = firstEarlyTw;
              k < twSigs.length && earlyAnchorMap.size < 3;
              k++
            ) {
              const estYt = k * twInterval - cand.offset;
              if (estYt > 360 || estYt > duration - 5) break;
              if (
                !earlyAnchorMap.has(k) &&
                twSigs[k] &&
                twSigs[k].avgLum >= 8 &&
                estYt >= 3
              ) {
                earlyAnchorMap.set(k, { twIdx: k, estYtTime: estYt, z: 1.5 });
              }
            }
            const earlyAnchors = Array.from(earlyAnchorMap.values())
              .sort((a, b) => a.estYtTime - b.estYtTime)
              .slice(0, 3);
            const earlyRes = await refineSingleOffset(
              cand.offset,
              earlyAnchors,
              8
            );
            if (earlyRes && earlyRes.confirmed) {
              const lastEarlyYt = earlyRes.results
                .filter((r) => r.bestSim >= 0.78)
                .reduce((m, r) => Math.max(m, r.bestYt), 5);
              const firstSegEnd = Number.isFinite(firstSeg.ytEnd)
                ? firstSeg.ytEnd
                : duration;
              const hiCapYt = Number.isFinite(firstConfirmedYt)
                ? Math.min(firstConfirmedYt, firstSegEnd - 5)
                : Math.min(duration - 5, firstSegEnd - 5);
              let kLo = Math.max(
                checkedOpenTwIdx,
                Math.floor((firstSeg.offset + lastEarlyYt) / twInterval)
              );
              let kHi = Math.min(
                twSigs.length - 1,
                Math.ceil((firstSeg.offset + hiCapYt) / twInterval)
              );
              let probes = 0;
              while (
                kHi - kLo > 1 &&
                probes < 5 &&
                Date.now() < deadline - 1500
              ) {
                let kMid = Math.floor((kLo + kHi) / 2);
                if (!twSigs[kMid] || twSigs[kMid].avgLum < 8) {
                  let found = -1;
                  for (let d = 1; d < kHi - kLo; d++) {
                    if (
                      kMid + d < kHi &&
                      twSigs[kMid + d] &&
                      twSigs[kMid + d].avgLum >= 8
                    ) {
                      found = kMid + d;
                      break;
                    }
                    if (
                      kMid - d > kLo &&
                      twSigs[kMid - d] &&
                      twSigs[kMid - d].avgLum >= 8
                    ) {
                      found = kMid - d;
                      break;
                    }
                  }
                  if (found < 0) break;
                  kMid = found;
                }
                const probeYt = kMid * twInterval - firstSeg.offset;
                if (probeYt <= lastEarlyYt + 2) {
                  kLo = kMid;
                  continue;
                }
                if (probeYt >= hiCapYt - 2) {
                  kHi = kMid;
                  continue;
                }
                probes += 1;
                const sig = await getVideoSigAt(probeYt);
                let sim = sig ? compareSignatures(sig, twSigs[kMid]) : 0;
                if (sim >= 0.65 && sim < 0.78) {
                  for (const d of [-1, 1]) {
                    const s2 = await getVideoSigAt(probeYt + d);
                    if (s2) {
                      sim = Math.max(sim, compareSignatures(s2, twSigs[kMid]));
                    }
                  }
                }
                if (sim >= 0.78) {
                  kHi = kMid;
                } else {
                  kLo = kMid;
                }
              }
              const lowerBoundYt = Math.max(
                lastEarlyYt,
                kLo * twInterval - firstSeg.offset
              );
              const upperBoundYt = Math.min(
                hiCapYt,
                kHi * twInterval - firstSeg.offset
              );
              const cutYt = Math.max(
                Math.round(lastEarlyYt + 2),
                Math.min(
                  Math.round(firstSegEnd - 5),
                  Math.round((lowerBoundYt + upperBoundYt) * 0.5)
                )
              );
              if (cutYt > 5 && cutYt < firstSegEnd - 5) {
                const earlySeg = {
                  ytStart: 0,
                  ytEnd: cutYt,
                  offset: earlyRes.offsetSeconds,
                  strongFrames: earlyRes.confirmedCount,
                  sumZ: Math.round(earlyRes.confirmedCount * 3 * 10) / 10,
                  meanSim: earlyRes.peakSim,
                  anchors: cand.anchors,
                };
                firstSeg.ytStart = cutYt;
                segments.unshift(earlySeg);
                anyRefined = true;
                bestPeakSim = Math.max(bestPeakSim, earlyRes.peakSim);
                totalConfirmed += earlyRes.confirmedCount;
                confirmedSegments += 1;
                evaluatedSegments += 1;
                testedSegments += 1;
              }
              break;
            }
          }
        }
      }

      if (
        !anyRefined &&
        segments.length === 1 &&
        Array.isArray(aligned.distinctTop)
      ) {
        const altPeaks = aligned.distinctTop
          .filter((p) => Math.abs(p.offset - segments[0].offset) >= 25)
          .slice(0, 2);

        for (const alt of altPeaks) {
          const altAnchors = [];
          const stepTw = Math.max(1, Math.floor(duration / twInterval / 4));
          const firstTw = Math.max(
            0,
            Math.ceil((alt.offset + 15) / twInterval)
          );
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
          const res = await refineSingleOffset(alt.offset, altAnchors);
          if (res && res.confirmed && res.confirmedCount >= 2) {
            segments[0].offset = res.offsetSeconds;
            anyRefined = true;
            bestPeakSim = res.peakSim;
            totalConfirmed = res.confirmedCount;
            confirmedSegments = 1;
            break;
          }
        }
      }

      let skipReason = null;
      if (!anyRefined && evaluatedSegments === 0) {
        skipReason = `seek-timeout(rs=${videoEl.readyState},w=${videoEl.videoWidth},conn=${videoEl.isConnected})`;
      }

      return {
        refined: anyRefined,
        reason: skipReason,
        offsetSeconds: segments[0].offset,
        peakSim: bestPeakSim,
        confirmedAnchors: totalConfirmed,
        confirmedSegments,
        evaluatedSegments,
        testedSegments,
      };
    } catch (err) {
      if (TCS.state.syncAbortId !== abortId) throw err;
      console.warn(`${LOG_PREFIX} Video refinement skipped:`, err.message);
      return { refined: false, peakSim: 0, reason: err.message };
    } finally {
      try {
        videoEl.currentTime = originalTime;
        if (!wasPaused) videoEl.play().catch(() => {});
      } catch {
      }
    }
  }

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
              nextYtTime < duration - 2
            ) {
              await waitForSeekAndFrame(videoEl, nextYtTime);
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
        videoEl.currentTime = originalTime;
        if (!wasPaused) videoEl.play().catch(() => {});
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
  TCS.sync.refinement = {
    waitForSeekAndFrame,
    drawCroppedToHashCanvas,
    captureYoutubeTargetFrames,
    captureVideoFrameSignature,
    refineOffsetWithVideoScan,
    findCoarseOffsetViaStoryboards,
    refineOffsetWithHLS,
  };
})();
