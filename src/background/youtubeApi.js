import { t } from './utils.js';

export async function fetchYoutubeStoryboards(youtubeId, maxFrames = 900) {
  const pageRes = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(youtubeId)}`);
  if (!pageRes.ok) {
    throw new Error(
      t('bgYoutubeFetchHttp', [String(pageRes.status)], `Failed to fetch YouTube page (HTTP ${pageRes.status}).`)
    );
  }

  const html = await pageRes.text();
  const marker = '"playerStoryboardSpecRenderer":{"spec":"';
  const idx = html.indexOf(marker);
  if (idx === -1) {
    return null;
  }

  const start = idx + marker.length;
  const end = html.indexOf('"', start);
  if (end === -1) return null;

  const rawSpec = html
    .slice(start, end)
    .replace(/\\u0026/g, '&')
    .replace(/\\\//g, '/');

  const durMatch = html.match(/"lengthSeconds":"(\d+)"/);
  const durationSeconds = durMatch ? Number(durMatch[1]) : 0;

  const parts = rawSpec.split('|');
  if (parts.length < 2) return null;

  const baseUrl = parts[0];
  const levels = [];

  for (let i = 1; i < parts.length; i++) {
    const segs = parts[i].split('#');
    if (segs.length < 8) continue;
    const width = Number(segs[0]);
    const height = Number(segs[1]);
    const count = Number(segs[2]);
    const cols = Number(segs[3]);
    const rows = Number(segs[4]);
    const intervalMs = Number(segs[5]);
    const name = segs[6];
    const sigh = segs[7];

    if (!width || !height || !count || !cols || !rows || !intervalMs) continue;

    const framesPerSheet = cols * rows;
    const effectiveCount = Math.min(count, maxFrames);
    const sheetsNeeded = Math.ceil(effectiveCount / framesPerSheet);

    levels.push({
      level: i - 1,
      width,
      height,
      count: effectiveCount,
      totalCount: count,
      cols,
      rows,
      intervalSeconds: intervalMs / 1000,
      name,
      sigh,
      sheetsNeeded,
    });
  }

  if (levels.length === 0) return null;

  const lightLevels = levels.filter((l) => l.sheetsNeeded <= 15);
  const chosen =
    lightLevels.length > 0
      ? lightLevels.sort((a, b) => b.width - a.width)[0]
      : levels.sort((a, b) => a.sheetsNeeded - b.sheetsNeeded)[0];

  const imageUrls = [];
  for (let m = 0; m < chosen.sheetsNeeded; m++) {
    const sheetName = chosen.name.replace('$M', String(m));
    const url =
      baseUrl.replace('$L', String(chosen.level)).replace('$N', sheetName) +
      `&sigh=${encodeURIComponent(chosen.sigh)}`;
    imageUrls.push(url);
  }

  return {
    durationSeconds,
    storyboard: {
      level: chosen.level,
      width: chosen.width,
      height: chosen.height,
      cols: chosen.cols,
      rows: chosen.rows,
      count: chosen.count,
      interval: chosen.intervalSeconds,
      imageUrls,
    },
  };
}

const TWITCH_RESERVED_PATHS = new Set([
  'videos',
  'directory',
  'downloads',
  'p',
  'settings',
  'subscriptions',
  'inventory',
  'wallet',
  'clips',
  'popout',
  'embed',
  'search',
  'login',
  'signup',
  'turbo',
  'prime',
  'jobs',
  'about',
  'friends',
  'messages',
  'store',
  'products',
  'creatorcamp',
  'safety',
  'broadcast',
  'moderator',
  'u',
]);

function extractAssignedJsonObject(html, marker) {
  const idx = html.indexOf(marker);
  if (idx === -1) return null;
  const braceStart = html.indexOf('{', idx + marker.length);
  if (braceStart === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = braceStart; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(braceStart, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function extractGameFromInitialData(initialData) {
  if (!initialData || typeof initialData !== 'object') return null;
  const stack = [initialData];
  let visited = 0;
  while (stack.length > 0 && visited < 4000) {
    const node = stack.pop();
    visited += 1;
    if (!node || typeof node !== 'object') continue;
    if (
      node.richMetadataRenderer &&
      node.richMetadataRenderer.style === 'RICH_METADATA_RENDERER_STYLE_BOX_ART'
    ) {
      const title =
        node.richMetadataRenderer.title?.simpleText ||
        node.richMetadataRenderer.title?.runs?.map((r) => r.text).join('') ||
        '';
      if (title.trim()) return title.trim();
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) stack.push(node[i]);
    } else {
      for (const val of Object.values(node)) {
        if (val && typeof val === 'object') stack.push(val);
      }
    }
  }
  return null;
}

function extractNextSuggestedVideoIds(initialData, currentYoutubeId) {
  const ids = [];
  const seen = new Set([currentYoutubeId]);

  const addId = (id) => {
    if (typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id) && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };

  try {
    const autoplayId =
      initialData?.playerOverlays?.playerOverlayRenderer?.autoplay
        ?.playerOverlayAutoplayRenderer?.videoId;
    addId(autoplayId);
  } catch {
  }

  try {
    const results =
      initialData?.contents?.twoColumnWatchNextResults?.secondaryResults
        ?.secondaryResults?.results || [];
    for (const item of results) {
      if (ids.length >= 6) break;
      const vid =
        item?.compactVideoRenderer?.videoId ||
        item?.lockupViewModel?.contentId ||
        null;
      addId(vid);
    }
  } catch {
  }

  return ids;
}

function extractTwitchHintsFromText(text) {
  const directVodIds = [];
  const twitchLogins = [];
  if (!text || typeof text !== 'string') {
    return { directVodIds, twitchLogins };
  }

  const vodRegex = /twitch\.tv\/videos\/(\d{6,})/gi;
  let match;
  while ((match = vodRegex.exec(text)) !== null) {
    if (!directVodIds.includes(match[1])) {
      directVodIds.push(match[1]);
    }
  }

  const channelRegex = /(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/([a-zA-Z0-9_]{3,25})(?:[/?#\s]|$)/gi;
  while ((match = channelRegex.exec(text)) !== null) {
    const login = match[1].toLowerCase();
    if (!TWITCH_RESERVED_PATHS.has(login) && !twitchLogins.includes(login)) {
      twitchLogins.push(login);
    }
  }

  return { directVodIds, twitchLogins };
}

export async function fetchYoutubeVideoContext(youtubeId) {
  const pageRes = await fetch(
    `https://www.youtube.com/watch?v=${encodeURIComponent(youtubeId)}`
  );
  if (!pageRes.ok) {
    throw new Error(
      t(
        'bgYoutubeFetchHttp',
        [String(pageRes.status)],
        `Failed to fetch YouTube page (HTTP ${pageRes.status}).`
      )
    );
  }

  const html = await pageRes.text();
  const playerResponse =
    extractAssignedJsonObject(html, 'var ytInitialPlayerResponse =') ||
    extractAssignedJsonObject(html, 'ytInitialPlayerResponse =');
  const initialData =
    extractAssignedJsonObject(html, 'var ytInitialData =') ||
    extractAssignedJsonObject(html, 'ytInitialData =');

  const videoDetails = playerResponse?.videoDetails || {};
  const microformat = playerResponse?.microformat?.playerMicroformatRenderer || {};

  const title = videoDetails.title || microformat.title?.simpleText || '';
  const channelId = videoDetails.channelId || microformat.externalChannelId || '';
  const author = videoDetails.author || microformat.ownerChannelName || '';
  const lengthSeconds = Number(videoDetails.lengthSeconds || microformat.lengthSeconds) || 0;
  const shortDescription =
    videoDetails.shortDescription || microformat.description?.simpleText || '';
  const uploadDate = microformat.uploadDate || microformat.publishDate || null;
  const category = microformat.category || '';
  const game = extractGameFromInitialData(initialData);
  const { directVodIds, twitchLogins } = extractTwitchHintsFromText(shortDescription);
  const nextSuggestedVideoIds = extractNextSuggestedVideoIds(initialData, youtubeId);

  return {
    youtubeId,
    title,
    channelId,
    author,
    lengthSeconds,
    shortDescription,
    uploadDate,
    category,
    game,
    directVodIds,
    twitchLogins,
    nextSuggestedVideoIds,
  };
}
