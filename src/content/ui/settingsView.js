(() => {
  "use strict";

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { PLAYER_OVERLAY_ID, REPORT_EMAIL } = TCS.constants;
  const { saveSettings, clearVodCache } = TCS.storage;
  const { t } = TCS.i18n;
  const { getReadableColor } = TCS.utils;
  const { hexToRgb } = TCS.ui.fullscreen;
  const { buildSettingsPanelHtml } = TCS.ui.settingsTemplate;

  function applyChatSettingsToUI(ui, s) {
    const fontSize = Math.min(20, Math.max(11, Number(s.fontSize) || 14));
    const timeSize = Math.max(9, Math.round(fontSize * (12 / 14)));
    const emoteSize = Math.round(fontSize * (22 / 14));
    const badgeSize = Math.round(fontSize * (18 / 14));

    const root = ui.root;
    root.style.setProperty("--tcs-chat-font-size", `${fontSize}px`);
    root.style.setProperty("--tcs-chat-time-size", `${timeSize}px`);
    root.style.setProperty("--tcs-chat-emote-size", `${emoteSize}px`);
    root.style.setProperty("--tcs-chat-badge-size", `${badgeSize}px`);
    root.classList.toggle("tcs-hide-timestamps", !s.showTimestamps);
    root.classList.toggle("tcs-hide-subs", Boolean(s.hideSubscriptions));

    if (ui.fontSizeValue) ui.fontSizeValue.textContent = `${fontSize}px`;
    if (ui.fontSlider) ui.fontSlider.value = String(fontSize);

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

    if (ui.optAllEmotes) {
      ui.optAllEmotes.checked = allEmotesOn;
      ui.optAllEmotes.indeterminate = someEmotesOn && !allEmotesOn;
    }
    const emoteCheckboxes = [
      [ui.optTwitchEmotes, s.showTwitchEmotes],
      [ui.optBttvEmotes, s.showBttvEmotes],
      [ui.opt7tvEmotes, s.show7tvEmotes],
      [ui.optFfzEmotes, s.showFfzEmotes],
    ];
    for (const [el, checked] of emoteCheckboxes) {
      if (!el) continue;
      el.checked = checked;
      el.disabled = allEmotesOn;
      const label = el.closest(".tcs-check-item");
      if (label) label.classList.toggle("tcs-disabled", allEmotesOn);
    }

    if (ui.optGifs) ui.optGifs.checked = s.showGifs !== false;
    if (ui.optTimestamps) ui.optTimestamps.checked = s.showTimestamps;
    if (ui.optHideSubs) ui.optHideSubs.checked = !s.hideSubscriptions;
    if (ui.optReadableColors) {
      ui.optReadableColors.checked = s.readableColors !== false;
    }
    if (ui.optHideHeaderButton) {
      ui.optHideHeaderButton.checked = Boolean(s.hideHeaderButton);
    }
    if (ui.optClearCacheOnEnd) {
      ui.optClearCacheOnEnd.checked = s.clearCacheOnVideoEnd !== false;
    }
    if (ui.optAutoDiscoverSequence) {
      ui.optAutoDiscoverSequence.checked = s.autoDiscoverSequence !== false;
    }
    if (ui.optSyncOverlay) {
      ui.optSyncOverlay.value =
        s.syncOverlayMode === "hide" ? "hide" : "blur";
    }
    const activeOverlay = document.getElementById(PLAYER_OVERLAY_ID);
    if (activeOverlay) {
      activeOverlay.classList.toggle(
        "tcs-overlay-hide",
        s.syncOverlayMode === "hide",
      );
    }
    TCS.ui.panel.syncHeaderToggleButton();

    if (Array.isArray(ui.previewAuthors)) {
      for (const authorEl of ui.previewAuthors) {
        const rawColor = authorEl.dataset.rawColor || "#5b21b6";
        authorEl.style.color =
          s.readableColors !== false ? getReadableColor(rawColor) : rawColor;
      }
    }
    const previewEmotes = [
      [ui.previewTwitchEmote, s.showTwitchEmotes, "Kappa"],
      [ui.previewBttvEmote, s.showBttvEmotes, "KEKW"],
      [ui.preview7tvEmote, s.show7tvEmotes, "CatJam"],
      [ui.previewFfzEmote, s.showFfzEmotes, "CatBag"],
    ];
    for (const [el, enabled, fallbackName] of previewEmotes) {
      if (!el) continue;
      el.textContent = enabled ? "" : fallbackName;
      el.classList.toggle("tcs-preview-is-text", !enabled);
    }
    if (ui.previewGif) {
      const gifsEnabled = s.showGifs !== false;
      ui.previewGif.textContent = gifsEnabled
        ? ""
        : "[Frustrated Jason Segel GIF by NETFLIX]";
      ui.previewGif.classList.toggle("tcs-preview-is-text", !gifsEnabled);
    }
  }

  function applyFullscreenSettingsToUI(ui, s, isSynced) {
    const root = ui.root;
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
    const effectiveCompactMode = compactModePref && Boolean(isSynced);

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

    if (ui.optFsBgEnabled) ui.optFsBgEnabled.checked = bgEnabled;
    if (ui.fsBgColorInput) {
      ui.fsBgColorInput.value = bgColor;
      ui.fsBgColorInput.disabled = !bgEnabled;
    }
    if (ui.fsBgOpacitySlider) {
      ui.fsBgOpacitySlider.value = String(bgOpacity);
      ui.fsBgOpacitySlider.disabled = !bgEnabled;
    }
    if (ui.fsBgOpacityValue) ui.fsBgOpacityValue.textContent = `${bgOpacity}%`;
    if (ui.fsTextOpacitySlider) {
      ui.fsTextOpacitySlider.value = String(textOpacity);
    }
    if (ui.fsTextOpacityValue) {
      ui.fsTextOpacityValue.textContent = `${textOpacity}%`;
    }
    if (ui.optFsTextOutline) ui.optFsTextOutline.checked = textOutline;
    if (ui.optFsHideControls) ui.optFsHideControls.checked = hideControls;
    if (ui.compactBtn) {
      ui.compactBtn.textContent = effectiveCompactMode ? "▾" : "▴";
      ui.compactBtn.classList.toggle("active", effectiveCompactMode);
      ui.compactBtn.disabled = !isSynced;
    }
  }

  function applySettingsToUI() {
    const state = TCS.state;
    if (!state.ui) return;
    applyChatSettingsToUI(state.ui, state.settings);
    applyFullscreenSettingsToUI(state.ui, state.settings, state.isSynced);
  }

  function loadSettingsPreviewEmotes(ui) {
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
      [
        ui.previewGif,
        "https://media.giphy.com/media/3o7btYLAW7doynq3p6/200w.webp",
      ],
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

  function bindGeneralAndChatSettings(ui) {
    const state = TCS.state;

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
    bindEmoteCheckbox(ui.optGifs, "showGifs");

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

    ui.optAutoDiscoverSequence.addEventListener("change", () => {
      state.settings.autoDiscoverSequence = ui.optAutoDiscoverSequence.checked;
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

    ui.compactBtn.addEventListener("click", () => {
      if (!state.isSynced) return;
      state.settings.compactMode = !state.settings.compactMode;
      saveSettings(state.settings);
      applySettingsToUI();
      if (state.isSynced && !state.isAutoScrollPaused) {
        TCS.chat.renderer.scheduleScrollToBottom();
      }
    });
  }

  function bindFullscreenSettings(ui) {
    const state = TCS.state;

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
  }

  function bindConfirmModal(ui) {
    const state = TCS.state;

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
      state.lastSyncedSession = null;
      ui.confirmModal.classList.add("hidden");
    });
  }

  function bindSupportActions(ui) {
    ui.reportIssueBtn?.addEventListener("click", () => {
      ui.reportModal?.classList.remove("hidden");
    });

    ui.reportCancelBtn?.addEventListener("click", () => {
      ui.reportModal?.classList.add("hidden");
    });

    ui.reportModal?.addEventListener("click", (e) => {
      if (e.target === ui.reportModal) {
        ui.reportModal.classList.add("hidden");
      }
    });

    ui.reportEmailBtn?.addEventListener("click", async () => {
      const diag = TCS.ui.diagnosticsReport;
      if (!diag?.copyTextToClipboard) return;
      const ok = await diag.copyTextToClipboard(REPORT_EMAIL);
      if (ok) {
        diag.flashButtonCopied(ui.reportEmailBtn, REPORT_EMAIL);
      }
    });

    ui.reportDownloadBtn?.addEventListener("click", () => {
      TCS.ui.diagnosticsReport?.downloadDiagnosticsJson?.("manual");
    });

    ui.reportCopyBtn?.addEventListener("click", async () => {
      const diag = TCS.ui.diagnosticsReport;
      if (!diag) return;
      const ok = await diag.copyDiagnosticsReport("manual");
      if (ok) {
        diag.flashButtonCopied(
          ui.reportCopyBtn,
          t("settingsCopyDiagBtn", [], "Copy diagnostics"),
        );
      }
    });

    ui.reportGithubBtn?.addEventListener("click", () => {
      const url = TCS.ui.diagnosticsReport?.buildGithubIssueUrl?.("manual");
      if (url) window.open(url, "_blank", "noopener,noreferrer");
      ui.reportModal?.classList.add("hidden");
    });
  }

  function bindSettingsListeners(ui) {
    ui.settingsBtn.addEventListener("click", () => {
      ui.settingsPanel.classList.toggle("hidden");
      ui.settingsBtn.classList.toggle(
        "active",
        !ui.settingsPanel.classList.contains("hidden"),
      );
      if (!ui.settingsPanel.classList.contains("hidden")) {
        loadSettingsPreviewEmotes(ui);
      }
    });

    ui.settingsCloseBtn.addEventListener("click", () => {
      ui.settingsPanel.classList.add("hidden");
      ui.settingsBtn.classList.remove("active");
    });

    bindGeneralAndChatSettings(ui);
    bindFullscreenSettings(ui);
    bindConfirmModal(ui);
    bindSupportActions(ui);
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.settingsView = {
    buildSettingsPanelHtml,
    applySettingsToUI,
    bindSettingsListeners,
  };
})();
