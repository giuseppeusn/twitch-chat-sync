(() => {
  "use strict";

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { t } = TCS.i18n;
  const { buildSettingsPanelHtml } = TCS.ui.settingsTemplate;

  function buildPanelTemplate(manifestVersion) {
    return `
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

          ${buildSettingsPanelHtml(manifestVersion)}
        </div>
      </div>
    `;
  }

  function queryPanelElements(root) {
    return {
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
      optGifs: root.querySelector(".tcs-opt-gifs"),
      optTimestamps: root.querySelector(".tcs-opt-timestamps"),
      optHideSubs: root.querySelector(".tcs-opt-hide-subs"),
      optReadableColors: root.querySelector(".tcs-opt-readable-colors"),
      optHideHeaderButton: root.querySelector(".tcs-opt-hide-header-button"),
      optClearCacheOnEnd: root.querySelector(".tcs-opt-clear-cache-on-end"),
      optAutoDiscoverSequence: root.querySelector(
        ".tcs-opt-auto-discover-sequence",
      ),
      optSyncOverlay: root.querySelector(".tcs-opt-sync-overlay"),
      clearHistoryBtn: root.querySelector(".tcs-clear-history-btn"),
      reportIssueBtn: root.querySelector(".tcs-report-issue-btn"),
      reportModal: root.querySelector(".tcs-report-modal"),
      reportCancelBtn: root.querySelector(".tcs-report-cancel"),
      reportEmailBtn: root.querySelector(".tcs-report-email-btn"),
      reportDownloadBtn: root.querySelector(".tcs-report-download-btn"),
      reportCopyBtn: root.querySelector(".tcs-report-copy-btn"),
      reportGithubBtn: root.querySelector(".tcs-report-github-btn"),
      confirmModal: root.querySelector(".tcs-confirm-modal:not(.tcs-report-modal)"),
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
      previewGif: root.querySelector(".tcs-preview-gif"),
    };
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.panelTemplate = {
    buildPanelTemplate,
    queryPanelElements,
  };
})();
