(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { SYNC_Z_MIN, SYNC_Z_MAX } = TCS.constants;
  const { compareSignatures } = TCS.sync.signature;

  function buildSimilarityMatrix(twSigs, ytSigs) {
    const twLen = twSigs.length;
    const ytLen = ytSigs.length;
    const twValid = new Uint8Array(twLen);
    const ytValid = new Uint8Array(ytLen);
    for (let i = 0; i < twLen; i++) {
      twValid[i] = twSigs[i] && twSigs[i].avgLum >= 6 ? 1 : 0;
    }
    for (let j = 0; j < ytLen; j++) {
      ytValid[j] = ytSigs[j] && ytSigs[j].avgLum >= 6 ? 1 : 0;
    }

    const sim = new Float32Array(twLen * ytLen);
    for (let i = 0; i < twLen; i++) {
      if (!twValid[i]) continue;
      const twSig = twSigs[i];
      const rowOff = i * ytLen;
      for (let j = 0; j < ytLen; j++) {
        if (!ytValid[j]) continue;
        sim[rowOff + j] = compareSignatures(twSig, ytSigs[j]);
      }
    }
    return { sim, twLen, ytLen, twValid, ytValid };
  }

  function buildZScoreMatrix(matrix) {
    const { sim, twLen, ytLen, twValid, ytValid } = matrix;
    const rowMean = new Float64Array(twLen);
    const rowStd = new Float64Array(twLen);
    const colMean = new Float64Array(ytLen);
    const colStd = new Float64Array(ytLen);
    const colCount = new Float64Array(ytLen);
    const colSq = new Float64Array(ytLen);

    for (let i = 0; i < twLen; i++) {
      if (!twValid[i]) continue;
      let s1 = 0;
      let s2 = 0;
      let n = 0;
      const rowOff = i * ytLen;
      for (let j = 0; j < ytLen; j++) {
        if (!ytValid[j]) continue;
        const v = sim[rowOff + j];
        s1 += v;
        s2 += v * v;
        n += 1;
        colMean[j] += v;
        colSq[j] += v * v;
        colCount[j] += 1;
      }
      if (n > 0) {
        rowMean[i] = s1 / n;
        rowStd[i] = Math.max(
          0.01,
          Math.sqrt(Math.max(0, s2 / n - rowMean[i] * rowMean[i]))
        );
      }
    }
    for (let j = 0; j < ytLen; j++) {
      const n = colCount[j];
      if (n > 0) {
        colMean[j] /= n;
        colStd[j] = Math.max(
          0.01,
          Math.sqrt(Math.max(0, colSq[j] / n - colMean[j] * colMean[j]))
        );
      }
    }

    const z = new Float32Array(twLen * ytLen);
    for (let i = 0; i < twLen; i++) {
      const rowOff = i * ytLen;
      for (let j = 0; j < ytLen; j++) {
        if (!twValid[i] || !ytValid[j]) {
          z[rowOff + j] = NaN;
          continue;
        }
        const v = sim[rowOff + j];
        const zr = (v - rowMean[i]) / rowStd[i];
        const zc = (v - colMean[j]) / colStd[j];
        z[rowOff + j] = Math.max(
          SYNC_Z_MIN,
          Math.min(SYNC_Z_MAX, 0.5 * (zr + zc))
        );
      }
    }
    return z;
  }

  function sampleMatrixRow(values, ytLen, i, pos) {
    if (!(pos >= -0.5) || pos > ytLen - 0.5) return NaN;
    const p = Math.max(0, Math.min(ytLen - 1, pos));
    const j0 = Math.floor(p);
    const j1 = Math.min(ytLen - 1, j0 + 1);
    const f = p - j0;
    const v0 = values[i * ytLen + j0];
    const v1 = values[i * ytLen + j1];
    if (Number.isNaN(v0)) return f >= 0.5 ? v1 : NaN;
    if (Number.isNaN(v1)) return f < 0.5 ? v0 : NaN;
    return v0 + (v1 - v0) * f;
  }

  function scanGlobalOffsets(
    z,
    matrix,
    twInterval,
    ytInterval,
    oMin,
    oMax,
    step
  ) {
    const { twLen, ytLen, twValid } = matrix;
    const ytMax = (ytLen - 1) * ytInterval;
    const count = Math.max(1, Math.floor((oMax - oMin) / step) + 1);
    const scores = new Float32Array(count);
    const counts = new Uint16Array(count);
    const maxPossible = Math.max(1, Math.floor(ytMax / twInterval));
    const minN = Math.max(1, Math.min(3, maxPossible));

    for (let k = 0; k < count; k++) {
      const o = oMin + k * step;
      const iFirst = Math.max(
        0,
        Math.ceil((o - 0.5 * ytInterval) / twInterval)
      );
      const iLast = Math.min(
        twLen - 1,
        Math.floor((o + ytMax + 0.5 * ytInterval) / twInterval)
      );
      let sum = 0;
      let n = 0;
      for (let i = iFirst; i <= iLast; i++) {
        if (!twValid[i]) continue;
        const v = sampleMatrixRow(
          z,
          ytLen,
          i,
          (i * twInterval - o) / ytInterval
        );
        if (Number.isNaN(v)) continue;
        sum += v;
        n += 1;
      }
      counts[k] = n;
      scores[k] = n >= minN ? sum / Math.sqrt(n) : -Infinity;
    }
    return { scores, counts, oMin, step };
  }

  function pickDistinctPeaks(scan, maxPeaks, minSeparation) {
    const { scores, counts, oMin, step } = scan;
    const order = [];
    for (let k = 0; k < scores.length; k++) {
      if (Number.isFinite(scores[k])) order.push(k);
    }
    order.sort((a, b) => scores[b] - scores[a]);
    const peaks = [];
    for (const k of order) {
      const offset = oMin + k * step;
      if (peaks.every((p) => Math.abs(p.offset - offset) >= minSeparation)) {
        peaks.push({ offset, score: scores[k], validCount: counts[k] });
        if (peaks.length >= maxPeaks) break;
      }
    }
    return peaks;
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.similarityMatrix = {
    buildSimilarityMatrix,
    buildZScoreMatrix,
    sampleMatrixRow,
    scanGlobalOffsets,
    pickDistinctPeaks,
  };
})();
