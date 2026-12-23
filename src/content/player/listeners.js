(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { getEffectiveTwitchTime } = TCS.utils;
  const isAdShowing = () => Boolean(TCS.adMonitor?.isAdShowing?.());

  function stopChatRenderLoop() {
    const state = TCS.state;
    if (state.renderRafId !== null) {
      cancelAnimationFrame(state.renderRafId);
      state.renderRafId = null;
    }
    if (state.scrollRafId !== null) {
      cancelAnimationFrame(state.scrollRafId);
      state.scrollRafId = null;
    }
  }

  function startChatRenderLoop() {
    const state = TCS.state;
    if (
      state.renderRafId !== null ||
      !state.isPanelVisible ||
      !state.videoEl ||
      state.videoEl.paused ||
      state.videoEl.ended ||
      isAdShowing()
    ) {
      return;
    }
    const tick = (now) => {
      state.renderRafId = null;
      if (
        !state.isSynced ||
        !state.isPanelVisible ||
        !state.videoEl ||
        state.videoEl.paused ||
        state.videoEl.ended ||
        isAdShowing()
      ) {
        return;
      }
      if (now - state.lastRenderTickAt >= 90) {
        state.lastRenderTickAt = now;
        TCS.chat.renderer.renderChatForCurrentTime(false);
      }
      state.renderRafId = requestAnimationFrame(tick);
    };
    state.renderRafId = requestAnimationFrame(tick);
  }

  function detachVideoListeners() {
    stopChatRenderLoop();
    const state = TCS.state;
    if (state.boundAdObserverCleanup) {
      state.boundAdObserverCleanup();
      state.boundAdObserverCleanup = null;
    }
    if (state.videoEl) {
      if (state.boundTimeUpdate) {
        state.videoEl.removeEventListener('timeupdate', state.boundTimeUpdate);
      }
      if (state.boundSeeked) {
        state.videoEl.removeEventListener('seeked', state.boundSeeked);
      }
      if (state.boundPlay) {
        state.videoEl.removeEventListener('play', state.boundPlay);
      }
      if (state.boundPause) {
        state.videoEl.removeEventListener('pause', state.boundPause);
      }
      if (state.boundEnded) {
        state.videoEl.removeEventListener('ended', state.boundEnded);
      }
    }
    state.videoEl = null;
    state.boundTimeUpdate = null;
    state.boundSeeked = null;
    state.boundPlay = null;
    state.boundPause = null;
    state.boundEnded = null;
  }

  function attachVideoListeners(videoEl) {
    detachVideoListeners();
    const state = TCS.state;
    state.videoEl = videoEl;
    state.boundTimeUpdate = () => {
      if (!state.isPanelVisible || isAdShowing()) return;
      TCS.chat.renderer.renderChatForCurrentTime(false);
    };
    state.boundSeeked = () => {
      if (!state.isPanelVisible || isAdShowing()) return;
      TCS.chat.renderer.renderChatForCurrentTime(true);
      if (state.isSynced && state.videoEl) {
        TCS.chat.loader.ensureChatLoadedForTime(
          getEffectiveTwitchTime(state.videoEl.currentTime)
        );
      }
    };
    state.boundPlay = () => {
      if (!isAdShowing()) startChatRenderLoop();
    };
    state.boundPause = () => stopChatRenderLoop();
    state.boundEnded = () => {
      stopChatRenderLoop();
      if (isAdShowing()) return;
      if (state.isSynced && state.settings?.clearCacheOnVideoEnd) {
        const ytId =
          state.currentYoutubeId || TCS.utils.getYoutubeVideoId();
        if (ytId) {
          TCS.storage.removeCachedVodForYoutube(ytId);
        }
      }
    };

    videoEl.addEventListener('timeupdate', state.boundTimeUpdate);
    videoEl.addEventListener('seeked', state.boundSeeked);
    videoEl.addEventListener('play', state.boundPlay);
    videoEl.addEventListener('pause', state.boundPause);
    videoEl.addEventListener('ended', state.boundEnded);

    const updateAdPausedStatus = (adPlaying) => {
      if (!state.isSynced || state.isSyncing) return;
      if (adPlaying) {
        stopChatRenderLoop();
        TCS.ui?.panel?.setStatus?.(
          'warn',
          TCS.i18n.t(
            'statusChatPausedAd',
            [],
            'Chat paused (ad playing)...'
          )
        );
        return;
      }
      const ytTime = state.videoEl?.currentTime || 0;
      TCS.ui?.panel?.updateSyncedStatusBar?.(ytTime);
      TCS.chat.renderer.renderChatForCurrentTime(true);
      TCS.chat.loader.ensureChatLoadedForTime(getEffectiveTwitchTime(ytTime));
      if (state.videoEl && !state.videoEl.paused && !state.videoEl.ended) {
        startChatRenderLoop();
      }
    };

    if (TCS.adMonitor?.watchAdState) {
      state.boundAdObserverCleanup = TCS.adMonitor.watchAdState(
        updateAdPausedStatus
      );
    }

    if (isAdShowing()) {
      updateAdPausedStatus(true);
    } else if (!videoEl.paused && !videoEl.ended) {
      startChatRenderLoop();
    }
  }

  TCS.player = {
    stopChatRenderLoop,
    startChatRenderLoop,
    detachVideoListeners,
    attachVideoListeners,
  };
})();
