(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    SYNC_GLOBAL_STEP_SEC,
    SYNC_SEGMENT_PENALTY,
    SYNC_EVIDENCE_Z,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const { getCandidateTwIntervals } = TCS.sync.storyboard;
  const {
    buildSimilarityMatrix,
    buildZScoreMatrix,
    sampleMatrixRow,
    scanGlobalOffsets,
    pickDistinctPeaks,
  } = TCS.sync.similarityMatrix;
  const {
    collectSegmentEvidence,
    refineSegmentOffset,
    findCutBoundary,
    buildSegmentsFromPath,
    selectSegmentAnchors,
    collectEarlyOpeningCandidates,
  } = TCS.sync.segmentBuilder;

  function collectSparseCandidateOffsets(
    z,
    matrix,
    twInterval,
    ytInterval,
    globalPeaks,
    oMin,
    oMax
  ) {
    const { twLen, ytLen, twValid, ytValid } = matrix;
    const binSize = Math.max(4, Math.round(ytInterval * 0.6));
    const bins = new Map();

    for (let i = 0; i < twLen; i++) {
      if (!twValid[i]) continue;
      const twTime = i * twInterval;
      const rowOff = i * ytLen;
      for (let j = 0; j < ytLen; j++) {
        if (!ytValid[j]) continue;
        const zv = z[rowOff + j];
        if (!(zv >= SYNC_EVIDENCE_Z)) continue;
        const off = twTime - j * ytInterval;
        if (off < oMin || off > oMax) continue;
        const b = Math.round(off / binSize);
        for (let db = -1; db <= 1; db++) {
          const key = b + db;
          const w = db === 0 ? zv : zv * 0.5;
          let entry = bins.get(key);
          if (!entry) {
            entry = { weight: 0, weightedOff: 0, count: 0 };
            bins.set(key, entry);
          }
          entry.weight += w;
          entry.weightedOff += off * w;
          if (db === 0) entry.count += 1;
        }
      }
    }

    const ranked = [];
    for (const entry of bins.values()) {
      if (entry.count >= 1 && entry.weight >= 2.5) {
        ranked.push({
          offset: entry.weightedOff / entry.weight,
          weight: entry.weight,
        });
      }
    }
    ranked.sort((a, b) => b.weight - a.weight);

    const candidates = [];
    const addUnique = (off) => {
      const rounded = Math.round(off);
      if (candidates.every((c) => Math.abs(c - rounded) >= 4)) {
        candidates.push(rounded);
      }
    };

    for (const p of globalPeaks) addUnique(p.offset);
    for (const r of ranked) {
      addUnique(r.offset);
      if (candidates.length >= 80) break;
    }
    candidates.sort((a, b) => a - b);
    return candidates;
  }

  function viterbiSparseOffsetPath(
    z,
    matrix,
    twInterval,
    ytInterval,
    candidateOffsets,
    penalty
  ) {
    const { twLen, ytLen, twValid } = matrix;
    const M = candidateOffsets.length;
    if (M === 0) return new Float64Array(ytLen);
    if (M === 1) {
      const p = new Float64Array(ytLen);
      p.fill(candidateOffsets[0]);
      return p;
    }

    let V = new Float64Array(M);
    let Vn = new Float64Array(M);
    const E = new Float64Array(M);
    const jumpIdx = new Int16Array(ytLen * M);

    for (let j = 0; j < ytLen; j++) {
      E.fill(0);
      for (let m = 0; m < M; m++) {
        const o = candidateOffsets[m];
        const tLo = o + (j - 0.5) * ytInterval;
        const tHi = o + (j + 0.5) * ytInterval;
        const iLo = Math.max(0, Math.ceil(tLo / twInterval));
        const iHi = Math.min(twLen - 1, Math.floor(tHi / twInterval));
        for (let i = iLo; i <= iHi; i++) {
          if (!twValid[i]) continue;
          const pos = (i * twInterval - o) / ytInterval;
          if (pos < j - 0.5 || pos >= j + 0.5) continue;
          const v = sampleMatrixRow(z, ytLen, i, pos);
          if (!Number.isNaN(v)) E[m] += v;
        }
      }

      if (j === 0) {
        for (let m = 0; m < M; m++) {
          V[m] = E[m];
          jumpIdx[m] = -1;
        }
        continue;
      }

      let best = -Infinity;
      let bestM = 0;
      for (let m = 0; m < M; m++) {
        if (V[m] > best) {
          best = V[m];
          bestM = m;
        }
      }
      const jumpVal = best - penalty;
      const rowBase = j * M;
      for (let m = 0; m < M; m++) {
        if (jumpVal > V[m]) {
          Vn[m] = jumpVal + E[m];
          jumpIdx[rowBase + m] = bestM;
        } else {
          Vn[m] = V[m] + E[m];
          jumpIdx[rowBase + m] = -1;
        }
      }
      const tmp = V;
      V = Vn;
      Vn = tmp;
    }

    let m = 0;
    let best = -Infinity;
    for (let q = 0; q < M; q++) {
      if (V[q] > best) {
        best = V[q];
        m = q;
      }
    }
    const path = new Float64Array(ytLen);
    for (let j = ytLen - 1; j >= 0; j--) {
      path[j] = candidateOffsets[m];
      if (j > 0) {
        const prev = jumpIdx[j * M + m];
        if (prev >= 0) m = prev;
      }
    }
    return path;
  }

  function computeStoryboardConfidence(margin, strongMeanSim, strongRatio = 1) {
    const sepFactor = 1 / (1 + Math.exp(-(margin - 1.5) * 0.9));
    const baseSim = strongMeanSim > 0 ? strongMeanSim : 0.65;
    if (margin >= 2.5) {
      return Math.max(
        0,
        Math.min(95, Math.round((baseSim * 0.65 + sepFactor * 0.35) * 100))
      );
    }
    const coverageScale =
      strongRatio < 0.3 ? Math.max(0.5, strongRatio / 0.3) : 1;
    return Math.max(
      0,
      Math.min(
        90,
        Math.round(Math.min(baseSim, sepFactor) * coverageScale * 100)
      )
    );
  }

  function resolveCompetitorScore(peaks, segments, scan, ytInterval) {
    const unrelatedSep = Math.max(90, ytInterval * 9);
    const competitor = peaks.find(
      (p) =>
        p !== peaks[0] &&
        segments.every((s) => Math.abs(s.offset - p.offset) > unrelatedSep)
    );
    if (competitor) return competitor.score;

    let bestUnrelated = -Infinity;
    const { scores, oMin, step } = scan;
    for (let k = 0; k < scores.length; k++) {
      const sc = scores[k];
      if (!Number.isFinite(sc) || sc <= bestUnrelated) continue;
      const off = oMin + k * step;
      if (
        Math.abs(off - peaks[0].offset) > unrelatedSep &&
        segments.every((s) => Math.abs(s.offset - off) > unrelatedSep)
      ) {
        bestUnrelated = sc;
      }
    }
    if (Number.isFinite(bestUnrelated)) return bestUnrelated;
    if (peaks.length > 1) return peaks[peaks.length - 1].score;
    return 0;
  }

  function alignStoryboardsGlobal(
    ytSigs,
    ytInterval,
    twSigs,
    vod,
    twStoryboard
  ) {
    const matrix = buildSimilarityMatrix(twSigs, ytSigs);
    const z = buildZScoreMatrix(matrix);
    const ytMax = (matrix.ytLen - 1) * ytInterval;
    const vodDuration =
      Number(vod?.lengthSeconds) ||
      matrix.twLen * (Number(twStoryboard.interval) || 10);
    const intervalCandidates = getCandidateTwIntervals(vod, twStoryboard);

    let bestRun = null;
    for (const twInterval of intervalCandidates) {
      const oMin = -Math.min(ytMax * 0.5, 1800);
      const oMax = vodDuration;
      const scan = scanGlobalOffsets(
        z,
        matrix,
        twInterval,
        ytInterval,
        oMin,
        oMax,
        SYNC_GLOBAL_STEP_SEC
      );
      const peaks = pickDistinctPeaks(scan, 6, Math.max(25, ytInterval * 2.5));
      if (peaks.length === 0) continue;
      if (
        !bestRun ||
        (peaks[0].score > bestRun.peaks[0].score * 1.05 &&
          peaks[0].score > bestRun.peaks[0].score + 0.5)
      ) {
        bestRun = { twInterval, peaks, scan };
      }
    }

    if (!bestRun) {
      throw new Error(
        t(
          'errorAlignStoryboards',
          [],
          'Could not align YouTube and Twitch storyboards.'
        )
      );
    }

    const { twInterval, peaks } = bestRun;
    const globalOffset = peaks[0].offset;

    const dpMin = -Math.min(ytMax, 1800);
    const candidateOffsets = collectSparseCandidateOffsets(
      z,
      matrix,
      twInterval,
      ytInterval,
      peaks,
      dpMin,
      vodDuration
    );
    const path = viterbiSparseOffsetPath(
      z,
      matrix,
      twInterval,
      ytInterval,
      candidateOffsets,
      SYNC_SEGMENT_PENALTY
    );
    const runs = buildSegmentsFromPath(
      path,
      z,
      matrix,
      ytSigs,
      twInterval,
      ytInterval,
      globalOffset
    );

    const segments = runs.map((r, idx) => {
      const strongEv = (r.evidence || []).filter((e) => e.z >= SYNC_EVIDENCE_Z);
      const firstStrongYt = strongEv.length
        ? Math.max(0, Math.round(Math.min(...strongEv.map((e) => e.pos)) * ytInterval))
        : null;
      const lastStrongYt = strongEv.length
        ? Math.max(0, Math.round(Math.max(...strongEv.map((e) => e.pos)) * ytInterval))
        : null;
      return {
        ytStart: idx === 0 ? 0 : r.jStart * ytInterval - ytInterval / 2,
        ytEnd: idx === runs.length - 1 ? Infinity : (r.jEnd + 0.5) * ytInterval,
        offset: Math.round(r.offset * 10) / 10,
        strongFrames: r.strong,
        sumZ: Math.round(r.sumZ * 10) / 10,
        meanSim: r.meanSim || 0,
        firstStrongYt,
        lastStrongYt,
        anchors: selectSegmentAnchors(r.evidence, twInterval, r.offset, ytMax, 3),
      };
    });

    const competitorScore = resolveCompetitorScore(
      peaks,
      segments,
      bestRun.scan,
      ytInterval
    );
    const margin = peaks[0].score - competitorScore;
    const primarySeg = segments.reduce(
      (a, b) => (b.sumZ > a.sumZ ? b : a),
      segments[0]
    );
    const totalStrongFrames = segments.reduce(
      (acc, s) => acc + (s.strongFrames || 0),
      0
    );
    const strongRatio =
      peaks[0].validCount >= 10
        ? totalStrongFrames / peaks[0].validCount
        : 1;
    const confidence = computeStoryboardConfidence(
      margin,
      primarySeg.meanSim,
      strongRatio
    );

    const earlyCandidates =
      segments.length > 0
        ? collectEarlyOpeningCandidates(
            z,
            matrix,
            twInterval,
            ytInterval,
            segments[0].offset
          )
        : [];

    return {
      twInterval,
      winner: {
        offset: segments[0].offset,
        meanSim: primarySeg.meanSim || 0,
        validCount: peaks[0].validCount,
        bestPairIdx: primarySeg.anchors[0]?.twIdx ?? -1,
        score: peaks[0].score,
      },
      segments,
      distinctTop: peaks,
      earlyCandidates,
      confidence,
      margin,
    };
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.alignment = {
    buildSimilarityMatrix,
    buildZScoreMatrix,
    sampleMatrixRow,
    scanGlobalOffsets,
    pickDistinctPeaks,
    collectSparseCandidateOffsets,
    viterbiSparseOffsetPath,
    collectSegmentEvidence,
    refineSegmentOffset,
    findCutBoundary,
    buildSegmentsFromPath,
    selectSegmentAnchors,
    computeStoryboardConfidence,
    alignStoryboardsGlobal,
  };
})();
