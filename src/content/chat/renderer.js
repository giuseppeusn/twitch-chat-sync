(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { MAX_RENDERED_MESSAGES, LOW_MATCH_CONFIDENCE_THRESHOLD } =
    TCS.constants;
  const { t } = TCS.i18n;
  const {
    sendBackgroundMessage,
    formatTimestamp,
    buildTwitchTimestampUrl,
    pickFallbackColor,
    getReadableColor,
    getEffectiveTwitchTime,
    getActiveVodIdAt,
    getActiveVodMetaAt,
  } = TCS.utils;
  const {
    extractGiphyQueries,
    splitTextWithGifs,
    resolveGiphyGif,
  } = TCS.chat.gifResolver;

  const assetDataUrlCache = new Map();
  const assetPendingPromises = new Map();
  const prewarmQueue = [];
  const prewarmQueuedSet = new Set();
  const PREWARM_CONCURRENCY = 4;
  const TRANSPARENT_PIXEL_DATA_URL =
    'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  let prewarmActiveCount = 0;
  let prewarmGeneration = 0;

  function getTwitchEmoteUrl(emoteId, scale = '1.0') {
    return `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(
      emoteId
    )}/default/dark/${scale}`;
  }

  function resolveThirdPartyEmote(token) {
    const state = TCS.state;
    const thirdParty = Object.prototype.hasOwnProperty.call(
      state.emotesMap,
      token
    )
      ? state.emotesMap[token]
      : null;
    if (!thirdParty || !thirdParty.url) return null;

    const enabled =
      (thirdParty.provider === 'BTTV' && state.settings.showBttvEmotes) ||
      (thirdParty.provider === '7TV' && state.settings.show7tvEmotes) ||
      (thirdParty.provider === 'FFZ' && state.settings.showFfzEmotes);
    return enabled ? thirdParty : null;
  }

  function clearPrewarmQueue() {
    prewarmGeneration += 1;
    prewarmQueue.length = 0;
    prewarmQueuedSet.clear();
  }

  function pumpPrewarmQueue() {
    const state = TCS.state;
    if (!state.isSynced || state.isContextInvalidated) {
      clearPrewarmQueue();
      return;
    }

    while (prewarmActiveCount < PREWARM_CONCURRENCY && prewarmQueue.length > 0) {
      const url = prewarmQueue.shift();
      prewarmQueuedSet.delete(url);
      if (!url || assetDataUrlCache.has(url)) continue;

      prewarmActiveCount += 1;
      const gen = prewarmGeneration;
      resolveAssetDataUrl(url).finally(() => {
        prewarmActiveCount = Math.max(0, prewarmActiveCount - 1);
        if (gen === prewarmGeneration) {
          pumpPrewarmQueue();
        }
      });
    }
  }

  function enqueuePrewarmUrl(url) {
    if (
      !url ||
      assetDataUrlCache.has(url) ||
      assetPendingPromises.has(url) ||
      prewarmQueuedSet.has(url)
    ) {
      return;
    }
    prewarmQueuedSet.add(url);
    prewarmQueue.push(url);
  }

  function prewarmMessagesAssets(messages) {
    const state = TCS.state;
    if (!Array.isArray(messages) || messages.length === 0) return;
    if (!state.isSynced || state.isContextInvalidated) return;

    for (const msg of messages) {
      if (!msg) continue;
      if (Array.isArray(msg.badges)) {
        for (const b of msg.badges) {
          const key = `${b.setID}/${b.version}`;
          const badgeInfo = Object.prototype.hasOwnProperty.call(
            state.badgesMap,
            key
          )
            ? state.badgesMap[key]
            : null;
          if (badgeInfo?.url) enqueuePrewarmUrl(badgeInfo.url);
        }
      }

      const fragments =
        Array.isArray(msg.fragments) && msg.fragments.length > 0
          ? msg.fragments
          : [{ text: msg.text || '', emoteId: null }];

      for (const frag of fragments) {
        if (frag.emoteId) {
          if (state.settings.showTwitchEmotes) {
            enqueuePrewarmUrl(getTwitchEmoteUrl(frag.emoteId, '1.0'));
          }
          continue;
        }
        const rawText = frag.text || '';
        if (!rawText) continue;
        if (state.settings.showGifs !== false) {
          for (const gifQuery of extractGiphyQueries(rawText)) {
            resolveGiphyGif(gifQuery).then((resolved) => {
              if (resolved?.url && TCS.state?.isSynced && !TCS.state?.isContextInvalidated) {
                enqueuePrewarmUrl(resolved.url);
                pumpPrewarmQueue();
              }
            });
          }
        }
        const tokens = rawText.split(/(\s+)/);
        for (const token of tokens) {
          if (!token || /^\s+$/.test(token)) continue;
          const thirdParty = resolveThirdPartyEmote(token);
          if (thirdParty) enqueuePrewarmUrl(thirdParty.url);
        }
      }
    }

    pumpPrewarmQueue();
  }

  function resolveAssetDataUrl(url) {
    if (!url || TCS.state?.isContextInvalidated) return Promise.resolve(null);
    if (assetDataUrlCache.has(url)) {
      return Promise.resolve(assetDataUrlCache.get(url));
    }
    if (assetPendingPromises.has(url)) {
      return assetPendingPromises.get(url);
    }

    const promise = sendBackgroundMessage({ type: 'FETCH_IMAGE_DATA_URL', url })
      .then((dataUrl) => {
        assetPendingPromises.delete(url);
        if (dataUrl) {
          assetDataUrlCache.set(url, dataUrl);
        }
        return dataUrl || null;
      })
      .catch(() => {
        assetPendingPromises.delete(url);
        return null;
      });

    assetPendingPromises.set(url, promise);
    return promise;
  }

  function bindAssetImage(img, url, onLoaded, onFailed) {
    if (assetDataUrlCache.has(url)) {
      const cached = assetDataUrlCache.get(url);
      if (cached) img.src = cached;
      return;
    }

    img.src = TRANSPARENT_PIXEL_DATA_URL;
    img.classList.add('tcs-chat-asset-loading');

    resolveAssetDataUrl(url).then((dataUrl) => {
      if (!img.isConnected) return;
      if (dataUrl) {
        img.src = dataUrl;
        img.classList.remove('tcs-chat-asset-loading');
        if (onLoaded) onLoaded();
      } else if (onFailed) {
        onFailed();
      } else {
        img.remove();
      }
    });
  }

  function getLargeEmoteUrl(url, provider) {
    if (!url) return '';
    if (provider === 'BTTV') return url.replace(/\/1x$/, '/3x');
    if (provider === '7TV') return url.replace(/\/1x\.webp$/, '/3x.webp');
    if (provider === 'FFZ') return url.replace(/\/1$/, '/4');
    return url;
  }

  function appendPlainTextTokens(textSpan, rawText) {
    const state = TCS.state;
    const tokens = rawText.split(/(\s+)/);
    for (const token of tokens) {
      if (!token) continue;
      if (/^\s+$/.test(token)) {
        textSpan.appendChild(document.createTextNode(token));
        continue;
      }

      const thirdParty = resolveThirdPartyEmote(token);
      if (thirdParty) {
        const img = document.createElement('img');
        img.className = 'tcs-chat-emote tcs-chat-emote-clickable';
        img.alt = token;
        img.title = `${token} (${thirdParty.provider})`;
        img.dataset.emoteName = token;
        img.dataset.emoteProvider = thirdParty.provider;
        img.dataset.emoteUrl = thirdParty.url;
        img.dataset.emoteLargeUrl = getLargeEmoteUrl(
          thirdParty.url,
          thirdParty.provider
        );
        bindAssetImage(
          img,
          thirdParty.url,
          () => {
            if (!state.isAutoScrollPaused) scheduleScrollToBottom();
          },
          () => {
            img.replaceWith(document.createTextNode(token));
          }
        );
        textSpan.appendChild(img);
      } else {
        textSpan.appendChild(document.createTextNode(token));
      }
    }
  }

  function appendGiphyGif(textSpan, part) {
    const state = TCS.state;
    const img = document.createElement('img');
    img.className = 'tcs-chat-gif tcs-chat-emote-clickable tcs-chat-asset-loading';
    img.src = TRANSPARENT_PIXEL_DATA_URL;
    img.alt = part.match;
    img.title = part.query;
    textSpan.appendChild(img);

    resolveGiphyGif(part.query).then((resolved) => {
      if (!img.isConnected) return;
      if (!resolved || !resolved.url) {
        img.replaceWith(document.createTextNode(part.match));
        return;
      }
      img.dataset.emoteName = part.match;
      img.dataset.emoteProvider = 'GIPHY';
      img.dataset.emoteUrl = resolved.url;
      img.dataset.emoteLargeUrl = resolved.largeUrl || resolved.url;
      bindAssetImage(
        img,
        resolved.url,
        () => {
          if (!state.isAutoScrollPaused) scheduleScrollToBottom();
        },
        () => {
          img.replaceWith(document.createTextNode(part.match));
        }
      );
    });
  }

  function createMessageElement(msg) {
    const state = TCS.state;
    const row = document.createElement('div');
    row.className = msg.isSubscription
      ? 'tcs-chat-msg tcs-chat-sub'
      : 'tcs-chat-msg';

    const formattedTime = formatTimestamp(msg.offsetSeconds);
    const timestampUrl = buildTwitchTimestampUrl(
      state.vodId,
      msg.offsetSeconds
    );
    let timeEl;
    if (timestampUrl) {
      timeEl = document.createElement('a');
      timeEl.className = 'tcs-chat-time tcs-chat-time-link';
      timeEl.href = timestampUrl;
      timeEl.target = '_blank';
      timeEl.rel = 'noopener noreferrer';
      timeEl.title = t(
        'openTwitchTimestampTitle',
        [formattedTime],
        `Open Twitch VOD at ${formattedTime}`
      );
    } else {
      timeEl = document.createElement('span');
      timeEl.className = 'tcs-chat-time';
    }
    timeEl.textContent = formattedTime;
    row.appendChild(timeEl);

    if (Array.isArray(msg.badges) && msg.badges.length > 0) {
      const badgesWrap = document.createElement('span');
      badgesWrap.className = 'tcs-chat-badges';
      let hasBadges = false;

      for (const b of msg.badges) {
        const key = `${b.setID}/${b.version}`;
        const badgeInfo = Object.prototype.hasOwnProperty.call(
          state.badgesMap,
          key
        )
          ? state.badgesMap[key]
          : null;
        if (!badgeInfo || !badgeInfo.url) continue;

        const img = document.createElement('img');
        img.className = 'tcs-chat-badge';
        img.width = 18;
        img.height = 18;
        img.alt = badgeInfo.title || b.setID;
        img.title = badgeInfo.title || b.setID;
        bindAssetImage(img, badgeInfo.url);
        badgesWrap.appendChild(img);
        hasBadges = true;
      }

      if (hasBadges) {
        row.appendChild(badgesWrap);
      }
    }

    let authorEl;
    if (msg.authorLogin) {
      authorEl = document.createElement('a');
      authorEl.className = 'tcs-chat-author tcs-chat-author-link';
      authorEl.href = `https://www.twitch.tv/${encodeURIComponent(msg.authorLogin)}`;
      authorEl.target = '_blank';
      authorEl.rel = 'noopener noreferrer';
    } else {
      authorEl = document.createElement('span');
      authorEl.className = 'tcs-chat-author';
    }
    const rawColor = msg.color || pickFallbackColor(msg.author);
    authorEl.style.color =
      state.settings.readableColors !== false
        ? getReadableColor(rawColor)
        : rawColor;
    authorEl.textContent = msg.author;

    const sepSpan = document.createElement('span');
    sepSpan.className = 'tcs-chat-sep';
    sepSpan.textContent = ': ';

    const textSpan = document.createElement('span');
    textSpan.className = 'tcs-chat-text';

    const fragments =
      Array.isArray(msg.fragments) && msg.fragments.length > 0
        ? msg.fragments
        : [{ text: msg.text || '', emoteId: null }];

    for (const frag of fragments) {
      if (frag.emoteId) {
        if (!state.settings.showTwitchEmotes) {
          textSpan.appendChild(document.createTextNode(frag.text || ''));
          continue;
        }
        const img = document.createElement('img');
        img.className = 'tcs-chat-emote tcs-chat-emote-clickable';
        img.alt = frag.text || 'emote';
        img.title = frag.text || 'Twitch Emote';
        const twitchEmoteUrl = getTwitchEmoteUrl(frag.emoteId, '1.0');
        const twitchLargeUrl = getTwitchEmoteUrl(frag.emoteId, '3.0');
        img.dataset.emoteName = frag.text || 'Twitch Emote';
        img.dataset.emoteProvider = 'Twitch';
        img.dataset.emoteUrl = twitchEmoteUrl;
        img.dataset.emoteLargeUrl = twitchLargeUrl;
        bindAssetImage(
          img,
          twitchEmoteUrl,
          () => {
            if (!state.isAutoScrollPaused) scheduleScrollToBottom();
          },
          () => {
            img.replaceWith(document.createTextNode(frag.text || ''));
          }
        );
        textSpan.appendChild(img);
        continue;
      }

      const rawText = frag.text || '';
      if (!rawText) continue;

      if (state.settings.showGifs !== false) {
        const parts = splitTextWithGifs(rawText);
        for (const part of parts) {
          if (part.type === 'gif') {
            appendGiphyGif(textSpan, part);
          } else if (part.value) {
            appendPlainTextTokens(textSpan, part.value);
          }
        }
      } else {
        appendPlainTextTokens(textSpan, rawText);
      }
    }

    row.append(authorEl, sepSpan, textSpan);
    return row;
  }

  function scrollChatToBottom() {
    const state = TCS.state;
    if (!state.ui) return;
    state.lastProgrammaticScrollAt = Date.now();
    state.ui.chatList.scrollTop = state.ui.chatList.scrollHeight;
  }

  function scheduleScrollToBottom() {
    const state = TCS.state;
    if (state.scrollRafId !== null) return;
    state.scrollRafId = requestAnimationFrame(() => {
      state.scrollRafId = null;
      if (!state.isAutoScrollPaused) {
        scrollChatToBottom();
      }
    });
  }

  function updateSyncAlert(twitchTime) {
    const state = TCS.state;
    const lastMsg =
      state.chatMessages.length > 0
        ? state.chatMessages[state.chatMessages.length - 1]
        : null;
    const lastMsgAppeared =
      !lastMsg ||
      (state.lastRenderedIndex >= state.chatMessages.length - 1 &&
        twitchTime >= lastMsg.offsetSeconds);

    const vodEnd = Number(state.vodMeta?.lengthSeconds) || 0;
    const pastVodEnd = vodEnd > 0 && twitchTime >= vodEnd - 5;
    const pastChatEnd =
      state.chatEndedOffset !== null &&
      twitchTime >= state.chatEndedOffset + 10 &&
      !state.isFetchingChat;

    if (lastMsgAppeared && (pastVodEnd || pastChatEnd)) {
      TCS.ui.panel.setAlert(
        'chat_ended',
        t(
          'warnChatEnded',
          [],
          'Chat stopped returning messages. The stream may have dropped making this link obsolete — check for a new link or try syncing again.'
        )
      );
      return;
    }

    if (state.matchConfidence < LOW_MATCH_CONFIDENCE_THRESHOLD) {
      TCS.ui.panel.setAlert(
        'low_match',
        t(
          'warnLowMatch',
          [String(state.matchConfidence)],
          `Low match (${state.matchConfidence}%). This link may not belong to this video, or the stream may have dropped and restarted in another VOD. Please check the link.`
        )
      );
      return;
    }

    if (
      state.activeAlertKey === 'chat_ended' ||
      state.activeAlertKey === 'low_match'
    ) {
      TCS.ui.panel.setAlert(null, '');
    }
  }

  let lastRenderYtTime = null;
  let lastRenderAbortId = -1;

  function didCrossCutForward(prevYt, curYt, targetSegIdx) {
    if (prevYt === null || curYt <= prevYt || targetSegIdx <= 0) return false;
    const seg = TCS.state.syncSegments?.[targetSegIdx];
    const cutYt = Number(seg?.ytStart);
    if (!Number.isFinite(cutYt)) return false;
    return prevYt >= cutYt - 5 && curYt >= cutYt && curYt <= cutYt + 5;
  }

  function renderChatForCurrentTime(forceRebuild = false) {
    const state = TCS.state;
    if (!state.isSynced || !state.ui || !state.videoEl) return;

    if (lastRenderAbortId !== state.syncAbortId) {
      lastRenderAbortId = state.syncAbortId;
      lastRenderYtTime = null;
    }

    const ytTime = state.videoEl.currentTime;
    const prevYtTime = lastRenderYtTime;
    lastRenderYtTime = ytTime;

    const targetVodId = getActiveVodIdAt(ytTime);
    if (targetVodId && targetVodId !== String(state.vodId || '')) {
      const targetSegIdx = TCS.utils.getSegmentIndexAt(ytTime);
      const crossedCut = didCrossCutForward(prevYtTime, ytTime, targetSegIdx);
      TCS.chat.loader.switchActiveChatVod(
        targetVodId,
        getActiveVodMetaAt(ytTime),
        { youtubeTime: ytTime, showSwitchAlert: crossedCut }
      );
      forceRebuild = true;
    }

    const twitchTime = getEffectiveTwitchTime(ytTime);
    TCS.ui.panel.updateOffsetIndicators(twitchTime);
    TCS.chat.loader.prefetchMoreChatIfNeeded(twitchTime);

    const targetIdx = TCS.chat.loader.findLastMessageIndexAtOrBefore(twitchTime);
    const listEl = state.ui.chatList;

    if (targetIdx === -1) {
      if (state.lastRenderedIndex !== -1 || forceRebuild) {
        listEl.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'tcs-chat-placeholder';
        empty.textContent = t(
          'waitingMessages',
          [formatTimestamp(twitchTime)],
          `Waiting for messages at ${formatTimestamp(twitchTime)}...`
        );
        listEl.appendChild(empty);
        state.lastRenderedIndex = -1;
      }
      updateSyncAlert(twitchTime);
      return;
    }

    const jumpedBackward = targetIdx < state.lastRenderedIndex;
    const jumpedFarForward =
      targetIdx - state.lastRenderedIndex > MAX_RENDERED_MESSAGES;

    if (
      forceRebuild ||
      jumpedBackward ||
      jumpedFarForward ||
      state.lastRenderedIndex === -1
    ) {
      const startIdx = Math.max(0, targetIdx - MAX_RENDERED_MESSAGES + 1);
      const frag = document.createDocumentFragment();
      for (let i = startIdx; i <= targetIdx; i++) {
        frag.appendChild(createMessageElement(state.chatMessages[i]));
      }
      listEl.innerHTML = '';
      listEl.appendChild(frag);
      state.lastRenderedIndex = targetIdx;

      if (!state.isAutoScrollPaused) {
        scrollChatToBottom();
      }
      updateSyncAlert(twitchTime);
      return;
    }

    if (targetIdx > state.lastRenderedIndex) {
      const placeholder = listEl.querySelector('.tcs-chat-placeholder');
      if (placeholder) placeholder.remove();

      const frag = document.createDocumentFragment();
      for (let i = state.lastRenderedIndex + 1; i <= targetIdx; i++) {
        frag.appendChild(createMessageElement(state.chatMessages[i]));
      }
      listEl.appendChild(frag);

      while (listEl.children.length > MAX_RENDERED_MESSAGES) {
        listEl.removeChild(listEl.firstElementChild);
      }

      state.lastRenderedIndex = targetIdx;

      if (!state.isAutoScrollPaused) {
        scrollChatToBottom();
      }
    }

    updateSyncAlert(twitchTime);
  }

  TCS.chat = TCS.chat || {};
  TCS.chat.renderer = {
    resolveAssetDataUrl,
    bindAssetImage,
    prewarmMessagesAssets,
    clearPrewarmQueue,
    createMessageElement,
    scrollChatToBottom,
    scheduleScrollToBottom,
    renderChatForCurrentTime,
  };
})();
