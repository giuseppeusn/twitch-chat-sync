(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { t } = TCS.i18n;
  const { showPlayerSyncOverlay, hidePlayerSyncOverlay } = TCS.ui.overlay;
  const {
    setStatus,
    setProgress,
    syncClearButtonVisibility,
    setControlsDisabled,
  } = TCS.ui.panel;

  function isVideoMetadataReady(el) {
    return Boolean(
      el &&
        el.readyState >= 2 &&
        el.videoWidth > 0 &&
        Number.isFinite(el.duration) &&
        el.duration > 0
    );
  }

  function restoreSyncButtonUI(state) {
    if (!state.ui) return;
    if (state.ui.urlInput) {
      state.ui.urlInput.disabled = false;
    }
    state.ui.syncBtn.disabled = false;
    state.ui.syncBtn.classList.remove('tcs-sync-cancel');
    state.ui.syncBtn.textContent = t('syncBtn', [], 'Sync');
  }

  function acquireSyncPlayerLock(videoEl, abortId) {
    const state = TCS.state;
    const isAdShowing = () => Boolean(TCS.adMonitor?.isAdShowing?.());
    let shouldResumeAfterSync = !videoEl.paused && !videoEl.ended;
    let isSuspended = false;

    const onSyncPreventPlay = () => {
      if (!state.isSyncing || state.syncAbortId !== abortId) return;
      if (isSuspended || isAdShowing()) return;
      shouldResumeAfterSync = true;
      if (isVideoMetadataReady(videoEl)) {
        videoEl.pause();
      }
    };

    const onMetadataReadyPause = () => {
      if (!state.isSyncing || state.syncAbortId !== abortId) return;
      if (isSuspended || isAdShowing()) return;
      if (!videoEl.paused && !videoEl.ended && isVideoMetadataReady(videoEl)) {
        shouldResumeAfterSync = true;
        videoEl.pause();
      }
    };

    const cleanupSyncVideoListeners = () => {
      videoEl.removeEventListener('play', onSyncPreventPlay);
      videoEl.removeEventListener('playing', onSyncPreventPlay);
      videoEl.removeEventListener('loadedmetadata', onMetadataReadyPause);
      videoEl.removeEventListener('loadeddata', onMetadataReadyPause);
      videoEl.removeEventListener('canplay', onMetadataReadyPause);
    };

    state.onSyncAbort = () => {
      cleanupSyncVideoListeners();
      if (
        shouldResumeAfterSync &&
        videoEl.isConnected &&
        !videoEl.ended &&
        !isAdShowing()
      ) {
        videoEl.play().catch(() => {});
      }
      setProgress(0);
      setControlsDisabled(true);
      setStatus(
        'idle',
        t('statusIdle', [], 'Paste a Twitch VOD URL to start.')
      );
      restoreSyncButtonUI(state);
      syncClearButtonVisibility();
    };

    videoEl.addEventListener('play', onSyncPreventPlay);
    videoEl.addEventListener('playing', onSyncPreventPlay);
    videoEl.addEventListener('loadedmetadata', onMetadataReadyPause);
    videoEl.addEventListener('loadeddata', onMetadataReadyPause);
    videoEl.addEventListener('canplay', onMetadataReadyPause);
    if (shouldResumeAfterSync && isVideoMetadataReady(videoEl) && !isAdShowing()) {
      videoEl.pause();
    }
    if (!isAdShowing()) {
      showPlayerSyncOverlay();
    }

    const release = () => {
      cleanupSyncVideoListeners();
      if (state.syncAbortId === abortId) {
        state.onSyncAbort = null;
        state.isSyncing = false;
        hidePlayerSyncOverlay();
        if (
          shouldResumeAfterSync &&
          videoEl.isConnected &&
          !videoEl.ended &&
          !isAdShowing()
        ) {
          videoEl.play().catch(() => {});
        }
        restoreSyncButtonUI(state);
        syncClearButtonVisibility();
      }
    };

    release.setSuspended = (suspended) => {
      isSuspended = Boolean(suspended);
      if (state.syncAbortId !== abortId || !state.isSyncing) return;
      if (isSuspended) {
        hidePlayerSyncOverlay();
        return;
      }
      if (!isAdShowing()) {
        showPlayerSyncOverlay();
        const activeEl =
          videoEl && videoEl.isConnected
            ? videoEl
            : document.querySelector('video.html5-main-video') || videoEl;
        if (
          activeEl &&
          !activeEl.paused &&
          !activeEl.ended &&
          isVideoMetadataReady(activeEl)
        ) {
          shouldResumeAfterSync = true;
          activeEl.pause();
        }
      }
    };

    return release;
  }

  TCS.player = TCS.player || {};
  TCS.player.acquireSyncPlayerLock = acquireSyncPlayerLock;
})();
