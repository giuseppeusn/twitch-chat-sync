(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { LOG_PREFIX, CHAT_PREFETCH_WINDOW_SEC } = TCS.constants;
  const { t } = TCS.i18n;
  const { getCachedVodForYoutube } = TCS.storage;
  const {
    sendBackgroundMessage,
    getYoutubeVideoId,
    formatTimestamp,
    getEffectiveTwitchTime,
    getActiveVodIdAt,
    getActiveVodMetaAt,
    formatCutsSuffix,
  } = TCS.utils;
  const { recordSyncedSessionForDiscovery } = TCS.sync.discovery;
  const { loadChatWindow } = TCS.chat.loader;
  const { renderChatForCurrentTime } = TCS.chat.renderer;
  const {
    setStatus,
    setAlert,
    setProgress,
    setVodMeta,
    syncClearButtonVisibility,
    setControlsDisabled,
    applySettingsToUI,
  } = TCS.ui.panel;
  const { attachVideoListeners, acquireSyncPlayerLock } = TCS.player;
  const { startSyncFlow } = TCS.sync.controller;

  async function restoreSyncFromCache(cached, ytId) {
    const state = TCS.state;
    if (!state.ui) return;
    if (ytId && getYoutubeVideoId() !== ytId) return;

    const videoEl = document.querySelector('video.html5-main-video');
    if (!videoEl) return;

    state.syncAbortId += 1;
    const abortId = state.syncAbortId;

    state.isSyncing = true;
    state.isSynced = false;
    state.vodId = cached.vodId;
    state.vodMeta = cached.vodMeta;
    state.calculatedOffset = Number(cached.calculatedOffset) || 0;
    const fallbackAdj = Number(cached.manualAdjustment) || 0;
    state.syncSegments = Array.isArray(cached.syncSegments)
      ? cached.syncSegments.map((s) => {
          const seg = {
            ytStart: Number(s.ytStart) || 0,
            ytEnd: s.ytEnd === null ? Infinity : Number(s.ytEnd),
            offset: Number(s.offset) || 0,
            manualAdjustment:
              s.manualAdjustment !== undefined &&
              Number.isFinite(Number(s.manualAdjustment))
                ? Number(s.manualAdjustment)
                : fallbackAdj,
            strongFrames: Number(s.strongFrames) || 0,
            sumZ: Number(s.sumZ) || 0,
            meanSim: Number(s.meanSim) || 0,
          };
          if (s.vodId) seg.vodId = String(s.vodId);
          if (s.vodMeta) seg.vodMeta = s.vodMeta;
          if (Number.isFinite(Number(s.matchConfidence))) {
            seg.matchConfidence = Number(s.matchConfidence);
          }
          return seg;
        })
      : [];
    state.manualAdjustment = fallbackAdj;
    state.matchConfidence = Number(cached.matchConfidence) || 0;
    state.lastSyncDiagnostics = cached.diagnostics || {
      syncMode: 'cache_restored',
      segments: state.syncSegments.map((s) => ({
        ytRange: `${formatTimestamp(s.ytStart)}-${Number.isFinite(s.ytEnd) ? formatTimestamp(s.ytEnd) : 'end'}`,
        offset: formatTimestamp(s.offset),
        strongFrames: s.strongFrames,
      })),
    };

    state.chatMessages = [];
    state.chatMessageIds.clear();
    state.vodChatCache = {};
    state.chatCursor = null;
    state.chatCursorOffset = 0;
    state.chatHasNextPage = false;
    state.loadedChatRanges = [];
    state.pendingChatSeekTime = null;
    state.chatPrefetchRetryAfter = 0;
    state.chatPrefetchFailCount = 0;
    state.chatEndedOffset = null;
    state.activeAlertKey = null;
    state.dismissedAlertKey = null;
    state.badgesMap = {};
    state.emotesMap = {};
    state.lastRenderedIndex = -1;

    const safeYtTime = TCS.adMonitor?.getSafePlaybackTime
      ? TCS.adMonitor.getSafePlaybackTime(videoEl)
      : videoEl.currentTime || 0;

    const initialVodId = getActiveVodIdAt(safeYtTime);
    if (initialVodId && initialVodId !== String(state.vodId || '')) {
      state.vodId = initialVodId;
      state.vodMeta = getActiveVodMetaAt(safeYtTime) || state.vodMeta;
    }

    setAlert(null, '');
    setVodMeta(state.vodMeta);
    setControlsDisabled(true);
    applySettingsToUI();
    const releasePlayerLock = acquireSyncPlayerLock(videoEl, abortId);

    const currentTwitchTime = getEffectiveTwitchTime(safeYtTime);
    setStatus(
      'loading',
      t(
        'statusDownloadingChat',
        [formatTimestamp(currentTwitchTime)],
        `Downloading chat from ${formatTimestamp(currentTwitchTime)}...`
      )
    );
    setProgress(25);

    try {
      const assetsPromise = state.vodMeta?.channelId
        ? sendBackgroundMessage({
            type: 'GET_CHAT_ASSETS',
            channelId: state.vodMeta.channelId,
          })
            .then((assets) => {
              if (
                state.syncAbortId === abortId &&
                (!ytId || getYoutubeVideoId() === ytId) &&
                assets
              ) {
                state.badgesMap = assets.badgesMap || {};
                state.emotesMap = assets.emotesMap || {};
              }
            })
            .catch((err) => {
              console.warn(
                `${LOG_PREFIX} Failed to load badges/emotes:`,
                err.message
              );
            })
        : Promise.resolve();

      const initialFetchStart = Math.max(0, currentTwitchTime - 20);
      await Promise.all([
        loadChatWindow(initialFetchStart, CHAT_PREFETCH_WINDOW_SEC),
        assetsPromise,
      ]);
      if (state.syncAbortId !== abortId || (ytId && getYoutubeVideoId() !== ytId)) {
        return;
      }

      state.isSynced = true;
      if (ytId && state.vodMeta) {
        recordSyncedSessionForDiscovery(ytId, state.vodMeta);
      }
      attachVideoListeners(videoEl);
      setProgress(100);
      setControlsDisabled(false);
      applySettingsToUI();

      const syncedLabel = formatTimestamp(state.calculatedOffset);
      const segNote = formatCutsSuffix(state.syncSegments);
      setStatus(
        'synced',
        t(
          'statusSynced',
          [syncedLabel, segNote, String(state.matchConfidence)],
          `Synced at ${syncedLabel}${segNote} • (${state.matchConfidence}% match)`
        )
      );

      renderChatForCurrentTime(true);
    } catch (err) {
      if (state.syncAbortId !== abortId || (ytId && getYoutubeVideoId() !== ytId)) {
        return;
      }
      console.error(LOG_PREFIX, err);
      state.isSynced = false;
      setControlsDisabled(true);
      applySettingsToUI();
      setProgress(0);
      const errorMsg =
        err?.message || t('errorSyncFailed', [], 'Failed to sync VOD.');
      setStatus('error', errorMsg);
      setAlert('sync_error_generic', errorMsg, { type: 'error' });
    } finally {
      releasePlayerLock();
    }
  }

  function tryAutoSyncFromCache(ytId) {
    const state = TCS.state;
    if (!ytId || !state.ui || state.isSynced || state.isSyncing) return;
    if (state.autoSyncedYoutubeId === ytId) return;

    const cached = getCachedVodForYoutube(ytId);
    if (!cached || !cached.vodUrl) return;

    state.autoSyncedYoutubeId = ytId;
    state.ui.urlInput.value = cached.vodUrl;
    syncClearButtonVisibility();
    const savedAdjust = Number(cached.manualAdjustment) || 0;
    const hasSavedSync =
      Number.isFinite(cached.calculatedOffset) &&
      Boolean(cached.vodId) &&
      Boolean(cached.vodMeta && typeof cached.vodMeta === 'object');

    const runRestoreOrSync = () => {
      if (hasSavedSync) {
        restoreSyncFromCache(cached, ytId);
      } else {
        startSyncFlow(savedAdjust);
      }
    };

    if (document.querySelector('video.html5-main-video')) {
      runRestoreOrSync();
    } else {
      setTimeout(() => {
        if (
          state.isPanelVisible &&
          !state.isSynced &&
          !state.isSyncing &&
          getYoutubeVideoId() === ytId
        ) {
          runRestoreOrSync();
        }
      }, 400);
    }
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.cacheRestore = {
    restoreSyncFromCache,
    tryAutoSyncFromCache,
  };
})();
