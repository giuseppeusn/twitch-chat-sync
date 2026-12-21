(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { t } = TCS.i18n;
  const { updateCachedManualAdjustment, removeCachedVodForYoutube } =
    TCS.storage;
  const {
    getYoutubeVideoId,
    getSegmentIndexAt,
    getEffectiveTwitchTime,
  } = TCS.utils;
  const { ensureChatLoadedForTime } = TCS.chat.loader;
  const { renderChatForCurrentTime } = TCS.chat.renderer;
  const { hidePlayerSyncOverlay } = TCS.ui.overlay;
  const {
    setStatus,
    setAlert,
    setProgress,
    setVodMeta,
    setDiscoveryCandidates,
    syncClearButtonVisibility,
    setControlsDisabled,
    applySettingsToUI,
  } = TCS.ui.panel;
  const { detachVideoListeners } = TCS.player;

  function resetSyncAttemptState(vodId, presetManualAdjustment) {
    const state = TCS.state;
    state.isSyncing = true;
    state.isSynced = false;
    state.vodId = vodId;
    state.syncSegments = [];
    state.manualAdjustment = Number(presetManualAdjustment) || 0;
    state.lastSyncDiagnostics = null;
    state.chatMessages = [];
    state.chatMessageIds.clear();
    state.vodChatCache = {};
    state.chatCursor = null;
    state.chatCursorOffset = 0;
    state.chatHasNextPage = false;
    state.loadedChatRanges = [];
    state.pendingChatSeekTime = null;
    state.isFetchingChat = false;
    state.chatPrefetchRetryAfter = 0;
    state.chatPrefetchFailCount = 0;
    state.chatEndedOffset = null;
    state.activeAlertKey = null;
    state.dismissedAlertKey = null;
    state.badgesMap = {};
    state.emotesMap = {};
    state.lastRenderedIndex = -1;
    setAlert(null, '');
    setVodMeta(null);
  }

  async function applyManualAdjustment(deltaSeconds) {
    const state = TCS.state;
    if (!state.isSynced || !state.videoEl) return;
    if (TCS.adMonitor?.isAdShowing?.()) {
      setAlert(
        'ad_adjust_blocked',
        t(
          'alertAdAdjustBlocked',
          [],
          'Wait for the ad to finish before adjusting chat sync.'
        ),
        { type: 'info', autoCloseMs: 4000, force: true }
      );
      return;
    }
    const segIdx = getSegmentIndexAt(state.videoEl.currentTime);
    if (segIdx >= 0) {
      const seg = state.syncSegments[segIdx];
      seg.manualAdjustment = (Number(seg.manualAdjustment) || 0) + deltaSeconds;
      state.manualAdjustment = seg.manualAdjustment;
    } else {
      state.manualAdjustment += deltaSeconds;
    }
    if (state.currentYoutubeId) {
      updateCachedManualAdjustment(
        state.currentYoutubeId,
        state.manualAdjustment,
        state.syncSegments
      );
    }

    const newTwitchTime = getEffectiveTwitchTime(state.videoEl.currentTime);
    renderChatForCurrentTime(true);
    await ensureChatLoadedForTime(newTwitchTime);
    TCS.ui?.diagnosticsReport?.scheduleManualAdjustmentCheck?.();
  }

  function resetSessionState() {
    const state = TCS.state;
    state.syncAbortId += 1;
    state.onSyncAbort = null;
    state.isSyncing = false;
    state.isDiscovering = false;
    state.hasAttemptedDiscovery = false;
    state.autoSequenceCheckedYoutubeId = null;
    state.pendingAutoDiscovery = false;
    state.isSynced = false;
    state.discoveryCandidates = [];
    state.lastDiscoveryCandidates = [];
    state.currentYtContext = null;
    state.vodId = null;
    state.vodMeta = null;
    state.calculatedOffset = 0;
    state.syncSegments = [];
    state.manualAdjustment = 0;
    state.lastSyncDiagnostics = null;
    state.lastDiscoveryDiagnostics = null;
    if (state.reportedTriggerKeys) state.reportedTriggerKeys.clear();
    state.chatMessages = [];
    state.chatMessageIds.clear();
    state.vodChatCache = {};
    state.chatCursor = null;
    state.chatCursorOffset = 0;
    state.chatHasNextPage = false;
    state.loadedChatRanges = [];
    state.pendingChatSeekTime = null;
    state.isFetchingChat = false;
    state.chatPrefetchRetryAfter = 0;
    state.chatPrefetchFailCount = 0;
    state.chatEndedOffset = null;
    state.activeAlertKey = null;
    state.activeAlertType = null;
    state.dismissedAlertKey = null;
    state.badgesMap = {};
    state.emotesMap = {};
    TCS.chat?.renderer?.clearPrewarmQueue?.();
    state.lastRenderedIndex = -1;
    state.isAutoScrollPaused = false;
    state.autoSyncedYoutubeId = null;
    setAlert(null, '', { force: true });
    hidePlayerSyncOverlay();
    detachVideoListeners();

    if (state.ui) {
      state.ui.urlInput.value = '';
      state.ui.chatList.innerHTML = `<div class="tcs-chat-placeholder">${t('chatPlaceholder', [], 'Synced chat will appear here.')}</div>`;
      state.ui.resumeScrollBtn.classList.add('hidden');
      state.ui.vodTimeLabel.textContent = '00:00:00';
      state.ui.vodTimeLabel.removeAttribute('href');
      delete state.ui.vodTimeLabel.dataset.vodLinked;
      state.ui.vodTimeLabel.removeAttribute('title');
      state.ui.adjustLabel.textContent = '0s';
      setVodMeta(null);
      setDiscoveryCandidates([]);
      syncClearButtonVisibility();
      setStatus(
        'idle',
        t('statusIdle', [], 'Paste a Twitch VOD URL to start.')
      );
      setProgress(0);
      setControlsDisabled(true);
      applySettingsToUI();
    }
  }

  function cancelSync() {
    const state = TCS.state;
    if (!state.isSyncing && !state.isDiscovering) return;
    state.syncAbortId += 1;
    state.isSyncing = false;
    state.isDiscovering = false;
    hidePlayerSyncOverlay();
    if (typeof state.onSyncAbort === 'function') {
      const abortFn = state.onSyncAbort;
      state.onSyncAbort = null;
      abortFn();
    }
  }

  function clearVodSelection() {
    const state = TCS.state;
    const ytId = getYoutubeVideoId() || state.currentYoutubeId;
    cancelSync();
    if (ytId) {
      removeCachedVodForYoutube(ytId);
    }
    resetSessionState();
    if (state.ui?.urlInput) {
      state.ui.urlInput.focus();
    }
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.session = {
    resetSyncAttemptState,
    applyManualAdjustment,
    resetSessionState,
    cancelSync,
    clearVodSelection,
  };
})();
