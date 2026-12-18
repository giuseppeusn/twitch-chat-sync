(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    SYNC_SEGMENT_PENALTY,
    SYNC_MIN_SEGMENT_EVIDENCE,
    SYNC_EVIDENCE_Z,
  } = TCS.constants;
  const { compareSignatures } = TCS.sync.signature;
  const { sampleMatrixRow } = TCS.sync.similarityMatrix;

  function collectSegmentEvidence(
    z,
    matrix,
    twInterval,
    ytInterval,
    offset,
    jStart,
    jEnd
  ) {
    const { twLen, ytLen, twValid } = matrix;
    const items = [];
    for (let i = 0; i < twLen; i++) {
      if (!twValid[i]) continue;
      const pos = (i * twInterval - offset) / ytInterval;
      if (pos < jStart - 0.5 || pos >= jEnd + 0.5) continue;
      const v = sampleMatrixRow(z, ytLen, i, pos);
      if (Number.isNaN(v)) continue;
      items.push({ i, pos, z: v });
    }
    return items;
  }

  function refineSegmentOffset(
    matrix,
    z,
    twInterval,
    ytInterval,
    offset,
    evidence
  ) {
    const { sim, ytLen, ytValid } = matrix;
    const samples = [];
    for (const ev of evidence) {
      if (ev.z < SYNC_EVIDENCE_Z) continue;
      const center = Math.round(ev.pos);
      let bj = -1;
      let bs = -Infinity;
      for (let j = center - 1; j <= center + 1; j++) {
        if (j < 0 || j >= ytLen || !ytValid[j]) continue;
        const s = sim[ev.i * ytLen + j];
        if (s > bs) {
          bs = s;
          bj = j;
        }
      }
      if (bj < 0) continue;
      let delta = 0;
      if (bj > 0 && bj < ytLen - 1 && ytValid[bj - 1] && ytValid[bj + 1]) {
        const sl = sim[ev.i * ytLen + bj - 1];
        const sr = sim[ev.i * ytLen + bj + 1];
        const denom = sl - 2 * bs + sr;
        if (denom < -1e-6) {
          delta = Math.max(-0.5, Math.min(0.5, (0.5 * (sl - sr)) / denom));
        }
      }
      const ytTime = (bj + delta) * ytInterval;
      samples.push({ offset: ev.i * twInterval - ytTime, w: ev.z, sim: bs });
    }
    if (samples.length === 0) return { offset, refinedFrames: 0, meanSim: 0 };

    samples.sort((a, b) => a.offset - b.offset);
    const totalW = samples.reduce((acc, s) => acc + s.w, 0);
    let accW = 0;
    let median = samples[0].offset;
    for (const s of samples) {
      accW += s.w;
      if (accW >= totalW / 2) {
        median = s.offset;
        break;
      }
    }
    const meanSim = samples.reduce((acc, s) => acc + s.sim, 0) / samples.length;
    if (Math.abs(median - offset) > 1.5 * ytInterval) {
      return { offset, refinedFrames: 0, meanSim };
    }
    return { offset: median, refinedFrames: samples.length, meanSim };
  }

  function findCutBoundary(ytSigs, jFrom, jTo) {
    let bestJ = Math.round((jFrom + jTo) / 2);
    let bestSim = Infinity;
    for (let j = Math.max(1, jFrom); j <= jTo; j++) {
      const a = ytSigs[j - 1];
      const b = ytSigs[j];
      if (!a || !b) continue;
      const s = compareSignatures(a, b);
      if (s < bestSim) {
        bestSim = s;
        bestJ = j;
      }
    }
    return bestJ;
  }

  function updateRunEvidence(run, z, matrix, twInterval, ytInterval) {
    const ev = collectSegmentEvidence(
      z,
      matrix,
      twInterval,
      ytInterval,
      run.offset,
      run.jStart,
      run.jEnd
    );
    run.evidence = ev;
    run.strong = ev.filter((e) => e.z >= SYNC_EVIDENCE_Z).length;
    run.sumZ = ev.reduce((acc, e) => acc + e.z, 0);
  }

  function pruneWeakRuns(runs, z, matrix, twInterval, ytInterval) {
    for (let guard = 0; guard < 50; guard++) {
      for (const run of runs) {
        updateRunEvidence(run, z, matrix, twInterval, ytInterval);
      }
      let weakestIdx = -1;
      let weakestSum = Infinity;
      runs.forEach((run, idx) => {
        const isEdge = idx === 0 || idx === runs.length - 1;
        const minStrong = isEdge
          ? SYNC_MIN_SEGMENT_EVIDENCE + 1
          : SYNC_MIN_SEGMENT_EVIDENCE;
        if (
          runs.length > 1 &&
          (run.strong < minStrong || run.sumZ < SYNC_SEGMENT_PENALTY)
        ) {
          if (run.sumZ < weakestSum) {
            weakestSum = run.sumZ;
            weakestIdx = idx;
          }
        }
      });
      if (weakestIdx < 0) break;
      const weak = runs[weakestIdx];
      const left = runs[weakestIdx - 1];
      const right = runs[weakestIdx + 1];
      const target = !left
        ? right
        : !right
          ? left
          : left.sumZ >= right.sumZ
            ? left
            : right;
      if (target === left) left.jEnd = weak.jEnd;
      else right.jStart = weak.jStart;
      runs.splice(weakestIdx, 1);
      const merged = [];
      for (const r of runs) {
        const last = merged[merged.length - 1];
        if (last && Math.abs(last.offset - r.offset) < 1e-6) last.jEnd = r.jEnd;
        else merged.push(r);
      }
      runs = merged;
    }
    for (const run of runs) {
      updateRunEvidence(run, z, matrix, twInterval, ytInterval);
    }
    return runs;
  }

  function fuseAndNormalizeRuns(runs, z, matrix, twInterval, ytInterval) {
    const fuseThreshold = 8;
    const fused = [];
    for (const r of runs) {
      const last = fused[fused.length - 1];
      if (last && Math.abs(last.offset - r.offset) < fuseThreshold) {
        const wl = Math.max(1, last.strong);
        const wr = Math.max(1, r.strong);
        last.offset = (last.offset * wl + r.offset * wr) / (wl + wr);
        last.jEnd = r.jEnd;
        last.meanSim = (last.meanSim * wl + r.meanSim * wr) / (wl + wr);
        updateRunEvidence(last, z, matrix, twInterval, ytInterval);
      } else {
        fused.push(r);
      }
    }

    for (let i = 1; i < fused.length - 1; ) {
      const prev = fused[i - 1];
      const mid = fused[i];
      const next = fused[i + 1];
      const avgFlank = (prev.offset + next.offset) * 0.5;
      if (
        Math.abs(prev.offset - next.offset) < fuseThreshold &&
        Math.abs(mid.offset - avgFlank) <= 25 &&
        mid.strong < prev.strong + next.strong
      ) {
        const wl = Math.max(1, prev.strong);
        const wr = Math.max(1, next.strong);
        prev.offset = (prev.offset * wl + next.offset * wr) / (wl + wr);
        prev.jEnd = next.jEnd;
        prev.meanSim = (prev.meanSim * wl + next.meanSim * wr) / (wl + wr);
        updateRunEvidence(prev, z, matrix, twInterval, ytInterval);
        fused.splice(i, 2);
      } else {
        i += 1;
      }
    }

    for (let i = 1; i < fused.length; ) {
      const prev = fused[i - 1];
      const cur = fused[i];
      const backJump = prev.offset - cur.offset;
      if (backJump > 0) {
        const curStronger =
          cur.strong > prev.strong ||
          (cur.strong === prev.strong && cur.sumZ >= prev.sumZ);
        prev.offset = curStronger ? cur.offset : prev.offset;
        prev.jEnd = cur.jEnd;
        prev.meanSim = curStronger ? cur.meanSim : prev.meanSim;
        updateRunEvidence(prev, z, matrix, twInterval, ytInterval);
        fused.splice(i, 1);
        i = Math.max(1, i - 1);
      } else {
        i += 1;
      }
    }

    return fused;
  }

  function buildSegmentsFromPath(
    path,
    z,
    matrix,
    ytSigs,
    twInterval,
    ytInterval,
    fallbackOffset
  ) {
    const ytLen = path.length;
    let runs = [];
    let start = 0;
    for (let j = 1; j <= ytLen; j++) {
      if (j === ytLen || path[j] !== path[start]) {
        runs.push({ jStart: start, jEnd: j - 1, offset: path[start] });
        start = j;
      }
    }

    runs = pruneWeakRuns(runs, z, matrix, twInterval, ytInterval);

    if (runs.length === 0 || runs.every((r) => r.strong === 0)) {
      return [
        {
          jStart: 0,
          jEnd: ytLen - 1,
          offset: fallbackOffset,
          strong: 0,
          sumZ: 0,
          refinedFrames: 0,
          meanSim: 0,
          evidence: [],
        },
      ];
    }

    for (const run of runs) {
      const refined = refineSegmentOffset(
        matrix,
        z,
        twInterval,
        ytInterval,
        run.offset,
        run.evidence
      );
      run.offset = refined.offset;
      run.refinedFrames = refined.refinedFrames;
      run.meanSim = refined.meanSim;
    }

    const fused = fuseAndNormalizeRuns(runs, z, matrix, twInterval, ytInterval);

    for (let s = 1; s < fused.length; s++) {
      const prev = fused[s - 1];
      const cur = fused[s];
      const prevStrong = prev.evidence.filter((e) => e.z >= SYNC_EVIDENCE_Z);
      const curStrong = cur.evidence.filter((e) => e.z >= SYNC_EVIDENCE_Z);
      const lastPrev = prevStrong.length
        ? Math.max(...prevStrong.map((e) => e.pos))
        : prev.jStart;
      const firstCur = curStrong.length
        ? Math.min(...curStrong.map((e) => e.pos))
        : cur.jEnd;
      const jFrom = Math.max(prev.jStart + 1, Math.ceil(lastPrev));
      const jTo = Math.min(cur.jEnd, Math.floor(firstCur));
      if (jTo >= jFrom) {
        const cut = findCutBoundary(ytSigs, jFrom, jTo);
        prev.jEnd = cut - 1;
        cur.jStart = cut;
      }
    }
    return fused;
  }

  function selectSegmentAnchors(
    evidence,
    twInterval,
    offset,
    ytMax,
    maxAnchors = 3
  ) {
    const candidates = (evidence || [])
      .filter((ev) => {
        const ytT = ev.i * twInterval - offset;
        return ev.z >= 1.2 && ytT >= 12 && ytT <= ytMax - 12;
      })
      .sort((a, b) => b.z - a.z);

    const chosen = [];
    for (const ev of candidates) {
      const ytT = ev.i * twInterval - offset;
      if (chosen.every((c) => Math.abs(c.estYtTime - ytT) >= 60)) {
        chosen.push({ twIdx: ev.i, estYtTime: ytT, z: ev.z });
        if (chosen.length >= maxAnchors) break;
      }
    }
    return chosen;
  }

  /**
   * Collects candidate offsets strictly earlier than the primary opening segment
   * from the first ~8 minutes of the YouTube storyboard, so Stage 3 can recover
   * short opening segments pruned by Viterbi's edge-segment penalty.
   */
  function collectEarlyOpeningCandidates(
    z,
    matrix,
    twInterval,
    ytInterval,
    mainOffset,
    maxYtSec = 360,
    maxCandidates = 5
  ) {
    if (!(mainOffset > 30)) return [];
    const { twLen, ytLen, twValid, ytValid } = matrix;
    const jLimit = Math.min(ytLen - 1, Math.floor(maxYtSec / ytInterval));
    const iLimit = Math.min(
      twLen - 1,
      Math.ceil((mainOffset + maxYtSec * 0.5) / twInterval)
    );
    const binSize = Math.max(6, Math.round(ytInterval * 0.8));
    const bins = new Map();

    for (let i = 0; i <= iLimit; i++) {
      if (!twValid[i]) continue;
      const twTime = i * twInterval;
      const rowOff = i * ytLen;
      for (let j = 0; j <= jLimit; j++) {
        if (!ytValid[j]) continue;
        const zv = z[rowOff + j];
        if (!(zv >= SYNC_EVIDENCE_Z)) continue;
        const off = twTime - j * ytInterval;
        if (off < 0 || off > mainOffset - 30) continue;
        const key = Math.round(off / binSize);
        let entry = bins.get(key);
        if (!entry) {
          entry = { weight: 0, weightedOff: 0, anchors: new Map() };
          bins.set(key, entry);
        }
        entry.weight += zv;
        entry.weightedOff += off * zv;
        const prevAnchor = entry.anchors.get(i);
        if (!prevAnchor || zv > prevAnchor.z) {
          entry.anchors.set(i, {
            twIdx: i,
            estYtTime: j * ytInterval,
            z: zv,
          });
        }
      }
    }

    const ranked = [];
    for (const entry of bins.values()) {
      const avgOffset = Math.round(entry.weightedOff / entry.weight);
      const anchors = Array.from(entry.anchors.values())
        .map((a) => ({
          twIdx: a.twIdx,
          estYtTime: a.twIdx * twInterval - avgOffset,
          z: a.z,
        }))
        .filter((a) => a.estYtTime >= 3 && a.estYtTime <= maxYtSec)
        .sort((a, b) => b.z - a.z)
        .slice(0, 3);
      if (anchors.length === 0) continue;
      ranked.push({
        offset: avgOffset,
        weight: entry.weight,
        anchors,
      });
    }
    ranked.sort((a, b) => b.weight - a.weight);

    const picked = [];
    for (const r of ranked) {
      if (picked.every((p) => Math.abs(p.offset - r.offset) >= 15)) {
        picked.push(r);
        if (picked.length >= maxCandidates) break;
      }
    }
    return picked;
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.segmentBuilder = {
    collectSegmentEvidence,
    refineSegmentOffset,
    findCutBoundary,
    buildSegmentsFromPath,
    selectSegmentAnchors,
    collectEarlyOpeningCandidates,
  };
})();
