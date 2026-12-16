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
  } = TCS.storage;
  const { getYoutubeVideoId } = TCS.utils;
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
  let isBootstrapped = false;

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
        if (state.currentYoutubeId) {
          resetSessionState();
        }
        const cached = getCachedVodForYoutube(ytId);
        state.isPanelVisible = cached ? cached.panelVisible !== false : false;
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

    if (
      TCS.state.isSynced &&
      (!TCS.state.videoEl || !TCS.state.videoEl.isConnected)
    ) {
      const currentVideo = document.querySelector('video.html5-main-video');
      if (currentVideo) {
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
    window.addEventListener('yt-navigate-finish', () => {
      if (!isBootstrapped) {
        bootstrapExtension();
        return;
      }
      setTimeout(mountPanelIfWatchPage, 250);
    });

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
  };
})();
