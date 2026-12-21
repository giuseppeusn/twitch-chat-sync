(() => {
  'use strict';

  if (window.__TWITCH_CHAT_SYNC_LOADED__) return;
  window.__TWITCH_CHAT_SYNC_LOADED__ = true;

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { updateCachedPanelVisible } = TCS.storage;
  const { getYoutubeVideoId } = TCS.utils;
  const { runAutoDiscovery } = TCS.sync.discovery;
  const {
    applyManualAdjustment,
    resetSessionState,
    cancelSync,
    clearVodSelection,
  } = TCS.sync.session;
  const { startSyncFlow, selectDiscoveredVod } = TCS.sync.controller;
  const {
    notifyYoutubePlayerResize,
    unmountPanelElement,
    syncHeaderToggleButton,
  } = TCS.ui.panel;
  const {
    mountPanelIfWatchPage,
    bindNavigationListeners,
    scheduleBootstrap,
  } = TCS.ui.mountObserver;

  function closeChatPanel() {
    const state = TCS.state;
    const ytId = getYoutubeVideoId() || state.currentYoutubeId;
    state.isPanelVisible = false;
    TCS.player?.stopChatRenderLoop?.();
    if (ytId) {
      updateCachedPanelVisible(ytId, false);
    }
    cancelSync();
    unmountPanelElement();
    syncHeaderToggleButton();
    notifyYoutubePlayerResize();
  }

  function toggleChatPanel() {
    const ytId = getYoutubeVideoId();
    if (window.location.pathname !== '/watch' || !ytId) return;
    if (TCS.state.isPanelVisible) {
      closeChatPanel();
    } else {
      if (TCS.utils.isActiveYoutubeLiveStream?.()) {
        TCS.ui?.panel?.toggleLiveUnsupportedPopover?.();
        return;
      }
      TCS.ui?.panel?.hideLiveUnsupportedPopover?.();
      TCS.state.isPanelVisible = true;
      updateCachedPanelVisible(ytId, true);
      TCS.ui?.mountObserver?.collapseYoutubeLiveChatIfOpen?.();
      mountPanelIfWatchPage();
      if (TCS.state.isSynced && !TCS.adMonitor?.isAdShowing?.()) {
        TCS.chat?.renderer?.renderChatForCurrentTime?.(true);
        TCS.player?.startChatRenderLoop?.();
      }
    }
  }

  TCS.actions = {
    startSyncFlow,
    runAutoDiscovery,
    selectDiscoveredVod,
    cancelSync,
    applyManualAdjustment,
    resetSessionState,
    clearVodSelection,
    closeChatPanel,
    toggleChatPanel,
  };

  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request?.type === 'TOGGLE_CHAT_PANEL') {
      toggleChatPanel();
      sendResponse({ ok: true, visible: TCS.state.isPanelVisible });
    }
  });

  bindNavigationListeners();
  scheduleBootstrap();
})();
