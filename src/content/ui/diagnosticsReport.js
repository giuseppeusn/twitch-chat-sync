(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    LOG_PREFIX,
    ISSUES_NEW_URL,
    HIGH_MANUAL_ADJUSTMENT_THRESHOLD_SEC,
    MANUAL_ADJUSTMENT_REPORT_DEBOUNCE_MS,
    REPORT_URL_MAX_BODY_CHARS,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const { formatTimestamp, formatSignedTimestamp } = TCS.utils;

  const MAX_RECENT_LOGS = 40;
  const recentLogs = [];
  let manualAdjTimerId = null;

  function serializeLogArg(arg) {
    if (arg instanceof Error) {
      return { name: arg.name, message: arg.message };
    }
    if (arg === null || typeof arg !== 'object') {
      return arg;
    }
    try {
      return JSON.parse(JSON.stringify(arg));
    } catch {
      return String(arg);
    }
  }

  function installLogCapture() {
    if (globalThis.__tcsLogCaptureInstalled) return;
    globalThis.__tcsLogCaptureInstalled = true;

    for (const level of ['info', 'warn', 'error']) {
      const original = console[level];
      if (typeof original !== 'function') continue;
      console[level] = (...args) => {
        try {
          if (typeof args[0] === 'string' && args[0].startsWith(LOG_PREFIX)) {
            recentLogs.push({
              ts: new Date().toISOString(),
              level,
              message: args[0],
              details: args.length > 1 ? args.slice(1).map(serializeLogArg) : undefined,
            });
            if (recentLogs.length > MAX_RECENT_LOGS) {
              recentLogs.splice(0, recentLogs.length - MAX_RECENT_LOGS);
            }
          }
        } catch {
          // Never break console logging
        }
        return original.apply(console, args);
      };
    }
  }

  installLogCapture();

  function getExtensionVersion() {
    try {
      return chrome.runtime?.getManifest?.()?.version || 'unknown';
    } catch {
      return 'unknown';
    }
  }

  function buildYoutubeSummary(state) {
    const ytId = state.currentYoutubeId || null;
    const ctx = state.currentYtContext || {};
    const duration = Number(state.videoEl?.duration);
    const domChannel =
      document
        .querySelector('#owner #channel-name a, ytd-video-owner-renderer #channel-name a')
        ?.textContent?.trim() || null;
    return {
      id: ytId,
      url: ytId ? `https://www.youtube.com/watch?v=${ytId}` : null,
      title: ctx.title || document.title?.replace(/\s*-\s*YouTube$/, '') || null,
      channel: ctx.channelName || domChannel,
      durationSeconds: Number.isFinite(duration) ? Math.round(duration) : null,
    };
  }

  function buildTwitchVodSummary(state) {
    const vodId = state.vodId || null;
    const meta = state.vodMeta || {};
    return {
      id: vodId,
      url: vodId ? `https://www.twitch.tv/videos/${vodId}` : null,
      title: meta.title || null,
      channel:
        meta.channel ||
        meta.channelLogin ||
        meta.owner?.displayName ||
        meta.owner?.login ||
        null,
      lengthSeconds: Number.isFinite(meta.lengthSeconds) ? meta.lengthSeconds : null,
    };
  }

  function buildDiscoverySummary(state) {
    const disc = state.lastDiscoveryDiagnostics;
    if (!disc) return null;
    const candidateIds = Array.isArray(disc.candidateIds) ? disc.candidateIds : [];
    const vodId = state.vodId ? String(state.vodId) : null;
    return {
      youtubeId: disc.youtubeId || null,
      outcome: disc.outcome,
      matchedVodId: disc.matchedVodId || null,
      discoveryDuration: disc.discoveryDuration || null,
      testedCandidates: disc.testedCandidates ?? 0,
      totalCandidates: disc.totalCandidates ?? 0,
      manualVodInCandidates: vodId ? candidateIds.includes(vodId) : null,
      evaluatedSummary: disc.evaluatedSummary || null,
      error: disc.error || null,
    };
  }

  function buildDiagnosticsPayload(triggerReason = 'manual', { includeLogs = false } = {}) {
    const state = TCS.state;
    const payload = {
      extensionVersion: getExtensionVersion(),
      trigger: triggerReason,
      youtube: buildYoutubeSummary(state),
      twitchVod: buildTwitchVodSummary(state),
      sync: {
        isSynced: Boolean(state.isSynced),
        matchConfidence: state.matchConfidence ?? null,
        calculatedOffset: formatSignedTimestamp(state.calculatedOffset || 0),
        manualAdjustmentSeconds: Number(state.manualAdjustment) || 0,
        diagnostics: state.lastSyncDiagnostics || null,
        segments:
          !state.lastSyncDiagnostics && Array.isArray(state.syncSegments)
            ? state.syncSegments.map((s) => ({
                ytRange: `${formatTimestamp(s.ytStart)}-${Number.isFinite(s.ytEnd) ? formatTimestamp(s.ytEnd) : 'end'}`,
                offset: formatSignedTimestamp(s.offset),
                manualAdjustment: Number(s.manualAdjustment) || 0,
                strongFrames: s.strongFrames,
              }))
            : undefined,
      },
      discovery: buildDiscoverySummary(state),
    };
    if (includeLogs) {
      payload.recentLogs = recentLogs.slice();
    }
    return payload;
  }

  function compactPayloadForUrl(payload) {
    const clone = JSON.parse(JSON.stringify(payload));
    const diag = clone.sync?.diagnostics;
    if (diag) {
      if (Array.isArray(diag.segments) && diag.segments.length > 6) {
        diag.segments = [...diag.segments.slice(0, 6), { truncated: diag.segments.length - 6 }];
      }
      if (Array.isArray(diag.topDistinctOffsets) && diag.topDistinctOffsets.length > 3) {
        diag.topDistinctOffsets = diag.topDistinctOffsets.slice(0, 3);
      }
    }
    if (clone.discovery?.evaluatedSummary?.length > 4) {
      clone.discovery.evaluatedSummary = clone.discovery.evaluatedSummary.slice(0, 4);
    }
    return clone;
  }

  function formatMarkdownReport(payload, { compact = false } = {}) {
    const data = compact ? compactPayloadForUrl(payload) : payload;
    const ytLine = data.youtube?.url
      ? `${data.youtube.url} (${data.youtube.title || 'N/A'})`
      : 'N/A';
    const vodLine = data.twitchVod?.url
      ? `${data.twitchVod.url} (${data.twitchVod.title || 'N/A'})`
      : 'N/A';
    const adj = data.sync?.manualAdjustmentSeconds || 0;
    const adjStr = adj >= 0 ? `+${adj}s` : `${adj}s`;

    const header = [
      '### Description',
      '<!-- Describe briefly what went wrong (optional) -->',
      '<!-- If you downloaded the .json diagnostics file, drag and drop it here. -->',
      '',
      '### Context',
      `- **Trigger:** \`${data.trigger}\``,
      `- **Extension:** \`v${data.extensionVersion}\``,
      `- **YouTube:** ${ytLine}`,
      `- **Twitch VOD:** ${vodLine}`,
      `- **Confidence / Manual Adj:** ${data.sync?.matchConfidence ?? 'N/A'}% / ${adjStr}`,
      '',
    ].join('\n');

    const jsonStr = JSON.stringify(data, null, 2);
    let body = `${header}<details>\n<summary>Diagnostics JSON</summary>\n\n\`\`\`json\n${jsonStr}\n\`\`\`\n</details>`;

    if (compact && body.length > REPORT_URL_MAX_BODY_CHARS) {
      const minimal = {
        extensionVersion: data.extensionVersion,
        trigger: data.trigger,
        youtube: { id: data.youtube?.id, durationSeconds: data.youtube?.durationSeconds },
        twitchVod: { id: data.twitchVod?.id, lengthSeconds: data.twitchVod?.lengthSeconds },
        sync: {
          matchConfidence: data.sync?.matchConfidence,
          calculatedOffset: data.sync?.calculatedOffset,
          manualAdjustmentSeconds: data.sync?.manualAdjustmentSeconds,
          syncMode: data.sync?.diagnostics?.syncMode || null,
          fineRefined: data.sync?.diagnostics?.fineRefined ?? null,
          fineSkipReason: data.sync?.diagnostics?.fineSkipReason || null,
        },
        discovery: data.discovery
          ? {
              outcome: data.discovery.outcome,
              testedCandidates: data.discovery.testedCandidates,
              totalCandidates: data.discovery.totalCandidates,
              manualVodInCandidates: data.discovery.manualVodInCandidates,
            }
          : null,
      };
      body = `${header}<details>\n<summary>Diagnostics JSON (compact)</summary>\n\n\`\`\`json\n${JSON.stringify(minimal, null, 2)}\n\`\`\`\n</details>`;
    }
    return body;
  }

  function buildIssueTitle(triggerReason, payload) {
    const ytId = payload.youtube?.id || 'unknown';
    if (triggerReason === 'discovery_miss_manual_success') {
      return `[Report] Auto-discovery missed VOD (${ytId})`;
    }
    if (triggerReason === 'high_manual_offset') {
      const adj = payload.sync?.manualAdjustmentSeconds || 0;
      const sign = adj >= 0 ? '+' : '';
      return `[Report] High manual offset ${sign}${adj}s (${ytId})`;
    }
    return `[Report] Sync issue (${ytId})`;
  }

  function buildGithubIssueUrl(triggerReason = 'manual') {
    const payload = buildDiagnosticsPayload(triggerReason);
    const title = buildIssueTitle(triggerReason, payload);
    const body = formatMarkdownReport(payload, { compact: true });
    const params = new URLSearchParams({
      labels: 'bug,sync-report',
      title,
      body,
    });
    return `${ISSUES_NEW_URL}?${params.toString()}`;
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  async function copyDiagnosticsReport(triggerReason = 'manual') {
    const payload = buildDiagnosticsPayload(triggerReason, { includeLogs: true });
    const markdown = formatMarkdownReport(payload, { compact: false });
    return copyTextToClipboard(markdown);
  }

  function downloadDiagnosticsJson(triggerReason = 'manual') {
    const payload = buildDiagnosticsPayload(triggerReason, { includeLogs: true });
    const ytId = payload.youtube?.id || 'unknown';
    const vodId = payload.twitchVod?.id || 'none';
    const filename = `tcs-report-${ytId}-${vodId}.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function flashButtonCopied(btnEl, defaultLabel) {
    if (!btnEl) return;
    btnEl.textContent = t('copiedReportBtn', [], 'Copied!');
    setTimeout(() => {
      if (btnEl.isConnected) btnEl.textContent = defaultLabel;
    }, 2000);
  }

  function promptFailureReport(triggerReason) {
    const state = TCS.state;
    const key = `report_${triggerReason}_${state.currentYoutubeId || 'none'}_${state.vodId || 'none'}`;
    if (state.reportedTriggerKeys?.has(key)) return;
    state.reportedTriggerKeys?.add(key);

    let message = '';
    if (triggerReason === 'discovery_miss_manual_success') {
      message = t(
        'alertReportDiscoveryMiss',
        [],
        'Auto-discovery missed this VOD, but manual sync worked. Help improve discovery by reporting it?'
      );
    } else if (triggerReason === 'high_manual_offset') {
      const adj = Number(state.manualAdjustment) || 0;
      const adjLabel = adj >= 0 ? `+${adj}s` : `${adj}s`;
      message = t(
        'alertReportHighOffset',
        [adjLabel],
        `Large manual adjustment (${adjLabel}) detected. Did auto-sync miss the mark?`
      );
    } else {
      return;
    }

    const copyLabel = t('copyReportBtn', [], 'Copy report');
    TCS.ui.alerts.setAlert(key, message, {
      type: 'warn',
      link: {
        href: buildGithubIssueUrl(triggerReason),
        text: t('reportGithubLink', [], 'Report on GitHub'),
      },
      actionButton: {
        text: copyLabel,
        onClick: async (btnEl) => {
          const ok = await copyDiagnosticsReport(triggerReason);
          if (ok) flashButtonCopied(btnEl, copyLabel);
        },
      },
    });
  }

  function scheduleManualAdjustmentCheck() {
    if (manualAdjTimerId !== null) {
      clearTimeout(manualAdjTimerId);
      manualAdjTimerId = null;
    }
    manualAdjTimerId = setTimeout(() => {
      manualAdjTimerId = null;
      const state = TCS.state;
      if (!state.isSynced) return;
      if (Math.abs(Number(state.manualAdjustment) || 0) >= HIGH_MANUAL_ADJUSTMENT_THRESHOLD_SEC) {
        promptFailureReport('high_manual_offset');
      }
    }, MANUAL_ADJUSTMENT_REPORT_DEBOUNCE_MS);
  }

  function evaluatePostSyncTriggers() {
    const state = TCS.state;
    if (!state.isSynced || !state.currentYoutubeId) return;
    const disc = state.lastDiscoveryDiagnostics;
    if (!disc || disc.youtubeId !== state.currentYoutubeId) return;
    const discoveryMissed =
      disc.outcome === 'no_match' || disc.outcome === 'timeout' || disc.outcome === 'error';
    if (discoveryMissed && state.autoSyncedYoutubeId !== state.currentYoutubeId) {
      promptFailureReport('discovery_miss_manual_success');
    }
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.diagnosticsReport = {
    buildGithubIssueUrl,
    copyDiagnosticsReport,
    copyTextToClipboard,
    downloadDiagnosticsJson,
    flashButtonCopied,
    scheduleManualAdjustmentCheck,
    evaluatePostSyncTriggers,
  };
})();
