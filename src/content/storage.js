(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    SETTINGS_STORAGE_KEY,
    DEFAULT_SETTINGS,
    VOD_CACHE_STORAGE_KEY,
    VOD_CACHE_TTL_MS,
    VOD_CACHE_MAX_ENTRIES,
    CHANNEL_MAP_STORAGE_KEY,
    CHANNEL_MAP_MAX_ENTRIES,
    LAST_SYNCED_SESSION_STORAGE_KEY,
    LAST_SYNCED_SESSION_TTL_MS,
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
        clearCacheOnVideoEnd: parsed.clearCacheOnVideoEnd !== false,
        autoDiscoverSequence: parsed.autoDiscoverSequence !== false,
        syncOverlayMode:
          parsed.syncOverlayMode === 'hide'
            ? 'hide'
            : DEFAULT_SETTINGS.syncOverlayMode,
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

  function serializeSyncSegments(segments) {
    if (!Array.isArray(segments)) return [];
    return segments.map((s) => {
      const entry = {
        ytStart: Number(s.ytStart) || 0,
        ytEnd: Number.isFinite(s.ytEnd) ? s.ytEnd : null,
        offset: Number(s.offset) || 0,
        manualAdjustment: Number(s.manualAdjustment) || 0,
        strongFrames: Number(s.strongFrames) || 0,
        sumZ: Number(s.sumZ) || 0,
        meanSim: Number(s.meanSim) || 0,
      };
      if (s.vodId) entry.vodId = String(s.vodId);
      if (s.vodMeta) entry.vodMeta = sanitizeVodMeta(s.vodMeta);
      if (Number.isFinite(s.matchConfidence)) entry.matchConfidence = s.matchConfidence;
      return entry;
    });
  }

  function sanitizeVodMeta(vodMeta) {
    if (!vodMeta || typeof vodMeta !== 'object') return null;
    return {
      id: vodMeta.id || null,
      title: vodMeta.title || '',
      channel: vodMeta.channel || '',
      channelLogin: vodMeta.channelLogin || '',
      channelId: vodMeta.channelId || null,
      lengthSeconds: Number(vodMeta.lengthSeconds) || 0,
    };
  }

  function writeVodCacheWithQuotaFallback(cache, keepYtId = null) {
    const entries = Object.entries(cache).sort(
      (a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0)
    );
    let working = entries.slice(0, VOD_CACHE_MAX_ENTRIES);
    while (working.length > 0) {
      try {
        localStorage.setItem(
          VOD_CACHE_STORAGE_KEY,
          JSON.stringify(Object.fromEntries(working))
        );
        return true;
      } catch (err) {
        const isQuota =
          err?.name === 'QuotaExceededError' ||
          err?.code === 22 ||
          String(err?.message || '').toLowerCase().includes('quota');
        if (!isQuota) return false;
        const dropIdx = working.length - 1;
        if (working[dropIdx][0] === keepYtId && working.length > 1) {
          working.splice(dropIdx - 1, 1);
        } else {
          working.pop();
        }
      }
    }
    return false;
  }

  function saveCachedVodForYoutube(
    ytId,
    vodUrl,
    vodId,
    manualAdjustment = 0,
    panelVisible = true,
    syncData = null
  ) {
    if (!ytId || !vodUrl) return;
    try {
      const cache = readVodCache();
      const entry = {
        vodUrl,
        vodId,
        manualAdjustment: Number(manualAdjustment) || 0,
        panelVisible: Boolean(panelVisible),
        updatedAt: Date.now(),
      };
      if (syncData && Number.isFinite(syncData.calculatedOffset)) {
        entry.calculatedOffset = syncData.calculatedOffset;
        entry.syncSegments = serializeSyncSegments(syncData.syncSegments);
        entry.matchConfidence = Number(syncData.matchConfidence) || 0;
        entry.vodMeta = sanitizeVodMeta(syncData.vodMeta);
        if (syncData.diagnostics) {
          entry.diagnostics = syncData.diagnostics;
        }
      }
      cache[ytId] = entry;
      writeVodCacheWithQuotaFallback(cache, ytId);
    } catch {
    }
  }

  function updateCachedManualAdjustment(
    ytId,
    manualAdjustment,
    syncSegments = null
  ) {
    if (!ytId) return;
    try {
      const cache = readVodCache();
      if (!Object.prototype.hasOwnProperty.call(cache, ytId)) return;
      cache[ytId].manualAdjustment = Number(manualAdjustment) || 0;
      if (Array.isArray(syncSegments) && syncSegments.length > 0) {
        cache[ytId].syncSegments = serializeSyncSegments(syncSegments);
      }
      cache[ytId].updatedAt = Date.now();
      writeVodCacheWithQuotaFallback(cache, ytId);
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
      writeVodCacheWithQuotaFallback(cache, ytId);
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

  function clearVodCache() {
    try {
      localStorage.removeItem(VOD_CACHE_STORAGE_KEY);
    } catch {
    }
    clearLastSyncedSession();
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

  function readChannelMap() {
    try {
      const raw = localStorage.getItem(CHANNEL_MAP_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function getMappedTwitchChannel(youtubeChannelId) {
    if (!youtubeChannelId) return null;
    const map = readChannelMap();
    return Object.prototype.hasOwnProperty.call(map, youtubeChannelId)
      ? map[youtubeChannelId]
      : null;
  }

  function saveMappedTwitchChannel(youtubeChannelId, info) {
    if (!youtubeChannelId || !info?.twitchLogin) return;
    try {
      const map = readChannelMap();
      map[youtubeChannelId] = {
        twitchLogin: String(info.twitchLogin).toLowerCase(),
        twitchChannelId: info.twitchChannelId || null,
        channelName: info.channelName || info.twitchLogin,
        updatedAt: Date.now(),
      };
      const entries = Object.entries(map);
      if (entries.length > CHANNEL_MAP_MAX_ENTRIES) {
        entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
        localStorage.setItem(
          CHANNEL_MAP_STORAGE_KEY,
          JSON.stringify(Object.fromEntries(entries.slice(0, CHANNEL_MAP_MAX_ENTRIES)))
        );
      } else {
        localStorage.setItem(CHANNEL_MAP_STORAGE_KEY, JSON.stringify(map));
      }
    } catch {
    }
  }

  function clearChannelMap() {
    try {
      localStorage.removeItem(CHANNEL_MAP_STORAGE_KEY);
    } catch {
    }
  }

  function getLastSyncedSession() {
    try {
      const raw = localStorage.getItem(LAST_SYNCED_SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !parsed.vodId ||
        !parsed.youtubeId ||
        typeof parsed.updatedAt !== 'number' ||
        Date.now() - parsed.updatedAt > LAST_SYNCED_SESSION_TTL_MS
      ) {
        localStorage.removeItem(LAST_SYNCED_SESSION_STORAGE_KEY);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function saveLastSyncedSession(session) {
    if (!session || !session.vodId || !session.youtubeId) return;
    try {
      localStorage.setItem(
        LAST_SYNCED_SESSION_STORAGE_KEY,
        JSON.stringify(session)
      );
    } catch {
    }
  }

  function clearLastSyncedSession() {
    try {
      localStorage.removeItem(LAST_SYNCED_SESSION_STORAGE_KEY);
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
    clearVodCache,
    getLastSeenVersion,
    setLastSeenVersion,
    readChannelMap,
    getMappedTwitchChannel,
    saveMappedTwitchChannel,
    clearChannelMap,
    getLastSyncedSession,
    saveLastSyncedSession,
    clearLastSyncedSession,
  };
})();
