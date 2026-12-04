(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    SETTINGS_STORAGE_KEY,
    DEFAULT_SETTINGS,
    VOD_CACHE_STORAGE_KEY,
    VOD_CACHE_TTL_MS,
    VOD_CACHE_MAX_ENTRIES,
    RECENT_VODS_STORAGE_KEY,
    RECENT_VODS_MAX_ENTRIES,
    LAST_SEEN_VERSION_STORAGE_KEY,
  } = TCS.constants;

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw);
      const rawBgOpacity = Number(parsed.fullscreenBgOpacity);
      const rawTextOpacity = Number(parsed.fullscreenTextOpacity);
      const rawRect = parsed.fullscreenRect;
      const validRect =
        rawRect &&
        typeof rawRect === 'object' &&
        Number.isFinite(rawRect.left) &&
        Number.isFinite(rawRect.top) &&
        Number.isFinite(rawRect.width) &&
        Number.isFinite(rawRect.height)
          ? {
              left: rawRect.left,
              top: rawRect.top,
              width: rawRect.width,
              height: rawRect.height,
            }
          : null;

      return {
        fontSize: Math.min(
          20,
          Math.max(11, Number(parsed.fontSize) || DEFAULT_SETTINGS.fontSize)
        ),
        showTwitchEmotes: parsed.showTwitchEmotes !== false,
        showBttvEmotes: parsed.showBttvEmotes !== false,
        show7tvEmotes: parsed.show7tvEmotes !== false,
        showFfzEmotes: parsed.showFfzEmotes !== false,
        showTimestamps: parsed.showTimestamps !== false,
        hideSubscriptions: Boolean(parsed.hideSubscriptions),
        readableColors: parsed.readableColors !== false,
        compactMode: Boolean(parsed.compactMode),
        hideHeaderButton: Boolean(parsed.hideHeaderButton),
        fullscreenBgEnabled: parsed.fullscreenBgEnabled !== false,
        fullscreenBgColor: /^#[0-9a-fA-F]{6}$/.test(parsed.fullscreenBgColor)
          ? parsed.fullscreenBgColor
          : DEFAULT_SETTINGS.fullscreenBgColor,
        fullscreenBgOpacity: Number.isFinite(rawBgOpacity)
          ? Math.min(100, Math.max(0, Math.round(rawBgOpacity)))
          : DEFAULT_SETTINGS.fullscreenBgOpacity,
        fullscreenTextOpacity: Number.isFinite(rawTextOpacity)
          ? Math.min(100, Math.max(20, Math.round(rawTextOpacity)))
          : DEFAULT_SETTINGS.fullscreenTextOpacity,
        fullscreenTextOutline: parsed.fullscreenTextOutline !== false,
        fullscreenHideControls: parsed.fullscreenHideControls !== false,
        fullscreenRect: validRect,
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(settings) {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
    }
  }

  function readVodCache() {
    try {
      const raw = localStorage.getItem(VOD_CACHE_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return {};

      const now = Date.now();
      let changed = false;
      const clean = {};

      for (const [ytId, entry] of Object.entries(parsed)) {
        if (
          entry &&
          typeof entry.vodUrl === 'string' &&
          typeof entry.updatedAt === 'number' &&
          now - entry.updatedAt <= VOD_CACHE_TTL_MS
        ) {
          clean[ytId] = entry;
        } else {
          changed = true;
        }
      }

      if (changed) {
        localStorage.setItem(VOD_CACHE_STORAGE_KEY, JSON.stringify(clean));
      }
      return clean;
    } catch {
      return {};
    }
  }

  function getCachedVodForYoutube(ytId) {
    if (!ytId) return null;
    const cache = readVodCache();
    return Object.prototype.hasOwnProperty.call(cache, ytId)
      ? cache[ytId]
      : null;
  }

  function saveCachedVodForYoutube(
    ytId,
    vodUrl,
    vodId,
    manualAdjustment = 0,
    panelVisible = true
  ) {
    if (!ytId || !vodUrl) return;
    try {
      const cache = readVodCache();
      cache[ytId] = {
        vodUrl,
        vodId,
        manualAdjustment: Number(manualAdjustment) || 0,
        panelVisible: Boolean(panelVisible),
        updatedAt: Date.now(),
      };

      const entries = Object.entries(cache);
      if (entries.length > VOD_CACHE_MAX_ENTRIES) {
        entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
        const trimmed = Object.fromEntries(
          entries.slice(0, VOD_CACHE_MAX_ENTRIES)
        );
        localStorage.setItem(VOD_CACHE_STORAGE_KEY, JSON.stringify(trimmed));
      } else {
        localStorage.setItem(VOD_CACHE_STORAGE_KEY, JSON.stringify(cache));
      }
    } catch {
    }
  }

  function updateCachedManualAdjustment(ytId, manualAdjustment) {
    if (!ytId) return;
    try {
      const cache = readVodCache();
      if (!Object.prototype.hasOwnProperty.call(cache, ytId)) return;
      cache[ytId].manualAdjustment = Number(manualAdjustment) || 0;
      cache[ytId].updatedAt = Date.now();
      localStorage.setItem(VOD_CACHE_STORAGE_KEY, JSON.stringify(cache));
    } catch {
    }
  }

  function updateCachedPanelVisible(ytId, panelVisible) {
    if (!ytId) return;
    try {
      const cache = readVodCache();
      if (!Object.prototype.hasOwnProperty.call(cache, ytId)) return;
      cache[ytId].panelVisible = Boolean(panelVisible);
      cache[ytId].updatedAt = Date.now();
      localStorage.setItem(VOD_CACHE_STORAGE_KEY, JSON.stringify(cache));
    } catch {
    }
  }

  function removeCachedVodForYoutube(ytId) {
    if (!ytId) return;
    try {
      const cache = readVodCache();
      if (!Object.prototype.hasOwnProperty.call(cache, ytId)) return;
      delete cache[ytId];
      localStorage.setItem(VOD_CACHE_STORAGE_KEY, JSON.stringify(cache));
    } catch {
    }
  }

  function loadRecentVods() {
    try {
      const raw = localStorage.getItem(RECENT_VODS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item) =>
          item &&
          typeof item.vodId === 'string' &&
          typeof item.vodUrl === 'string'
      );
    } catch {
      return [];
    }
  }

  function saveRecentVod({ vodId, vodUrl, title, channel }) {
    if (!vodId || !vodUrl) return;
    try {
      const existing = loadRecentVods().filter(
        (item) => item.vodId !== String(vodId)
      );
      const next = [
        {
          vodId: String(vodId),
          vodUrl: String(vodUrl),
          title: String(title || `VOD ${vodId}`),
          channel: String(channel || 'Twitch'),
          updatedAt: Date.now(),
        },
        ...existing,
      ].slice(0, RECENT_VODS_MAX_ENTRIES);
      localStorage.setItem(RECENT_VODS_STORAGE_KEY, JSON.stringify(next));
    } catch {
    }
  }

  function getLastSeenVersion() {
    try {
      return localStorage.getItem(LAST_SEEN_VERSION_STORAGE_KEY) || null;
    } catch {
      return null;
    }
  }

  function setLastSeenVersion(version) {
    if (!version) return;
    try {
      localStorage.setItem(LAST_SEEN_VERSION_STORAGE_KEY, String(version));
    } catch {
    }
  }

  TCS.storage = {
    loadSettings,
    saveSettings,
    readVodCache,
    getCachedVodForYoutube,
    saveCachedVodForYoutube,
    updateCachedManualAdjustment,
    updateCachedPanelVisible,
    removeCachedVodForYoutube,
    loadRecentVods,
    saveRecentVod,
    getLastSeenVersion,
    setLastSeenVersion,
  };
})();
