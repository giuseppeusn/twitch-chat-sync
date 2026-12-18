(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    LOG_PREFIX,
    MAX_YT_STORYBOARD_FRAMES,
    AUTO_DISCOVERY_TIMEOUT_MS,
    AUTO_DISCOVERY_MAX_CANDIDATES,
    AUTO_DISCOVERY_MIN_CONFIDENCE,
    AUTO_DISCOVERY_WINDOW_DAYS,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const {
    getMappedTwitchChannel,
    saveMappedTwitchChannel,
    getLastSyncedSession,
    saveLastSyncedSession,
  } = TCS.storage;
  const { sendBackgroundMessage, getYoutubeVideoId } = TCS.utils;
  const { computeEffectiveInterval, extractStoryboardSignatures } =
    TCS.sync.storyboard;
  const { alignStoryboardsGlobal } = TCS.sync.alignment;

  function formatDurationSec(ms) {
    return `${(ms / 1000).toFixed(2)}s`;
  }

  function createTimeoutError() {
    const err = new Error('AUTO_DISCOVERY_TIMEOUT');
    err.code = 'DISCOVERY_TIMEOUT';
    return err;
  }

  function withRemainingTimeout(promise, deadlineMs) {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      return Promise.reject(createTimeoutError());
    }
    let timerId = null;
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => reject(createTimeoutError()), remaining);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
      if (timerId !== null) clearTimeout(timerId);
    });
  }

  async function evaluateVodCandidateVisually(
    vodId,
    ytExtracted,
    ytSb,
    abortId,
    deadlineMs
  ) {
    const state = TCS.state;
    if (state.syncAbortId !== abortId) return null;
    if (Date.now() >= deadlineMs) throw createTimeoutError();

    const vodRes = await withRemainingTimeout(
      sendBackgroundMessage({ type: 'GET_VOD_STORYBOARDS', vodId: String(vodId) }),
      deadlineMs
    );
    if (state.syncAbortId !== abortId) return null;

    const { vod, storyboard: twStoryboard } = vodRes || {};
    if (!vod || !twStoryboard || !Array.isArray(twStoryboard.imageUrls) || twStoryboard.imageUrls.length === 0) {
      return null;
    }

    const effectiveTwInterval = computeEffectiveInterval(vod, twStoryboard);
    if (
      !ytSb ||
      ytSb.count < 4 ||
      (ytSb.count - 1) * ytSb.interval < effectiveTwInterval * 1.5
    ) {
      return null;
    }

    const twExtracted = await withRemainingTimeout(
      extractStoryboardSignatures(twStoryboard, abortId),
      deadlineMs
    );
    if (state.syncAbortId !== abortId) return null;

    const aligned = alignStoryboardsGlobal(
      ytExtracted.signatures,
      ytSb.interval,
      twExtracted.signatures,
      vod,
      twStoryboard
    );

    return {
      vod,
      confidence: Number(aligned?.confidence) || 0,
      offset: Number(aligned?.winner?.offset) || 0,
    };
  }

  async function recordSyncedSessionForDiscovery(ytId, vodMeta) {
    const state = TCS.state;
    if (!ytId || !vodMeta?.id) return;

    let ytContext =
      state.currentYtContext && state.currentYtContext.youtubeId === ytId
        ? state.currentYtContext
        : null;

    if (!ytContext) {
      try {
        ytContext = await sendBackgroundMessage({
          type: 'GET_YT_VIDEO_CONTEXT',
          youtubeId: ytId,
        });
        if (state.currentYoutubeId === ytId && ytContext) {
          state.currentYtContext = ytContext;
        }
      } catch {
        ytContext = null;
      }
    }

    if (ytContext?.channelId && vodMeta.channelLogin) {
      saveMappedTwitchChannel(ytContext.channelId, {
        twitchLogin: vodMeta.channelLogin,
        twitchChannelId: vodMeta.channelId || null,
        channelName: vodMeta.channel || vodMeta.channelLogin,
      });
    }

    state.lastSyncedSession = {
      youtubeId: ytId,
      youtubeChannelId: ytContext?.channelId || null,
      nextSuggestedVideoIds: Array.isArray(ytContext?.nextSuggestedVideoIds)
        ? ytContext.nextSuggestedVideoIds
        : [],
      vodId: String(vodMeta.id),
      twitchLogin: vodMeta.channelLogin || null,
      vodCreatedAtMs: vodMeta.createdAt ? Date.parse(vodMeta.createdAt) : null,
      updatedAt: Date.now(),
    };
    saveLastSyncedSession(state.lastSyncedSession);
  }

  function applyDiscoveryBusyUI(isBusy) {
    const state = TCS.state;
    if (!state.ui) return;
    if (state.ui.urlInput) state.ui.urlInput.disabled = isBusy;
    if (state.ui.autoDiscoverBtn) {
      state.ui.autoDiscoverBtn.disabled = isBusy;
      state.ui.autoDiscoverBtn.classList.toggle('tcs-auto-loading', isBusy);
    }
    if (state.ui.syncBtn) {
      state.ui.syncBtn.disabled = false;
      state.ui.syncBtn.classList.toggle('tcs-sync-cancel', isBusy);
      state.ui.syncBtn.textContent = isBusy
        ? t('cancelLabel', [], 'Cancel')
        : t('syncBtn', [], 'Sync');
    }
    if (!isBusy) {
      TCS.ui.panel.syncClearButtonVisibility();
    }
  }

  async function tryContinuationMatch({
    preferredVodId,
    ytSb,
    ensureYtSignatures,
    abortId,
    deadlineMs,
    evaluatedById,
  }) {
    const state = TCS.state;
    const { setStatus, setProgress } = TCS.ui.panel;

    setStatus(
      'loading',
      t(
        'statusDiscoveringContinuation',
        [],
        'Checking previous video VOD (Part 1 → Part 2)...'
      )
    );
    setProgress(24);
    const extracted = await ensureYtSignatures();
    if (state.syncAbortId !== abortId) return { aborted: true, matchedVodId: null };
    if (!extracted) return { aborted: false, matchedVodId: null };

    try {
      const evalRes = await evaluateVodCandidateVisually(
        preferredVodId,
        extracted,
        ytSb,
        abortId,
        deadlineMs
      );
      if (state.syncAbortId !== abortId) return { aborted: true, matchedVodId: null };
      if (!evalRes) return { aborted: false, matchedVodId: null };

      evaluatedById.set(String(preferredVodId), {
        id: String(preferredVodId),
        title: evalRes.vod.title,
        lengthSeconds: evalRes.vod.lengthSeconds,
        createdAt: null,
        channel: evalRes.vod.channel,
        channelLogin: evalRes.vod.channelLogin,
        confidence: evalRes.confidence,
        offset: evalRes.offset,
      });

      if (evalRes.confidence >= AUTO_DISCOVERY_MIN_CONFIDENCE) {
        const matchedVodId = String(preferredVodId);
        console.info(
          `${LOG_PREFIX} Auto-discovery matched previous session VOD (${evalRes.confidence}%):`,
          matchedVodId
        );
        return { aborted: false, matchedVodId };
      }
    } catch (err) {
      if (err?.code === 'DISCOVERY_TIMEOUT') throw err;
    }
    return { aborted: false, matchedVodId: null };
  }

  async function resolveTwitchChannelLogin({
    ytContext,
    isContinuation,
    prev,
    abortId,
    deadlineMs,
  }) {
    const state = TCS.state;
    const { setStatus, setProgress } = TCS.ui.panel;

    let twitchLogin = ytContext?.twitchLogins?.[0] || null;
    if (!twitchLogin && isContinuation && prev?.twitchLogin) {
      twitchLogin = prev.twitchLogin;
    }
    if (!twitchLogin && ytContext?.channelId) {
      const mapped = getMappedTwitchChannel(ytContext.channelId);
      if (mapped?.twitchLogin) {
        twitchLogin = mapped.twitchLogin;
      }
    }
    if (!twitchLogin && ytContext?.author) {
      setStatus(
        'loading',
        t(
          'statusDiscoveringChannel',
          [ytContext.author],
          `Searching Twitch channel for "${ytContext.author}"...`
        )
      );
      setProgress(28);
      const searched = await withRemainingTimeout(
        sendBackgroundMessage({
          type: 'SEARCH_TWITCH_CHANNEL',
          query: ytContext.author,
        }),
        deadlineMs
      );
      if (state.syncAbortId !== abortId) return { aborted: true, twitchLogin: null };
      if (searched?.login) {
        twitchLogin = searched.login;
      }
    }
    return { aborted: false, twitchLogin };
  }

  function showNoVodsFoundFeedback(twitchLogin, restrictedCount) {
    const { setStatus, setAlert, setProgress } = TCS.ui.panel;
    setProgress(0);
    setStatus(
      'idle',
      t('statusDiscoveryFailed', [], 'Could not find a matching VOD automatically.')
    );
    if (restrictedCount > 0) {
      setAlert(
        'discovery_sub_only',
        t(
          'alertDiscoverySubOnly',
          [twitchLogin],
          `VODs found for ${twitchLogin} in this date range are subscriber-only and cannot be accessed.`
        ),
        { type: 'warn' }
      );
      return;
    }
    setAlert(
      'discovery_no_vods',
      t(
        'alertDiscoveryNoVods',
        [twitchLogin],
        `No VODs found for ${twitchLogin} near this video's upload date. The VOD may be older, from a different date, or no longer available on Twitch.`
      ),
      { type: 'warn' }
    );
  }

  async function triageCandidatesVisually({
    rankedCandidates,
    evaluatedById,
    extracted,
    ytSb,
    abortId,
    deadlineMs,
  }) {
    const state = TCS.state;
    const { setStatus, setProgress } = TCS.ui.panel;
    const toTest = rankedCandidates
      .filter((c) => !evaluatedById.has(String(c.id)))
      .slice(0, AUTO_DISCOVERY_MAX_CANDIDATES);

    for (let i = 0; i < toTest.length; i++) {
      if (state.syncAbortId !== abortId) return { aborted: true, matchedVodId: null };
      if (Date.now() >= deadlineMs) throw createTimeoutError();

      const cand = toTest[i];
      setStatus(
        'loading',
        t(
          'statusDiscoveringTesting',
          [String(i + 1), String(toTest.length)],
          `Checking candidate VOD ${i + 1}/${toTest.length}...`
        )
      );
      setProgress(45 + Math.round(((i + 1) / Math.max(1, toTest.length)) * 45));

      try {
        const evalRes = await evaluateVodCandidateVisually(
          cand.id,
          extracted,
          ytSb,
          abortId,
          deadlineMs
        );
        if (state.syncAbortId !== abortId) return { aborted: true, matchedVodId: null };

        const confidence = evalRes ? evalRes.confidence : 0;
        evaluatedById.set(String(cand.id), {
          ...cand,
          confidence,
          offset: evalRes ? evalRes.offset : null,
        });

        if (confidence >= AUTO_DISCOVERY_MIN_CONFIDENCE) {
          const matchedVodId = String(cand.id);
          console.info(
            `${LOG_PREFIX} Auto-discovery matched VOD ${matchedVodId} (${confidence}% confidence)`
          );
          return { aborted: false, matchedVodId };
        }
      } catch (err) {
        if (err?.code === 'DISCOVERY_TIMEOUT') throw err;
        console.warn(
          `${LOG_PREFIX} Candidate VOD ${cand.id} skipped:`,
          err?.message || err
        );
      }
    }

    return { aborted: false, matchedVodId: null };
  }

  function handleDiscoveryError(err, discoveryStartMs, rankedCandidates, evaluatedById) {
    const { setStatus, setAlert, setProgress, setDiscoveryCandidates } = TCS.ui.panel;
    const discoveryElapsedMs = performance.now() - discoveryStartMs;
    const isTimeout = err?.code === 'DISCOVERY_TIMEOUT';
    TCS.state.lastDiscoveryDiagnostics = {
      youtubeId: TCS.state.currentYoutubeId || null,
      outcome: isTimeout ? 'timeout' : 'error',
      matchedVodId: null,
      discoveryDuration: formatDurationSec(discoveryElapsedMs),
      testedCandidates: evaluatedById.size,
      totalCandidates: rankedCandidates.length,
      candidateIds: rankedCandidates.map((c) => c.id),
      error: err?.message || String(err),
    };
    console.warn(
      `${LOG_PREFIX} Auto-discovery stopped (${formatDurationSec(discoveryElapsedMs)}):`,
      err?.message || err
    );
    setProgress(0);

    const suggestions = buildCandidateSuggestions(rankedCandidates, evaluatedById);
    if (isTimeout) {
      setStatus(
        'idle',
        t(
          'statusDiscoveryTimeout',
          [],
          'Auto-discovery timed out. Try a suggestion below or paste a link.'
        )
      );
      setAlert(
        'discovery_timeout',
        t(
          'alertDiscoveryTimeout',
          [],
          'Auto-discovery timed out after 25s. You can pick one of the candidates below or paste the VOD URL manually.'
        ),
        { type: 'warn' }
      );
    } else {
      setStatus(
        'error',
        err?.message ||
          t('statusDiscoveryFailed', [], 'Could not find a matching VOD automatically.')
      );
      setAlert(
        'discovery_error',
        err?.message ||
          t('statusDiscoveryFailed', [], 'Could not find a matching VOD automatically.'),
        { type: 'error' }
      );
    }
    if (suggestions.length > 0) {
      setDiscoveryCandidates(suggestions);
    }
  }

  async function runAutoDiscovery() {
    const state = TCS.state;
    const {
      setStatus,
      setAlert,
      setProgress,
      setDiscoveryCandidates,
      syncClearButtonVisibility,
    } = TCS.ui.panel;

    if (!state.ui) return;
    if (state.isSyncing || state.isDiscovering) return;

    const ytId = getYoutubeVideoId();
    if (!ytId) {
      setStatus(
        'error',
        t('errorNoPlayer', [], 'YouTube player not found on this page.')
      );
      return;
    }

    state.syncAbortId += 1;
    const abortId = state.syncAbortId;
    state.isDiscovering = true;
    state.hasAttemptedDiscovery = true;
    state.discoveryCandidates = [];
    setDiscoveryCandidates([]);
    setAlert(null, '', { force: true });
    syncClearButtonVisibility();

    const discoveryStartMs = performance.now();
    const deadlineMs = Date.now() + AUTO_DISCOVERY_TIMEOUT_MS;

    applyDiscoveryBusyUI(true);
    state.onSyncAbort = () => {
      state.isDiscovering = false;
      setProgress(0);
      setStatus(
        'idle',
        t('statusIdle', [], 'Paste a Twitch VOD URL to start.')
      );
      applyDiscoveryBusyUI(false);
    };

    let matchedVodId = null;
    let rankedCandidates = [];
    let chronologicalVods = [];
    const evaluatedById = new Map();

    try {
      setStatus(
        'loading',
        t(
          'statusDiscoveringContext',
          [],
          'Analyzing YouTube video and searching for Twitch channel...'
        )
      );
      setProgress(8);

      const ytContextPromise =
        state.currentYtContext && state.currentYtContext.youtubeId === ytId
          ? Promise.resolve(state.currentYtContext)
          : sendBackgroundMessage({
              type: 'GET_YT_VIDEO_CONTEXT',
              youtubeId: ytId,
            });

      const [ytContext, ytSbResult] = await withRemainingTimeout(
        Promise.all([
          ytContextPromise,
          sendBackgroundMessage({
            type: 'GET_YT_STORYBOARDS',
            youtubeId: ytId,
            maxFrames: MAX_YT_STORYBOARD_FRAMES,
          }).catch(() => null),
        ]),
        deadlineMs
      );
      if (state.syncAbortId !== abortId) return;

      state.currentYtContext = ytContext || null;

      // 1) Shortcut: direct Twitch VOD link in YouTube description
      if (ytContext?.directVodIds?.length > 0) {
        matchedVodId = ytContext.directVodIds[0];
        console.info(
          `${LOG_PREFIX} Auto-discovery found direct VOD link in description:`,
          matchedVodId
        );
      }

      const ytSb = ytSbResult?.storyboard || null;
      let ytExtracted = null;
      const ensureYtSignatures = async () => {
        if (ytExtracted) return ytExtracted;
        if (!ytSb || ytSb.count < 4) return null;
        ytExtracted = await withRemainingTimeout(
          extractStoryboardSignatures(ytSb, abortId),
          deadlineMs
        );
        return ytExtracted;
      };

      // 2) Shortcut: Part 1 -> Part 2 continuation from previous synced session
      const prev = state.lastSyncedSession || getLastSyncedSession();
      const isContinuation = Boolean(
        !matchedVodId &&
          prev &&
          prev.vodId &&
          prev.youtubeId !== ytId &&
          (prev.nextSuggestedVideoIds.includes(ytId) ||
            (ytContext?.channelId &&
              prev.youtubeChannelId &&
              ytContext.channelId === prev.youtubeChannelId))
      );

      const preferredVodId = isContinuation ? prev.vodId : null;
      const preferredAfterMs = isContinuation ? prev.vodCreatedAtMs : null;

      if (isContinuation && preferredVodId && ytSb) {
        const contRes = await tryContinuationMatch({
          preferredVodId,
          ytSb,
          ensureYtSignatures,
          abortId,
          deadlineMs,
          evaluatedById,
        });
        if (contRes.aborted || state.syncAbortId !== abortId) return;
        matchedVodId = contRes.matchedVodId;
      }

      // 3) Resolve Twitch channel login, 4) Rank candidates, 5) Visual triage
      if (!matchedVodId) {
        const channelRes = await resolveTwitchChannelLogin({
          ytContext,
          isContinuation,
          prev,
          abortId,
          deadlineMs,
        });
        if (channelRes.aborted || state.syncAbortId !== abortId) return;

        const twitchLogin = channelRes.twitchLogin;
        if (!twitchLogin) {
          setProgress(0);
          setStatus(
            'idle',
            t('statusDiscoveryFailed', [], 'Could not find a matching VOD automatically.')
          );
          setAlert(
            'discovery_no_channel',
            t(
              'alertDiscoveryNoChannel',
              [],
              'Could not identify the Twitch channel for this video. Paste the VOD URL once to remember this channel.'
            ),
            { type: 'warn' }
          );
          return;
        }

        setStatus(
          'loading',
          t(
            'statusDiscoveringVods',
            [twitchLogin],
            `Scanning VODs from ${twitchLogin}...`
          )
        );
        setProgress(38);

        const candidateRes = await withRemainingTimeout(
          sendBackgroundMessage({
            type: 'FIND_CANDIDATE_VODS',
            twitchLogin,
            ytUploadDate: ytContext?.uploadDate || null,
            ytDurationSeconds: ytContext?.lengthSeconds || 0,
            ytTitle: ytContext?.title || '',
            ytGame: ytContext?.game || null,
            preferredVodId,
            preferredAfterMs,
            windowDays: AUTO_DISCOVERY_WINDOW_DAYS,
          }),
          deadlineMs
        );
        if (state.syncAbortId !== abortId) return;

        rankedCandidates = Array.isArray(candidateRes?.candidates)
          ? candidateRes.candidates
          : [];
        chronologicalVods = Array.isArray(candidateRes?.chronologicalVods)
          ? candidateRes.chronologicalVods
          : rankedCandidates;

        if (rankedCandidates.length === 0) {
          showNoVodsFoundFeedback(twitchLogin, candidateRes?.restrictedCount || 0);
          return;
        }

        const extracted = await ensureYtSignatures();
        if (state.syncAbortId !== abortId) return;

        if (!extracted) {
          setProgress(0);
          setStatus(
            'idle',
            t(
              'statusDiscoverySelectCandidate',
              [],
              'Select one of the suggested VODs below or paste a link.'
            )
          );
          setDiscoveryCandidates(rankedCandidates.slice(0, AUTO_DISCOVERY_MAX_CANDIDATES));
          return;
        }

        const triageRes = await triageCandidatesVisually({
          rankedCandidates,
          evaluatedById,
          extracted,
          ytSb,
          abortId,
          deadlineMs,
        });
        if (triageRes.aborted || state.syncAbortId !== abortId) return;
        matchedVodId = triageRes.matchedVodId;
      }

      if (state.syncAbortId !== abortId) return;

      const discoveryElapsedMs = performance.now() - discoveryStartMs;
      if (matchedVodId) {
        const discoveryDiag = {
          youtubeId: ytContext?.youtubeId || state.currentYoutubeId || null,
          outcome: 'matched',
          matchedVodId,
          discoveryDuration: formatDurationSec(discoveryElapsedMs),
          testedCandidates: evaluatedById.size,
          totalCandidates: rankedCandidates.length,
        };
        state.lastDiscoveryDiagnostics = discoveryDiag;
        console.info(`${LOG_PREFIX} Auto-discovery diagnostics:`, {
          outcome: discoveryDiag.outcome,
          matchedVodId: discoveryDiag.matchedVodId,
          discoveryDuration: discoveryDiag.discoveryDuration,
          testedCandidates: discoveryDiag.testedCandidates,
          totalCandidates: discoveryDiag.totalCandidates,
        });
        state.isDiscovering = false;
        state.onSyncAbort = null;
        state.lastDiscoveryCandidates =
          chronologicalVods.length > 0
            ? chronologicalVods.slice()
            : rankedCandidates.slice();
        applyDiscoveryBusyUI(false);
        setDiscoveryCandidates([]);
        state.ui.urlInput.value = `https://www.twitch.tv/videos/${matchedVodId}`;
        syncClearButtonVisibility();
        TCS.actions.startSyncFlow(0);
        return;
      }

      // No confident match: surface top candidates for 1-click manual selection
      const discoveryDiag = {
        youtubeId: ytContext?.youtubeId || state.currentYoutubeId || null,
        outcome: 'no_match',
        matchedVodId: null,
        discoveryDuration: formatDurationSec(discoveryElapsedMs),
        testedCandidates: evaluatedById.size,
        totalCandidates: rankedCandidates.length,
        candidateIds: rankedCandidates.map((c) => c.id),
        evaluatedSummary: Array.from(evaluatedById.values())
          .slice(0, 6)
          .map((e) => ({
            id: e.id,
            confidence: e.confidence,
            score: Number((Number(e.score) || 0).toFixed(2)),
          })),
      };
      state.lastDiscoveryDiagnostics = discoveryDiag;
      console.info(`${LOG_PREFIX} Auto-discovery diagnostics:`, {
        outcome: discoveryDiag.outcome,
        matchedVodId: discoveryDiag.matchedVodId,
        discoveryDuration: discoveryDiag.discoveryDuration,
        testedCandidates: discoveryDiag.testedCandidates,
        totalCandidates: discoveryDiag.totalCandidates,
      });
      const suggestions = buildCandidateSuggestions(rankedCandidates, evaluatedById);
      setProgress(0);
      setStatus(
        'idle',
        t(
          'statusDiscoveryNoMatch',
          [],
          'No exact VOD match found. Pick a suggestion below or paste a link.'
        )
      );
      setAlert(
        'discovery_no_match',
        t(
          'alertDiscoveryNoMatch',
          [],
          'Could not confirm an exact VOD match automatically. You can try one of the suggested VODs below or paste the URL manually.'
        ),
        { type: 'warn' }
      );
      setDiscoveryCandidates(suggestions);
    } catch (err) {
      if (state.syncAbortId !== abortId) return;
      handleDiscoveryError(err, discoveryStartMs, rankedCandidates, evaluatedById);
    } finally {
      if (state.syncAbortId === abortId && state.isDiscovering) {
        state.isDiscovering = false;
        state.onSyncAbort = null;
        applyDiscoveryBusyUI(false);
      }
    }
  }

  function buildCandidateSuggestions(rankedCandidates, evaluatedById) {
    const merged = [];
    const seen = new Set();

    for (const ev of evaluatedById.values()) {
      if (!seen.has(ev.id)) {
        seen.add(ev.id);
        merged.push(ev);
      }
    }
    for (const c of rankedCandidates) {
      if (!seen.has(c.id)) {
        seen.add(c.id);
        merged.push(c);
      }
    }

    merged.sort((a, b) => {
      const confDiff = (Number(b.confidence) || 0) - (Number(a.confidence) || 0);
      if (confDiff !== 0) return confDiff;
      return (Number(b.score) || 0) - (Number(a.score) || 0);
    });

    return merged.slice(0, AUTO_DISCOVERY_MAX_CANDIDATES);
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.discovery = {
    runAutoDiscovery,
    recordSyncedSessionForDiscovery,
  };
})();
