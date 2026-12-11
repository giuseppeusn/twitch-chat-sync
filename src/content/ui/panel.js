(() => {
  "use strict";

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    PANEL_ID,
    HEADER_BTN_ID,
    PLAYER_OVERLAY_ID,
    FULLSCREEN_MIN_WIDTH,
    FULLSCREEN_MIN_HEIGHT,
    FULLSCREEN_DEFAULT_WIDTH,
    FULLSCREEN_DEFAULT_HEIGHT,
    RELEASES_URL,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const { saveSettings, clearVodCache } = TCS.storage;
  const {
    formatTimestamp,
    buildTwitchTimestampUrl,
    getReadableColor,
    getSegmentIndexAt,
    getManualAdjustmentAt,
  } = TCS.utils;

  function hexToRgb(hex) {
    const clean = String(hex || "").replace("#", "");
    if (clean.length !== 6) return { r: 24, g: 24, b: 27 };
    const num = parseInt(clean, 16);
    if (!Number.isFinite(num)) return { r: 24, g: 24, b: 27 };
    return {
      r: (num >> 16) & 255,
      g: (num >> 8) & 255,
      b: num & 255,
    };
  }

  function clampFullscreenRect(rect) {
    const vw = Math.max(FULLSCREEN_MIN_WIDTH, window.innerWidth || 1280);
    const vh = Math.max(FULLSCREEN_MIN_HEIGHT, window.innerHeight || 720);
    const width = Math.min(
      vw,
      Math.max(FULLSCREEN_MIN_WIDTH, Math.round(rect.width)),
    );
    const height = Math.min(
      vh,
      Math.max(FULLSCREEN_MIN_HEIGHT, Math.round(rect.height)),
    );
    const left = Math.min(
      Math.max(0, Math.round(rect.left)),
      Math.max(0, vw - width),
    );
    const top = Math.min(
      Math.max(0, Math.round(rect.top)),
      Math.max(0, vh - height),
    );
    return { left, top, width, height };
  }

  function getDefaultFullscreenRect() {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const width = Math.min(FULLSCREEN_DEFAULT_WIDTH, vw);
    const height = Math.min(
      FULLSCREEN_DEFAULT_HEIGHT,
      Math.max(FULLSCREEN_MIN_HEIGHT, vh - 80),
    );
    return clampFullscreenRect({
      left: vw - width - 24,
      top: 24,
      width,
      height,
    });
  }

  function applyFullscreenRect(rectOverride) {
    const state = TCS.state;
    if (!state.ui || !state.ui.root) return null;
    const root = state.ui.root;
    if (!root.classList.contains("tcs-fullscreen-floating")) return null;

    const rect = clampFullscreenRect(
      rectOverride ||
        state.settings.fullscreenRect ||
        getDefaultFullscreenRect(),
    );
    root.style.left = `${rect.left}px`;
    root.style.top = `${rect.top}px`;
    root.style.width = `${rect.width}px`;
    if (root.classList.contains("tcs-collapsed")) {
      root.style.height = "";
    } else {
      root.style.height = `${rect.height}px`;
    }
    return rect;
  }

  function clearFullscreenInlineStyles() {
    const state = TCS.state;
    if (!state.ui || !state.ui.root) return;
    const root = state.ui.root;
    root.style.left = "";
    root.style.top = "";
    root.style.width = "";
  }

  function setStatus(kind, text) {
    const state = TCS.state;
    if (!state.ui) return;
    const effectiveKind =
      kind === "synced" &&
      state.activeAlertKey &&
      state.activeAlertType !== "info"
        ? "warn"
        : kind;
    state.ui.statusDot.className = `tcs-status-dot tcs-dot-${effectiveKind}`;
    state.ui.statusText.textContent = text;

    if (state.isSyncing && kind === "loading") {
      const overlayStatus = document.querySelector(
        `#${PLAYER_OVERLAY_ID} .tcs-overlay-status`,
      );
      if (overlayStatus) overlayStatus.textContent = text;
    }
  }

  let alertTimerId = null;
  let alertTimerRemainingMs = 0;
  let alertTimerStartedAt = 0;

  function clearAlertTimer() {
    if (alertTimerId !== null) {
      clearTimeout(alertTimerId);
      alertTimerId = null;
    }
    alertTimerRemainingMs = 0;
    alertTimerStartedAt = 0;
    const bar = TCS.state.ui?.alertTimerBar;
    if (bar) {
      bar.style.animation = "none";
      bar.style.animationPlayState = "running";
    }
  }

  function scheduleAlertAutoClose(delayMs) {
    clearAlertTimer();
    if (!delayMs || delayMs <= 0) return;
    const bar = TCS.state.ui?.alertTimerBar;
    alertTimerRemainingMs = delayMs;
    alertTimerStartedAt = Date.now();
    if (bar) {
      bar.style.animation = "none";
      void bar.offsetWidth;
      bar.style.animation = `tcs-alert-countdown ${delayMs}ms linear forwards`;
      bar.style.animationPlayState = "running";
    }
    alertTimerId = setTimeout(() => {
      alertTimerId = null;
      alertTimerRemainingMs = 0;
      const state = TCS.state;
      if (state.activeAlertKey) {
        state.dismissedAlertKey = state.activeAlertKey;
      }
      setAlert(null, "", { force: true });
    }, delayMs);
  }

  function setAlert(key, text, options = {}) {
    const state = TCS.state;
    if (!state.ui?.alertBanner || !state.ui?.alertText) return;
    const {
      type = "warn",
      link = null,
      autoCloseMs = 0,
      force = false,
    } = options;

    if (!key || !text) {
      if (!force && state.activeAlertType === "info") {
        return;
      }
      clearAlertTimer();
      state.activeAlertKey = null;
      state.activeAlertType = null;
      state.ui.alertBanner.classList.add("hidden");
      state.ui.alertBanner.classList.remove(
        "tcs-alert-info",
        "tcs-alert-error",
        "tcs-alert-has-timer",
      );
      state.ui.alertText.textContent = "";
      delete state.ui.alertText.dataset.alertBaseText;
      if (state.ui.statusDot && state.isSynced && !state.isSyncing) {
        state.ui.statusDot.className = "tcs-status-dot tcs-dot-synced";
      }
      return;
    }

    if (state.dismissedAlertKey === key) return;
    if (
      state.activeAlertKey === key &&
      state.activeAlertType === type &&
      state.ui.alertText.dataset.alertBaseText === text &&
      !link
    ) {
      return;
    }

    clearAlertTimer();
    state.activeAlertKey = key;
    state.activeAlertType = type;

    state.ui.alertText.textContent = "";
    state.ui.alertText.dataset.alertBaseText = text;
    state.ui.alertText.appendChild(document.createTextNode(text));

    if (link?.href && link?.text) {
      state.ui.alertText.appendChild(document.createTextNode(" "));
      const anchor = document.createElement("a");
      anchor.className = "tcs-alert-link";
      anchor.href = link.href;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.textContent = link.text;
      state.ui.alertText.appendChild(anchor);
    }

    state.ui.alertBanner.classList.toggle("tcs-alert-info", type === "info");
    state.ui.alertBanner.classList.toggle("tcs-alert-error", type === "error");
    const hasTimer = Number(autoCloseMs) > 0;
    state.ui.alertBanner.classList.toggle("tcs-alert-has-timer", hasTimer);
    state.ui.alertBanner.classList.remove("hidden");

    if (hasTimer) {
      scheduleAlertAutoClose(Number(autoCloseMs));
    }

    if (state.ui.statusDot && state.isSynced && !state.isSyncing) {
      state.ui.statusDot.className =
        type === "info"
          ? "tcs-status-dot tcs-dot-synced"
          : "tcs-status-dot tcs-dot-warn";
    }
  }

  function setProgress(percent) {
    const state = TCS.state;
    if (!state.ui) return;
    const clamped = Math.max(0, Math.min(100, percent));
    state.ui.progressBar.style.width = `${clamped}%`;
    state.ui.progressBar.style.opacity =
      clamped > 0 && clamped < 100 ? "1" : "0";

    if (state.isSyncing) {
      const overlayBar = document.querySelector(
        `#${PLAYER_OVERLAY_ID} .tcs-overlay-progress-bar`,
      );
      if (overlayBar) overlayBar.style.width = `${clamped}%`;
    }
  }

  function setControlsDisabled(disabled) {
    const state = TCS.state;
    if (!state.ui) return;
    if (state.ui.urlInput) {
      state.ui.urlInput.disabled = state.isSyncing || state.isDiscovering;
    }
    if (state.ui.autoDiscoverBtn) {
      state.ui.autoDiscoverBtn.disabled = state.isSyncing || state.isDiscovering;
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
        shouldHighlightAuto
      );
    }
  }

  function formatShortDate(isoStr) {
    if (!isoStr) return "";
    const ms = Date.parse(isoStr);
    if (!Number.isFinite(ms)) return "";
    try {
      return new Date(ms).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
    } catch {
      return "";
    }
  }

  function setDiscoveryCandidates(candidates) {
    const state = TCS.state;
    state.discoveryCandidates = Array.isArray(candidates) ? candidates : [];
    const listEl = state.ui?.discoveryList;
    if (!listEl) return;

    listEl.innerHTML = "";
    if (state.discoveryCandidates.length === 0) {
      listEl.classList.add("hidden");
      return;
    }

    const header = document.createElement("div");
    header.className = "tcs-discovery-header";
    const titleSpan = document.createElement("span");
    titleSpan.textContent = t(
      "discoverySuggestionsHeader",
      [],
      "Suggested VODs (click to sync):"
    );
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "tcs-discovery-close";
    closeBtn.title = t("closeLabel", [], "Close");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => setDiscoveryCandidates([]));
    header.append(titleSpan, closeBtn);
    listEl.appendChild(header);

    const videoEl = document.querySelector("video.html5-main-video");

    for (const cand of state.discoveryCandidates) {
      const row = document.createElement("div");
      row.className = "tcs-discovery-row";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tcs-discovery-item";
      btn.title = cand.title || `VOD ${cand.id}`;

      const titleEl = document.createElement("span");
      titleEl.className = "tcs-discovery-item-title";
      titleEl.textContent = cand.title || `VOD ${cand.id}`;

      const metaEl = document.createElement("span");
      metaEl.className = "tcs-discovery-item-meta";
      const metaNodes = [];

      const shortDate = formatShortDate(cand.createdAt);
      if (shortDate) {
        const dateEl = document.createElement("span");
        dateEl.textContent = shortDate;
        metaNodes.push(dateEl);
      }

      if (cand.lengthSeconds > 0) {
        const durEl = document.createElement("span");
        durEl.textContent = formatTimestamp(cand.lengthSeconds);
        metaNodes.push(durEl);
      }

      const resolveVodUrl = () => {
        if (Number.isFinite(cand.offset)) {
          const ytTime =
            videoEl && Number.isFinite(videoEl.currentTime)
              ? videoEl.currentTime
              : 0;
          const targetSec = Math.max(0, Math.floor(cand.offset + ytTime));
          return {
            url: buildTwitchTimestampUrl(cand.id, targetSec),
            targetSec,
          };
        }
        return {
          url: `https://www.twitch.tv/videos/${encodeURIComponent(cand.id)}`,
          targetSec: null,
        };
      };

      const initialTarget = resolveVodUrl();
      let offsetTextNode = null;

      if (initialTarget.targetSec !== null) {
        const offsetEl = document.createElement("span");
        offsetEl.className = "tcs-discovery-offset";
        offsetEl.innerHTML = `<svg class="tcs-discovery-clock-icon" viewBox="0 0 16 16" width="11" height="11" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.6V8l2.2 1.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        offsetTextNode = document.createTextNode(
          formatTimestamp(initialTarget.targetSec)
        );
        offsetEl.append(offsetTextNode);
        metaNodes.push(offsetEl);
      }

      if (typeof cand.confidence === "number" && Number.isFinite(cand.confidence)) {
        const pct = Math.round(cand.confidence);
        const matchEl = document.createElement("span");
        const tierClass =
          pct >= 50
            ? "tcs-match-high"
            : pct >= 25
              ? "tcs-match-med"
              : "tcs-match-low";
        matchEl.className = `tcs-discovery-match ${tierClass}`;
        matchEl.textContent = `${pct}%`;
        metaNodes.push(matchEl);
      }

      metaNodes.forEach((node, idx) => {
        if (idx > 0) {
          const sep = document.createElement("span");
          sep.className = "tcs-discovery-sep";
          sep.setAttribute("aria-hidden", "true");
          sep.textContent = "•";
          metaEl.append(sep);
        }
        metaEl.append(node);
      });

      btn.append(titleEl, metaEl);
      btn.addEventListener("click", () => {
        TCS.actions.selectDiscoveredVod(cand.id);
      });

      const openLink = document.createElement("a");
      openLink.className = "tcs-discovery-open-btn";
      openLink.target = "_blank";
      openLink.rel = "noopener noreferrer";
      openLink.href = initialTarget.url;
      openLink.title =
        initialTarget.targetSec !== null
          ? t(
              "openTwitchTimestampTitle",
              [formatTimestamp(initialTarget.targetSec)],
              `Open VOD on Twitch at ${formatTimestamp(initialTarget.targetSec)}`
            )
          : t("discoveryOpenVodTitle", [], "Open VOD on Twitch");
      openLink.setAttribute("aria-label", openLink.title);
      openLink.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true"><path d="M6.5 3.5H3.75A1.25 1.25 0 0 0 2.5 4.75v7.5A1.25 1.25 0 0 0 3.75 13.5h7.5a1.25 1.25 0 0 0 1.25-1.25V9.5M9.5 2.5h4m0 0v4m0-4L7.5 8.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      const syncLinkTimestamp = () => {
        const latest = resolveVodUrl();
        openLink.href = latest.url;
        if (latest.targetSec !== null) {
          const tsLabel = formatTimestamp(latest.targetSec);
          if (offsetTextNode) offsetTextNode.textContent = tsLabel;
          openLink.title = t(
            "openTwitchTimestampTitle",
            [tsLabel],
            `Open VOD on Twitch at ${tsLabel}`
          );
          openLink.setAttribute("aria-label", openLink.title);
        }
      };
      openLink.addEventListener("pointerenter", syncLinkTimestamp);
      openLink.addEventListener("click", (e) => {
        e.stopPropagation();
        syncLinkTimestamp();
      });

      row.append(btn, openLink);
      listEl.appendChild(row);
    }

    listEl.classList.remove("hidden");
  }

  function setVodMeta(vodMeta) {
    const state = TCS.state;
    if (
      !state.ui?.vodMetaBar ||
      !state.ui?.vodChannelLabel ||
      !state.ui?.vodTitleLabel
    )
      return;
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

  function applySettingsToUI() {
    const state = TCS.state;
    if (!state.ui) return;
    const s = state.settings;
    const fontSize = Math.min(20, Math.max(11, Number(s.fontSize) || 14));
    const timeSize = Math.max(9, Math.round(fontSize * (12 / 14)));
    const emoteSize = Math.round(fontSize * (22 / 14));
    const badgeSize = Math.round(fontSize * (18 / 14));

    const root = state.ui.root;
    root.style.setProperty("--tcs-chat-font-size", `${fontSize}px`);
    root.style.setProperty("--tcs-chat-time-size", `${timeSize}px`);
    root.style.setProperty("--tcs-chat-emote-size", `${emoteSize}px`);
    root.style.setProperty("--tcs-chat-badge-size", `${badgeSize}px`);
    root.classList.toggle("tcs-hide-timestamps", !s.showTimestamps);
    root.classList.toggle("tcs-hide-subs", Boolean(s.hideSubscriptions));

    if (state.ui.fontSizeValue) {
      state.ui.fontSizeValue.textContent = `${fontSize}px`;
    }
    if (state.ui.fontSlider) {
      state.ui.fontSlider.value = String(fontSize);
    }
    const allEmotesOn =
      s.showTwitchEmotes &&
      s.showBttvEmotes &&
      s.show7tvEmotes &&
      s.showFfzEmotes;
    const someEmotesOn =
      s.showTwitchEmotes ||
      s.showBttvEmotes ||
      s.show7tvEmotes ||
      s.showFfzEmotes;

    if (state.ui.optAllEmotes) {
      state.ui.optAllEmotes.checked = allEmotesOn;
      state.ui.optAllEmotes.indeterminate = someEmotesOn && !allEmotesOn;
    }
    const emoteCheckboxes = [
      [state.ui.optTwitchEmotes, s.showTwitchEmotes],
      [state.ui.optBttvEmotes, s.showBttvEmotes],
      [state.ui.opt7tvEmotes, s.show7tvEmotes],
      [state.ui.optFfzEmotes, s.showFfzEmotes],
    ];
    for (const [el, checked] of emoteCheckboxes) {
      if (!el) continue;
      el.checked = checked;
      el.disabled = allEmotesOn;
      const label = el.closest(".tcs-check-item");
      if (label) {
        label.classList.toggle("tcs-disabled", allEmotesOn);
      }
    }
    if (state.ui.optTimestamps) {
      state.ui.optTimestamps.checked = s.showTimestamps;
    }
    if (state.ui.optHideSubs) {
      state.ui.optHideSubs.checked = !s.hideSubscriptions;
    }
    if (state.ui.optReadableColors) {
      state.ui.optReadableColors.checked = s.readableColors !== false;
    }
    if (state.ui.optHideHeaderButton) {
      state.ui.optHideHeaderButton.checked = Boolean(s.hideHeaderButton);
    }
    if (state.ui.optClearCacheOnEnd) {
      state.ui.optClearCacheOnEnd.checked = s.clearCacheOnVideoEnd !== false;
    }
    if (state.ui.optSyncOverlay) {
      state.ui.optSyncOverlay.value =
        s.syncOverlayMode === "hide" ? "hide" : "blur";
    }
    const activeOverlay = document.getElementById(PLAYER_OVERLAY_ID);
    if (activeOverlay) {
      activeOverlay.classList.toggle(
        "tcs-overlay-hide",
        s.syncOverlayMode === "hide",
      );
    }
    syncHeaderToggleButton();

    if (Array.isArray(state.ui.previewAuthors)) {
      for (const authorEl of state.ui.previewAuthors) {
        const rawColor = authorEl.dataset.rawColor || "#5b21b6";
        authorEl.style.color =
          s.readableColors !== false ? getReadableColor(rawColor) : rawColor;
      }
    }
    if (state.ui.previewTwitchEmote) {
      state.ui.previewTwitchEmote.textContent = s.showTwitchEmotes
        ? ""
        : "Kappa";
      state.ui.previewTwitchEmote.classList.toggle(
        "tcs-preview-is-text",
        !s.showTwitchEmotes,
      );
    }
    if (state.ui.previewBttvEmote) {
      state.ui.previewBttvEmote.textContent = s.showBttvEmotes ? "" : "KEKW";
      state.ui.previewBttvEmote.classList.toggle(
        "tcs-preview-is-text",
        !s.showBttvEmotes,
      );
    }
    if (state.ui.preview7tvEmote) {
      state.ui.preview7tvEmote.textContent = s.show7tvEmotes ? "" : "CatJam";
      state.ui.preview7tvEmote.classList.toggle(
        "tcs-preview-is-text",
        !s.show7tvEmotes,
      );
    }
    if (state.ui.previewFfzEmote) {
      state.ui.previewFfzEmote.textContent = s.showFfzEmotes ? "" : "CatBag";
      state.ui.previewFfzEmote.classList.toggle(
        "tcs-preview-is-text",
        !s.showFfzEmotes,
      );
    }

    const bgEnabled = s.fullscreenBgEnabled !== false;
    const rawBgOpacity = Number(s.fullscreenBgOpacity);
    const bgOpacity = Number.isFinite(rawBgOpacity)
      ? Math.min(100, Math.max(0, Math.round(rawBgOpacity)))
      : 80;
    const rawTextOpacity = Number(s.fullscreenTextOpacity);
    const textOpacity = Number.isFinite(rawTextOpacity)
      ? Math.min(100, Math.max(20, Math.round(rawTextOpacity)))
      : 100;
    const bgColor = /^#[0-9a-fA-F]{6}$/.test(s.fullscreenBgColor)
      ? s.fullscreenBgColor
      : "#18181b";
    const textOutline = s.fullscreenTextOutline !== false;
    const hideControls = s.fullscreenHideControls !== false;
    const compactModePref = Boolean(s.compactMode);
    const effectiveCompactMode = compactModePref && Boolean(state.isSynced);

    const { r, g, b } = hexToRgb(bgColor);
    const bgAlpha = bgEnabled ? bgOpacity / 100 : 0;
    const textAlpha = textOpacity / 100;

    root.style.setProperty("--tcs-fs-bg", `rgba(${r}, ${g}, ${b}, ${bgAlpha})`);
    root.style.setProperty(
      "--tcs-fs-border",
      `rgba(255, 255, 255, ${bgAlpha > 0 ? Math.max(0.14, bgAlpha * 0.25) : 0.12})`,
    );
    root.style.setProperty("--tcs-fs-text-opacity", String(textAlpha));
    root.classList.toggle("tcs-fs-outline", textOutline);
    root.classList.toggle("tcs-fs-no-bg", !bgEnabled || bgAlpha === 0);
    root.classList.toggle("tcs-fs-hide-chrome", hideControls);
    root.classList.toggle("tcs-compact-mode", effectiveCompactMode);

    if (state.ui.optFsBgEnabled) {
      state.ui.optFsBgEnabled.checked = bgEnabled;
    }
    if (state.ui.fsBgColorInput) {
      state.ui.fsBgColorInput.value = bgColor;
      state.ui.fsBgColorInput.disabled = !bgEnabled;
    }
    if (state.ui.fsBgOpacitySlider) {
      state.ui.fsBgOpacitySlider.value = String(bgOpacity);
      state.ui.fsBgOpacitySlider.disabled = !bgEnabled;
    }
    if (state.ui.fsBgOpacityValue) {
      state.ui.fsBgOpacityValue.textContent = `${bgOpacity}%`;
    }
    if (state.ui.fsTextOpacitySlider) {
      state.ui.fsTextOpacitySlider.value = String(textOpacity);
    }
    if (state.ui.fsTextOpacityValue) {
      state.ui.fsTextOpacityValue.textContent = `${textOpacity}%`;
    }
    if (state.ui.optFsTextOutline) {
      state.ui.optFsTextOutline.checked = textOutline;
    }
    if (state.ui.optFsHideControls) {
      state.ui.optFsHideControls.checked = hideControls;
    }
    if (state.ui.compactBtn) {
      state.ui.compactBtn.textContent = effectiveCompactMode ? "▾" : "▴";
      state.ui.compactBtn.classList.toggle("active", effectiveCompactMode);
      state.ui.compactBtn.disabled = !state.isSynced;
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

  function buildPanelUI() {
    const state = TCS.state;
    let manifestVersion = "";
    try {
      manifestVersion = chrome.runtime.getManifest()?.version || "";
    } catch {
      manifestVersion = "";
    }
    const root = document.createElement("section");
    root.id = PANEL_ID;
    root.className = "tcs-panel";

    root.innerHTML = `
      <div class="tcs-resize-handle tcs-resize-n" data-dir="n"></div>
      <div class="tcs-resize-handle tcs-resize-s" data-dir="s"></div>
      <div class="tcs-resize-handle tcs-resize-e" data-dir="e"></div>
      <div class="tcs-resize-handle tcs-resize-w" data-dir="w"></div>
      <div class="tcs-resize-handle tcs-resize-ne" data-dir="ne"></div>
      <div class="tcs-resize-handle tcs-resize-nw" data-dir="nw"></div>
      <div class="tcs-resize-handle tcs-resize-se" data-dir="se"></div>
      <div class="tcs-resize-handle tcs-resize-sw" data-dir="sw"></div>
      <div class="tcs-header">
        <div class="tcs-brand">
          <span class="tcs-twitch-badge" aria-hidden="true"></span>
          <span class="tcs-title">${t("panelTitle", [], "Twitch Chat Sync")}</span>
        </div>
        <div class="tcs-header-actions">
          <button type="button" class="tcs-icon-btn tcs-compact-btn" title="${t("compactBtnTitle", [], "Collapse / Expand sync controls")}">▴</button>
          <button type="button" class="tcs-icon-btn tcs-settings-btn" title="${t("settingsBtnTitle", [], "Settings")}">⚙</button>
          <button type="button" class="tcs-collapse-btn" title="${t("collapseBtnTitle", [], "Collapse / Expand")}">−</button>
          <button type="button" class="tcs-close-btn" title="${t("closeBtnTitle", [], "Close chat")}">✕</button>
        </div>
      </div>

      <div class="tcs-body">
        <div class="tcs-input-row">
          <div class="tcs-input-wrap">
            <input
              type="text"
              class="tcs-url-input"
              placeholder="${t("urlPlaceholder", [], "Paste Twitch VOD link...")}"
              autocomplete="off"
              spellcheck="false"
            />
            <button type="button" class="tcs-input-clear-btn hidden" title="${t("clearVodTitle", [], "Clear / switch VOD")}">✕</button>
          </div>
          <button type="button" class="tcs-auto-btn" title="${t("autoDiscoverBtnTitle", [], "Auto-find Twitch VOD (experimental)")}" aria-label="${t("autoDiscoverBtnTitle", [], "Auto-find Twitch VOD (experimental)")}">
            <svg viewBox="0 0 20 20" width="15" height="15" fill="none" aria-hidden="true">
              <path d="M10 2.2l1.45 4.35L15.8 8l-4.35 1.45L10 13.8l-1.45-4.35L4.2 8l4.35-1.45L10 2.2z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
              <path d="M15.2 12.8l.7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7.7-2.1z" fill="currentColor"/>
            </svg>
          </button>
          <button type="button" class="tcs-sync-btn">${t("syncBtn", [], "Sync")}</button>
        </div>

        <div class="tcs-vod-meta hidden">
          <a class="tcs-vod-channel" target="_blank" rel="noopener noreferrer"></a>
          <a class="tcs-vod-title" target="_blank" rel="noopener noreferrer"></a>
        </div>
        <div class="tcs-status-bar">
          <span class="tcs-status-dot tcs-dot-idle"></span>
          <span class="tcs-status-text">${t("statusIdle", [], "Paste a Twitch VOD URL to start.")}</span>
        </div>
        <div class="tcs-progress-wrap">
          <div class="tcs-progress-bar"></div>
        </div>

        <div class="tcs-controls-bar">
          <div class="tcs-offset-info">
            <span class="tcs-meta-label">${t("vodLabel", [], "VOD")}</span>
            <a class="tcs-vod-time" target="_blank" rel="noopener noreferrer">00:00:00</a>
            <span class="tcs-adjust-pill" title="${t("manualAdjustTitle", [], "Manual fine-tuning")}">0s</span>
          </div>
          <div class="tcs-nudge-group">
            <button type="button" class="tcs-nudge-btn" data-delta="-30" disabled>-30s</button>
            <button type="button" class="tcs-nudge-btn" data-delta="-5" disabled>-5s</button>
            <button type="button" class="tcs-nudge-btn" data-delta="-1" disabled>-1s</button>
            <button type="button" class="tcs-nudge-btn" data-delta="1" disabled>+1s</button>
            <button type="button" class="tcs-nudge-btn" data-delta="5" disabled>+5s</button>
            <button type="button" class="tcs-nudge-btn" data-delta="30" disabled>+30s</button>
          </div>
        </div>

        <div class="tcs-alert-banner hidden" role="alert">
          <span class="tcs-alert-text"></span>
          <button type="button" class="tcs-alert-close" title="${t("closeLabel", [], "Close")}">✕</button>
          <div class="tcs-alert-timer-track">
            <div class="tcs-alert-timer-bar"></div>
          </div>
        </div>

        <div class="tcs-discovery-list hidden"></div>

        <div class="tcs-chat-wrapper">
          <div class="tcs-chat-list">
            <div class="tcs-chat-placeholder">
              ${t("chatPlaceholder", [], "Synced chat will appear here.")}
            </div>
          </div>
          <button type="button" class="tcs-resume-scroll hidden">
            ${t("resumeScroll", [], "Chat paused • Resume scrolling")}
          </button>

          <div class="tcs-emote-modal hidden" role="dialog" aria-modal="false">
            <div class="tcs-emote-modal-card">
              <button type="button" class="tcs-emote-modal-close" title="${t("closeLabel", [], "Close")}">✕</button>
              <img class="tcs-emote-modal-img" alt="" />
              <div class="tcs-emote-modal-name"></div>
              <div class="tcs-emote-modal-origin"></div>
              <a class="tcs-emote-modal-link" target="_blank" rel="noopener noreferrer">${t("emoteDirectLink", [], "Open emote image")}</a>
            </div>
          </div>

          <div class="tcs-settings-panel hidden">
            <div class="tcs-settings-header">
              <span>${t("settingsTitle", [], "Settings")}</span>
              <button type="button" class="tcs-settings-close" title="${t("closeLabel", [], "Close")}">✕</button>
            </div>

            <div class="tcs-settings-section-title">${t("generalSettingsTitle", [], "General")}</div>
            <div class="tcs-setting-checks">
              <div class="tcs-setting-row" title="${t("syncOverlayModeDesc", [], "Choose how the YouTube video is displayed while syncing.")}">
                <label for="tcs-sync-overlay-select">${t("syncOverlayModeLabel", [], "Video during sync")}</label>
                <select id="tcs-sync-overlay-select" class="tcs-setting-select tcs-opt-sync-overlay">
                  <option value="blur">${t("syncOverlayModeBlur", [], "Blur")}</option>
                  <option value="hide">${t("syncOverlayModeHide", [], "Hide (black screen)")}</option>
                </select>
              </div>
              <label class="tcs-check-item" title="${t("optHideHeaderButtonDesc", [], "Hides the Twitch Chat Sync toggle button next to the Create button in the YouTube header.")}">
                <input type="checkbox" class="tcs-opt-hide-header-button" />
                <span>${t("optHideHeaderButton", [], "Hide YouTube header button")}</span>
              </label>
              <label class="tcs-check-item" title="${t("optClearCacheOnEndDesc", [], "Automatically removes the saved sync cache for this video when playback reaches the end (keeps chat active until you leave or reload).")}">
                <input type="checkbox" class="tcs-opt-clear-cache-on-end" checked />
                <span>${t("optClearCacheOnEnd", [], "Clear cache when video ends")}</span>
              </label>
              <button type="button" class="tcs-clear-history-btn">${t("clearHistoryBtn", [], "Clear VOD history")}</button>
            </div>

            <div class="tcs-settings-divider"></div>
            <div class="tcs-settings-section-title">${t("chatSettingsTitle", [], "Chat & Appearance")}</div>

            <div class="tcs-setting-group" title="${t("fontSizeDesc", [], "Adjusts the chat message font size, timestamps, badges, and emotes proportionally.")}">
              <div class="tcs-setting-row">
                <label for="tcs-font-slider">${t("fontSizeLabel", [], "Text size")}</label>
                <span class="tcs-font-size-val">14px</span>
              </div>
              <input
                id="tcs-font-slider"
                type="range"
                class="tcs-font-slider"
                min="11"
                max="20"
                step="1"
                value="14"
              />
            </div>

            <div class="tcs-settings-preview">
              <div class="tcs-preview-label">${t("previewLabel", [], "Preview")}</div>
              <div class="tcs-chat-msg tcs-preview-msg">
                <span class="tcs-chat-time">01:24:10</span>
                <span class="tcs-chat-author" data-raw-color="#5b21b6" style="color: #5b21b6;">Streamer</span><span class="tcs-chat-sep">: </span>
                <span class="tcs-chat-text">
                  ${t("previewSampleText", [], "Hey chat!")}
                  <span class="tcs-preview-emote tcs-preview-twitch" title="Twitch Emote"></span>
                  <span class="tcs-preview-emote tcs-preview-bttv" title="BTTV Emote"></span>
                  <span class="tcs-preview-emote tcs-preview-7tv" title="7TV Emote"></span>
                  <span class="tcs-preview-emote tcs-preview-ffz" title="FFZ Emote"></span>
                </span>
              </div>
              <div class="tcs-chat-msg tcs-chat-sub tcs-preview-msg">
                <span class="tcs-chat-time">01:24:12</span>
                <span class="tcs-chat-author" data-raw-color="#991b1b" style="color: #991b1b;">JohnDoe</span><span class="tcs-chat-sep">: </span>
                <span class="tcs-chat-text">JohnDoe ${t("previewSubText", [], "subscribed with Prime.")}</span>
              </div>
            </div>

            <div class="tcs-emotes-group">
              <label class="tcs-check-item tcs-check-master" title="${t("optAllEmotesDesc", [], "Toggles all emote providers at once.")}">
                <input type="checkbox" class="tcs-opt-all-emotes" checked />
                <span>${t("optAllEmotes", [], "All emotes")}</span>
              </label>
              <div class="tcs-emote-subchecks">
                <label class="tcs-check-item" title="${t("optTwitchEmotesDesc", [], "Displays native Twitch emotes as images instead of plain text.")}">
                  <input type="checkbox" class="tcs-opt-twitch-emotes" checked />
                  <span>${t("optTwitchEmotes", [], "Twitch Emotes")}</span>
                </label>
                <label class="tcs-check-item" title="${t("optBttvEmotesDesc", [], "Displays BetterTTV (BTTV) channel and global emotes as images.")}">
                  <input type="checkbox" class="tcs-opt-bttv-emotes" checked />
                  <span>${t("optBttvEmotes", [], "BTTV Emotes")}</span>
                </label>
                <label class="tcs-check-item" title="${t("opt7tvEmotesDesc", [], "Displays 7TV channel and global emotes as images.")}">
                  <input type="checkbox" class="tcs-opt-7tv-emotes" checked />
                  <span>${t("opt7tvEmotes", [], "7TV Emotes")}</span>
                </label>
                <label class="tcs-check-item" title="${t("optFfzEmotesDesc", [], "Displays FrankerFaceZ (FFZ) channel and global emotes as images.")}">
                  <input type="checkbox" class="tcs-opt-ffz-emotes" checked />
                  <span>${t("optFfzEmotes", [], "FFZ Emotes")}</span>
                </label>
              </div>
            </div>

            <div class="tcs-setting-checks">
              <label class="tcs-check-item" title="${t("optTimestampsDesc", [], "Shows the Twitch VOD timestamp before each chat message.")}">
                <input type="checkbox" class="tcs-opt-timestamps" checked />
                <span>${t("optTimestamps", [], "Message timestamps")}</span>
              </label>
              <label class="tcs-check-item" title="${t("optHideSubsDesc", [], "Shows or hides Twitch subscription and Prime notices in the chat.")}">
                <input type="checkbox" class="tcs-opt-hide-subs" checked />
                <span>${t("optHideSubs", [], "Subscription messages")}</span>
              </label>
              <label class="tcs-check-item" title="${t("optReadableColorsDesc", [], "Show username colors with higher contrast (prevents hard to read names).")}">
                <input type="checkbox" class="tcs-opt-readable-colors" checked />
                <span>${t("optReadableColors", [], "Readable Colors")}</span>
              </label>
            </div>

            <div class="tcs-settings-divider"></div>
            <div class="tcs-settings-section-title">${t("fsSettingsTitle", [], "Fullscreen mode")}</div>

            <div class="tcs-setting-checks">
              <div class="tcs-setting-row">
                <label class="tcs-check-item" title="${t("optFsBgEnabledDesc", [], "Enables or disables the chat box background in fullscreen mode.")}">
                  <input type="checkbox" class="tcs-opt-fs-bg-enabled" checked />
                  <span>${t("optFsBgEnabled", [], "Chat background")}</span>
                </label>
                <input
                  type="color"
                  class="tcs-fs-bg-color"
                  value="#18181b"
                  title="${t("fsBgColorLabel", [], "Background color")}"
                />
              </div>
              <label class="tcs-check-item" title="${t("optFsTextOutlineDesc", [], "Adds a dark outline around chat text in fullscreen mode for better readability.")}">
                <input type="checkbox" class="tcs-opt-fs-text-outline" checked />
                <span>${t("optFsTextOutline", [], "Text outline")}</span>
              </label>
              <label class="tcs-check-item" title="${t("optFsHideControlsDesc", [], "Keeps header and sync controls hidden in fullscreen until you hover over the panel.")}">
                <input type="checkbox" class="tcs-opt-fs-hide-controls" checked />
                <span>${t("optFsHideControls", [], "Hide controls until hover")}</span>
              </label>
            </div>

            <div class="tcs-setting-group" title="${t("fsBgOpacityDesc", [], "Controls the transparency of the chat background in fullscreen mode.")}">
              <div class="tcs-setting-row">
                <label for="tcs-fs-bg-opacity-slider">${t("fsBgOpacityLabel", [], "Background opacity")}</label>
                <span class="tcs-fs-bg-opacity-val tcs-slider-val">80%</span>
              </div>
              <input
                id="tcs-fs-bg-opacity-slider"
                type="range"
                class="tcs-font-slider tcs-fs-bg-opacity-slider"
                min="0"
                max="100"
                step="5"
                value="80"
              />
            </div>

            <div class="tcs-setting-group" title="${t("fsTextOpacityDesc", [], "Controls the transparency of chat messages in fullscreen mode.")}">
              <div class="tcs-setting-row">
                <label for="tcs-fs-text-opacity-slider">${t("fsTextOpacityLabel", [], "Text opacity")}</label>
                <span class="tcs-fs-text-opacity-val tcs-slider-val">100%</span>
              </div>
              <input
                id="tcs-fs-text-opacity-slider"
                type="range"
                class="tcs-font-slider tcs-fs-text-opacity-slider"
                min="20"
                max="100"
                step="5"
                value="100"
              />
            </div>

            <div class="tcs-settings-footer">
              <span class="tcs-settings-version">
                ${t("settingsVersionLabel", [], "Version")}
                ${manifestVersion ? `<a class="tcs-settings-version-link" href="${RELEASES_URL}" target="_blank" rel="noopener noreferrer" title="${t("settingsChangelogTitle", [], "View releases and changelog")}"><strong>${manifestVersion}</strong></a>` : ""}
              </span>
            </div>
          </div>
          <div class="tcs-confirm-modal hidden" role="dialog" aria-modal="true">
            <div class="tcs-confirm-card">
              <div class="tcs-confirm-title">${t("clearHistoryModalTitle", [], "Clear VOD history?")}</div>
              <div class="tcs-confirm-desc">${t("clearHistoryModalDesc", [], "This will remove all saved Twitch VOD links and manual adjustments for YouTube videos.")}</div>
              <div class="tcs-confirm-actions">
                <button type="button" class="tcs-confirm-cancel">${t("cancelLabel", [], "Cancel")}</button>
                <button type="button" class="tcs-confirm-ok">${t("clearHistoryConfirmBtn", [], "Clear")}</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    const ui = {
      root,
      body: root.querySelector(".tcs-body"),
      compactBtn: root.querySelector(".tcs-compact-btn"),
      collapseBtn: root.querySelector(".tcs-collapse-btn"),
      closeBtn: root.querySelector(".tcs-close-btn"),
      inputWrap: root.querySelector(".tcs-input-wrap"),
      urlInput: root.querySelector(".tcs-url-input"),
      clearVodBtn: root.querySelector(".tcs-input-clear-btn"),
      autoDiscoverBtn: root.querySelector(".tcs-auto-btn"),
      syncBtn: root.querySelector(".tcs-sync-btn"),
      statusDot: root.querySelector(".tcs-status-dot"),
      statusText: root.querySelector(".tcs-status-text"),
      progressWrap: root.querySelector(".tcs-progress-wrap"),
      progressBar: root.querySelector(".tcs-progress-bar"),
      vodMetaBar: root.querySelector(".tcs-vod-meta"),
      vodChannelLabel: root.querySelector(".tcs-vod-channel"),
      vodTitleLabel: root.querySelector(".tcs-vod-title"),
      alertBanner: root.querySelector(".tcs-alert-banner"),
      alertText: root.querySelector(".tcs-alert-text"),
      alertCloseBtn: root.querySelector(".tcs-alert-close"),
      alertTimerBar: root.querySelector(".tcs-alert-timer-bar"),
      discoveryList: root.querySelector(".tcs-discovery-list"),
      vodTimeLabel: root.querySelector(".tcs-vod-time"),
      adjustLabel: root.querySelector(".tcs-adjust-pill"),
      nudgeButtons: Array.from(root.querySelectorAll(".tcs-nudge-btn")),
      chatList: root.querySelector(".tcs-chat-list"),
      resumeScrollBtn: root.querySelector(".tcs-resume-scroll"),
      emoteModal: root.querySelector(".tcs-emote-modal"),
      emoteModalCard: root.querySelector(".tcs-emote-modal-card"),
      emoteModalCloseBtn: root.querySelector(".tcs-emote-modal-close"),
      emoteModalImg: root.querySelector(".tcs-emote-modal-img"),
      emoteModalName: root.querySelector(".tcs-emote-modal-name"),
      emoteModalOrigin: root.querySelector(".tcs-emote-modal-origin"),
      emoteModalLink: root.querySelector(".tcs-emote-modal-link"),
      settingsBtn: root.querySelector(".tcs-settings-btn"),
      settingsPanel: root.querySelector(".tcs-settings-panel"),
      settingsCloseBtn: root.querySelector(".tcs-settings-close"),
      fontSlider: root.querySelector(".tcs-font-slider"),
      fontSizeValue: root.querySelector(".tcs-font-size-val"),
      optTwitchEmotes: root.querySelector(".tcs-opt-twitch-emotes"),
      optBttvEmotes: root.querySelector(".tcs-opt-bttv-emotes"),
      opt7tvEmotes: root.querySelector(".tcs-opt-7tv-emotes"),
      optFfzEmotes: root.querySelector(".tcs-opt-ffz-emotes"),
      optAllEmotes: root.querySelector(".tcs-opt-all-emotes"),
      optTimestamps: root.querySelector(".tcs-opt-timestamps"),
      optHideSubs: root.querySelector(".tcs-opt-hide-subs"),
      optReadableColors: root.querySelector(".tcs-opt-readable-colors"),
      optHideHeaderButton: root.querySelector(".tcs-opt-hide-header-button"),
      optClearCacheOnEnd: root.querySelector(".tcs-opt-clear-cache-on-end"),
      optSyncOverlay: root.querySelector(".tcs-opt-sync-overlay"),
      clearHistoryBtn: root.querySelector(".tcs-clear-history-btn"),
      confirmModal: root.querySelector(".tcs-confirm-modal"),
      confirmCancelBtn: root.querySelector(".tcs-confirm-cancel"),
      confirmOkBtn: root.querySelector(".tcs-confirm-ok"),
      optFsBgEnabled: root.querySelector(".tcs-opt-fs-bg-enabled"),
      fsBgColorInput: root.querySelector(".tcs-fs-bg-color"),
      fsBgOpacitySlider: root.querySelector(".tcs-fs-bg-opacity-slider"),
      fsBgOpacityValue: root.querySelector(".tcs-fs-bg-opacity-val"),
      fsTextOpacitySlider: root.querySelector(".tcs-fs-text-opacity-slider"),
      fsTextOpacityValue: root.querySelector(".tcs-fs-text-opacity-val"),
      optFsTextOutline: root.querySelector(".tcs-opt-fs-text-outline"),
      optFsHideControls: root.querySelector(".tcs-opt-fs-hide-controls"),
      header: root.querySelector(".tcs-header"),
      resizeHandles: Array.from(root.querySelectorAll(".tcs-resize-handle")),
      previewAuthors: Array.from(
        root.querySelectorAll(".tcs-preview-msg .tcs-chat-author"),
      ),
      previewTwitchEmote: root.querySelector(".tcs-preview-twitch"),
      previewBttvEmote: root.querySelector(".tcs-preview-bttv"),
      preview7tvEmote: root.querySelector(".tcs-preview-7tv"),
      previewFfzEmote: root.querySelector(".tcs-preview-ffz"),
    };

    ui.settingsBtn.addEventListener("click", () => {
      ui.settingsPanel.classList.toggle("hidden");
      ui.settingsBtn.classList.toggle(
        "active",
        !ui.settingsPanel.classList.contains("hidden"),
      );
      if (!ui.settingsPanel.classList.contains("hidden")) {
        const previewMap = [
          [
            ui.previewTwitchEmote,
            "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0",
          ],
          [
            ui.previewBttvEmote,
            "https://cdn.betterttv.net/emote/5e9c6c187e090362f8b0b9e8/1x",
          ],
          [
            ui.preview7tvEmote,
            "https://cdn.7tv.app/emote/01F6MQ33FG000FFJ97ZB8MWV52/1x.webp",
          ],
          [ui.previewFfzEmote, "https://cdn.frankerfacez.com/emote/25927/1"],
        ];
        for (const [el, url] of previewMap) {
          if (el && !el.dataset.loaded) {
            TCS.chat.renderer.resolveAssetDataUrl(url).then((dataUrl) => {
              if (dataUrl) {
                el.style.backgroundImage = `url("${dataUrl}")`;
                el.dataset.loaded = "1";
              }
            });
          }
        }
      }
    });

    ui.settingsCloseBtn.addEventListener("click", () => {
      ui.settingsPanel.classList.add("hidden");
      ui.settingsBtn.classList.remove("active");
    });

    ui.fontSlider.addEventListener("input", () => {
      state.settings.fontSize = Number(ui.fontSlider.value) || 14;
      saveSettings(state.settings);
      applySettingsToUI();
      if (!state.isAutoScrollPaused) TCS.chat.renderer.scrollChatToBottom();
    });

    const bindEmoteCheckbox = (el, key) => {
      el.addEventListener("change", () => {
        state.settings[key] = el.checked;
        saveSettings(state.settings);
        applySettingsToUI();
        if (state.isSynced) TCS.chat.renderer.renderChatForCurrentTime(true);
      });
    };

    ui.optAllEmotes.addEventListener("change", () => {
      const enabled = ui.optAllEmotes.checked;
      state.settings.showTwitchEmotes = enabled;
      state.settings.showBttvEmotes = enabled;
      state.settings.show7tvEmotes = enabled;
      state.settings.showFfzEmotes = enabled;
      saveSettings(state.settings);
      applySettingsToUI();
      if (state.isSynced) TCS.chat.renderer.renderChatForCurrentTime(true);
    });

    bindEmoteCheckbox(ui.optTwitchEmotes, "showTwitchEmotes");
    bindEmoteCheckbox(ui.optBttvEmotes, "showBttvEmotes");
    bindEmoteCheckbox(ui.opt7tvEmotes, "show7tvEmotes");
    bindEmoteCheckbox(ui.optFfzEmotes, "showFfzEmotes");

    ui.optTimestamps.addEventListener("change", () => {
      state.settings.showTimestamps = ui.optTimestamps.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.optHideSubs.addEventListener("change", () => {
      state.settings.hideSubscriptions = !ui.optHideSubs.checked;
      saveSettings(state.settings);
      applySettingsToUI();
      if (!state.isAutoScrollPaused) TCS.chat.renderer.scrollChatToBottom();
    });

    ui.optReadableColors.addEventListener("change", () => {
      state.settings.readableColors = ui.optReadableColors.checked;
      saveSettings(state.settings);
      applySettingsToUI();
      if (state.isSynced) TCS.chat.renderer.renderChatForCurrentTime(true);
    });

    ui.optHideHeaderButton.addEventListener("change", () => {
      state.settings.hideHeaderButton = ui.optHideHeaderButton.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.optClearCacheOnEnd.addEventListener("change", () => {
      state.settings.clearCacheOnVideoEnd = ui.optClearCacheOnEnd.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.optSyncOverlay.addEventListener("change", () => {
      state.settings.syncOverlayMode =
        ui.optSyncOverlay.value === "hide" ? "hide" : "blur";
      saveSettings(state.settings);
      applySettingsToUI();
    });
    for (const evt of ["keydown", "keyup", "keypress"]) {
      ui.optSyncOverlay.addEventListener(evt, (e) => e.stopPropagation());
    }

    const toggleCompactMode = (nextValue) => {
      state.settings.compactMode = Boolean(nextValue);
      saveSettings(state.settings);
      applySettingsToUI();
      if (state.isSynced && !state.isAutoScrollPaused) {
        TCS.chat.renderer.scheduleScrollToBottom();
      }
    };

    ui.compactBtn.addEventListener("click", () => {
      if (!state.isSynced) return;
      toggleCompactMode(!state.settings.compactMode);
    });

    ui.optFsBgEnabled.addEventListener("change", () => {
      state.settings.fullscreenBgEnabled = ui.optFsBgEnabled.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.fsBgColorInput.addEventListener("input", () => {
      state.settings.fullscreenBgColor = ui.fsBgColorInput.value;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.fsBgOpacitySlider.addEventListener("input", () => {
      state.settings.fullscreenBgOpacity = Number(ui.fsBgOpacitySlider.value);
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.fsTextOpacitySlider.addEventListener("input", () => {
      state.settings.fullscreenTextOpacity = Number(
        ui.fsTextOpacitySlider.value,
      );
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.optFsTextOutline.addEventListener("change", () => {
      state.settings.fullscreenTextOutline = ui.optFsTextOutline.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.optFsHideControls.addEventListener("change", () => {
      state.settings.fullscreenHideControls = ui.optFsHideControls.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    root.addEventListener("dblclick", (e) => {
      e.stopPropagation();
    });
    for (const evtName of ["click", "mousedown", "pointerdown"]) {
      root.addEventListener(evtName, (e) => {
        if (root.classList.contains("tcs-fullscreen-floating")) {
          e.stopPropagation();
        }
      });
    }

    ui.header.addEventListener("pointerdown", (e) => {
      if (!root.classList.contains("tcs-fullscreen-floating")) return;
      if (e.button !== 0) return;
      if (e.target.closest("button, input, a")) return;

      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startY = e.clientY;
      const startRect = clampFullscreenRect(
        state.settings.fullscreenRect || getDefaultFullscreenRect(),
      );
      let currentRect = startRect;
      root.classList.add("tcs-dragging");

      const onMove = (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        currentRect = clampFullscreenRect({
          ...startRect,
          left: startRect.left + dx,
          top: startRect.top + dy,
        });
        applyFullscreenRect(currentRect);
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        root.classList.remove("tcs-dragging");
        state.settings.fullscreenRect = currentRect;
        saveSettings(state.settings);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });

    ui.resizeHandles.forEach((handle) => {
      handle.addEventListener("pointerdown", (e) => {
        if (!root.classList.contains("tcs-fullscreen-floating")) return;
        if (e.button !== 0) return;

        e.preventDefault();
        e.stopPropagation();

        const dir = handle.dataset.dir || "";
        const startX = e.clientX;
        const startY = e.clientY;
        const startRect = clampFullscreenRect(
          state.settings.fullscreenRect || getDefaultFullscreenRect(),
        );
        let currentRect = startRect;
        root.classList.add("tcs-resizing");

        const vw = Math.max(FULLSCREEN_MIN_WIDTH, window.innerWidth || 1280);
        const vh = Math.max(FULLSCREEN_MIN_HEIGHT, window.innerHeight || 720);

        const onMove = (moveEvent) => {
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;
          let left = startRect.left;
          let top = startRect.top;
          let width = startRect.width;
          let height = startRect.height;

          if (dir.includes("e")) {
            const right = Math.min(
              vw,
              Math.max(
                left + FULLSCREEN_MIN_WIDTH,
                startRect.left + startRect.width + dx,
              ),
            );
            width = right - left;
          }
          if (dir.includes("s")) {
            const bottom = Math.min(
              vh,
              Math.max(
                top + FULLSCREEN_MIN_HEIGHT,
                startRect.top + startRect.height + dy,
              ),
            );
            height = bottom - top;
          }
          if (dir.includes("w")) {
            const right = startRect.left + startRect.width;
            left = Math.max(
              0,
              Math.min(right - FULLSCREEN_MIN_WIDTH, startRect.left + dx),
            );
            width = right - left;
          }
          if (dir.includes("n")) {
            const bottom = startRect.top + startRect.height;
            top = Math.max(
              0,
              Math.min(bottom - FULLSCREEN_MIN_HEIGHT, startRect.top + dy),
            );
            height = bottom - top;
          }

          currentRect = clampFullscreenRect({ left, top, width, height });
          applyFullscreenRect(currentRect);
        };

        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          root.classList.remove("tcs-resizing");
          state.settings.fullscreenRect = currentRect;
          saveSettings(state.settings);
          if (state.isSynced && !state.isAutoScrollPaused) {
            TCS.chat.renderer.scheduleScrollToBottom();
          }
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });
    });

    ui.collapseBtn.addEventListener("click", () => {
      const collapsed = root.classList.toggle("tcs-collapsed");
      ui.collapseBtn.textContent = collapsed ? "+" : "−";
      syncPanelHeightToPlayer();
    });

    ui.closeBtn.addEventListener("click", () => {
      TCS.actions.closeChatPanel();
    });

    ui.alertCloseBtn.addEventListener("click", () => {
      state.dismissedAlertKey = state.activeAlertKey;
      setAlert(null, "", { force: true });
    });

    ui.alertBanner.addEventListener("mouseenter", () => {
      if (alertTimerId === null) return;
      clearTimeout(alertTimerId);
      alertTimerId = null;
      alertTimerRemainingMs = Math.max(
        0,
        alertTimerRemainingMs - (Date.now() - alertTimerStartedAt),
      );
      if (ui.alertTimerBar) {
        ui.alertTimerBar.style.animationPlayState = "paused";
      }
    });

    ui.alertBanner.addEventListener("mouseleave", () => {
      if (
        alertTimerId !== null ||
        alertTimerRemainingMs <= 0 ||
        ui.alertBanner.classList.contains("hidden")
      ) {
        return;
      }
      alertTimerStartedAt = Date.now();
      if (ui.alertTimerBar) {
        ui.alertTimerBar.style.animationPlayState = "running";
      }
      alertTimerId = setTimeout(() => {
        alertTimerId = null;
        alertTimerRemainingMs = 0;
        if (state.activeAlertKey) {
          state.dismissedAlertKey = state.activeAlertKey;
        }
        setAlert(null, "", { force: true });
      }, alertTimerRemainingMs);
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

    ui.clearHistoryBtn.addEventListener("click", () => {
      ui.confirmModal.classList.remove("hidden");
    });

    ui.confirmCancelBtn.addEventListener("click", () => {
      ui.confirmModal.classList.add("hidden");
    });

    ui.confirmModal.addEventListener("click", (e) => {
      if (e.target === ui.confirmModal) {
        ui.confirmModal.classList.add("hidden");
      }
    });

    ui.confirmOkBtn.addEventListener("click", () => {
      clearVodCache();
      state.autoSyncedYoutubeId = null;
      ui.confirmModal.classList.add("hidden");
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

    ui.resumeScrollBtn.addEventListener("click", () => {
      state.isAutoScrollPaused = false;
      ui.resumeScrollBtn.classList.add("hidden");
      TCS.chat.renderer.scrollChatToBottom();
    });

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
    applySettingsToUI,
    applyFullscreenRect,
    clearFullscreenInlineStyles,
    syncPanelHeightToPlayer,
    observePlayerHeight,
    notifyYoutubePlayerResize,
    unmountPanelElement,
    syncHeaderToggleButton,
    buildPanelUI,
  };
})();
