(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    LOG_PREFIX,
    MAX_YT_STORYBOARD_FRAMES,
    ENABLE_VIDEO_SEEK_REFINEMENT,
    CHAT_PREFETCH_WINDOW_SEC,
    LOW_MATCH_CONFIDENCE_THRESHOLD,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const { saveCachedVodForYoutube } = TCS.storage;
  const {
    sendBackgroundMessage,
    extractVodId,
    getYoutubeVideoId,
    formatTimestamp,
    formatSignedTimestamp,
    getEffectiveTwitchTime,
    getActiveVodIdAt,
    getActiveVodMetaAt,
    formatCutsSuffix,
  } = TCS.utils;
  const { computeEffectiveInterval, extractStoryboardSignatures } =
    TCS.sync.storyboard;
  const { alignStoryboardsGlobal } = TCS.sync.alignment;
  const {
    captureYoutubeTargetFrames,
    refineOffsetWithVideoScan,
    computeFinalSyncConfidence,
    findCoarseOffsetViaStoryboards,
    refineOffsetWithHLS,
  } = TCS.sync.refinement;
  const { recordSyncedSessionForDiscovery } = TCS.sync.discovery;
  const { resetSyncAttemptState } = TCS.sync.session;
  const { loadChatWindow } = TCS.chat.loader;
  const { renderChatForCurrentTime } = TCS.chat.renderer;
  const {
    setStatus,
    setAlert,
    setProgress,
    setVodMeta,
    setDiscoveryCandidates,
    syncClearButtonVisibility,
    setControlsDisabled,
    applySettingsToUI,
  } = TCS.ui.panel;
  const { attachVideoListeners, acquireSyncPlayerLock } = TCS.player;

  async function waitForAdBeforeRefinement(
    abortId,
    releasePlayerLock,
    { allowSkip = true } = {}
  ) {
    const adMonitor = TCS.adMonitor;
    if (!adMonitor?.isAdShowing?.()) {
      return 'proceed';
    }

    const waiter = adMonitor.createAdWaiter({ abortId });
    releasePlayerLock?.setSuspended?.(true);

    setStatus(
      'loading',
      t(
        'statusWaitingAdForRefinement',
        [],
        'Waiting for ad to finish to refine sync...'
      )
    );
    if (TCS.state.dismissedAlertKey === 'ad_refinement_wait') {
      TCS.state.dismissedAlertKey = null;
    }
    setAlert(
      'ad_refinement_wait',
      t(
        'alertWaitingAdForRefinement',
        [],
        'An ad is playing. Sync refinement will finish automatically as soon as it ends.'
      ),
      {
        type: 'info',
        force: true,
        actionButton: allowSkip
          ? {
              text: t(
                'btnFinishWithoutRefining',
                [],
                'Finish without refining'
              ),
              onClick: () => waiter.skip(),
            }
          : null,
      }
    );

    const { status } = await waiter.promise;

    if (TCS.state.activeAlertKey === 'ad_refinement_wait') {
      TCS.state.dismissedAlertKey = null;
      setAlert(null, '', { force: true });
    }

    if (status === 'aborted' || TCS.state.syncAbortId !== abortId) {
      return 'aborted';
    }
    if (status === 'skipped') {
      return 'skipped';
    }

    releasePlayerLock?.setSuspended?.(false);
    return 'proceed';
  }

  async function runGlobalStoryboardSync({
    videoEl,
    vod,
    twStoryboard,
    ytSb,
    abortId,
    presetManualAdjustment,
    syncStartMs,
    releasePlayerLock,
  }) {
    const state = TCS.state;
    let fineDurationMs = 0;

    setStatus(
      'loading',
      t(
        'statusDownloadingStoryboards',
        [String(twStoryboard.imageUrls.length), String(ytSb.imageUrls.length)],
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
    if (state.syncAbortId !== abortId) return null;

    const ytExtracted = await extractStoryboardSignatures(
      ytSb,
      abortId,
      ({ pct }) => {
        setProgress(50 + Math.round(pct * 0.25));
      }
    );
    if (state.syncAbortId !== abortId) return null;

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

    let coarseStartOffset = aligned.winner.offset;
    let matchConfidence = aligned.confidence;

    let fine = {
      refined: false,
      peakSim: 0,
      confirmedAnchors: 0,
      confirmedSegments: 0,
      evaluatedSegments: 0,
      testedSegments: 0,
    };

    let fineSkippedForAd = false;

    if (
      ENABLE_VIDEO_SEEK_REFINEMENT &&
      matchConfidence >= LOW_MATCH_CONFIDENCE_THRESHOLD
    ) {
      const adWaitResult = await waitForAdBeforeRefinement(
        abortId,
        releasePlayerLock,
        { allowSkip: true }
      );
      if (adWaitResult === 'aborted' || state.syncAbortId !== abortId) {
        return null;
      }

      if (adWaitResult === 'skipped') {
        fineSkippedForAd = true;
        fine.reason = 'ad-skipped-by-user';
      } else {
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
        if (state.syncAbortId !== abortId) return null;

        if (fine.refined) {
          coarseStartOffset = aligned.segments[0].offset;
        }
        matchConfidence = computeFinalSyncConfidence(matchConfidence, fine);
      }
    }

    if (
      matchConfidence >= LOW_MATCH_CONFIDENCE_THRESHOLD &&
      TCS.sync.splitVod?.tryFillSplitVodGap
    ) {
      const ytDur = Number.isFinite(videoEl?.duration) && !TCS.adMonitor?.isAdShowing?.()
        ? videoEl.duration
        : (ytSb.count - 1) * ytSb.interval;
      const splitRes = await TCS.sync.splitVod.tryFillSplitVodGap({
        primaryVod: vod,
        segments: aligned.segments,
        ytSigs: ytExtracted.signatures,
        ytSb,
        ytDuration: ytDur,
        videoEl: fineSkippedForAd
          ? null
          : videoEl && videoEl.isConnected
            ? videoEl
            : document.querySelector('video.html5-main-video') || videoEl,
        candidateVods: state.lastDiscoveryCandidates,
        abortId,
      });
      if (state.syncAbortId !== abortId) return null;
      if (splitRes?.segments?.length > 0) {
        aligned.segments = splitRes.segments;
        coarseStartOffset = aligned.segments[0].offset;
      }
    }

    const initialSegAdj = Number(presetManualAdjustment) || 0;
    state.syncSegments = aligned.segments.map((s) => {
      const seg = {
        ytStart: s.ytStart,
        ytEnd: s.ytEnd,
        offset: s.offset,
        manualAdjustment: initialSegAdj,
        matchConfidence: Number.isFinite(s.matchConfidence)
          ? s.matchConfidence
          : matchConfidence,
        strongFrames: s.strongFrames,
        sumZ: s.sumZ,
        meanSim: s.meanSim,
      };
      if (s.vodId) seg.vodId = String(s.vodId);
      if (s.vodMeta) seg.vodMeta = s.vodMeta;
      return seg;
    });

    const syncDurationMs = performance.now() - syncStartMs;
    const diagnostics = {
      syncMode: 'storyboard',
      syncDuration: `${(syncDurationMs / 1000).toFixed(2)}s`,
      fineRefinementDuration: `${(fineDurationMs / 1000).toFixed(2)}s`,
      vodLengthSeconds: vod?.lengthSeconds,
      selectedTier: twStoryboard.quality,
      chosenTwInterval: Number(aligned.twInterval.toFixed(4)),
      rawInterval: twStoryboard.interval,
      overlappingFramesAligned: aligned.winner.validCount,
      zMargin: Number((aligned.margin || 0).toFixed(2)),
      coarseOffset: formatSignedTimestamp(aligned.winner.offset),
      fineRefined: fine.refined,
      fineSkipReason: fine.reason || null,
      fineConfirmedSegments: `${fine.confirmedSegments || 0}/${fine.testedSegments || 0}`,
      fineEvaluatedSegments: fine.evaluatedSegments || 0,
      fineConfirmedAnchors: fine.confirmedAnchors || 0,
      finePeakSim: `${Math.round((fine.peakSim || 0) * 100)}%`,
      matchConfidence: `${matchConfidence}%`,
      finalOffset: formatSignedTimestamp(coarseStartOffset),
      segments: state.syncSegments.map((s) => ({
        ytRange: `${formatTimestamp(s.ytStart)}-${Number.isFinite(s.ytEnd) ? formatTimestamp(s.ytEnd) : 'end'}`,
        offset: formatSignedTimestamp(s.offset),
        strongFrames: s.strongFrames,
        ...(s.vodId ? { vodId: s.vodId } : {}),
      })),
      topDistinctOffsets: aligned.distinctTop.map((c) => ({
        startOffset: formatSignedTimestamp(c.offset),
        overlappingFrames: c.validCount,
        zScore: Number(c.score.toFixed(2)),
      })),
    };
    state.lastSyncDiagnostics = diagnostics;
    console.info(`${LOG_PREFIX} Sync diagnostics (v2):`, diagnostics);

    return { coarseStartOffset, matchConfidence };
  }

  async function runFallbackFrameSync({
    videoEl,
    vod,
    twStoryboard,
    effectiveTwInterval,
    abortId,
  }) {
    const state = TCS.state;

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
    if (state.syncAbortId !== abortId) return null;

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
    if (state.syncAbortId !== abortId) return null;

    state.syncSegments = [];
    return {
      coarseStartOffset: match.calculatedStartOffset,
      matchConfidence: match.confidence,
    };
  }

  function handleLowConfidenceMatch(matchConfidence) {
    const state = TCS.state;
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
  }

  function reportSyncError(err, vodId) {
    console.error(LOG_PREFIX, err);
    const errorMsg =
      err?.message || t('errorSyncFailed', [], 'Failed to sync VOD.');
    TCS.state.lastSyncDiagnostics = {
      syncMode: 'error',
      vodId,
      errorCode: err?.code || null,
      errorMessage: errorMsg,
    };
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

    if (TCS.utils.isActiveYoutubeLiveStream?.()) {
      setStatus(
        'error',
        t(
          'errorLiveStreamUnsupported',
          [],
          'This extension does not support live streams yet.'
        )
      );
      TCS.ui?.panel?.showLiveUnsupportedPopover?.();
      return;
    }

    state.syncAbortId += 1;
    const abortId = state.syncAbortId;
    const syncStartMs = performance.now();

    resetSyncAttemptState(vodId, presetManualAdjustment);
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

      const syncResult = canUseGlobalStoryboardAlign
        ? await runGlobalStoryboardSync({
            videoEl,
            vod,
            twStoryboard,
            ytSb,
            abortId,
            presetManualAdjustment,
            syncStartMs,
            releasePlayerLock,
          })
        : await (async () => {
            const adWaitResult = await waitForAdBeforeRefinement(
              abortId,
              releasePlayerLock,
              { allowSkip: false }
            );
            if (adWaitResult !== 'proceed' || state.syncAbortId !== abortId) {
              return null;
            }
            return runFallbackFrameSync({
              videoEl,
              vod,
              twStoryboard,
              effectiveTwInterval,
              abortId,
            });
          })();
      if (!syncResult || state.syncAbortId !== abortId) return;

      const { coarseStartOffset, matchConfidence } = syncResult;
      const refined = await refineOffsetWithHLS(vodId, coarseStartOffset, null);
      if (state.syncAbortId !== abortId) return;

      state.calculatedOffset = refined.offsetSeconds;
      if (refined.refined && state.syncSegments.length === 1) {
        state.syncSegments[0].offset = refined.offsetSeconds;
      }
      state.matchConfidence = matchConfidence;

      if (matchConfidence < LOW_MATCH_CONFIDENCE_THRESHOLD) {
        handleLowConfidenceMatch(matchConfidence);
        return;
      }

      const safeYtTime = TCS.adMonitor?.getSafePlaybackTime
        ? TCS.adMonitor.getSafePlaybackTime(videoEl)
        : videoEl.currentTime || 0;

      const activeVodId = getActiveVodIdAt(safeYtTime);
      if (activeVodId && activeVodId !== String(state.vodId || '')) {
        TCS.chat.loader.switchActiveChatVod(
          activeVodId,
          getActiveVodMetaAt(safeYtTime)
        );
      }

      const currentTwitchTime = getEffectiveTwitchTime(safeYtTime);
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
      if (state.syncAbortId !== abortId || (ytId && getYoutubeVideoId() !== ytId)) {
        return;
      }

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
            vodMeta: vod,
            diagnostics: state.lastSyncDiagnostics,
          }
        );
        recordSyncedSessionForDiscovery(ytId, vod);
      }
      attachVideoListeners(videoEl);
      setProgress(100);
      setControlsDisabled(false);
      applySettingsToUI();

      if (TCS.ui?.panel?.updateSyncedStatusBar) {
        TCS.ui.panel.updateSyncedStatusBar(safeYtTime);
      } else {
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
      }

      renderChatForCurrentTime(true);
      TCS.ui?.diagnosticsReport?.evaluatePostSyncTriggers?.();
    } catch (err) {
      if (state.syncAbortId !== abortId || getYoutubeVideoId() !== state.currentYoutubeId) {
        return;
      }
      reportSyncError(err, vodId);
    } finally {
      releasePlayerLock();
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

  TCS.sync = TCS.sync || {};
  TCS.sync.controller = {
    startSyncFlow,
    selectDiscoveredVod,
  };
})();
