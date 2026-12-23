(() => {
  "use strict";

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { PANEL_ID, HEADER_BTN_ID } = TCS.constants;
  const { t } = TCS.i18n;
  const {
    formatTimestamp,
    formatSignedTimestamp,
    buildTwitchTimestampUrl,
    getSegmentIndexAt,
    getManualAdjustmentAt,
    formatCutsSuffix,
  } = TCS.utils;
  const {
    applyFullscreenRect,
    clearFullscreenInlineStyles,
    bindFullscreenInteractions,
  } = TCS.ui.fullscreen;
  const { setStatus, setAlert, setProgress, bindAlertListeners } =
    TCS.ui.alerts;
  const { setDiscoveryCandidates } = TCS.ui.discoveryList;
  const { applySettingsToUI, bindSettingsListeners } = TCS.ui.settingsView;
  const { buildPanelTemplate, queryPanelElements } = TCS.ui.panelTemplate;

  function setControlsDisabled(disabled) {
    const state = TCS.state;
    if (!state.ui) return;
    if (state.ui.urlInput) {
      state.ui.urlInput.disabled = state.isSyncing || state.isDiscovering;
    }
    if (state.ui.autoDiscoverBtn) {
      state.ui.autoDiscoverBtn.disabled =
        state.isSyncing || state.isDiscovering;
    }
    state.ui.syncBtn.disabled = false;
    const isBusy = state.isSyncing || state.isDiscovering;
    state.ui.syncBtn.classList.toggle("tcs-sync-cancel", isBusy);
    state.ui.syncBtn.textContent = isBusy
      ? t("cancelLabel", [], "Cancel")
      : t("syncBtn", [], "Sync");
    state.ui.nudgeButtons.forEach((btn) => {
      btn.disabled = disabled;
    });
    syncClearButtonVisibility();
  }

  function syncClearButtonVisibility() {
    const state = TCS.state;
    if (!state.ui?.clearVodBtn || !state.ui?.urlInput) return;
    const hasValue = Boolean(state.ui.urlInput.value.trim());
    const isBusy = state.isSyncing || state.isDiscovering;
    const show = (hasValue || state.isSynced) && !isBusy;
    state.ui.clearVodBtn.classList.toggle("hidden", !show);
    if (state.ui.syncBtn) {
      state.ui.syncBtn.disabled = !isBusy && !hasValue;
    }
    if (state.ui.autoDiscoverBtn) {
      const hasFailureOrSuggestions =
        state.hasAttemptedDiscovery ||
        state.discoveryCandidates.length > 0 ||
        Boolean(state.activeAlertKey && state.activeAlertType !== "info");
      const shouldHighlightAuto =
        !hasValue && !state.isSynced && !isBusy && !hasFailureOrSuggestions;
      state.ui.autoDiscoverBtn.classList.toggle(
        "tcs-auto-highlight",
        shouldHighlightAuto,
      );
    }
  }

  function setVodMeta(vodMeta) {
    const state = TCS.state;
    if (
      !state.ui?.vodMetaBar ||
      !state.ui?.vodChannelLabel ||
      !state.ui?.vodTitleLabel
    ) {
      return;
    }
    if (!vodMeta || (!vodMeta.channel && !vodMeta.title)) {
      state.ui.vodChannelLabel.textContent = "";
      state.ui.vodChannelLabel.removeAttribute("href");
      state.ui.vodTitleLabel.textContent = "";
      state.ui.vodTitleLabel.removeAttribute("href");
      state.ui.vodMetaBar.title = "";
      state.ui.vodMetaBar.classList.add("hidden");
      return;
    }
    const channel = vodMeta.channel || "Twitch";
    const channelSlug = vodMeta.channelLogin || vodMeta.channel;
    const title = vodMeta.title || `VOD ${vodMeta.id || ""}`;

    state.ui.vodChannelLabel.textContent = channel;
    if (channelSlug) {
      state.ui.vodChannelLabel.href = `https://www.twitch.tv/${encodeURIComponent(channelSlug)}`;
    } else {
      state.ui.vodChannelLabel.removeAttribute("href");
    }

    state.ui.vodTitleLabel.textContent = title;
    if (vodMeta.id) {
      state.ui.vodTitleLabel.href = `https://www.twitch.tv/videos/${encodeURIComponent(vodMeta.id)}`;
    } else {
      state.ui.vodTitleLabel.removeAttribute("href");
    }

    state.ui.vodMetaBar.title = `${channel} — ${title}`;
    state.ui.vodMetaBar.classList.remove("hidden");
  }

  function updateOffsetIndicators(twitchTime) {
    const state = TCS.state;
    if (!state.ui) return;
    const formatted = formatTimestamp(twitchTime);
    state.ui.vodTimeLabel.textContent = formatted;
    if (state.isSynced && state.vodId) {
      const url = buildTwitchTimestampUrl(state.vodId, twitchTime);
      state.ui.vodTimeLabel.href = url;
      state.ui.vodTimeLabel.dataset.vodLinked = "1";
      state.ui.vodTimeLabel.title = t(
        "openTwitchTimestampTitle",
        [formatted],
        `Open Twitch VOD at ${formatted}`,
      );
    } else {
      state.ui.vodTimeLabel.removeAttribute("href");
      delete state.ui.vodTimeLabel.dataset.vodLinked;
      state.ui.vodTimeLabel.removeAttribute("title");
    }
    const ytTime = state.videoEl ? state.videoEl.currentTime : 0;
    const activeAdj = getManualAdjustmentAt(ytTime);
    const sign = activeAdj > 0 ? "+" : "";
    state.ui.adjustLabel.textContent = `${sign}${activeAdj}s`;
    if (state.syncSegments.length > 1) {
      const segIdx = getSegmentIndexAt(ytTime);
      state.ui.adjustLabel.title = t(
        "adjustSegmentTitle",
        [String(segIdx + 1), String(state.syncSegments.length)],
        `Manual adjustment for segment ${segIdx + 1}/${state.syncSegments.length}`,
      );
    } else {
      state.ui.adjustLabel.removeAttribute("title");
    }
  }

  function syncPanelHeightToPlayer() {
    const state = TCS.state;
    if (!state.ui) return;
    const root = state.ui.root;
    if (root.classList.contains("tcs-fullscreen-floating")) {
      applyFullscreenRect();
      return;
    }

    if (root.classList.contains("tcs-collapsed")) {
      root.style.height = "";
      return;
    }

    const playerEl =
      document.querySelector("#movie_player") ||
      document.querySelector("#player-container-outer .html5-video-player");
    if (!playerEl) return;

    const rect = playerEl.getBoundingClientRect();
    if (rect.height >= 200) {
      const targetHeight = Math.max(320, Math.round(rect.height));
      if (root.style.height !== `${targetHeight}px`) {
        state.lastProgrammaticScrollAt = Date.now();
        root.style.height = `${targetHeight}px`;
        if (state.isSynced && !state.isAutoScrollPaused) {
          TCS.chat.renderer.scheduleScrollToBottom();
        }
      }
    }
  }

  function observePlayerHeight() {
    const state = TCS.state;
    if (state.playerResizeObserver) {
      state.playerResizeObserver.disconnect();
      state.playerResizeObserver = null;
    }

    const playerEl =
      document.querySelector("#movie_player") ||
      document.querySelector("#player-container-outer .html5-video-player");
    if (!playerEl) return;

    syncPanelHeightToPlayer();
    state.playerResizeObserver = new ResizeObserver(() => {
      syncPanelHeightToPlayer();
    });
    state.playerResizeObserver.observe(playerEl);
  }

  let resizeRafId = null;
  let resizeTimerId = null;

  function notifyYoutubePlayerResize() {
    if (resizeRafId !== null) {
      cancelAnimationFrame(resizeRafId);
      resizeRafId = null;
    }
    if (resizeTimerId !== null) {
      clearTimeout(resizeTimerId);
      resizeTimerId = null;
    }
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = null;
      window.dispatchEvent(new Event("resize"));
      syncPanelHeightToPlayer();
    });
    resizeTimerId = setTimeout(() => {
      resizeTimerId = null;
      window.dispatchEvent(new Event("resize"));
      syncPanelHeightToPlayer();
    }, 180);
  }

  function unmountPanelElement() {
    const state = TCS.state;
    const existing = document.getElementById(PANEL_ID);
    const hadPanel = Boolean(existing);
    if (existing) {
      existing.remove();
    }
    if (state.playerResizeObserver) {
      state.playerResizeObserver.disconnect();
      state.playerResizeObserver = null;
    }
    return hadPanel;
  }

  function bindCorePanelListeners(ui) {
    const state = TCS.state;
    const { root } = ui;

    ui.collapseBtn.addEventListener("click", () => {
      const collapsed = root.classList.toggle("tcs-collapsed");
      ui.collapseBtn.textContent = collapsed ? "+" : "−";
      syncPanelHeightToPlayer();
    });

    ui.closeBtn.addEventListener("click", () => {
      TCS.actions.closeChatPanel();
    });

    ui.syncBtn.addEventListener("click", () => {
      if (state.isSyncing || state.isDiscovering) {
        TCS.actions.cancelSync();
        return;
      }
      TCS.actions.startSyncFlow(0);
    });
    ui.autoDiscoverBtn.addEventListener("click", () => {
      TCS.actions.runAutoDiscovery();
    });
    ui.urlInput.addEventListener("input", () => {
      syncClearButtonVisibility();
    });
    ui.urlInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        TCS.actions.startSyncFlow(0);
      }
    });
    ui.urlInput.addEventListener("keyup", (e) => e.stopPropagation());
    ui.urlInput.addEventListener("keypress", (e) => e.stopPropagation());

    ui.clearVodBtn.addEventListener("click", () => {
      TCS.actions.clearVodSelection();
    });

    ui.nudgeButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const delta = Number(btn.dataset.delta) || 0;
        TCS.actions.applyManualAdjustment(delta);
      });
    });

    ui.chatList.addEventListener("scroll", () => {
      if (Date.now() - state.lastProgrammaticScrollAt < 180) return;
      const distanceFromBottom =
        ui.chatList.scrollHeight -
        ui.chatList.scrollTop -
        ui.chatList.clientHeight;
      const shouldPause = distanceFromBottom > 32;
      if (shouldPause !== state.isAutoScrollPaused) {
        state.isAutoScrollPaused = shouldPause;
        ui.resumeScrollBtn.classList.toggle("hidden", !shouldPause);
      }
    });

    ui.resumeScrollBtn.addEventListener("click", () => {
      state.isAutoScrollPaused = false;
      ui.resumeScrollBtn.classList.add("hidden");
      TCS.chat.renderer.scrollChatToBottom();
    });
  }

  function bindEmoteModalListeners(ui) {
    const closeEmoteModal = () => {
      ui.emoteModal.classList.add("hidden");
      ui.emoteModalImg.removeAttribute("src");
    };

    ui.chatList.addEventListener("click", (e) => {
      const emoteEl = e.target.closest?.(".tcs-chat-emote-clickable");
      if (!emoteEl) return;
      const name = emoteEl.dataset.emoteName || "";
      const provider = emoteEl.dataset.emoteProvider || "";
      const url = emoteEl.dataset.emoteUrl || "";
      const largeUrl = emoteEl.dataset.emoteLargeUrl || url;

      ui.emoteModalName.textContent = name;
      ui.emoteModalOrigin.textContent = provider;
      ui.emoteModalLink.href = url;
      ui.emoteModalImg.alt = name;
      ui.emoteModalImg.removeAttribute("src");
      ui.emoteModal.classList.remove("hidden");

      TCS.chat.renderer.resolveAssetDataUrl(largeUrl).then((dataUrl) => {
        if (dataUrl && !ui.emoteModal.classList.contains("hidden")) {
          ui.emoteModalImg.src = dataUrl;
          return;
        }
        if (url && url !== largeUrl) {
          TCS.chat.renderer.resolveAssetDataUrl(url).then((fallbackUrl) => {
            if (fallbackUrl && !ui.emoteModal.classList.contains("hidden")) {
              ui.emoteModalImg.src = fallbackUrl;
            }
          });
        }
      });
    });

    ui.emoteModalCloseBtn.addEventListener("click", closeEmoteModal);
    ui.emoteModal.addEventListener("click", (e) => {
      if (e.target === ui.emoteModal) {
        closeEmoteModal();
      }
    });
  }

  function buildPanelUI() {
    let manifestVersion = "";
    try {
      manifestVersion = chrome.runtime.getManifest()?.version || "";
    } catch {
      manifestVersion = "";
    }
    const root = document.createElement("section");
    root.id = PANEL_ID;
    root.className = "tcs-panel";
    root.innerHTML = buildPanelTemplate(manifestVersion);

    const ui = queryPanelElements(root);
    bindSettingsListeners(ui);
    bindFullscreenInteractions(ui);
    bindAlertListeners(ui);
    bindCorePanelListeners(ui);
    bindEmoteModalListeners(ui);
    return ui;
  }

  function findHeaderInsertTarget(buttonsContainer) {
    const notifBtn = buttonsContainer.querySelector(
      "ytd-notification-topbar-button-renderer",
    );
    const children = Array.from(buttonsContainer.children);
    const createBtn = children.find((child) => {
      if (child.id === HEADER_BTN_ID) return false;
      if (child.tagName === "YTD-NOTIFICATION-TOPBAR-BUTTON-RENDERER") {
        return false;
      }
      if (child.querySelector("#avatar-btn")) return false;
      if (child.querySelector('a[href*="accounts.google.com"]')) return false;
      return (
        child.tagName === "YTD-BUTTON-RENDERER" ||
        child.tagName === "YTD-TOPBAR-MENU-BUTTON-RENDERER"
      );
    });
    return { createBtn, notifBtn };
  }

  function syncHeaderToggleButton() {
    const state = TCS.state;
    const existing = document.getElementById(HEADER_BTN_ID);
    const isWatchPage =
      window.location.pathname === "/watch" &&
      Boolean(TCS.utils.getYoutubeVideoId());
    const shouldShow = isWatchPage && !state.settings.hideHeaderButton;

    if (!shouldShow) {
      if (existing) existing.remove();
      return;
    }

    const buttonsContainer =
      document.querySelector("ytd-masthead #end #buttons") ||
      document.querySelector("#masthead #end #buttons");
    if (!buttonsContainer) return;

    let btn = existing;
    if (!btn) {
      btn = document.createElement("button");
      btn.id = HEADER_BTN_ID;
      btn.type = "button";
      btn.className = "tcs-header-toggle-btn";
      const title = t("actionTitle", [], "Twitch Chat Sync — Show / hide chat");
      btn.title = title;
      btn.setAttribute("aria-label", title);

      btn.innerHTML = `
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" shape-rendering="geometricPrecision" aria-hidden="true">
          <path class="tcs-header-icon-bubble" d="M3 7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-8l-4 4v-4H6a3 3 0 0 1-3-3V7z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
          <path class="tcs-header-icon-play" d="M10 7l5 3-5 3V7z" fill="currentColor"/>
        </svg>
      `;

      btn.addEventListener("click", () => {
        TCS.actions.toggleChatPanel();
      });
    }

    if (btn.parentElement !== buttonsContainer) {
      const { createBtn, notifBtn } = findHeaderInsertTarget(buttonsContainer);
      if (createBtn) {
        createBtn.after(btn);
      } else if (notifBtn) {
        notifBtn.before(btn);
      } else {
        buttonsContainer.prepend(btn);
      }
    }

    btn.classList.toggle("tcs-active", Boolean(state.isPanelVisible));
    btn.setAttribute("aria-pressed", state.isPanelVisible ? "true" : "false");
  }

  function updateSyncedStatusBar(youtubeTime = 0) {
    const state = TCS.state;
    if (!state.ui || !state.isSynced) return;
    const segIdx = getSegmentIndexAt(youtubeTime);
    const seg = segIdx >= 0 ? state.syncSegments[segIdx] : null;
    const segOffset = seg ? seg.offset : state.calculatedOffset;
    const segStartYt = seg ? Number(seg.ytStart) || 0 : 0;
    const segConf =
      seg && Number.isFinite(seg.matchConfidence)
        ? seg.matchConfidence
        : state.matchConfidence;
    const syncedLabel = formatTimestamp(Math.max(0, segStartYt + segOffset));
    const segNote = formatCutsSuffix(state.syncSegments);
    setStatus(
      "synced",
      t(
        "statusSynced",
        [syncedLabel, segNote, String(segConf)],
        `Synced at ${syncedLabel}${segNote} • (${segConf}% match)`
      )
    );
  }

  let livePopoverTimerId = null;

  function hideLiveUnsupportedPopover() {
    if (livePopoverTimerId !== null) {
      clearTimeout(livePopoverTimerId);
      livePopoverTimerId = null;
    }
    const existing = document.getElementById("tcs-live-popover");
    if (existing) existing.remove();
  }

  function showLiveUnsupportedPopover() {
    hideLiveUnsupportedPopover();
    const msg = t(
      "errorLiveStreamUnsupported",
      [],
      "This extension does not support live streams yet."
    );
    const popover = document.createElement("div");
    popover.id = "tcs-live-popover";
    popover.className = "tcs-live-popover";
    popover.setAttribute("role", "alert");

    const textEl = document.createElement("span");
    textEl.className = "tcs-live-popover-text";
    textEl.textContent = msg;

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "tcs-live-popover-close";
    closeBtn.setAttribute("aria-label", t("closeLabel", [], "Close"));
    closeBtn.title = t("closeLabel", [], "Close");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideLiveUnsupportedPopover();
    });

    popover.appendChild(textEl);
    popover.appendChild(closeBtn);

    const anchor = document.getElementById(HEADER_BTN_ID);
    document.body.appendChild(popover);

    const viewportW =
      document.documentElement.clientWidth || window.innerWidth;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      const popRect = popover.getBoundingClientRect();
      const top = Math.round(rect.bottom + 10);
      const anchorCenterX = rect.left + rect.width / 2;
      const idealLeft = anchorCenterX - popRect.width / 2;
      const clampedLeft = Math.max(
        12,
        Math.min(viewportW - popRect.width - 12, idealLeft)
      );
      popover.style.top = `${top}px`;
      popover.style.left = `${Math.round(clampedLeft)}px`;
      popover.style.right = "auto";
      const arrowLeft = Math.max(
        14,
        Math.min(popRect.width - 14, anchorCenterX - clampedLeft)
      );
      popover.style.setProperty("--tcs-arrow-left", `${Math.round(arrowLeft)}px`);
    } else {
      popover.style.top = "60px";
      popover.style.right = "16px";
    }

    livePopoverTimerId = setTimeout(hideLiveUnsupportedPopover, 4500);
  }

  function toggleLiveUnsupportedPopover() {
    if (document.getElementById("tcs-live-popover")) {
      hideLiveUnsupportedPopover();
      return;
    }
    showLiveUnsupportedPopover();
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.panel = {
    setStatus,
    setAlert,
    setProgress,
    setVodMeta,
    setDiscoveryCandidates,
    syncClearButtonVisibility,
    setControlsDisabled,
    updateOffsetIndicators,
    updateSyncedStatusBar,
    applySettingsToUI,
    applyFullscreenRect,
    clearFullscreenInlineStyles,
    syncPanelHeightToPlayer,
    observePlayerHeight,
    notifyYoutubePlayerResize,
    unmountPanelElement,
    syncHeaderToggleButton,
    showLiveUnsupportedPopover,
    hideLiveUnsupportedPopover,
    toggleLiveUnsupportedPopover,
    buildPanelUI,
  };
})();
