(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { compareSignatures } = TCS.sync.signature;

  function findNextValidTwIdx(
    startIdx,
    dir,
    limitYt,
    offsetSec,
    twSigs,
    twInterval
  ) {
    for (let k = startIdx; k >= 0 && k < twSigs.length; k += dir) {
      const yt = k * twInterval - offsetSec;
      if (dir > 0 && yt > limitYt) break;
      if (dir < 0 && yt < limitYt) break;
      if (twSigs[k] && twSigs[k].avgLum >= 8) {
        return k;
      }
    }
    return -1;
  }

  async function probeTwFrameAt(twIdx, offsetSec, ctx) {
    const { twSigs, twInterval, duration, getVideoSigAt } = ctx;
    if (twIdx < 0 || twIdx >= twSigs.length) return null;
    const twSig = twSigs[twIdx];
    if (!twSig || twSig.avgLum < 8) return null;
    const probeYt = twIdx * twInterval - offsetSec;
    if (probeYt < 3 || probeYt > duration - 3) return null;

    const sig = await getVideoSigAt(probeYt);
    let sim = sig ? compareSignatures(sig, twSig) : 0;
    if (sim >= 0.65 && sim < 0.78) {
      for (const d of [-1, 1]) {
        const s2 = await getVideoSigAt(probeYt + d);
        if (s2) {
          sim = Math.max(sim, compareSignatures(s2, twSig));
        }
      }
    }
    return { twIdx, probeYt, sim, matched: sim >= 0.78 };
  }

  async function tightenWithInterleavedFrames(
    loYt,
    hiYt,
    otherOffset,
    isOtherPrev,
    ctx
  ) {
    const { twSigs, twInterval, deadline } = ctx;
    let lo = loYt;
    let hi = hiYt;
    const kStart = Math.max(0, Math.ceil((otherOffset + lo + 2) / twInterval));
    let probes = 0;
    for (let k = kStart; k < twSigs.length && probes < 2; k++) {
      if (Date.now() >= deadline - 1500) break;
      const yt = k * twInterval - otherOffset;
      if (yt >= hi - 2) break;
      if (!twSigs[k] || twSigs[k].avgLum < 8) continue;
      probes += 1;
      const r = await probeTwFrameAt(k, otherOffset, ctx);
      if (!r) continue;
      if (isOtherPrev) {
        if (r.matched) lo = Math.max(lo, r.probeYt);
        else hi = Math.min(hi, r.probeYt);
      } else {
        if (r.matched) hi = Math.min(hi, r.probeYt);
        else lo = Math.max(lo, r.probeYt);
      }
    }
    return { lo, hi };
  }

  async function refineSingleCutBoundary(prev, cur, ctx) {
    const { twSigs, twInterval, duration, deadline } = ctx;
    const cutYt = prev.ytEnd;
    if (!Number.isFinite(cutYt)) return;

    const minBound = Math.max((Number(prev.ytStart) || 0) + 5, 5);
    const maxBound = Math.min(
      Number.isFinite(cur.ytEnd) ? cur.ytEnd - 5 : duration - 5,
      duration - 5
    );
    if (maxBound - minBound < 20) return;

    const kCur0 = findNextValidTwIdx(
      Math.ceil((cur.offset + cutYt + 2) / twInterval),
      1,
      maxBound,
      cur.offset,
      twSigs,
      twInterval
    );
    const kPrev0 = findNextValidTwIdx(
      Math.floor((prev.offset + cutYt - 2) / twInterval),
      -1,
      minBound,
      prev.offset,
      twSigs,
      twInterval
    );

    const cur0 =
      kCur0 >= 0 ? await probeTwFrameAt(kCur0, cur.offset, ctx) : null;
    if (Date.now() >= deadline - 1500) return;
    const prev0 =
      kPrev0 >= 0 ? await probeTwFrameAt(kPrev0, prev.offset, ctx) : null;

    const curOk = cur0 ? cur0.matched : true;
    const prevOk = prev0 ? prev0.matched : true;
    if (curOk && prevOk) return;

    let loYt = null;
    let hiYt = null;

    if (cur0 && !cur0.matched && prevOk) {
      // Boundary is too early: walk cur frames forward until cur matches
      loYt = cur0.probeYt;
      let probes = 0;
      for (let k = kCur0 + 1; k < twSigs.length && probes < 4; k++) {
        if (Date.now() >= deadline - 1500) break;
        const yt = k * twInterval - cur.offset;
        if (yt > maxBound) break;
        if (!twSigs[k] || twSigs[k].avgLum < 8) continue;
        probes += 1;
        const r = await probeTwFrameAt(k, cur.offset, ctx);
        if (!r) continue;
        if (r.matched) {
          hiYt = r.probeYt;
          break;
        }
        loYt = r.probeYt;
      }
      if (hiYt !== null) {
        const tightened = await tightenWithInterleavedFrames(
          loYt,
          hiYt,
          prev.offset,
          true,
          ctx
        );
        loYt = tightened.lo;
        hiYt = tightened.hi;
      }
    } else if (prev0 && !prev0.matched && curOk) {
      // Boundary is too late: walk prev frames backward until prev matches
      hiYt = prev0.probeYt;
      let probes = 0;
      for (let k = kPrev0 - 1; k >= 0 && probes < 4; k--) {
        if (Date.now() >= deadline - 1500) break;
        const yt = k * twInterval - prev.offset;
        if (yt < minBound) break;
        if (!twSigs[k] || twSigs[k].avgLum < 8) continue;
        probes += 1;
        const r = await probeTwFrameAt(k, prev.offset, ctx);
        if (!r) continue;
        if (r.matched) {
          loYt = r.probeYt;
          break;
        }
        hiYt = r.probeYt;
      }
      if (loYt !== null) {
        const tightened = await tightenWithInterleavedFrames(
          loYt,
          hiYt,
          cur.offset,
          false,
          ctx
        );
        loYt = tightened.lo;
        hiYt = tightened.hi;
      }
    }

    if (loYt === null || hiYt === null || hiYt <= loYt) return;

    const newCutYt = Math.max(
      Math.round(minBound),
      Math.min(Math.round(maxBound), Math.round((loYt + hiYt) * 0.5))
    );
    if (Math.abs(newCutYt - cutYt) >= 5) {
      prev.ytEnd = newCutYt;
      cur.ytStart = newCutYt;
    }
  }

  async function refineSegmentCutBoundaries({
    segments,
    confirmedSegMap,
    twSigs,
    twInterval,
    duration,
    deadline,
    scanCtx,
  }) {
    if (!Array.isArray(segments) || segments.length < 2) return;
    const ctx = {
      twSigs,
      twInterval,
      duration,
      deadline,
      getVideoSigAt: scanCtx.getVideoSigAt,
    };

    for (let i = 1; i < segments.length; i++) {
      if (Date.now() >= deadline - 2500) break;
      const prev = segments[i - 1];
      const cur = segments[i];
      if (!confirmedSegMap.has(prev) || !confirmedSegMap.has(cur)) continue;
      await refineSingleCutBoundary(prev, cur, ctx);
    }
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.cutBoundaryRefinement = {
    refineSegmentCutBoundaries,
  };
})();
