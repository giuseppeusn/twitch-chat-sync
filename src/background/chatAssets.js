import { LOG_PREFIX, MAX_IMAGE_CACHE_SIZE } from './constants.js';
import { arrayBufferToBase64, fetchJsonSafe, twitchGqlRequest } from './utils.js';

let globalBadgesCache = null;
let globalBttvCache = null;
let global7tvCache = null;
let globalFfzCache = null;
const imageDataUrlCache = new Map();
const giphySearchCache = new Map();
const giphyPendingMap = new Map();

async function getTwitchGlobalBadges() {
  if (globalBadgesCache) return globalBadgesCache;
  try {
    const res = await twitchGqlRequest({
      query: `query {
        badges {
          setID
          version
          imageURL(size: NORMAL)
          title
        }
      }`,
    });
    const list = res?.data?.badges;
    if (Array.isArray(list)) {
      globalBadgesCache = list;
      return list;
    }
  } catch (err) {
    console.warn(`${LOG_PREFIX} Failed to fetch global badges:`, err.message);
  }
  return [];
}

async function getTwitchChannelBadges(channelId) {
  if (!channelId) return [];
  try {
    const res = await twitchGqlRequest({
      query: `query($id: ID!) {
        user(id: $id) {
          broadcastBadges {
            setID
            version
            imageURL(size: NORMAL)
            title
          }
        }
      }`,
      variables: { id: String(channelId) },
    });
    const list = res?.data?.user?.broadcastBadges;
    return Array.isArray(list) ? list : [];
  } catch (err) {
    console.warn(`${LOG_PREFIX} Failed to fetch channel badges:`, err.message);
    return [];
  }
}

function parse7tvEmoteSet(emotes, emotesMap) {
  if (!Array.isArray(emotes)) return;
  for (const e of emotes) {
    const code = e?.name;
    const hostUrl = e?.data?.host?.url;
    if (!code || !hostUrl) continue;
    const base = hostUrl.startsWith('//') ? `https:${hostUrl}` : hostUrl;
    emotesMap[code] = { url: `${base}/1x.webp`, provider: '7TV' };
  }
}

function parseFfzSets(data, emotesMap, onlyDefaultSets = false) {
  const sets = data?.sets;
  if (!sets || typeof sets !== 'object') return;
  const setKeys =
    onlyDefaultSets && Array.isArray(data.default_sets)
      ? data.default_sets.map((id) => String(id))
      : Object.keys(sets);

  for (const key of setKeys) {
    const emoticons = sets[key]?.emoticons;
    if (!Array.isArray(emoticons)) continue;
    for (const e of emoticons) {
      const code = e?.name;
      const rawUrl = e?.urls?.['1'] || e?.urls?.['2'] || e?.urls?.['4'];
      if (!code || !rawUrl) continue;
      const url = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
      emotesMap[code] = { url, provider: 'FFZ' };
    }
  }
}

export async function fetchChannelChatAssets(channelId) {
  const [
    globalBadges,
    channelBadges,
    bttvGlobal,
    bttvChannel,
    sevenTvGlobal,
    sevenTvChannel,
    ffzGlobal,
    ffzChannel,
  ] = await Promise.all([
    getTwitchGlobalBadges(),
    getTwitchChannelBadges(channelId),
    globalBttvCache
      ? Promise.resolve(globalBttvCache)
      : fetchJsonSafe('https://api.betterttv.net/3/cached/emotes/global').then((d) => {
          if (Array.isArray(d)) globalBttvCache = d;
          return d;
        }),
    channelId
      ? fetchJsonSafe(`https://api.betterttv.net/3/cached/users/twitch/${encodeURIComponent(channelId)}`)
      : Promise.resolve(null),
    global7tvCache
      ? Promise.resolve(global7tvCache)
      : fetchJsonSafe('https://7tv.io/v3/emote-sets/global').then((d) => {
          if (d?.emotes) global7tvCache = d;
          return d;
        }),
    channelId
      ? fetchJsonSafe(`https://7tv.io/v3/users/twitch/${encodeURIComponent(channelId)}`)
      : Promise.resolve(null),
    globalFfzCache
      ? Promise.resolve(globalFfzCache)
      : fetchJsonSafe('https://api.frankerfacez.com/v1/set/global').then((d) => {
          if (d?.sets) globalFfzCache = d;
          return d;
        }),
    channelId
      ? fetchJsonSafe(`https://api.frankerfacez.com/v1/room/id/${encodeURIComponent(channelId)}`)
      : Promise.resolve(null),
  ]);

  const badgesMap = Object.create(null);
  for (const b of globalBadges) {
    if (b?.setID && b?.imageURL) {
      badgesMap[`${b.setID}/${b.version ?? ''}`] = { url: b.imageURL, title: b.title || b.setID };
    }
  }
  for (const b of channelBadges) {
    if (b?.setID && b?.imageURL) {
      badgesMap[`${b.setID}/${b.version ?? ''}`] = { url: b.imageURL, title: b.title || b.setID };
    }
  }

  const emotesMap = Object.create(null);
  if (Array.isArray(bttvGlobal)) {
    for (const e of bttvGlobal) {
      if (e?.code && e?.id) {
        emotesMap[e.code] = { url: `https://cdn.betterttv.net/emote/${e.id}/1x`, provider: 'BTTV' };
      }
    }
  }
  if (bttvChannel) {
    const chList = [
      ...(Array.isArray(bttvChannel.channelEmotes) ? bttvChannel.channelEmotes : []),
      ...(Array.isArray(bttvChannel.sharedEmotes) ? bttvChannel.sharedEmotes : []),
    ];
    for (const e of chList) {
      if (e?.code && e?.id) {
        emotesMap[e.code] = { url: `https://cdn.betterttv.net/emote/${e.id}/1x`, provider: 'BTTV' };
      }
    }
  }

  parse7tvEmoteSet(sevenTvGlobal?.emotes, emotesMap);
  parse7tvEmoteSet(sevenTvChannel?.emote_set?.emotes, emotesMap);
  parseFfzSets(ffzGlobal, emotesMap, true);
  parseFfzSets(ffzChannel, emotesMap, false);

  return { badgesMap, emotesMap };
}

export async function fetchImageAsDataUrl(url) {
  if (!url || !/^https:\/\//i.test(url)) return null;
  if (imageDataUrlCache.has(url)) {
    return imageDataUrlCache.get(url);
  }

  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || 'image/png';
    const buffer = await res.arrayBuffer();
    const dataUrl = `data:${contentType};base64,${arrayBufferToBase64(buffer)}`;

    if (imageDataUrlCache.size >= MAX_IMAGE_CACHE_SIZE) {
      const firstKey = imageDataUrlCache.keys().next().value;
      imageDataUrlCache.delete(firstKey);
    }
    imageDataUrlCache.set(url, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}

function extractGiphyIdFromSearchHtml(html) {
  if (!html) return null;
  const ogImg = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i)?.[1];
  const fromOg = ogImg?.match(/\/([a-zA-Z0-9]+)\/giphy\.(?:webp|gif)/i)?.[1];
  if (fromOg) return fromOg;
  return html.match(/giphy\.com\/gifs\/[^"'\s<>]+-([a-zA-Z0-9]{8,})/i)?.[1] || null;
}

export async function resolveGiphyGif(query) {
  const normalized = typeof query === 'string' ? query.trim() : '';
  if (!normalized) return null;

  if (giphySearchCache.has(normalized)) {
    return giphySearchCache.get(normalized);
  }
  if (giphyPendingMap.has(normalized)) {
    return giphyPendingMap.get(normalized);
  }

  const slug = normalized.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) {
    giphySearchCache.set(normalized, null);
    return null;
  }

  const promise = (async () => {
    try {
      const res = await fetch(`https://giphy.com/search/${encodeURIComponent(slug)}`);
      if (!res.ok) return null;
      const html = await res.text();
      const gifId = extractGiphyIdFromSearchHtml(html);
      if (!gifId) return null;
      return {
        id: gifId,
        url: `https://media.giphy.com/media/${gifId}/200w.webp`,
        largeUrl: `https://media.giphy.com/media/${gifId}/giphy.webp`,
      };
    } catch {
      return null;
    }
  })()
    .then((result) => {
      giphyPendingMap.delete(normalized);
      if (giphySearchCache.size >= MAX_IMAGE_CACHE_SIZE) {
        const firstKey = giphySearchCache.keys().next().value;
        giphySearchCache.delete(firstKey);
      }
      giphySearchCache.set(normalized, result);
      return result;
    });

  giphyPendingMap.set(normalized, promise);
  return promise;
}
