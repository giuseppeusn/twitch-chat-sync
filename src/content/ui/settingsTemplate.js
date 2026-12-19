(() => {
  "use strict";

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { RELEASES_URL, REPORT_EMAIL } = TCS.constants;
  const { t } = TCS.i18n;

  function buildSettingsPanelHtml(manifestVersion) {
    return `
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
          <label class="tcs-check-item" title="${t("optAutoDiscoverSequenceDesc", [], "Automatically opens the panel and runs auto-discovery when opening a continuation or suggested video from the same channel.")}">
            <input type="checkbox" class="tcs-opt-auto-discover-sequence" checked />
            <span>${t("optAutoDiscoverSequence", [], "Auto-discover sequence videos")}</span>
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
          <div class="tcs-chat-msg tcs-preview-msg">
            <span class="tcs-chat-time">01:24:11</span>
            <span class="tcs-chat-author" data-raw-color="#0f766e" style="color: #0f766e;">Viewer</span><span class="tcs-chat-sep">: </span>
            <span class="tcs-chat-text">
              <span class="tcs-preview-gif" title="GIPHY GIF"></span>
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
          <label class="tcs-check-item" title="${t("optGifsDesc", [], "Resolves and displays Twitch chat GIFs (e.g. [Title GIF by Author]) as animated images.")}">
            <input type="checkbox" class="tcs-opt-gifs" checked />
            <span>${t("optGifs", [], "Chat GIFs")}</span>
          </label>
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
          <button type="button" class="tcs-support-btn tcs-report-issue-btn">${t("settingsReportIssueBtn", [], "Report issue")}</button>
          <span class="tcs-settings-version">
            ${t("settingsVersionLabel", [], "Version")}
            ${manifestVersion ? `<a class="tcs-settings-version-link" href="${RELEASES_URL}" target="_blank" rel="noopener noreferrer" title="${t("settingsChangelogTitle", [], "View releases and changelog")}"><strong>${manifestVersion}</strong></a>` : ""}
          </span>
        </div>
      </div>
      <div class="tcs-confirm-modal tcs-report-modal hidden" role="dialog" aria-modal="true">
        <div class="tcs-confirm-card">
          <div class="tcs-confirm-title">${t("reportModalTitle", [], "Report an issue")}</div>
          <div class="tcs-confirm-desc">${t("reportModalDesc", [], "Download the full .json (with logs), copy the report, or open a pre-filled issue on GitHub. No personal data is collected.")}</div>
          <div class="tcs-report-email-note">
            ${t("reportModalEmailNote", [], "You can also email the report or .json to")}
            <button type="button" class="tcs-report-email-btn" title="${t("copyEmailTitle", [], "Copy email address")}">${REPORT_EMAIL}</button>
          </div>
          <div class="tcs-report-actions">
            <button type="button" class="tcs-confirm-cancel tcs-report-cancel">${t("cancelLabel", [], "Cancel")}</button>
            <div class="tcs-report-stack">
              <button type="button" class="tcs-report-download-btn">${t("reportDownloadJsonBtn", [], "Download .json")}</button>
              <button type="button" class="tcs-report-copy-btn">${t("settingsCopyDiagBtn", [], "Copy diagnostics")}</button>
              <button type="button" class="tcs-report-github-btn">${t("reportGithubLink", [], "Report on GitHub")}</button>
            </div>
          </div>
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
    `;
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.settingsTemplate = {
    buildSettingsPanelHtml,
  };
})();
