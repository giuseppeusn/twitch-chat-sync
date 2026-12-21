(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { LOG_PREFIX, CHAT_PREFETCH_WINDOW_SEC, INFO_ALERT_DURATION_MS } =
    TCS.constants;
  const { t } = TCS.i18n;
  const {
    isContextInvalidatedError,
    sendBackgroundMessage,
    formatTimestamp,
    getEffectiveTwitchTime,
  } = TCS.utils;

  const MAX_CACHED_CHAT_MESSAGES = 15000;
  let activeChatFetchToken = 0;

  function pruneChatMemoryIfNeeded(anchorOffset = 0) {
    const state = TCS.state;
    const total = state.chatMessages.length;
    if (total <= MAX_CACHED_CHAT_MESSAGES) return;

    const dropCount = total - MAX_CACHED_CHAT_MESSAGES;
    const firstOff = state.chatMessages[0]?.offsetSeconds || 0;
    const lastOff = state.chatMessages[total - 1]?.offsetSeconds || 0;
    const distStart = Math.abs(anchorOffset - firstOff);
    const distEnd = Math.abs(lastOff - anchorOffset);

    if (distStart >= distEnd) {
      const removed = state.chatMessages.splice(0, dropCount);
      for (const msg of removed) state.chatMessageIds.delete(msg.id);
      const minKept = state.chatMessages[0]?.offsetSeconds ?? 0;
      state.loadedChatRanges = state.loadedChatRanges
        .map((r) => ({ start: Math.max(r.start, minKept), end: r.end }))
        .filter((r) => r.end > r.start);
    } else {
      const removed = state.chatMessages.splice(
        MAX_CACHED_CHAT_MESSAGES,
        dropCount
      );
      for (const msg of removed) state.chatMessageIds.delete(msg.id);
      const maxKept =
        state.chatMessages[state.chatMessages.length - 1]?.offsetSeconds ?? 0;
      state.loadedChatRanges = state.loadedChatRanges
        .map((r) => ({ start: r.start, end: Math.min(r.end, maxKept) }))
        .filter((r) => r.end > r.start);
    }
    state.lastRenderedIndex = -1;
  }

  function appendUniqueMessages(newMessages, anchorOffset = null) {
    const state = TCS.state;
    let added = 0;
    let minAddedOffset = Infinity;
    for (const msg of newMessages) {
      if (!state.chatMessageIds.has(msg.id)) {
        state.chatMessageIds.add(msg.id);
        state.chatMessages.push(msg);
        if (msg.offsetSeconds < minAddedOffset) {
          minAddedOffset = msg.offsetSeconds;
        }
        added += 1;
      }
    }
    if (added > 0) {
      state.chatMessages.sort((a, b) => a.offsetSeconds - b.offsetSeconds);
      const currentLast =
        state.lastRenderedIndex >= 0
          ? state.chatMessages[state.lastRenderedIndex]
          : null;
      if (currentLast && minAddedOffset <= currentLast.offsetSeconds) {
        state.lastRenderedIndex = -1;
      }
      if (Number.isFinite(anchorOffset)) {
        pruneChatMemoryIfNeeded(anchorOffset);
      }
    }
    return added;
  }

  function mergeLoadedRange(start, end) {
    if (end <= start) return;
    const state = TCS.state;
    state.loadedChatRanges.push({ start, end });
    state.loadedChatRanges.sort((a, b) => a.start - b.start);

    const merged = [];
    for (const r of state.loadedChatRanges) {
      const last = merged[merged.length - 1];
      if (last && r.start <= last.end + 2) {
        last.end = Math.max(last.end, r.end);
      } else {
        merged.push({ start: r.start, end: r.end });
      }
    }
    state.loadedChatRanges = merged;
  }

  function findLoadedRangeAt(twitchTime) {
    for (const r of TCS.state.loadedChatRanges) {
      if (twitchTime >= r.start - 1 && twitchTime <= r.end + 1) {
        return r;
      }
    }
    return null;
  }

  function isChatCoveredAt(twitchTime) {
    return Boolean(findLoadedRangeAt(twitchTime));
  }

  async function loadChatWindow(startOffset, durationSec, cursor = null) {
    const state = TCS.state;
    if (!state.vodId || state.isFetchingChat) return;
    const abortId = state.syncAbortId;
    const fetchVodId = state.vodId;
    const fetchToken = ++activeChatFetchToken;
    state.isFetchingChat = true;

    try {
      const actualStart = Math.max(0, Math.floor(startOffset));
      const targetEnd =
        actualStart + Math.max(durationSec, CHAT_PREFETCH_WINDOW_SEC);
      const result = await sendBackgroundMessage({
        type: 'FETCH_CHAT_RANGE',
        vodId: fetchVodId,
        startOffset: actualStart,
        endOffset: Math.ceil(targetEnd),
        cursor,
        maxPages: 16,
      });
      if (state.syncAbortId !== abortId || state.vodId !== fetchVodId) {
        return;
      }

      appendUniqueMessages(result.messages || [], actualStart);
      TCS.chat.renderer?.prewarmMessagesAssets?.(result.messages || []);
      state.chatCursor = result.nextCursor;
      state.chatHasNextPage = result.hasNextPage;
      state.chatCursorOffset = result.lastOffset || actualStart;

      const vodEnd = Number(state.vodMeta?.lengthSeconds) || targetEnd;
      const hasMessages =
        Array.isArray(result.messages) && result.messages.length > 0;
      const reachedEndOfVod =
        !result.hasNextPage && hasMessages && result.lastOffset >= vodEnd - 60;
      const actualEnd = reachedEndOfVod
        ? Math.max(targetEnd, vodEnd)
        : hasMessages && result.lastOffset > actualStart
          ? result.lastOffset
          : actualStart + 15;

      mergeLoadedRange(actualStart, actualEnd);
      if (!result.hasNextPage) {
        const lastMsgOffset =
          state.chatMessages.length > 0
            ? state.chatMessages[state.chatMessages.length - 1].offsetSeconds
            : actualStart;
        state.chatEndedOffset = Math.max(lastMsgOffset, result.lastOffset || 0);
      } else {
        state.chatEndedOffset = null;
      }
    } finally {
      if (activeChatFetchToken === fetchToken) {
        state.isFetchingChat = false;
      }
    }
  }

  async function ensureChatLoadedForTime(twitchTime, options = {}) {
    const state = TCS.state;
    if (!state.isSynced || !state.vodId || state.isContextInvalidated) return;
    const abortId = state.syncAbortId;
    const fetchVodId = state.vodId;
    if (options.fromPrefetch && Date.now() < (state.chatPrefetchRetryAfter || 0)) {
      return;
    }
    const safeTime = Math.max(0, twitchTime);
    if (isChatCoveredAt(safeTime)) return;

    if (state.isFetchingChat) {
      state.pendingChatSeekTime = safeTime;
      return;
    }

    TCS.ui.panel.setStatus(
      'loading',
      t(
        'statusLoadingChatAt',
        [formatTimestamp(safeTime)],
        `Loading chat at ${formatTimestamp(safeTime)}...`
      )
    );
    try {
      await loadChatWindow(
        Math.max(0, safeTime - 20),
        CHAT_PREFETCH_WINDOW_SEC,
        null
      );
      if (state.syncAbortId !== abortId || state.vodId !== fetchVodId) return;
      state.chatPrefetchFailCount = 0;
      state.chatPrefetchRetryAfter = 0;
      if (state.isSynced) {
        if (TCS.ui.panel.updateSyncedStatusBar) {
          TCS.ui.panel.updateSyncedStatusBar(state.videoEl?.currentTime || 0);
        } else {
          const segNote = TCS.utils.formatCutsSuffix(state.syncSegments);
          TCS.ui.panel.setStatus(
            'synced',
            t(
              'statusSynced',
              [
                formatTimestamp(state.calculatedOffset),
                segNote,
                String(state.matchConfidence),
              ],
              `Synced at ${formatTimestamp(state.calculatedOffset)}${segNote} • (${state.matchConfidence}% match)`
            )
          );
        }
      }
      TCS.chat.renderer.renderChatForCurrentTime(true);
    } catch (err) {
      if (state.syncAbortId !== abortId || state.vodId !== fetchVodId) return;
      if (isContextInvalidatedError(err) || state.isContextInvalidated) {
        state.isContextInvalidated = true;
        state.pendingChatSeekTime = null;
        console.warn(`${LOG_PREFIX} Error loading chat segment:`, err.message);
        TCS.ui.panel.setStatus('error', err.message);
        return;
      }
      state.chatPrefetchFailCount = (state.chatPrefetchFailCount || 0) + 1;
      state.chatPrefetchRetryAfter =
        Date.now() +
        Math.min(30000, 3000 * Math.pow(2, state.chatPrefetchFailCount - 1));
      console.warn(`${LOG_PREFIX} Error loading chat segment:`, err.message);
      TCS.ui.panel.setStatus(
        'error',
        err.message ||
          t(
            'errorChatLoadFailed',
            [],
            'Failed to load messages for this timestamp.'
          )
      );
    }

    if (
      state.syncAbortId === abortId &&
      state.vodId === fetchVodId &&
      !state.isContextInvalidated &&
      state.isSynced &&
      state.pendingChatSeekTime !== null
    ) {
      const nextTime = state.pendingChatSeekTime;
      state.pendingChatSeekTime = null;
      if (!isChatCoveredAt(nextTime)) {
        await ensureChatLoadedForTime(nextTime);
      }
    }
  }

  async function prefetchMoreChatIfNeeded(twitchTime) {
    const state = TCS.state;
    if (
      !state.isSynced ||
      !state.vodId ||
      state.isFetchingChat ||
      state.isContextInvalidated
    ) {
      return;
    }

    const activeRange = findLoadedRangeAt(twitchTime);
    if (!activeRange) {
      ensureChatLoadedForTime(twitchTime, { fromPrefetch: true });
      return;
    }

    const vodEnd = Number(state.vodMeta?.lengthSeconds) || Infinity;
    if (activeRange.end >= vodEnd - 2) return;

    if (twitchTime + 120 < activeRange.end) return;

    if (Date.now() < (state.chatPrefetchRetryAfter || 0)) return;

    const canReuseCursor =
      state.chatHasNextPage &&
      state.chatCursor &&
      Math.abs(state.chatCursorOffset - activeRange.end) <= 5;

    const abortId = state.syncAbortId;
    const fetchVodId = state.vodId;
    const fetchToken = ++activeChatFetchToken;
    state.isFetchingChat = true;
    let fetchSucceeded = false;
    try {
      const fetchStart = Math.floor(activeRange.end);
      const targetEnd = Math.ceil(activeRange.end + CHAT_PREFETCH_WINDOW_SEC);
      const result = await sendBackgroundMessage({
        type: 'FETCH_CHAT_RANGE',
        vodId: fetchVodId,
        startOffset: fetchStart,
        endOffset: targetEnd,
        cursor: canReuseCursor ? state.chatCursor : null,
        maxPages: 16,
      });
      if (state.syncAbortId !== abortId || state.vodId !== fetchVodId) {
        return;
      }

      appendUniqueMessages(result.messages || [], fetchStart);
      TCS.chat.renderer?.prewarmMessagesAssets?.(result.messages || []);
      state.chatCursor = result.nextCursor;
      state.chatHasNextPage = result.hasNextPage;
      state.chatCursorOffset = result.lastOffset || fetchStart;

      const hasMessages =
        Array.isArray(result.messages) && result.messages.length > 0;
      const reachedEndOfVod =
        !result.hasNextPage && hasMessages && result.lastOffset >= vodEnd - 60;
      const actualEnd = reachedEndOfVod
        ? Math.max(targetEnd, vodEnd)
        : hasMessages && result.lastOffset > fetchStart
          ? result.lastOffset
          : fetchStart + 15;

      mergeLoadedRange(fetchStart, actualEnd);
      if (!result.hasNextPage) {
        const lastMsgOffset =
          state.chatMessages.length > 0
            ? state.chatMessages[state.chatMessages.length - 1].offsetSeconds
            : fetchStart;
        state.chatEndedOffset = Math.max(lastMsgOffset, result.lastOffset || 0);
      } else {
        state.chatEndedOffset = null;
      }
      state.chatPrefetchFailCount = 0;
      state.chatPrefetchRetryAfter = 0;
      fetchSucceeded = true;
    } catch (err) {
      if (state.syncAbortId !== abortId || state.vodId !== fetchVodId) return;
      if (isContextInvalidatedError(err) || state.isContextInvalidated) {
        state.isContextInvalidated = true;
        TCS.ui.panel.setStatus('error', err.message);
      } else {
        state.chatPrefetchFailCount = (state.chatPrefetchFailCount || 0) + 1;
        state.chatPrefetchRetryAfter =
          Date.now() +
          Math.min(30000, 3000 * Math.pow(2, state.chatPrefetchFailCount - 1));
      }
      console.warn(
        `${LOG_PREFIX} Failed to prefetch next messages:`,
        err.message
      );
    } finally {
      if (activeChatFetchToken === fetchToken) {
        state.isFetchingChat = false;
      }
      if (
        fetchSucceeded &&
        state.syncAbortId === abortId &&
        state.vodId === fetchVodId &&
        !state.isContextInvalidated &&
        state.isSynced &&
        state.videoEl
      ) {
        const nowTwitch = getEffectiveTwitchTime(state.videoEl.currentTime);
        TCS.chat.renderer.renderChatForCurrentTime(false);
        const updatedRange = findLoadedRangeAt(nowTwitch);
        if (
          updatedRange &&
          updatedRange.end < vodEnd - 2 &&
          nowTwitch + 60 >= updatedRange.end
        ) {
          prefetchMoreChatIfNeeded(nowTwitch);
        }
      }
    }
  }

  function findLastMessageIndexAtOrBefore(targetTime) {
    const arr = TCS.state.chatMessages;
    let lo = 0;
    let hi = arr.length - 1;
    let ans = -1;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid].offsetSeconds <= targetTime) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function switchActiveChatVod(
    targetVodId,
    targetVodMeta = null,
    { youtubeTime = null, showSwitchAlert = false } = {}
  ) {
    const state = TCS.state;
    const nextId = targetVodId ? String(targetVodId) : null;
    if (!nextId || nextId === String(state.vodId || '')) return false;

    state.vodChatCache = state.vodChatCache || {};
    if (state.vodId) {
      state.vodChatCache[String(state.vodId)] = {
        chatMessages: state.chatMessages,
        chatMessageIds: state.chatMessageIds,
        chatCursor: state.chatCursor,
        chatCursorOffset: state.chatCursorOffset,
        chatHasNextPage: state.chatHasNextPage,
        loadedChatRanges: state.loadedChatRanges,
        chatEndedOffset: state.chatEndedOffset,
      };
    }

    const cached = state.vodChatCache[nextId];
    if (cached) {
      state.chatMessages = cached.chatMessages;
      state.chatMessageIds = cached.chatMessageIds;
      state.chatCursor = cached.chatCursor;
      state.chatCursorOffset = cached.chatCursorOffset;
      state.chatHasNextPage = cached.chatHasNextPage;
      state.loadedChatRanges = cached.loadedChatRanges;
      state.chatEndedOffset = cached.chatEndedOffset;
    } else {
      state.chatMessages = [];
      state.chatMessageIds = new Set();
      state.chatCursor = null;
      state.chatCursorOffset = 0;
      state.chatHasNextPage = false;
      state.loadedChatRanges = [];
      state.chatEndedOffset = null;
    }

    state.vodId = nextId;
    if (targetVodMeta) {
      state.vodMeta = targetVodMeta;
    }
    state.lastRenderedIndex = -1;
    state.pendingChatSeekTime = null;
    state.isFetchingChat = false;
    state.chatPrefetchRetryAfter = 0;
    state.chatPrefetchFailCount = 0;
    TCS.ui?.panel?.setVodMeta?.(state.vodMeta);
    if (state.activeAlertKey === 'chat_ended') {
      TCS.ui?.panel?.setAlert?.(null, '', { force: true });
    }
    if (showSwitchAlert) {
      const alertKey = `split_vod_switched_${nextId}`;
      if (state.dismissedAlertKey === alertKey) {
        state.dismissedAlertKey = null;
      }
      const vodTitle = targetVodMeta?.title || `VOD ${nextId}`;
      TCS.ui?.panel?.setAlert?.(
        alertKey,
        t(
          'alertSplitVodSwitched',
          [vodTitle],
          `Stream interruption detected — auto-discovery switched to "${vodTitle}".`
        ),
        { type: 'info', autoCloseMs: INFO_ALERT_DURATION_MS }
      );
    }
    const ytPos =
      typeof youtubeTime === 'number' && Number.isFinite(youtubeTime)
        ? youtubeTime
        : state.videoEl?.currentTime || 0;
    TCS.ui?.panel?.updateSyncedStatusBar?.(ytPos);
    return true;
  }

  TCS.chat = TCS.chat || {};
  TCS.chat.loader = {
    appendUniqueMessages,
    mergeLoadedRange,
    findLoadedRangeAt,
    isChatCoveredAt,
    loadChatWindow,
    ensureChatLoadedForTime,
    prefetchMoreChatIfNeeded,
    findLastMessageIndexAtOrBefore,
    switchActiveChatVod,
  };
})();
