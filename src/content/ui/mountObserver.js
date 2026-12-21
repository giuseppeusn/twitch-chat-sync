(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    PANEL_ID,
    HEADER_BTN_ID,
    INFO_ALERT_DURATION_MS,
    RELEASES_URL,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const {
    getCachedVodForYoutube,
    getLastSeenVersion,
    setLastSeenVersion,
    getLastSyncedSession,
  } = TCS.storage;
  const { getYoutubeVideoId, sendBackgroundMessage } = TCS.utils;
  const { renderChatForCurrentTime } = TCS.chat.renderer;
  const {
    setAlert,
    syncClearButtonVisibility,
    applySettingsToUI,
    applyFullscreenRect,
    clearFullscreenInlineStyles,
    syncPanelHeightToPlayer,
    observePlayerHeight,
    notifyYoutubePlayerResize,
    unmountPanelElement,
    syncHeaderToggleButton,
    buildPanelUI,
  } = TCS.ui.panel;
  const { attachVideoListeners, detachVideoListeners } = TCS.player;
  const { resetSessionState } = TCS.sync.session;
  const { tryAutoSyncFromCache } = TCS.sync.cacheRestore;

  let isMutatingDom = false;
  let domSyncTimer = null;
  let navSyncTimer = null;
  let isBootstrapped = false;
  let observedLiveChatEl = null;
  let liveChatWasCollapsed = true;
  let isCollapsingYtChat = false;

  function getYoutubeLiveChatFrame() {
    return document.querySelector('ytd-live-chat-frame#chat');
  }

  function collapseYoutubeLiveChatIfOpen() {
    const chatFrame = getYoutubeLiveChatFrame();
    if (!chatFrame || chatFrame.hasAttribute('collapsed')) return false;
    const toggleBtn =
      chatFrame.querySelector('#show-hide-button button') ||
      chatFrame.querySelector('#show-hide-button tp-yt-paper-button') ||
      chatFrame.querySelector('ytd-toggle-button-renderer button');
    if (!toggleBtn) return false;
    isCollapsingYtChat = true;
    try {
      toggleBtn.click();
    } finally {
      setTimeout(() => {
        isCollapsingYtChat = false;
      }, 200);
    }
    liveChatWasCollapsed = true;
    return true;
  }

  const liveChatObserver = new MutationObserver(() => {
    const chatFrame = observedLiveChatEl;
    if (!chatFrame) return;
    const isCollapsed = chatFrame.hasAttribute('collapsed');
    if (liveChatWasCollapsed && !isCollapsed && !isCollapsingYtChat) {
      if (TCS.state.isPanelVisible) {
        TCS.actions?.closeChatPanel?.();
      }
    }
    liveChatWasCollapsed = isCollapsed;
  });

  function syncYoutubeLiveChatObserver() {
    const chatFrame = getYoutubeLiveChatFrame();
    if (chatFrame === observedLiveChatEl) return;
    liveChatObserver.disconnect();
    observedLiveChatEl = chatFrame;
    if (chatFrame) {
      liveChatWasCollapsed = chatFrame.hasAttribute('collapsed');
      liveChatObserver.observe(chatFrame, {
        attributes: true,
        attributeFilter: ['collapsed'],
      });
    } else {
      liveChatWasCollapsed = true;
    }
  }

  function scheduleNavigationMount(delayMs = 250) {
    if (navSyncTimer !== null) {
      clearTimeout(navSyncTimer);
      navSyncTimer = null;
    }
    navSyncTimer = setTimeout(() => {
      navSyncTimer = null;
      mountPanelIfWatchPage();
    }, delayMs);
  }

  function runWithDomMutationGuard(fn) {
    isMutatingDom = true;
    try {
      return fn();
    } finally {
      isMutatingDom = false;
    }
  }

  function isOwnExtensionNode(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest(`#${PANEL_ID}, #${HEADER_BTN_ID}, #tcs-player-overlay`)
    );
  }

  function checkAndShowUpdateAlert() {
    try {
      const currentVersion = chrome.runtime.getManifest()?.version;
      if (!currentVersion) return;
      if (getLastSeenVersion() === currentVersion) return;

      setLastSeenVersion(currentVersion);
      setAlert(
        'extension_updated',
        t(
          'alertExtensionUpdated',
          [currentVersion],
          `Extension updated to v${currentVersion}.`
        ),
        {
          type: 'info',
          link: {
            text: t('alertViewChanges', [], "See what's new"),
            href: RELEASES_URL,
          },
          autoCloseMs: INFO_ALERT_DURATION_MS,
        }
      );
    } catch {
    }
  }

  function checkSequenceAndAutoDiscover(ytId) {
    const state = TCS.state;
    if (state.settings.autoDiscoverSequence === false) {
      return { shouldAutoOpen: false };
    }
    if (state.autoSequenceCheckedYoutubeId === ytId) {
      return { shouldAutoOpen: false };
    }
    const prev = state.lastSyncedSession || getLastSyncedSession();
    if (!prev || !prev.vodId || prev.youtubeId === ytId) {
      return { shouldAutoOpen: false };
    }

    state.autoSequenceCheckedYoutubeId = ytId;

    const suggestedIds = Array.isArray(prev.nextSuggestedVideoIds)
      ? prev.nextSuggestedVideoIds
      : [];
    if (suggestedIds.includes(ytId)) {
      return { shouldAutoOpen: true };
    }

    if (prev.youtubeChannelId) {
      sendBackgroundMessage({
        type: 'GET_YT_VIDEO_CONTEXT',
        youtubeId: ytId,
      })
        .then((ytContext) => {
          if (state.currentYoutubeId !== ytId || !ytContext) return;
          state.currentYtContext = ytContext;
          if (
            state.settings.autoDiscoverSequence === false ||
            state.isPanelVisible ||
            state.isSynced ||
            state.isSyncing ||
            state.isDiscovering ||
            getCachedVodForYoutube(ytId)
          ) {
            return;
          }
          if (
            ytContext.channelId &&
            ytContext.channelId === prev.youtubeChannelId
          ) {
            state.isPanelVisible = true;
            state.pendingAutoDiscovery = true;
            mountPanelIfWatchPage();
          }
        })
        .catch(() => {});
    }

    return { shouldAutoOpen: false };
  }

  function mountPanelIfWatchPage() {
    runWithDomMutationGuard(() => {
      const state = TCS.state;
      const isWatchPage = window.location.pathname === '/watch';
      const ytId = getYoutubeVideoId();

      if (!isWatchPage || !ytId) {
        if (
          state.currentYoutubeId !== null ||
          state.isSynced ||
          state.isSyncing
        ) {
          resetSessionState();
        }
        const wasMounted = unmountPanelElement();
        if (wasMounted) {
          notifyYoutubePlayerResize();
        }
        state.isPanelVisible = false;
        state.currentYoutubeId = null;
        detachVideoListeners();
        syncHeaderToggleButton();
        return;
      }

      if (state.currentYoutubeId !== ytId) {
        TCS.ui?.panel?.hideLiveUnsupportedPopover?.();
        if (state.currentYoutubeId) {
          resetSessionState();
        }
        if (TCS.utils.isActiveYoutubeLiveStream?.()) {
          state.isPanelVisible = false;
        } else {
          const cached = getCachedVodForYoutube(ytId);
          if (cached) {
            state.isPanelVisible = cached.panelVisible !== false;
          } else {
            const seqResult = checkSequenceAndAutoDiscover(ytId);
            state.isPanelVisible = seqResult.shouldAutoOpen;
            if (seqResult.shouldAutoOpen) {
              state.pendingAutoDiscovery = true;
            }
          }
        }
      }
      state.currentYoutubeId = ytId;
      syncHeaderToggleButton();

      if (!state.isPanelVisible) {
        const wasMounted = unmountPanelElement();
        if (wasMounted) {
          notifyYoutubePlayerResize();
        }
        return;
      }

      collapseYoutubeLiveChatIfOpen();
      syncYoutubeLiveChatObserver();

      const secondaryContainer =
        document.querySelector('#secondary #secondary-inner') ||
        document.querySelector('#secondary');

      if (!secondaryContainer) return;

      const watchFlexy = document.querySelector('ytd-watch-flexy');
      const isFullscreen = Boolean(
        (watchFlexy && watchFlexy.hasAttribute('fullscreen')) ||
          document.fullscreenElement
      );
      const isTheater = Boolean(
        watchFlexy && watchFlexy.hasAttribute('theater') && !isFullscreen
      );

      const isNewMount = !document.getElementById(PANEL_ID);
      if (isNewMount && !state.ui) {
        state.ui = buildPanelUI();
        syncClearButtonVisibility();
      }

      const wasFullscreen = state.ui.root.classList.contains(
        'tcs-fullscreen-floating'
      );
      state.ui.root.classList.toggle('tcs-theater-fixed', isTheater);
      state.ui.root.classList.toggle('tcs-fullscreen-floating', isFullscreen);

      if (!isFullscreen && wasFullscreen) {
        clearFullscreenInlineStyles();
      }

      const targetParent = isFullscreen
        ? document.fullscreenElement || watchFlexy || document.body
        : isTheater
          ? document.body
          : secondaryContainer;
      const movedContainer = state.ui.root.parentElement !== targetParent;
      if (movedContainer) {
        if (isFullscreen || isTheater) {
          targetParent.appendChild(state.ui.root);
        } else {
          targetParent.prepend(state.ui.root);
        }
      }

      if (isNewMount || movedContainer || wasFullscreen !== isFullscreen) {
        applySettingsToUI();
        if (isNewMount) {
          checkAndShowUpdateAlert();
        }
        if (isFullscreen) {
          applyFullscreenRect();
        } else {
          observePlayerHeight();
          notifyYoutubePlayerResize();
        }
        if (state.isSynced) {
          renderChatForCurrentTime(true);
        }
        tryAutoSyncFromCache(ytId);
      } else {
        syncPanelHeightToPlayer();
        tryAutoSyncFromCache(ytId);
      }

      if (
        state.pendingAutoDiscovery &&
        !state.isSynced &&
        !state.isSyncing &&
        !state.isDiscovering &&
        !getCachedVodForYoutube(ytId)
      ) {
        state.pendingAutoDiscovery = false;
        setTimeout(() => {
          if (
            state.currentYoutubeId === ytId &&
            state.isPanelVisible &&
            !state.isSynced &&
            !state.isSyncing &&
            !state.isDiscovering
          ) {
            TCS.actions?.runAutoDiscovery?.();
          }
        }, 0);
      }
    });
  }

  function reconcileDomState() {
    if (window.location.pathname !== '/watch') {
      if (
        TCS.state.currentYoutubeId !== null ||
        document.getElementById(PANEL_ID) ||
        document.getElementById(HEADER_BTN_ID)
      ) {
        mountPanelIfWatchPage();
      }
      return;
    }

    const ytId = getYoutubeVideoId();
    if (ytId !== TCS.state.currentYoutubeId) {
      mountPanelIfWatchPage();
      return;
    }

    if (
      !TCS.state.settings.hideHeaderButton &&
      !document.getElementById(HEADER_BTN_ID)
    ) {
      runWithDomMutationGuard(() => syncHeaderToggleButton());
    }

    if (TCS.state.isPanelVisible) {
      const panelEl = document.getElementById(PANEL_ID);
      const watchFlexy = document.querySelector('ytd-watch-flexy');
      const shouldBeFullscreen = Boolean(
        (watchFlexy && watchFlexy.hasAttribute('fullscreen')) ||
          document.fullscreenElement
      );
      const shouldBeTheater = Boolean(
        watchFlexy &&
          watchFlexy.hasAttribute('theater') &&
          !shouldBeFullscreen
      );
      const isTheaterFixed = Boolean(
        panelEl && panelEl.classList.contains('tcs-theater-fixed')
      );
      const isFullscreenFloating = Boolean(
        panelEl && panelEl.classList.contains('tcs-fullscreen-floating')
      );
      if (
        !panelEl ||
        shouldBeTheater !== isTheaterFixed ||
        shouldBeFullscreen !== isFullscreenFloating
      ) {
        mountPanelIfWatchPage();
      }
    }

    syncYoutubeLiveChatObserver();

    if (TCS.state.isSynced) {
      const currentVideo = document.querySelector('video.html5-main-video');
      if (
        currentVideo &&
        (!TCS.state.videoEl ||
          !TCS.state.videoEl.isConnected ||
          currentVideo !== TCS.state.videoEl)
      ) {
        attachVideoListeners(currentVideo);
        renderChatForCurrentTime(true);
      }
    }
  }

  function scheduleDomSync(delayMs = 150) {
    if (domSyncTimer !== null) return;
    domSyncTimer = setTimeout(() => {
      domSyncTimer = null;
      reconcileDomState();
    }, delayMs);
  }

  const domObserver = new MutationObserver((mutations) => {
    if (isMutatingDom) return;
    let hasRelevantMutation = false;
    for (let i = 0; i < mutations.length; i++) {
      if (!isOwnExtensionNode(mutations[i].target)) {
        hasRelevantMutation = true;
        break;
      }
    }
    if (!hasRelevantMutation) return;
    scheduleDomSync(150);
  });

  function isYoutubeShellReady() {
    if (!document.body) return false;
    if (window.location.pathname !== '/watch') {
      return Boolean(document.querySelector('ytd-app'));
    }
    return Boolean(
      document.querySelector('ytd-watch-flexy') &&
        (document.querySelector('#movie_player') ||
          document.querySelector('video.html5-main-video'))
    );
  }

  function bootstrapExtension() {
    if (isBootstrapped) return;
    isBootstrapped = true;

    const observeTarget = document.body || document.documentElement;
    if (observeTarget) {
      domObserver.observe(observeTarget, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['theater', 'fullscreen'],
      });
    }

    mountPanelIfWatchPage();
  }

  function bindNavigationListeners() {
    const onSpaNavigate = () => {
      if (!isBootstrapped) {
        bootstrapExtension();
        return;
      }
      scheduleNavigationMount(250);
    };

    window.addEventListener('yt-navigate-finish', onSpaNavigate);
    window.addEventListener('yt-page-data-updated', onSpaNavigate);
    window.addEventListener('popstate', onSpaNavigate);

    document.addEventListener('fullscreenchange', () => {
      if (window.location.pathname === '/watch') {
        mountPanelIfWatchPage();
        setTimeout(mountPanelIfWatchPage, 60);
      }
    });

    window.addEventListener('resize', () => {
      if (
        TCS.state.ui?.root?.classList.contains('tcs-fullscreen-floating')
      ) {
        applyFullscreenRect();
      }
    });
  }

  function scheduleBootstrap() {
    const startWhenShellReady = () => {
      if (isBootstrapped) return;
      if (isYoutubeShellReady()) {
        requestAnimationFrame(bootstrapExtension);
        return;
      }
      const startedAt = Date.now();
      const poll = setInterval(() => {
        if (isBootstrapped) {
          clearInterval(poll);
          return;
        }
        if (isYoutubeShellReady() || Date.now() - startedAt >= 4000) {
          clearInterval(poll);
          requestAnimationFrame(bootstrapExtension);
        }
      }, 200);
    };

    if (document.readyState === 'complete') {
      startWhenShellReady();
      return;
    }

    let loadFallbackTimer = setTimeout(() => {
      loadFallbackTimer = null;
      startWhenShellReady();
    }, 3500);

    window.addEventListener(
      'load',
      () => {
        if (loadFallbackTimer !== null) {
          clearTimeout(loadFallbackTimer);
          loadFallbackTimer = null;
        }
        startWhenShellReady();
      },
      { once: true }
    );
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.mountObserver = {
    mountPanelIfWatchPage,
    bindNavigationListeners,
    scheduleBootstrap,
    collapseYoutubeLiveChatIfOpen,
  };
})();
