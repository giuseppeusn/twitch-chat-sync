(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { FALLBACK_TWITCH_COLORS } = TCS.constants;
  const { t } = TCS.i18n;

  function isExtensionContextValid() {
    try {
      return Boolean(
        typeof chrome !== 'undefined' &&
          chrome.runtime &&
          chrome.runtime.id &&
          typeof chrome.runtime.sendMessage === 'function'
      );
    } catch {
      return false;
    }
  }

  function isContextInvalidatedError(err) {
    if (!err) return false;
    if (err.code === 'CONTEXT_INVALIDATED') return true;
    const msg = String(err.message || err);
    return (
      msg.includes('Extension context invalidated') ||
      msg.includes('context invalidated')
    );
  }

  function createContextInvalidatedError() {
    if (TCS.state) {
      TCS.state.isContextInvalidated = true;
    }
    const err = new Error(
      t(
        'errorExtensionContextInvalidated',
        [],
        'Extension was updated or reloaded. Refresh this YouTube page and try again.'
      )
    );
    err.code = 'CONTEXT_INVALIDATED';
    return err;
  }

  function sendBackgroundMessage(payload) {
    return new Promise((resolve, reject) => {
      if (TCS.state?.isContextInvalidated || !isExtensionContextValid()) {
        reject(createContextInvalidatedError());
        return;
      }

      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            if (isContextInvalidatedError(chrome.runtime.lastError)) {
              reject(createContextInvalidatedError());
              return;
            }
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!response || !response.ok) {
            const err = new Error(
              response?.error ||
                t('errorUnknownWorker', [], 'Unknown Service Worker error.')
            );
            if (response?.errorCode) {
              err.code = response.errorCode;
            }
            reject(err);
            return;
          }
          resolve(response.data);
        });
      } catch (syncErr) {
        if (isContextInvalidatedError(syncErr) || !isExtensionContextValid()) {
          reject(createContextInvalidatedError());
          return;
        }
        reject(syncErr);
      }
    });
  }

  function extractVodId(input) {
    if (!input) return null;
    const trimmed = input.trim();
    if (/^\d{6,15}$/.test(trimmed)) return trimmed;

    const match = trimmed.match(/twitch\.tv\/videos\/(\d+)/i);
    return match ? match[1] : null;
  }

  function getYoutubeVideoId() {
    const params = new URLSearchParams(window.location.search);
    const vParam = params.get('v');
    if (vParam) return vParam;
    const pathMatch = String(window.location.pathname || '').match(
      /^\/(?:live|embed)\/([A-Za-z0-9_-]{6,20})/
    );
    return pathMatch ? pathMatch[1] : null;
  }

  function formatTimestamp(totalSeconds) {
    const safe = Math.max(0, Math.floor(totalSeconds || 0));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }

  function formatSignedTimestamp(totalSeconds) {
    const n = Number(totalSeconds) || 0;
    return n < 0 ? `-${formatTimestamp(Math.abs(n))}` : formatTimestamp(n);
  }

  function buildTwitchTimestampUrl(vodId, totalSeconds) {
    if (!vodId) return '';
    const safe = Math.max(0, Math.floor(totalSeconds || 0));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    return `https://www.twitch.tv/videos/${encodeURIComponent(vodId)}?t=${hrs}h${mins}m${secs}s`;
  }

  function pickFallbackColor(username) {
    let hash = 0;
    for (let i = 0; i < username.length; i++) {
      hash = (hash * 31 + username.charCodeAt(i)) | 0;
    }
    return FALLBACK_TWITCH_COLORS[
      Math.abs(hash) % FALLBACK_TWITCH_COLORS.length
    ];
  }

  const readableColorCache = new Map();
  const MIN_READABLE_LUMINANCE = 0.22;

  function parseHexColor(color) {
    if (typeof color !== 'string') return null;
    const trimmed = color.trim();
    const shortMatch = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
    if (shortMatch) {
      const [r, g, b] = shortMatch[1].split('').map((c) => parseInt(c + c, 16));
      return [r, g, b];
    }
    const longMatch = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
    if (longMatch) {
      const hex = longMatch[1];
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
    return null;
  }

  function srgbToLinear(c) {
    const cs = c / 255;
    return cs <= 0.03928 ? cs / 12.92 : Math.pow((cs + 0.055) / 1.055, 2.4);
  }

  function getRelativeLuminance(r, g, b) {
    return (
      0.2126 * srgbToLinear(r) +
      0.7152 * srgbToLinear(g) +
      0.0722 * srgbToLinear(b)
    );
  }

  function rgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === rn) {
      h = (gn - bn) / d + (gn < bn ? 6 : 0);
    } else if (max === gn) {
      h = (bn - rn) / d + 2;
    } else {
      h = (rn - gn) / d + 4;
    }
    return [h / 6, s, l];
  }

  function hueToRgb(p, q, tVal) {
    let tNorm = tVal;
    if (tNorm < 0) tNorm += 1;
    if (tNorm > 1) tNorm -= 1;
    if (tNorm < 1 / 6) return p + (q - p) * 6 * tNorm;
    if (tNorm < 1 / 2) return q;
    if (tNorm < 2 / 3) return p + (q - p) * (2 / 3 - tNorm) * 6;
    return p;
  }

  function hslToRgb(h, s, l) {
    if (s === 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [
      Math.round(hueToRgb(p, q, h + 1 / 3) * 255),
      Math.round(hueToRgb(p, q, h) * 255),
      Math.round(hueToRgb(p, q, h - 1 / 3) * 255),
    ];
  }

  function getReadableColor(color) {
    if (!color || typeof color !== 'string') return color;
    const key = color.trim().toLowerCase();
    if (readableColorCache.has(key)) {
      return readableColorCache.get(key);
    }
    const rgb = parseHexColor(key);
    if (!rgb) return color;

    if (getRelativeLuminance(rgb[0], rgb[1], rgb[2]) >= MIN_READABLE_LUMINANCE) {
      readableColorCache.set(key, color);
      return color;
    }

    const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    let lo = l;
    let hi = 1;
    let bestRgb = [255, 255, 255];

    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      const cand = hslToRgb(h, s, mid);
      if (getRelativeLuminance(cand[0], cand[1], cand[2]) >= MIN_READABLE_LUMINANCE) {
        bestRgb = cand;
        hi = mid;
      } else {
        lo = mid;
      }
    }

    const toHex = (v) => Math.min(255, Math.max(0, v)).toString(16).padStart(2, '0');
    const result = `#${toHex(bestRgb[0])}${toHex(bestRgb[1])}${toHex(bestRgb[2])}`;
    readableColorCache.set(key, result);
    return result;
  }

  function getSegmentIndexAt(youtubeTime) {
    const segs = TCS.state.syncSegments;
    if (Array.isArray(segs) && segs.length > 0) {
      for (let i = 0; i < segs.length; i++) {
        if (youtubeTime >= segs[i].ytStart && youtubeTime < segs[i].ytEnd) {
          return i;
        }
      }
      return segs.length - 1;
    }
    return -1;
  }

  function getSegmentOffsetAt(youtubeTime) {
    const idx = getSegmentIndexAt(youtubeTime);
    if (idx >= 0) {
      return TCS.state.syncSegments[idx].offset;
    }
    return TCS.state.calculatedOffset;
  }

  function getManualAdjustmentAt(youtubeTime) {
    const idx = getSegmentIndexAt(youtubeTime);
    if (idx >= 0) {
      const segAdj = TCS.state.syncSegments[idx].manualAdjustment;
      if (typeof segAdj === 'number' && Number.isFinite(segAdj)) {
        return segAdj;
      }
    }
    return Number(TCS.state.manualAdjustment) || 0;
  }

  function getEffectiveTwitchTime(youtubeTime) {
    return (
      getSegmentOffsetAt(youtubeTime) +
      getManualAdjustmentAt(youtubeTime) +
      youtubeTime
    );
  }

  function getActiveVodIdAt(youtubeTime) {
    const idx = getSegmentIndexAt(youtubeTime);
    if (idx >= 0) {
      const segVodId = TCS.state.syncSegments[idx].vodId;
      if (segVodId) return String(segVodId);
    }
    return TCS.state.vodId ? String(TCS.state.vodId) : null;
  }

  function getActiveVodMetaAt(youtubeTime) {
    const idx = getSegmentIndexAt(youtubeTime);
    if (idx >= 0 && TCS.state.syncSegments[idx].vodMeta) {
      return TCS.state.syncSegments[idx].vodMeta;
    }
    return TCS.state.vodMeta || null;
  }

  function formatCutsSuffix(segments) {
    const segCount = Array.isArray(segments) ? segments.length : 0;
    const cuts = segCount - 1;
    if (cuts <= 0) return '';
    if (cuts === 1) {
      return t('statusSyncedCutSuffix', [], ' • 1 cut');
    }
    return t('statusSyncedCutsSuffix', [String(cuts)], ` • ${cuts} cuts`);
  }

  function isActiveYoutubeLiveStream() {
    const player =
      document.querySelector('#movie_player') ||
      document.querySelector('.html5-video-player');
    if (player) {
      if (player.classList.contains('ytp-live')) return true;
      if (player.querySelector('.ytp-time-display.ytp-live')) return true;
      const liveBadge = player.querySelector('.ytp-live-badge');
      if (liveBadge) {
        const style = window.getComputedStyle
          ? window.getComputedStyle(liveBadge)
          : null;
        const isVisible = style
          ? style.display !== 'none' && style.visibility !== 'hidden'
          : liveBadge.offsetParent !== null;
        if (isVisible) return true;
      }
    }
    if (
      document.querySelector(
        'ytd-watch-metadata [is-live-now], ytd-video-primary-info-renderer [is-live-now]'
      )
    ) {
      return true;
    }
    return false;
  }

  function loadImageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () =>
        reject(new Error(t('errorImageDecode', [], 'Failed to decode storyboard image.')));
      img.src = dataUrl;
    });
  }

  TCS.utils = {
    isExtensionContextValid,
    isContextInvalidatedError,
    sendBackgroundMessage,
    extractVodId,
    getYoutubeVideoId,
    isActiveYoutubeLiveStream,
    formatTimestamp,
    formatSignedTimestamp,
    buildTwitchTimestampUrl,
    pickFallbackColor,
    getReadableColor,
    getSegmentIndexAt,
    getSegmentOffsetAt,
    getManualAdjustmentAt,
    getEffectiveTwitchTime,
    getActiveVodIdAt,
    getActiveVodMetaAt,
    formatCutsSuffix,
    loadImageFromDataUrl,
  };
})();
