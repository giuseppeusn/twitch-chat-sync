(() => {
  'use strict';

  if (window.__TWITCH_CHAT_SYNC_LOADED__) return;
  window.__TWITCH_CHAT_SYNC_LOADED__ = true;

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    PANEL_ID,
    HEADER_BTN_ID,
    LOG_PREFIX,
    MAX_YT_STORYBOARD_FRAMES,
    ENABLE_VIDEO_SEEK_REFINEMENT,
    CHAT_PREFETCH_WINDOW_SEC,
    LOW_MATCH_CONFIDENCE_THRESHOLD,
    INFO_ALERT_DURATION_MS,
    RELEASES_URL,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const {
    saveSettings,
    getCachedVodForYoutube,
    saveCachedVodForYoutube,
    updateCachedManualAdjustment,
    updateCachedPanelVisible,
    removeCachedVodForYoutube,
    getLastSeenVersion,
    setLastSeenVersion,
  } = TCS.storage;
  const {
    sendBackgroundMessage,
    extractVodId,
    getYoutubeVideoId,
    formatTimestamp,
    getSegmentIndexAt,
    getEffectiveTwitchTime,
    formatCutsSuffix,
  } = TCS.utils;
  const { computeEffectiveInterval, extractStoryboardSignatures } =
    TCS.sync.storyboard;
  const { alignStoryboardsGlobal } = TCS.sync.alignment;
  const {
    captureYoutubeTargetFrames,
    refineOffsetWithVideoScan,
    findCoarseOffsetViaStoryboards,
    refineOffsetWithHLS,
  } = TCS.sync.refinement;
  const { runAutoDiscovery, recordSyncedSessionForDiscovery } =
    TCS.sync.discovery;
  const { loadChatWindow, ensureChatLoadedForTime } = TCS.chat.loader;
  const { renderChatForCurrentTime } = TCS.chat.renderer;
  const { showPlayerSyncOverlay, hidePlayerSyncOverlay } = TCS.ui.overlay;
  const {
    setStatus,
    setAlert,
    setProgress,
    setVodMeta,
    setDiscoveryCandidates,
    syncClearButtonVisibility,
    setControlsDisabled,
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

  function acquireSyncPlayerLock(videoEl, abortId) {
    const state = TCS.state;
    const isVideoMetadataReady = (el) =>
      Boolean(
        el &&
          el.readyState >= 2 &&
          el.videoWidth > 0 &&
          Number.isFinite(el.duration) &&
          el.duration > 0
      );

    let shouldResumeAfterSync = !videoEl.paused && !videoEl.ended;
    const onSyncPreventPlay = () => {
      if (!state.isSyncing || state.syncAbortId !== abortId) return;
      shouldResumeAfterSync = true;
      if (isVideoMetadataReady(videoEl)) {
        videoEl.pause();
      }
    };
    const onMetadataReadyPause = () => {
      if (!state.isSyncing || state.syncAbortId !== abortId) return;
      if (!videoEl.paused && !videoEl.ended && isVideoMetadataReady(videoEl)) {
        shouldResumeAfterSync = true;
        videoEl.pause();
      }
    };
    const cleanupSyncVideoListeners = () => {
      videoEl.removeEventListener('play', onSyncPreventPlay);
      videoEl.removeEventListener('playing', onSyncPreventPlay);
      videoEl.removeEventListener('loadedmetadata', onMetadataReadyPause);
      videoEl.removeEventListener('loadeddata', onMetadataReadyPause);
      videoEl.removeEventListener('canplay', onMetadataReadyPause);
    };

    state.onSyncAbort = () => {
      cleanupSyncVideoListeners();
      if (shouldResumeAfterSync && videoEl.isConnected && !videoEl.ended) {
        videoEl.play().catch(() => {});
      }
      setProgress(0);
      setControlsDisabled(true);
      setStatus(
        'idle',
        t('statusIdle', [], 'Paste a Twitch VOD URL to start.')
      );
      if (state.ui) {
        if (state.ui.urlInput) {
          state.ui.urlInput.disabled = false;
        }
        state.ui.syncBtn.disabled = false;
        state.ui.syncBtn.classList.remove('tcs-sync-cancel');
        state.ui.syncBtn.textContent = t('syncBtn', [], 'Sync');
      }
      syncClearButtonVisibility();
    };

    videoEl.addEventListener('play', onSyncPreventPlay);
    videoEl.addEventListener('playing', onSyncPreventPlay);
    videoEl.addEventListener('loadedmetadata', onMetadataReadyPause);
    videoEl.addEventListener('loadeddata', onMetadataReadyPause);
    videoEl.addEventListener('canplay', onMetadataReadyPause);
    if (shouldResumeAfterSync && isVideoMetadataReady(videoEl)) {
      videoEl.pause();
    }
    showPlayerSyncOverlay();

    return () => {
      cleanupSyncVideoListeners();
      if (state.syncAbortId === abortId) {
        state.onSyncAbort = null;
        state.isSyncing = false;
        hidePlayerSyncOverlay();
        if (shouldResumeAfterSync && videoEl.isConnected && !videoEl.ended) {
          videoEl.play().catch(() => {});
        }
        if (state.ui) {
          if (state.ui.urlInput) {
            state.ui.urlInput.disabled = false;
          }
          state.ui.syncBtn.disabled = false;
          state.ui.syncBtn.classList.remove('tcs-sync-cancel');
          state.ui.syncBtn.textContent = t('syncBtn', [], 'Sync');
        }
        syncClearButtonVisibility();
      }
    };
  }

  async function startSyncFlow(presetManualAdjustment = 0) {
    const state = TCS.state;
    if (!state.ui) return;

    const rawInput = state.ui.urlInput.value;
    const vodId = extractVodId(rawInput);
    if (!vodId) {
      setStatus(
        'error',
        t(
          'errorInvalidUrl',
          [],
          'Invalid URL. Paste a link like https://www.twitch.tv/videos/123456789'
        )
      );
      return;
    }

    const videoEl = document.querySelector('video.html5-main-video');
    if (!videoEl) {
      setStatus(
        'error',
        t('errorNoPlayer', [], 'YouTube player not found on this page.')
      );
      return;
    }

    state.syncAbortId += 1;
    const abortId = state.syncAbortId;
    const syncStartMs = performance.now();
    let fineDurationMs = 0;

    state.isSyncing = true;
    state.isSynced = false;
    state.vodId = vodId;
    state.syncSegments = [];
    state.manualAdjustment = Number(presetManualAdjustment) || 0;
    state.chatMessages = [];
    state.chatMessageIds.clear();
    state.chatCursor = null;
    state.chatCursorOffset = 0;
    state.chatHasNextPage = false;
    state.loadedChatRanges = [];
    state.pendingChatSeekTime = null;
    state.chatPrefetchRetryAfter = 0;
    state.chatPrefetchFailCount = 0;
    state.chatEndedOffset = null;
    state.activeAlertKey = null;
    state.dismissedAlertKey = null;
    state.badgesMap = {};
    state.emotesMap = {};
    state.lastRenderedIndex = -1;
    setAlert(null, '');
    setVodMeta(null);

    setControlsDisabled(true);
    applySettingsToUI();
    const releasePlayerLock = acquireSyncPlayerLock(videoEl, abortId);
    setProgress(5);

    try {
      const ytId = getYoutubeVideoId();

      setStatus(
        'loading',
        t(
          'statusFetchingStoryboards',
          [],
          'Fetching Twitch and YouTube storyboards...'
        )
      );
      setProgress(10);

      const [{ vod, storyboard: twStoryboard }, ytSbResult] = await Promise.all(
        [
          sendBackgroundMessage({ type: 'GET_VOD_STORYBOARDS', vodId }),
          sendBackgroundMessage({
            type: 'GET_YT_STORYBOARDS',
            youtubeId: ytId,
            maxFrames: MAX_YT_STORYBOARD_FRAMES,
          }).catch(() => null),
        ]
      );
      if (state.syncAbortId !== abortId) return;
      state.vodMeta = vod;
      setVodMeta(vod);

      const assetsPromise = sendBackgroundMessage({
        type: 'GET_CHAT_ASSETS',
        channelId: vod.channelId,
      })
        .then((assets) => {
          if (state.syncAbortId === abortId && assets) {
            state.badgesMap = assets.badgesMap || {};
            state.emotesMap = assets.emotesMap || {};
          }
        })
        .catch((err) => {
          console.warn(
            `${LOG_PREFIX} Failed to load badges/emotes:`,
            err.message
          );
        });

      const effectiveTwInterval = computeEffectiveInterval(vod, twStoryboard);
      const ytSb = ytSbResult?.storyboard || null;
      const canUseGlobalStoryboardAlign = Boolean(
        ytSb &&
          ytSb.count >= 4 &&
          (ytSb.count - 1) * ytSb.interval >= effectiveTwInterval * 1.5
      );

      let coarseStartOffset = 0;
      let matchConfidence = 0;

      if (canUseGlobalStoryboardAlign) {
        setStatus(
          'loading',
          t(
            'statusDownloadingStoryboards',
            [
              String(twStoryboard.imageUrls.length),
              String(ytSb.imageUrls.length),
            ],
            `Downloading storyboards (${twStoryboard.imageUrls.length} Twitch + ${ytSb.imageUrls.length} YouTube)...`
          )
        );
        setProgress(22);

        const twExtracted = await extractStoryboardSignatures(
          twStoryboard,
          abortId,
          ({ pct }) => {
            setProgress(22 + Math.round(pct * 0.28));
          }
        );
        if (state.syncAbortId !== abortId) return;

        const ytExtracted = await extractStoryboardSignatures(
          ytSb,
          abortId,
          ({ pct }) => {
            setProgress(50 + Math.round(pct * 0.25));
          }
        );
        if (state.syncAbortId !== abortId) return;

        setStatus(
          'loading',
          t(
            'statusAligningTimeline',
            [],
            'Aligning full timeline (multi-frame)...'
          )
        );
        setProgress(70);

        const aligned = alignStoryboardsGlobal(
          ytExtracted.signatures,
          ytSb.interval,
          twExtracted.signatures,
          vod,
          twStoryboard
        );

        coarseStartOffset = aligned.winner.offset;
        matchConfidence = aligned.confidence;

        let fine = {
          refined: false,
          peakSim: 0,
          confirmedAnchors: 0,
          confirmedSegments: 0,
          evaluatedSegments: 0,
          testedSegments: 0,
        };

        if (
          ENABLE_VIDEO_SEEK_REFINEMENT &&
          matchConfidence >= LOW_MATCH_CONFIDENCE_THRESHOLD
        ) {
          setStatus(
            'loading',
            t(
              'statusRefiningPrecision',
              [],
              'Refining precision to ±1 second (multi-anchor)...'
            )
          );
          setProgress(76);

          const fineStartMs = performance.now();
          fine = await refineOffsetWithVideoScan(
            videoEl && videoEl.isConnected
              ? videoEl
              : document.querySelector('video.html5-main-video') || videoEl,
            aligned,
            twExtracted.signatures,
            abortId
          );
          fineDurationMs = performance.now() - fineStartMs;
          if (state.syncAbortId !== abortId) return;

          const evalSegs = fine.evaluatedSegments || 0;
          const testedSegs = fine.testedSegments || 1;
          const confirmedSegs = fine.confirmedSegments || 0;
          const hasSufficientBoostCoverage =
            testedSegs <= 2 ||
            confirmedSegs * 2 >= testedSegs ||
            (fine.confirmedAnchors || 0) >= testedSegs;
          const hasSufficientEvalCoverage =
            evalSegs <= 2 ||
            confirmedSegs * 2 >= evalSegs ||
            (fine.confirmedAnchors || 0) >= evalSegs;

          if (fine.refined) {
            coarseStartOffset = aligned.segments[0].offset;
            if (hasSufficientBoostCoverage) {
              matchConfidence = Math.max(
                matchConfidence,
                Math.min(99, Math.round(fine.peakSim * 100))
              );
            }
          }

          if (!fine.reason && evalSegs >= 3 && !hasSufficientEvalCoverage) {
            const coverage = confirmedSegs / evalSegs;
            matchConfidence = Math.round(
              matchConfidence * (0.2 + 0.8 * coverage)
            );
          }
        }

        const initialSegAdj = Number(presetManualAdjustment) || 0;
        state.syncSegments = aligned.segments.map((s) => ({
          ytStart: s.ytStart,
          ytEnd: s.ytEnd,
          offset: s.offset,
          manualAdjustment: initialSegAdj,
          strongFrames: s.strongFrames,
          sumZ: s.sumZ,
          meanSim: s.meanSim,
        }));

        const syncDurationMs = performance.now() - syncStartMs;
        console.info(`${LOG_PREFIX} Sync diagnostics (v2):`, {
          syncDuration: `${(syncDurationMs / 1000).toFixed(2)}s`,
          fineRefinementDuration: `${(fineDurationMs / 1000).toFixed(2)}s`,
          vodLengthSeconds: vod?.lengthSeconds,
          selectedTier: twStoryboard.quality,
          chosenTwInterval: Number(aligned.twInterval.toFixed(4)),
          rawInterval: twStoryboard.interval,
          overlappingFramesAligned: aligned.winner.validCount,
          zMargin: Number((aligned.margin || 0).toFixed(2)),
          coarseOffset: formatTimestamp(aligned.winner.offset),
          fineRefined: fine.refined,
          fineSkipReason: fine.reason || null,
          fineConfirmedSegments: `${fine.confirmedSegments || 0}/${fine.testedSegments || 0}`,
          fineEvaluatedSegments: fine.evaluatedSegments || 0,
          fineConfirmedAnchors: fine.confirmedAnchors || 0,
          finePeakSim: `${Math.round((fine.peakSim || 0) * 100)}%`,
          matchConfidence: `${matchConfidence}%`,
          finalOffset: formatTimestamp(coarseStartOffset),
          segments: state.syncSegments.map((s) => ({
            ytRange: `${formatTimestamp(s.ytStart)}-${Number.isFinite(s.ytEnd) ? formatTimestamp(s.ytEnd) : 'end'}`,
            offset: formatTimestamp(s.offset),
            strongFrames: s.strongFrames,
          })),
          topDistinctOffsets: aligned.distinctTop.map((c) => ({
            startOffset: formatTimestamp(c.offset),
            overlappingFrames: c.validCount,
            zScore: Number(c.score.toFixed(2)),
          })),
        });
      } else {
        setStatus(
          'loading',
          t(
            'statusCapturingSamples',
            [],
            'Capturing YouTube frame samples...'
          )
        );
        setProgress(18);
        const targetFrames = await captureYoutubeTargetFrames(
          videoEl,
          effectiveTwInterval
        );
        if (state.syncAbortId !== abortId) return;

        setStatus(
          'loading',
          t(
            'statusComparingFrames',
            [String(twStoryboard.imageUrls.length)],
            `Comparing frames (${twStoryboard.imageUrls.length} sprites)...`
          )
        );
        const match = await findCoarseOffsetViaStoryboards(
          videoEl,
          targetFrames,
          vod,
          twStoryboard,
          effectiveTwInterval,
          abortId,
          ({ framesScanned, totalExpectedFrames, pct, totalMb }) => {
            setProgress(20 + Math.round(pct * 0.55));
            setStatus(
              'loading',
              t(
                'statusComparingProgress',
                [
                  String(framesScanned),
                  String(totalExpectedFrames),
                  String(totalMb),
                ],
                `Comparing frames (${framesScanned}/${totalExpectedFrames}) • ${totalMb} MB`
              )
            );
          }
        );
        if (state.syncAbortId !== abortId) return;

        coarseStartOffset = match.calculatedStartOffset;
        matchConfidence = match.confidence;
        state.syncSegments = [];
      }

      const refined = await refineOffsetWithHLS(vodId, coarseStartOffset, null);
      if (state.syncAbortId !== abortId) return;

      state.calculatedOffset = refined.offsetSeconds;
      if (refined.refined && state.syncSegments.length === 1) {
        state.syncSegments[0].offset = refined.offsetSeconds;
      }
      state.matchConfidence = matchConfidence;

      if (matchConfidence < LOW_MATCH_CONFIDENCE_THRESHOLD) {
        state.isSynced = false;
        state.syncSegments = [];
        setControlsDisabled(true);
        applySettingsToUI();
        setProgress(0);
        if (state.ui?.chatList) {
          state.ui.chatList.innerHTML = `<div class="tcs-chat-placeholder">${t('chatPlaceholder', [], 'Synced chat will appear here.')}</div>`;
        }
        setStatus(
          'error',
          t(
            'errorLowMatchStatus',
            [String(matchConfidence)],
            `Low match (${matchConfidence}%). Sync cancelled.`
          )
        );
        setAlert(
          'low_match',
          t(
            'warnLowMatch',
            [String(matchConfidence)],
            `Low match (${matchConfidence}%). This link may not belong to this video, or the stream may have dropped and restarted in another VOD. Please check the link.`
          )
        );
        return;
      }

      const currentTwitchTime = getEffectiveTwitchTime(
        videoEl.currentTime || 0
      );
      setStatus(
        'loading',
        t(
          'statusDownloadingChat',
          [formatTimestamp(currentTwitchTime)],
          `Downloading chat from ${formatTimestamp(currentTwitchTime)}...`
        )
      );
      setProgress(85);

      const initialFetchStart = Math.max(0, currentTwitchTime - 20);
      await Promise.all([
        loadChatWindow(initialFetchStart, CHAT_PREFETCH_WINDOW_SEC),
        assetsPromise,
      ]);
      if (state.syncAbortId !== abortId) return;

      state.isSynced = true;
      setDiscoveryCandidates([]);
      if (ytId) {
        saveCachedVodForYoutube(
          ytId,
          rawInput.trim(),
          vodId,
          state.manualAdjustment,
          state.isPanelVisible,
          {
            calculatedOffset: state.calculatedOffset,
            syncSegments: state.syncSegments,
            matchConfidence: state.matchConfidence,
            vodMeta: state.vodMeta,
          }
        );
        recordSyncedSessionForDiscovery(ytId, state.vodMeta);
      }
      attachVideoListeners(videoEl);
      setProgress(100);
      setControlsDisabled(false);
      applySettingsToUI();

      const syncedLabel = formatTimestamp(state.calculatedOffset);
      const segNote = formatCutsSuffix(state.syncSegments);
      setStatus(
        'synced',
        t(
          'statusSynced',
          [syncedLabel, segNote, String(state.matchConfidence)],
          `Synced at ${syncedLabel}${segNote} • (${state.matchConfidence}% match)`
        )
      );

      renderChatForCurrentTime(true);
    } catch (err) {
      if (state.syncAbortId !== abortId) return;
      console.error(LOG_PREFIX, err);
      const errorMsg =
        err?.message || t('errorSyncFailed', [], 'Failed to sync VOD.');
      setStatus('error', errorMsg);

      if (err?.code === 'CONTEXT_INVALIDATED') {
        setAlert('sync_error_context', errorMsg, { type: 'error' });
      } else if (err?.code === 'VOD_NOT_FOUND') {
        setAlert(
          'sync_error_vod_not_found',
          t(
            'alertVodNotFound',
            [vodId],
            `VOD "${vodId}" was not found on Twitch. Check if the link is valid or if the VOD has been deleted.`
          ),
          { type: 'error' }
        );
      } else if (
        err?.code === 'VOD_SUB_ONLY' ||
        err?.code === 'VOD_RESTRICTED'
      ) {
        setAlert(
          'sync_error_vod_restricted',
          t(
            'alertVodRestricted',
            [],
            'This VOD is restricted (e.g. subscriber-only) and cannot be accessed without Twitch authentication.'
          ),
          { type: 'error' }
        );
      } else {
        setAlert('sync_error_generic', errorMsg, { type: 'error' });
      }
      setProgress(0);
    } finally {
      releasePlayerLock();
    }
  }

  async function applyManualAdjustment(deltaSeconds) {
    const state = TCS.state;
    if (!state.isSynced || !state.videoEl) return;
    const segIdx = getSegmentIndexAt(state.videoEl.currentTime);
    if (segIdx >= 0) {
      const seg = state.syncSegments[segIdx];
      seg.manualAdjustment = (Number(seg.manualAdjustment) || 0) + deltaSeconds;
      state.manualAdjustment = seg.manualAdjustment;
    } else {
      state.manualAdjustment += deltaSeconds;
    }
    if (state.currentYoutubeId) {
      updateCachedManualAdjustment(
        state.currentYoutubeId,
        state.manualAdjustment,
        state.syncSegments
      );
    }

    const newTwitchTime = getEffectiveTwitchTime(state.videoEl.currentTime);
    renderChatForCurrentTime(true);
    await ensureChatLoadedForTime(newTwitchTime);
  }

  function resetSessionState() {
    const state = TCS.state;
    state.syncAbortId += 1;
    state.onSyncAbort = null;
    state.isSyncing = false;
    state.isDiscovering = false;
    state.hasAttemptedDiscovery = false;
    state.isSynced = false;
    state.discoveryCandidates = [];
    state.currentYtContext = null;
    state.vodId = null;
    state.vodMeta = null;
    state.calculatedOffset = 0;
    state.syncSegments = [];
    state.manualAdjustment = 0;
    state.chatMessages = [];
    state.chatMessageIds.clear();
    state.chatCursor = null;
    state.chatCursorOffset = 0;
    state.chatHasNextPage = false;
    state.loadedChatRanges = [];
    state.pendingChatSeekTime = null;
    state.chatPrefetchRetryAfter = 0;
    state.chatPrefetchFailCount = 0;
    state.chatEndedOffset = null;
    state.activeAlertKey = null;
    state.activeAlertType = null;
    state.dismissedAlertKey = null;
    state.badgesMap = {};
    state.emotesMap = {};
    TCS.chat?.renderer?.clearPrewarmQueue?.();
    state.lastRenderedIndex = -1;
    state.isAutoScrollPaused = false;
    state.autoSyncedYoutubeId = null;
    setAlert(null, '', { force: true });
    hidePlayerSyncOverlay();
    detachVideoListeners();

    if (state.ui) {
      state.ui.urlInput.value = '';
      state.ui.chatList.innerHTML = `<div class="tcs-chat-placeholder">${t('chatPlaceholder', [], 'Synced chat will appear here.')}</div>`;
      state.ui.resumeScrollBtn.classList.add('hidden');
      state.ui.vodTimeLabel.textContent = '00:00:00';
      state.ui.vodTimeLabel.removeAttribute('href');
      delete state.ui.vodTimeLabel.dataset.vodLinked;
      state.ui.vodTimeLabel.removeAttribute('title');
      state.ui.adjustLabel.textContent = '0s';
      setVodMeta(null);
      setDiscoveryCandidates([]);
      syncClearButtonVisibility();
      setStatus(
        'idle',
        t('statusIdle', [], 'Paste a Twitch VOD URL to start.')
      );
      setProgress(0);
      setControlsDisabled(true);
      applySettingsToUI();
    }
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

  function cancelSync() {
    const state = TCS.state;
    if (!state.isSyncing && !state.isDiscovering) return;
    state.syncAbortId += 1;
    state.isSyncing = false;
    state.isDiscovering = false;
    hidePlayerSyncOverlay();
    if (typeof state.onSyncAbort === 'function') {
      const abortFn = state.onSyncAbort;
      state.onSyncAbort = null;
      abortFn();
    }
  }

  function closeChatPanel() {
    const state = TCS.state;
    const ytId = getYoutubeVideoId() || state.currentYoutubeId;
    state.isPanelVisible = false;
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
      TCS.state.isPanelVisible = true;
      updateCachedPanelVisible(ytId, true);
      mountPanelIfWatchPage();
    }
  }

  async function restoreSyncFromCache(cached, ytId) {
    const state = TCS.state;
    if (!state.ui) return;

    const videoEl = document.querySelector('video.html5-main-video');
    if (!videoEl) return;

    state.syncAbortId += 1;
    const abortId = state.syncAbortId;

    state.isSyncing = true;
    state.isSynced = false;
    state.vodId = cached.vodId;
    state.vodMeta = cached.vodMeta;
    state.calculatedOffset = Number(cached.calculatedOffset) || 0;
    const fallbackAdj = Number(cached.manualAdjustment) || 0;
    state.syncSegments = Array.isArray(cached.syncSegments)
      ? cached.syncSegments.map((s) => ({
          ytStart: Number(s.ytStart) || 0,
          ytEnd: s.ytEnd === null ? Infinity : Number(s.ytEnd),
          offset: Number(s.offset) || 0,
          manualAdjustment:
            s.manualAdjustment !== undefined &&
            Number.isFinite(Number(s.manualAdjustment))
              ? Number(s.manualAdjustment)
              : fallbackAdj,
          strongFrames: Number(s.strongFrames) || 0,
          sumZ: Number(s.sumZ) || 0,
          meanSim: Number(s.meanSim) || 0,
        }))
      : [];
    state.manualAdjustment = fallbackAdj;
    state.matchConfidence = Number(cached.matchConfidence) || 0;

    state.chatMessages = [];
    state.chatMessageIds.clear();
    state.chatCursor = null;
    state.chatCursorOffset = 0;
    state.chatHasNextPage = false;
    state.loadedChatRanges = [];
    state.pendingChatSeekTime = null;
    state.chatPrefetchRetryAfter = 0;
    state.chatPrefetchFailCount = 0;
    state.chatEndedOffset = null;
    state.activeAlertKey = null;
    state.dismissedAlertKey = null;
    state.badgesMap = {};
    state.emotesMap = {};
    state.lastRenderedIndex = -1;

    setAlert(null, '');
    setVodMeta(state.vodMeta);
    setControlsDisabled(true);
    applySettingsToUI();
    const releasePlayerLock = acquireSyncPlayerLock(videoEl, abortId);

    const currentTwitchTime = getEffectiveTwitchTime(videoEl.currentTime || 0);
    setStatus(
      'loading',
      t(
        'statusDownloadingChat',
        [formatTimestamp(currentTwitchTime)],
        `Downloading chat from ${formatTimestamp(currentTwitchTime)}...`
      )
    );
    setProgress(25);

    try {
      const assetsPromise = state.vodMeta?.channelId
        ? sendBackgroundMessage({
            type: 'GET_CHAT_ASSETS',
            channelId: state.vodMeta.channelId,
          })
            .then((assets) => {
              if (state.syncAbortId === abortId && assets) {
                state.badgesMap = assets.badgesMap || {};
                state.emotesMap = assets.emotesMap || {};
              }
            })
            .catch((err) => {
              console.warn(
                `${LOG_PREFIX} Failed to load badges/emotes:`,
                err.message
              );
            })
        : Promise.resolve();

      const initialFetchStart = Math.max(0, currentTwitchTime - 20);
      await Promise.all([
        loadChatWindow(initialFetchStart, CHAT_PREFETCH_WINDOW_SEC),
        assetsPromise,
      ]);
      if (state.syncAbortId !== abortId) return;

      state.isSynced = true;
      if (ytId && state.vodMeta) {
        recordSyncedSessionForDiscovery(ytId, state.vodMeta);
      }
      attachVideoListeners(videoEl);
      setProgress(100);
      setControlsDisabled(false);
      applySettingsToUI();

      const syncedLabel = formatTimestamp(state.calculatedOffset);
      const segNote = formatCutsSuffix(state.syncSegments);
      setStatus(
        'synced',
        t(
          'statusSynced',
          [syncedLabel, segNote, String(state.matchConfidence)],
          `Synced at ${syncedLabel}${segNote} • (${state.matchConfidence}% match)`
        )
      );

      renderChatForCurrentTime(true);
    } catch (err) {
      if (state.syncAbortId !== abortId) return;
      console.error(LOG_PREFIX, err);
      state.isSynced = false;
      setControlsDisabled(true);
      applySettingsToUI();
      setProgress(0);
      const errorMsg =
        err?.message || t('errorSyncFailed', [], 'Failed to sync VOD.');
      setStatus('error', errorMsg);
      setAlert('sync_error_generic', errorMsg, { type: 'error' });
    } finally {
      releasePlayerLock();
    }
  }

  function tryAutoSyncFromCache(ytId) {
    const state = TCS.state;
    if (!ytId || !state.ui || state.isSynced || state.isSyncing) return;
    if (state.autoSyncedYoutubeId === ytId) return;

    const cached = getCachedVodForYoutube(ytId);
    if (!cached || !cached.vodUrl) return;

    state.autoSyncedYoutubeId = ytId;
    state.ui.urlInput.value = cached.vodUrl;
    syncClearButtonVisibility();
    const savedAdjust = Number(cached.manualAdjustment) || 0;
    const hasSavedSync =
      Number.isFinite(cached.calculatedOffset) &&
      Boolean(cached.vodId) &&
      Boolean(cached.vodMeta && typeof cached.vodMeta === 'object');

    const runRestoreOrSync = () => {
      if (hasSavedSync) {
        restoreSyncFromCache(cached, ytId);
      } else {
        startSyncFlow(savedAdjust);
      }
    };

    if (document.querySelector('video.html5-main-video')) {
      runRestoreOrSync();
    } else {
      setTimeout(() => {
        if (
          state.isPanelVisible &&
          !state.isSynced &&
          !state.isSyncing &&
          getYoutubeVideoId() === ytId
        ) {
          runRestoreOrSync();
        }
      }, 400);
    }
  }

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

  function clearVodSelection() {
    const state = TCS.state;
    const ytId = getYoutubeVideoId() || state.currentYoutubeId;
    cancelSync();
    if (ytId) {
      removeCachedVodForYoutube(ytId);
    }
    resetSessionState();
    if (state.ui?.urlInput) {
      state.ui.urlInput.focus();
    }
  }

  function selectDiscoveredVod(vodId) {
    const state = TCS.state;
    if (!state.ui || !vodId) return;
    setDiscoveryCandidates([]);
    state.ui.urlInput.value = `https://www.twitch.tv/videos/${vodId}`;
    syncClearButtonVisibility();
    startSyncFlow(0);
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
    const hasWatchShell = Boolean(
      document.querySelector('ytd-watch-flexy') &&
        (document.querySelector('#movie_player') ||
          document.querySelector('video.html5-main-video'))
    );
    return hasWatchShell;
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

  scheduleBootstrap();
})();
