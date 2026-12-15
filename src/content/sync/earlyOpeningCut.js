(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { compareSignatures } = TCS.sync.signature;

  async function locateOpeningCutBoundary({
    firstSeg,
    firstConfirmedYt,
    checkedOpenTwIdx,
    lastEarlyYt,
    twSigs,
    twInterval,
    duration,
    deadline,
    getVideoSigAt,
  }) {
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

    while (kHi - kLo > 1 && probes < 5 && Date.now() < deadline - 1500) {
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
    const upperBoundYt = Math.min(hiCapYt, kHi * twInterval - firstSeg.offset);
    const cutYt = Math.max(
      Math.round(lastEarlyYt + 2),
      Math.min(
        Math.round(firstSegEnd - 5),
        Math.round((lowerBoundYt + upperBoundYt) * 0.5)
      )
    );
    return { cutYt, firstSegEnd };
  }

  async function tryRecoverEarlyOpeningCut({
    segments,
    aligned,
    confirmedSegMap,
    twSigs,
    twInterval,
    duration,
    deadline,
    scanCtx,
    stats,
  }) {
    const firstSeg = segments[0];
    if (
      !firstSeg ||
      firstSeg.ytStart !== 0 ||
      firstSeg.offset <= 30 ||
      !Array.isArray(aligned.earlyCandidates) ||
      aligned.earlyCandidates.length === 0 ||
      Date.now() >= deadline - 4000
    ) {
      return;
    }

    const { getVideoSigAt, scanAnchor, refineSingleOffset } = scanCtx;
    const firstConfirmedRes = confirmedSegMap.get(firstSeg);
    const firstConfirmedYt =
      firstConfirmedRes?.results
        ?.filter((r) => r.bestSim >= 0.78)
        ?.reduce((minT, r) => Math.min(minT, r.bestYt), Infinity) ?? Infinity;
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

    if (openingMatchesMain || checkedOpenTwIdx < 0) return;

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
      const earlyRes = await refineSingleOffset(cand.offset, earlyAnchors, 8);
      if (earlyRes && earlyRes.confirmed) {
        const lastEarlyYt = earlyRes.results
          .filter((r) => r.bestSim >= 0.78)
          .reduce((m, r) => Math.max(m, r.bestYt), 5);
        const { cutYt, firstSegEnd } = await locateOpeningCutBoundary({
          firstSeg,
          firstConfirmedYt,
          checkedOpenTwIdx,
          lastEarlyYt,
          twSigs,
          twInterval,
          duration,
          deadline,
          getVideoSigAt,
        });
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
          stats.anyRefined = true;
          stats.bestPeakSim = Math.max(stats.bestPeakSim, earlyRes.peakSim);
          stats.totalConfirmed += earlyRes.confirmedCount;
          stats.confirmedSegments += 1;
          stats.evaluatedSegments += 1;
          stats.testedSegments += 1;
        }
        break;
      }
    }
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.earlyOpeningCut = {
    locateOpeningCutBoundary,
    tryRecoverEarlyOpeningCut,
  };
})();
