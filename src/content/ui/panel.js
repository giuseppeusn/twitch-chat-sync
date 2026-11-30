(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    PANEL_ID,
    PLAYER_OVERLAY_ID,
    FULLSCREEN_MIN_WIDTH,
    FULLSCREEN_MIN_HEIGHT,
    FULLSCREEN_DEFAULT_WIDTH,
    FULLSCREEN_DEFAULT_HEIGHT,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const { saveSettings } = TCS.storage;
  const { formatTimestamp } = TCS.utils;

  function hexToRgb(hex) {
    const clean = String(hex || '').replace('#', '');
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
      Math.max(FULLSCREEN_MIN_WIDTH, Math.round(rect.width))
    );
    const height = Math.min(
      vh,
      Math.max(FULLSCREEN_MIN_HEIGHT, Math.round(rect.height))
    );
    const left = Math.min(
      Math.max(0, Math.round(rect.left)),
      Math.max(0, vw - width)
    );
    const top = Math.min(
      Math.max(0, Math.round(rect.top)),
      Math.max(0, vh - height)
    );
    return { left, top, width, height };
  }

  function getDefaultFullscreenRect() {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const width = Math.min(FULLSCREEN_DEFAULT_WIDTH, vw);
    const height = Math.min(
      FULLSCREEN_DEFAULT_HEIGHT,
      Math.max(FULLSCREEN_MIN_HEIGHT, vh - 80)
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
    if (!root.classList.contains('tcs-fullscreen-floating')) return null;

    const rect = clampFullscreenRect(
      rectOverride || state.settings.fullscreenRect || getDefaultFullscreenRect()
    );
    root.style.left = `${rect.left}px`;
    root.style.top = `${rect.top}px`;
    root.style.width = `${rect.width}px`;
    if (root.classList.contains('tcs-collapsed')) {
      root.style.height = '';
    } else {
      root.style.height = `${rect.height}px`;
    }
    return rect;
  }

  function clearFullscreenInlineStyles() {
    const state = TCS.state;
    if (!state.ui || !state.ui.root) return;
    const root = state.ui.root;
    root.style.left = '';
    root.style.top = '';
    root.style.width = '';
  }

  function setStatus(kind, text) {
    const state = TCS.state;
    if (!state.ui) return;
    const effectiveKind =
      kind === 'synced' && state.activeAlertKey ? 'warn' : kind;
    state.ui.statusDot.className = `tcs-status-dot tcs-dot-${effectiveKind}`;
    state.ui.statusText.textContent = text;

    if (state.isSyncing && kind === 'loading') {
      const overlayStatus = document.querySelector(
        `#${PLAYER_OVERLAY_ID} .tcs-overlay-status`
      );
      if (overlayStatus) overlayStatus.textContent = text;
    }
  }

  function setAlert(key, text) {
    const state = TCS.state;
    if (!state.ui?.alertBanner || !state.ui?.alertText) return;
    if (!key || !text) {
      state.activeAlertKey = null;
      state.ui.alertBanner.classList.add('hidden');
      state.ui.alertText.textContent = '';
      if (state.ui.statusDot && state.isSynced && !state.isSyncing) {
        state.ui.statusDot.className = 'tcs-status-dot tcs-dot-synced';
      }
      return;
    }
    if (state.dismissedAlertKey === key) return;
    if (state.activeAlertKey === key && state.ui.alertText.textContent === text) {
      return;
    }
    state.activeAlertKey = key;
    state.ui.alertText.textContent = text;
    state.ui.alertBanner.classList.remove('hidden');
    if (state.ui.statusDot && state.isSynced && !state.isSyncing) {
      state.ui.statusDot.className = 'tcs-status-dot tcs-dot-warn';
    }
  }

  function setProgress(percent) {
    const state = TCS.state;
    if (!state.ui) return;
    const clamped = Math.max(0, Math.min(100, percent));
    state.ui.progressBar.style.width = `${clamped}%`;
    state.ui.progressWrap.style.opacity =
      clamped > 0 && clamped < 100 ? '1' : '0';

    if (state.isSyncing) {
      const overlayBar = document.querySelector(
        `#${PLAYER_OVERLAY_ID} .tcs-overlay-progress-bar`
      );
      if (overlayBar) overlayBar.style.width = `${clamped}%`;
    }
  }

  function setControlsDisabled(disabled) {
    const state = TCS.state;
    if (!state.ui) return;
    state.ui.syncBtn.disabled = state.isSyncing;
    state.ui.syncBtn.textContent = state.isSyncing
      ? t('syncingBtn', [], 'Syncing...')
      : t('syncBtn', [], 'Sync');
    state.ui.nudgeButtons.forEach((btn) => {
      btn.disabled = disabled;
    });
  }

  function updateOffsetIndicators(twitchTime) {
    const state = TCS.state;
    if (!state.ui) return;
    state.ui.vodTimeLabel.textContent = formatTimestamp(twitchTime);
    const sign = state.manualAdjustment > 0 ? '+' : '';
    state.ui.adjustLabel.textContent = `${sign}${state.manualAdjustment}s`;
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
    root.style.setProperty('--tcs-chat-font-size', `${fontSize}px`);
    root.style.setProperty('--tcs-chat-time-size', `${timeSize}px`);
    root.style.setProperty('--tcs-chat-emote-size', `${emoteSize}px`);
    root.style.setProperty('--tcs-chat-badge-size', `${badgeSize}px`);
    root.classList.toggle('tcs-hide-timestamps', !s.showTimestamps);
    root.classList.toggle('tcs-hide-subs', Boolean(s.hideSubscriptions));

    if (state.ui.fontSizeValue) {
      state.ui.fontSizeValue.textContent = `${fontSize}px`;
    }
    if (state.ui.fontSlider) {
      state.ui.fontSlider.value = String(fontSize);
    }
    if (state.ui.optTwitchEmotes) {
      state.ui.optTwitchEmotes.checked = s.showTwitchEmotes;
    }
    if (state.ui.optBttvEmotes) {
      state.ui.optBttvEmotes.checked = s.showBttvEmotes;
    }
    if (state.ui.opt7tvEmotes) {
      state.ui.opt7tvEmotes.checked = s.show7tvEmotes;
    }
    if (state.ui.optTimestamps) {
      state.ui.optTimestamps.checked = s.showTimestamps;
    }
    if (state.ui.optHideSubs) {
      state.ui.optHideSubs.checked = Boolean(s.hideSubscriptions);
    }
    if (state.ui.optReadableColors) {
      state.ui.optReadableColors.checked = s.readableColors !== false;
    }

    if (state.ui.previewTwitchEmote) {
      state.ui.previewTwitchEmote.textContent = s.showTwitchEmotes
        ? ''
        : 'Kappa';
      state.ui.previewTwitchEmote.classList.toggle(
        'tcs-preview-is-text',
        !s.showTwitchEmotes
      );
    }
    if (state.ui.previewBttvEmote) {
      state.ui.previewBttvEmote.textContent = s.showBttvEmotes ? '' : 'KEKW';
      state.ui.previewBttvEmote.classList.toggle(
        'tcs-preview-is-text',
        !s.showBttvEmotes
      );
    }
    if (state.ui.preview7tvEmote) {
      state.ui.preview7tvEmote.textContent = s.show7tvEmotes ? '' : 'CatJam';
      state.ui.preview7tvEmote.classList.toggle(
        'tcs-preview-is-text',
        !s.show7tvEmotes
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
      : '#18181b';
    const textOutline = s.fullscreenTextOutline !== false;
    const hideControls = s.fullscreenHideControls !== false;
    const compactModePref = Boolean(s.compactMode);
    const effectiveCompactMode = compactModePref && Boolean(state.isSynced);

    const { r, g, b } = hexToRgb(bgColor);
    const bgAlpha = bgEnabled ? bgOpacity / 100 : 0;
    const textAlpha = textOpacity / 100;

    root.style.setProperty('--tcs-fs-bg', `rgba(${r}, ${g}, ${b}, ${bgAlpha})`);
    root.style.setProperty(
      '--tcs-fs-border',
      `rgba(255, 255, 255, ${bgAlpha > 0 ? Math.max(0.14, bgAlpha * 0.25) : 0.12})`
    );
    root.style.setProperty('--tcs-fs-text-opacity', String(textAlpha));
    root.classList.toggle('tcs-fs-outline', textOutline);
    root.classList.toggle('tcs-fs-no-bg', !bgEnabled || bgAlpha === 0);
    root.classList.toggle('tcs-fs-hide-chrome', hideControls);
    root.classList.toggle('tcs-compact-mode', effectiveCompactMode);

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
      state.ui.compactBtn.textContent = effectiveCompactMode ? '▾' : '▴';
      state.ui.compactBtn.classList.toggle('active', effectiveCompactMode);
      state.ui.compactBtn.disabled = !state.isSynced;
    }
  }

  function syncPanelHeightToPlayer() {
    const state = TCS.state;
    if (!state.ui) return;
    const root = state.ui.root;
    if (root.classList.contains('tcs-fullscreen-floating')) {
      applyFullscreenRect();
      return;
    }

    if (root.classList.contains('tcs-collapsed')) {
      root.style.height = '';
      return;
    }

    const playerEl =
      document.querySelector('#movie_player') ||
      document.querySelector('#player-container-outer .html5-video-player');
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
      document.querySelector('#movie_player') ||
      document.querySelector('#player-container-outer .html5-video-player');
    if (!playerEl) return;

    syncPanelHeightToPlayer();
    state.playerResizeObserver = new ResizeObserver(() => {
      syncPanelHeightToPlayer();
    });
    state.playerResizeObserver.observe(playerEl);
  }

  function notifyYoutubePlayerResize() {
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
      syncPanelHeightToPlayer();
    });
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
      syncPanelHeightToPlayer();
    }, 180);
  }

  function unmountPanelElement() {
    const state = TCS.state;
    const existing = document.getElementById(PANEL_ID);
    if (existing) {
      existing.remove();
      window.dispatchEvent(new Event('resize'));
    }
    if (state.playerResizeObserver) {
      state.playerResizeObserver.disconnect();
      state.playerResizeObserver = null;
    }
  }

  function buildPanelUI() {
    const state = TCS.state;
    const root = document.createElement('section');
    root.id = PANEL_ID;
    root.className = 'tcs-panel';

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
          <span class="tcs-title">${t('panelTitle', [], 'Twitch Chat Sync')}</span>
        </div>
        <div class="tcs-header-actions">
          <button type="button" class="tcs-icon-btn tcs-compact-btn" title="${t('compactBtnTitle', [], 'Collapse / Expand sync controls')}">▴</button>
          <button type="button" class="tcs-icon-btn tcs-settings-btn" title="${t('settingsBtnTitle', [], 'Chat Settings')}">⚙</button>
          <button type="button" class="tcs-collapse-btn" title="${t('collapseBtnTitle', [], 'Collapse / Expand')}">−</button>
          <button type="button" class="tcs-close-btn" title="${t('closeBtnTitle', [], 'Close chat')}">✕</button>
        </div>
      </div>

      <div class="tcs-body">
        <div class="tcs-input-row">
          <input
            type="text"
            class="tcs-url-input"
            placeholder="${t('urlPlaceholder', [], 'Paste Twitch VOD link...')}"
            autocomplete="off"
            spellcheck="false"
          />
          <button type="button" class="tcs-sync-btn">${t('syncBtn', [], 'Sync')}</button>
        </div>

        <div class="tcs-status-bar">
          <span class="tcs-status-dot tcs-dot-idle"></span>
          <span class="tcs-status-text">${t('statusIdle', [], 'Paste a Twitch VOD URL to start.')}</span>
        </div>
        <div class="tcs-progress-wrap">
          <div class="tcs-progress-bar"></div>
        </div>

        <div class="tcs-controls-bar">
          <div class="tcs-offset-info">
            <span class="tcs-meta-label">${t('vodLabel', [], 'VOD')}</span>
            <strong class="tcs-vod-time">00:00:00</strong>
            <span class="tcs-adjust-pill" title="${t('manualAdjustTitle', [], 'Manual fine-tuning')}">0s</span>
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
          <button type="button" class="tcs-alert-close" title="${t('closeLabel', [], 'Close')}">✕</button>
        </div>

        <div class="tcs-chat-wrapper">
          <div class="tcs-chat-list">
            <div class="tcs-chat-placeholder">
              ${t('chatPlaceholder', [], 'Synced chat will appear here.')}
            </div>
          </div>
          <button type="button" class="tcs-resume-scroll hidden">
            ${t('resumeScroll', [], 'Chat paused • Resume scrolling')}
          </button>

          <div class="tcs-settings-panel hidden">
            <div class="tcs-settings-header">
              <span>${t('settingsTitle', [], 'Chat Settings')}</span>
              <button type="button" class="tcs-settings-close" title="${t('closeLabel', [], 'Close')}">✕</button>
            </div>

            <div class="tcs-setting-group">
              <div class="tcs-setting-row">
                <label for="tcs-font-slider">${t('fontSizeLabel', [], 'Text size')}</label>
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
              <div class="tcs-preview-label">${t('previewLabel', [], 'Preview')}</div>
              <div class="tcs-chat-msg tcs-preview-msg">
                <span class="tcs-chat-time">01:24:10</span>
                <span class="tcs-chat-author" style="color: #bf94ff;">Streamer</span>
                <span class="tcs-chat-sep">: </span>
                <span class="tcs-chat-text">
                  ${t('previewSampleText', [], 'Hey chat!')}
                  <span class="tcs-preview-emote tcs-preview-twitch" title="Twitch Emote"></span>
                  <span class="tcs-preview-emote tcs-preview-bttv" title="BTTV Emote"></span>
                  <span class="tcs-preview-emote tcs-preview-7tv" title="7TV Emote"></span>
                </span>
              </div>
            </div>

            <div class="tcs-setting-checks">
              <label class="tcs-check-item">
                <input type="checkbox" class="tcs-opt-twitch-emotes" checked />
                <span>${t('optTwitchEmotes', [], 'Twitch Emotes')}</span>
              </label>
              <label class="tcs-check-item">
                <input type="checkbox" class="tcs-opt-bttv-emotes" checked />
                <span>${t('optBttvEmotes', [], 'BTTV Emotes')}</span>
              </label>
              <label class="tcs-check-item">
                <input type="checkbox" class="tcs-opt-7tv-emotes" checked />
                <span>${t('opt7tvEmotes', [], '7TV Emotes')}</span>
              </label>
              <label class="tcs-check-item">
                <input type="checkbox" class="tcs-opt-timestamps" checked />
                <span>${t('optTimestamps', [], 'Message timestamps')}</span>
              </label>
              <label class="tcs-check-item">
                <input type="checkbox" class="tcs-opt-hide-subs" />
                <span>${t('optHideSubs', [], 'Hide subscription messages')}</span>
              </label>
              <label class="tcs-check-item tcs-check-item-top">
                <input type="checkbox" class="tcs-opt-readable-colors" checked />
                <span class="tcs-check-label-group">
                  <span>${t('optReadableColors', [], 'Readable Colors')}</span>
                  <span class="tcs-check-desc">${t('optReadableColorsDesc', [], 'Show username colors with higher contrast (prevents hard to read names).')}</span>
                </span>
              </label>
            </div>

            <div class="tcs-settings-divider"></div>
            <div class="tcs-settings-section-title">${t('fsSettingsTitle', [], 'Fullscreen mode')}</div>

            <div class="tcs-setting-checks">
              <div class="tcs-setting-row">
                <label class="tcs-check-item">
                  <input type="checkbox" class="tcs-opt-fs-bg-enabled" checked />
                  <span>${t('optFsBgEnabled', [], 'Chat background')}</span>
                </label>
                <input
                  type="color"
                  class="tcs-fs-bg-color"
                  value="#18181b"
                  title="${t('fsBgColorLabel', [], 'Background color')}"
                />
              </div>
              <label class="tcs-check-item">
                <input type="checkbox" class="tcs-opt-fs-text-outline" checked />
                <span>${t('optFsTextOutline', [], 'Text outline')}</span>
              </label>
              <label class="tcs-check-item">
                <input type="checkbox" class="tcs-opt-fs-hide-controls" checked />
                <span>${t('optFsHideControls', [], 'Hide controls until hover')}</span>
              </label>
            </div>

            <div class="tcs-setting-group">
              <div class="tcs-setting-row">
                <label for="tcs-fs-bg-opacity-slider">${t('fsBgOpacityLabel', [], 'Background opacity')}</label>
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

            <div class="tcs-setting-group">
              <div class="tcs-setting-row">
                <label for="tcs-fs-text-opacity-slider">${t('fsTextOpacityLabel', [], 'Text opacity')}</label>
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
          </div>
        </div>
      </div>
    `;

    const ui = {
      root,
      body: root.querySelector('.tcs-body'),
      compactBtn: root.querySelector('.tcs-compact-btn'),
      collapseBtn: root.querySelector('.tcs-collapse-btn'),
      closeBtn: root.querySelector('.tcs-close-btn'),
      urlInput: root.querySelector('.tcs-url-input'),
      syncBtn: root.querySelector('.tcs-sync-btn'),
      statusDot: root.querySelector('.tcs-status-dot'),
      statusText: root.querySelector('.tcs-status-text'),
      progressWrap: root.querySelector('.tcs-progress-wrap'),
      progressBar: root.querySelector('.tcs-progress-bar'),
      alertBanner: root.querySelector('.tcs-alert-banner'),
      alertText: root.querySelector('.tcs-alert-text'),
      alertCloseBtn: root.querySelector('.tcs-alert-close'),
      vodTimeLabel: root.querySelector('.tcs-vod-time'),
      adjustLabel: root.querySelector('.tcs-adjust-pill'),
      nudgeButtons: Array.from(root.querySelectorAll('.tcs-nudge-btn')),
      chatList: root.querySelector('.tcs-chat-list'),
      resumeScrollBtn: root.querySelector('.tcs-resume-scroll'),
      settingsBtn: root.querySelector('.tcs-settings-btn'),
      settingsPanel: root.querySelector('.tcs-settings-panel'),
      settingsCloseBtn: root.querySelector('.tcs-settings-close'),
      fontSlider: root.querySelector('.tcs-font-slider'),
      fontSizeValue: root.querySelector('.tcs-font-size-val'),
      optTwitchEmotes: root.querySelector('.tcs-opt-twitch-emotes'),
      optBttvEmotes: root.querySelector('.tcs-opt-bttv-emotes'),
      opt7tvEmotes: root.querySelector('.tcs-opt-7tv-emotes'),
      optTimestamps: root.querySelector('.tcs-opt-timestamps'),
      optHideSubs: root.querySelector('.tcs-opt-hide-subs'),
      optReadableColors: root.querySelector('.tcs-opt-readable-colors'),
      optFsBgEnabled: root.querySelector('.tcs-opt-fs-bg-enabled'),
      fsBgColorInput: root.querySelector('.tcs-fs-bg-color'),
      fsBgOpacitySlider: root.querySelector('.tcs-fs-bg-opacity-slider'),
      fsBgOpacityValue: root.querySelector('.tcs-fs-bg-opacity-val'),
      fsTextOpacitySlider: root.querySelector('.tcs-fs-text-opacity-slider'),
      fsTextOpacityValue: root.querySelector('.tcs-fs-text-opacity-val'),
      optFsTextOutline: root.querySelector('.tcs-opt-fs-text-outline'),
      optFsHideControls: root.querySelector('.tcs-opt-fs-hide-controls'),
      header: root.querySelector('.tcs-header'),
      resizeHandles: Array.from(root.querySelectorAll('.tcs-resize-handle')),
      previewTwitchEmote: root.querySelector('.tcs-preview-twitch'),
      previewBttvEmote: root.querySelector('.tcs-preview-bttv'),
      preview7tvEmote: root.querySelector('.tcs-preview-7tv'),
    };

    ui.settingsBtn.addEventListener('click', () => {
      ui.settingsPanel.classList.toggle('hidden');
      ui.settingsBtn.classList.toggle(
        'active',
        !ui.settingsPanel.classList.contains('hidden')
      );
      if (!ui.settingsPanel.classList.contains('hidden')) {
        const previewMap = [
          [
            ui.previewTwitchEmote,
            'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0',
          ],
          [
            ui.previewBttvEmote,
            'https://cdn.betterttv.net/emote/5e9c6c187e090362f8b0b9e8/1x',
          ],
          [
            ui.preview7tvEmote,
            'https://cdn.7tv.app/emote/01FCY771D800007PQ2DF3GDTN6/1x.webp',
          ],
        ];
        for (const [el, url] of previewMap) {
          if (el && !el.dataset.loaded) {
            TCS.chat.renderer.resolveAssetDataUrl(url).then((dataUrl) => {
              if (dataUrl) {
                el.style.backgroundImage = `url("${dataUrl}")`;
                el.dataset.loaded = '1';
              }
            });
          }
        }
      }
    });

    ui.settingsCloseBtn.addEventListener('click', () => {
      ui.settingsPanel.classList.add('hidden');
      ui.settingsBtn.classList.remove('active');
    });

    ui.fontSlider.addEventListener('input', () => {
      state.settings.fontSize = Number(ui.fontSlider.value) || 14;
      saveSettings(state.settings);
      applySettingsToUI();
      if (!state.isAutoScrollPaused) TCS.chat.renderer.scrollChatToBottom();
    });

    const bindEmoteCheckbox = (el, key) => {
      el.addEventListener('change', () => {
        state.settings[key] = el.checked;
        saveSettings(state.settings);
        applySettingsToUI();
        if (state.isSynced) TCS.chat.renderer.renderChatForCurrentTime(true);
      });
    };

    bindEmoteCheckbox(ui.optTwitchEmotes, 'showTwitchEmotes');
    bindEmoteCheckbox(ui.optBttvEmotes, 'showBttvEmotes');
    bindEmoteCheckbox(ui.opt7tvEmotes, 'show7tvEmotes');

    ui.optTimestamps.addEventListener('change', () => {
      state.settings.showTimestamps = ui.optTimestamps.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.optHideSubs.addEventListener('change', () => {
      state.settings.hideSubscriptions = ui.optHideSubs.checked;
      saveSettings(state.settings);
      applySettingsToUI();
      if (!state.isAutoScrollPaused) TCS.chat.renderer.scrollChatToBottom();
    });

    ui.optReadableColors.addEventListener('change', () => {
      state.settings.readableColors = ui.optReadableColors.checked;
      saveSettings(state.settings);
      applySettingsToUI();
      if (state.isSynced) TCS.chat.renderer.renderChatForCurrentTime(true);
    });

    const toggleCompactMode = (nextValue) => {
      state.settings.compactMode = Boolean(nextValue);
      saveSettings(state.settings);
      applySettingsToUI();
      if (state.isSynced && !state.isAutoScrollPaused) {
        TCS.chat.renderer.scheduleScrollToBottom();
      }
    };

    ui.compactBtn.addEventListener('click', () => {
      if (!state.isSynced) return;
      toggleCompactMode(!state.settings.compactMode);
    });

    ui.optFsBgEnabled.addEventListener('change', () => {
      state.settings.fullscreenBgEnabled = ui.optFsBgEnabled.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.fsBgColorInput.addEventListener('input', () => {
      state.settings.fullscreenBgColor = ui.fsBgColorInput.value;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.fsBgOpacitySlider.addEventListener('input', () => {
      state.settings.fullscreenBgOpacity = Number(ui.fsBgOpacitySlider.value);
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.fsTextOpacitySlider.addEventListener('input', () => {
      state.settings.fullscreenTextOpacity = Number(ui.fsTextOpacitySlider.value);
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.optFsTextOutline.addEventListener('change', () => {
      state.settings.fullscreenTextOutline = ui.optFsTextOutline.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    ui.optFsHideControls.addEventListener('change', () => {
      state.settings.fullscreenHideControls = ui.optFsHideControls.checked;
      saveSettings(state.settings);
      applySettingsToUI();
    });

    root.addEventListener('dblclick', (e) => {
      e.stopPropagation();
    });
    for (const evtName of ['click', 'mousedown', 'pointerdown']) {
      root.addEventListener(evtName, (e) => {
        if (root.classList.contains('tcs-fullscreen-floating')) {
          e.stopPropagation();
        }
      });
    }

    ui.header.addEventListener('pointerdown', (e) => {
      if (!root.classList.contains('tcs-fullscreen-floating')) return;
      if (e.button !== 0) return;
      if (e.target.closest('button, input, a')) return;

      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startY = e.clientY;
      const startRect = clampFullscreenRect(
        state.settings.fullscreenRect || getDefaultFullscreenRect()
      );
      let currentRect = startRect;
      root.classList.add('tcs-dragging');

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
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        root.classList.remove('tcs-dragging');
        state.settings.fullscreenRect = currentRect;
        saveSettings(state.settings);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    ui.resizeHandles.forEach((handle) => {
      handle.addEventListener('pointerdown', (e) => {
        if (!root.classList.contains('tcs-fullscreen-floating')) return;
        if (e.button !== 0) return;

        e.preventDefault();
        e.stopPropagation();

        const dir = handle.dataset.dir || '';
        const startX = e.clientX;
        const startY = e.clientY;
        const startRect = clampFullscreenRect(
          state.settings.fullscreenRect || getDefaultFullscreenRect()
        );
        let currentRect = startRect;
        root.classList.add('tcs-resizing');

        const vw = Math.max(FULLSCREEN_MIN_WIDTH, window.innerWidth || 1280);
        const vh = Math.max(FULLSCREEN_MIN_HEIGHT, window.innerHeight || 720);

        const onMove = (moveEvent) => {
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;
          let left = startRect.left;
          let top = startRect.top;
          let width = startRect.width;
          let height = startRect.height;

          if (dir.includes('e')) {
            const right = Math.min(
              vw,
              Math.max(
                left + FULLSCREEN_MIN_WIDTH,
                startRect.left + startRect.width + dx
              )
            );
            width = right - left;
          }
          if (dir.includes('s')) {
            const bottom = Math.min(
              vh,
              Math.max(
                top + FULLSCREEN_MIN_HEIGHT,
                startRect.top + startRect.height + dy
              )
            );
            height = bottom - top;
          }
          if (dir.includes('w')) {
            const right = startRect.left + startRect.width;
            left = Math.max(
              0,
              Math.min(right - FULLSCREEN_MIN_WIDTH, startRect.left + dx)
            );
            width = right - left;
          }
          if (dir.includes('n')) {
            const bottom = startRect.top + startRect.height;
            top = Math.max(
              0,
              Math.min(bottom - FULLSCREEN_MIN_HEIGHT, startRect.top + dy)
            );
            height = bottom - top;
          }

          currentRect = clampFullscreenRect({ left, top, width, height });
          applyFullscreenRect(currentRect);
        };

        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          root.classList.remove('tcs-resizing');
          state.settings.fullscreenRect = currentRect;
          saveSettings(state.settings);
          if (state.isSynced && !state.isAutoScrollPaused) {
            TCS.chat.renderer.scheduleScrollToBottom();
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
    });

    ui.collapseBtn.addEventListener('click', () => {
      const collapsed = root.classList.toggle('tcs-collapsed');
      ui.collapseBtn.textContent = collapsed ? '+' : '−';
      syncPanelHeightToPlayer();
    });

    ui.closeBtn.addEventListener('click', () => {
      TCS.actions.closeChatPanel();
    });

    ui.alertCloseBtn.addEventListener('click', () => {
      state.dismissedAlertKey = state.activeAlertKey;
      state.activeAlertKey = null;
      ui.alertBanner.classList.add('hidden');
      if (ui.statusDot && state.isSynced && !state.isSyncing) {
        ui.statusDot.className = 'tcs-status-dot tcs-dot-synced';
      }
    });

    ui.syncBtn.addEventListener('click', () => TCS.actions.startSyncFlow(0));
    ui.urlInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        TCS.actions.startSyncFlow(0);
      }
    });
    ui.urlInput.addEventListener('keyup', (e) => e.stopPropagation());
    ui.urlInput.addEventListener('keypress', (e) => e.stopPropagation());

    ui.nudgeButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.delta) || 0;
        TCS.actions.applyManualAdjustment(delta);
      });
    });

    ui.chatList.addEventListener('scroll', () => {
      if (Date.now() - state.lastProgrammaticScrollAt < 180) return;
      const distanceFromBottom =
        ui.chatList.scrollHeight -
        ui.chatList.scrollTop -
        ui.chatList.clientHeight;
      const shouldPause = distanceFromBottom > 32;
      if (shouldPause !== state.isAutoScrollPaused) {
        state.isAutoScrollPaused = shouldPause;
        ui.resumeScrollBtn.classList.toggle('hidden', !shouldPause);
      }
    });

    ui.resumeScrollBtn.addEventListener('click', () => {
      state.isAutoScrollPaused = false;
      ui.resumeScrollBtn.classList.add('hidden');
      TCS.chat.renderer.scrollChatToBottom();
    });

    return ui;
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.panel = {
    setStatus,
    setAlert,
    setProgress,
    setControlsDisabled,
    updateOffsetIndicators,
    applySettingsToUI,
    applyFullscreenRect,
    clearFullscreenInlineStyles,
    syncPanelHeightToPlayer,
    observePlayerHeight,
    notifyYoutubePlayerResize,
    unmountPanelElement,
    buildPanelUI,
  };
})();
