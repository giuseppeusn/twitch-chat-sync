(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { sendBackgroundMessage } = TCS.utils;

  const GIPHY_BRACKET_RE = /\[([^\[\]]+?\bGIF(?:\s+by\s+[^\[\]]+?)?)\]/g;
  const giphyResolveCache = new Map();
  const giphyPendingPromises = new Map();

  function extractGiphyQueries(rawText) {
    if (!rawText || rawText.indexOf('[') === -1) return [];
    const queries = [];
    const re = new RegExp(GIPHY_BRACKET_RE.source, 'g');
    let match;
    while ((match = re.exec(rawText)) !== null) {
      const query = match[1].trim();
      if (query) queries.push(query);
    }
    return queries;
  }

  function splitTextWithGifs(rawText) {
    if (!rawText || rawText.indexOf('[') === -1) {
      return [{ type: 'text', value: rawText || '' }];
    }
    const parts = [];
    const re = new RegExp(GIPHY_BRACKET_RE.source, 'g');
    let lastIndex = 0;
    let match;

    while ((match = re.exec(rawText)) !== null) {
      if (match.index > lastIndex) {
        parts.push({ type: 'text', value: rawText.slice(lastIndex, match.index) });
      }
      const query = match[1].trim();
      if (query) {
        parts.push({ type: 'gif', match: match[0], query });
      } else {
        parts.push({ type: 'text', value: match[0] });
      }
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < rawText.length) {
      parts.push({ type: 'text', value: rawText.slice(lastIndex) });
    }
    return parts;
  }

  function resolveGiphyGif(query) {
    const normalized = typeof query === 'string' ? query.trim() : '';
    if (!normalized || TCS.state?.isContextInvalidated) {
      return Promise.resolve(null);
    }
    if (giphyResolveCache.has(normalized)) {
      return Promise.resolve(giphyResolveCache.get(normalized));
    }
    if (giphyPendingPromises.has(normalized)) {
      return giphyPendingPromises.get(normalized);
    }

    const promise = sendBackgroundMessage({
      type: 'RESOLVE_GIPHY_GIF',
      query: normalized,
    })
      .then((result) => {
        giphyPendingPromises.delete(normalized);
        const valid = result && result.url ? result : null;
        giphyResolveCache.set(normalized, valid);
        return valid;
      })
      .catch(() => {
        giphyPendingPromises.delete(normalized);
        return null;
      });

    giphyPendingPromises.set(normalized, promise);
    return promise;
  }

  TCS.chat = TCS.chat || {};
  TCS.chat.gifResolver = {
    extractGiphyQueries,
    splitTextWithGifs,
    resolveGiphyGif,
  };
})();
