import { LOG_PREFIX } from './constants.js';
import { twitchGqlRequest } from './utils.js';

const TITLE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'you', 'your', 'are',
  'was', 'were', 'have', 'has', 'had', 'not', 'but', 'all', 'out', 'about',
  'que', 'com', 'para', 'por', 'uma', 'uns', 'umas', 'dos', 'das', 'nos',
  'nas', 'mais', 'como', 'mas', 'foi', 'ser', 'tem', 'sao', 'nao', 'isso',
  'con', 'los', 'las', 'del', 'una', 'pero', 'como', 'vod', 'vods', 'live',
  'stream', 'twitch', 'clips', 'clip', 'cortes', 'corte', 'parte', 'part',
  'ep', 'episodio', 'episode', 'full', 'completa', 'completo',
]);

const TITLE_PHRASE_ALIASES = [
  [/\bgrand\s+theft\s+auto\b/g, 'gta'],
  [/\bcounter\s+strike\b/g, 'cs'],
  [/\bleague\s+of\s+legends\b/g, 'lol'],
  [/\bred\s+dead\s+redemption\b/g, 'rdr'],
  [/\bcall\s+of\s+duty\b/g, 'cod'],
  [/\bworld\s+of\s+warcraft\b/g, 'wow'],
];

const GENERIC_TWITCH_CATEGORIES = new Set([
  'justchatting',
  'irl',
  'specialevents',
  'talkshows',
  'music',
]);

function normalizeTokens(text) {
  if (!text || typeof text !== 'string') return [];
  let normalized = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ');
  for (const [pattern, replacement] of TITLE_PHRASE_ALIASES) {
    normalized = normalized.replace(pattern, replacement);
  }
  return normalized
    .split(/\s+/)
    .filter((tok) => (tok.length >= 2 || /^\d+$/.test(tok)) && !TITLE_STOPWORDS.has(tok));
}

function computeTitleSimilarity(ytTitle, vodTitle) {
  const ytTokens = normalizeTokens(ytTitle);
  const vodTokens = normalizeTokens(vodTitle);
  if (ytTokens.length === 0 || vodTokens.length === 0) return 0;

  const vodSet = new Set(vodTokens);
  let hits = 0;
  for (const tok of ytTokens) {
    if (vodSet.has(tok)) hits += 1;
  }
  return hits / Math.max(1, Math.min(ytTokens.length, vodTokens.length));
}

function normalizeGameName(name) {
  if (!name || typeof name !== 'string') return '';
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function sanitizeChannelNameCandidates(rawName) {
  if (!rawName || typeof rawName !== 'string') return [];
  const cleaned = rawName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  const stripped = cleaned
    .replace(/\b(vods?|clips?|cortes?|lives?|oficial|official|tv|br|gaming|games?|channel|canal|highlights?|archives?)\b/g, ' ')
    .replace(/[^a-z0-9_]+/g, ' ')
    .trim();

  const candidates = [];
  const push = (val) => {
    const compact = val.replace(/[^a-z0-9_]/g, '');
    if (compact.length >= 3 && compact.length <= 25 && !candidates.includes(compact)) {
      candidates.push(compact);
    }
  };

  push(cleaned.replace(/\s+/g, ''));
  push(cleaned.replace(/\s+/g, '_'));
  if (stripped) {
    push(stripped.replace(/\s+/g, ''));
    push(stripped.replace(/\s+/g, '_'));
    const firstWord = stripped.split(/\s+/)[0];
    if (firstWord && firstWord.length >= 3) push(firstWord);
  }
  return candidates;
}

export async function searchTwitchChannelByName(channelName) {
  const cleanQuery = String(channelName || '').trim();
  if (!cleanQuery) return null;

  // 1) Fast direct lookup for sanitized login variants
  const loginCandidates = sanitizeChannelNameCandidates(cleanQuery);
  for (const login of loginCandidates.slice(0, 3)) {
    try {
      const res = await twitchGqlRequest({
        operationName: 'DiscoveryLookupUser',
        variables: { login },
        query: `
          query DiscoveryLookupUser($login: String!) {
            user(login: $login) {
              id
              login
              displayName
              videos(first: 1, type: ARCHIVE, sort: TIME) {
                edges {
                  node {
                    id
                  }
                }
              }
            }
          }
        `,
      });
      const user = res?.data?.user;
      if (user?.login && user?.videos?.edges?.length > 0) {
        return {
          id: user.id,
          login: user.login,
          displayName: user.displayName || user.login,
          source: 'direct_login',
        };
      }
    } catch {
    }
  }

  // 2) Fallback to Twitch GraphQL user search
  try {
    const searchRes = await twitchGqlRequest({
      operationName: 'DiscoverySearchUsers',
      variables: { query: cleanQuery },
      query: `
        query DiscoverySearchUsers($query: String!) {
          searchUsers(userQuery: $query, first: 5) {
            edges {
              node {
                id
                login
                displayName
              }
            }
          }
        }
      `,
    });

    const edges = searchRes?.data?.searchUsers?.edges || [];
    const targetNorm = normalizeGameName(cleanQuery);
    for (const edge of edges) {
      const node = edge?.node;
      if (!node?.login) continue;
      const loginNorm = normalizeGameName(node.login);
      const displayNorm = normalizeGameName(node.displayName || '');
      if (
        loginNorm === targetNorm ||
        displayNorm === targetNorm ||
        targetNorm.includes(loginNorm) ||
        loginNorm.includes(targetNorm)
      ) {
        return {
          id: node.id,
          login: node.login,
          displayName: node.displayName || node.login,
          source: 'search_users',
        };
      }
    }
  } catch (err) {
    console.warn(`${LOG_PREFIX} searchUsers fallback failed:`, err.message);
  }

  return null;
}

async function fetchChannelVideoPages(twitchLogin, videoType, maxPages, minCreatedMs) {
  const items = [];
  let channelInfo = null;
  let cursor = null;

  for (let page = 0; page < maxPages; page++) {
    const res = await twitchGqlRequest({
      operationName: 'DiscoveryChannelVideos',
      variables: {
        login: String(twitchLogin).toLowerCase(),
        type: videoType,
        first: 50,
        after: cursor,
      },
      query: `
        query DiscoveryChannelVideos($login: String!, $type: BroadcastType, $first: Int, $after: Cursor) {
          user(login: $login) {
            id
            login
            displayName
            videos(first: $first, type: $type, sort: TIME, after: $after) {
              edges {
                cursor
                node {
                  id
                  title
                  lengthSeconds
                  createdAt
                  broadcastType
                  previewThumbnailURL(width: 320, height: 180)
                  resourceRestriction {
                    type
                  }
                  game {
                    id
                    name
                  }
                }
              }
              pageInfo {
                hasNextPage
              }
            }
          }
        }
      `,
    });

    const user = res?.data?.user;
    if (!user) break;
    if (!channelInfo) {
      channelInfo = {
        id: user.id,
        login: user.login,
        displayName: user.displayName || user.login,
      };
    }

    const edges = user.videos?.edges || [];
    if (edges.length === 0) break;

    let passedLowerBound = false;
    for (const edge of edges) {
      const node = edge?.node;
      if (!node?.id) continue;
      items.push(node);
      if (minCreatedMs && node.createdAt) {
        const createdMs = Date.parse(node.createdAt);
        if (Number.isFinite(createdMs) && createdMs < minCreatedMs) {
          passedLowerBound = true;
        }
      }
    }

    const lastEdge = edges[edges.length - 1];
    cursor = lastEdge?.cursor || null;
    if (passedLowerBound || !user.videos?.pageInfo?.hasNextPage || !cursor) {
      break;
    }
  }

  return { channelInfo, items };
}

export function scoreAndFilterCandidates(rawItems, ctx) {
  const {
    twitchLogin,
    channelInfo,
    ytDurationSeconds,
    ytTitle,
    ytGame,
    preferredVodId,
    preferredAfterMs,
    uploadMs,
    hasUploadMs,
    maxCreatedMs,
    minCreatedMs,
    isEpisodicTitle,
  } = ctx;

  let restrictedCount = 0;
  const ytGameNorm = normalizeGameName(ytGame);
  const scored = [];

  for (const node of rawItems) {
    const createdMs = node.createdAt ? Date.parse(node.createdAt) : NaN;
    const lenSec = Number(node.lengthSeconds) || 0;
    const isPreferred = preferredVodId && String(node.id) === String(preferredVodId);

    // Hard temporal filter (skip VODs created after YouTube upload or far outside window)
    if (!isPreferred && hasUploadMs && Number.isFinite(createdMs)) {
      if (createdMs > maxCreatedMs) continue;
      if (createdMs < minCreatedMs) continue;
    }

    // Hard duration filter: only skip very short clips (< 15% of YT duration, capped at 5 min)
    // so multi-VOD splits from dropped streams remain discoverable.
    const minViableLen = Math.min(300, ytDurationSeconds * 0.15);
    if (!isPreferred && ytDurationSeconds > 60 && lenSec > 0 && lenSec < minViableLen) {
      continue;
    }

    const restrictionType = String(node.resourceRestriction?.type || '').toUpperCase();
    if (restrictionType.includes('SUB')) {
      restrictedCount += 1;
    }

    let score = 0;
    const reasons = [];

    if (!isPreferred && ytDurationSeconds > 60 && lenSec > 0 && lenSec < ytDurationSeconds * 0.8) {
      score -= 20;
      reasons.push('shorter_than_yt');
    }

    if (isPreferred) {
      score += 120;
      reasons.push('previous_session_vod');
    } else if (
      preferredAfterMs &&
      Number.isFinite(createdMs) &&
      createdMs >= preferredAfterMs &&
      createdMs - preferredAfterMs <= 4 * 24 * 60 * 60 * 1000
    ) {
      score += 35;
      reasons.push('next_chronological_vod');
    }

    // 1) Temporal proximity (strongest continuous signal: 0..50 pts)
    if (hasUploadMs && Number.isFinite(createdMs)) {
      if (createdMs > uploadMs) {
        score += 10;
      } else {
        const diffDays = (uploadMs - createdMs) / (24 * 60 * 60 * 1000);
        const recencyScore = Math.max(0, 50 * Math.exp(-diffDays / 7));
        score += recencyScore;
        if (diffDays <= 3) reasons.push('recent_upload');
      }
    }

    // 2) Title token overlap (0..30 pts — works for Just Chatting and miscategorized games)
    const titleSim = computeTitleSimilarity(ytTitle, node.title || '');
    if (titleSim > 0) {
      score += titleSim * 30;
      if (titleSim >= 0.3) reasons.push('title_match');
    }

    // 3) Full-VOD duration match (+20 pts, skipped on episodic/part videos)
    if (!isEpisodicTitle && ytDurationSeconds > 120 && lenSec > 0) {
      const lenRatioDiff = Math.abs(lenSec - ytDurationSeconds) / ytDurationSeconds;
      if (lenRatioDiff <= 0.12) {
        score += 20;
        reasons.push('duration_match');
      }
    }

    // 4) Soft game/category boost ONLY (+10 pts, never penalizes mismatch or Just Chatting)
    const vodGameName = node.game?.name || '';
    const vodGameNorm = normalizeGameName(vodGameName);
    if (ytGameNorm && vodGameNorm && (vodGameNorm === ytGameNorm || vodGameNorm.includes(ytGameNorm) || ytGameNorm.includes(vodGameNorm))) {
      score += 10;
      reasons.push('game_boost');
    } else if (titleSim < 0.3 && vodGameName && !GENERIC_TWITCH_CATEGORIES.has(vodGameNorm)) {
      const gameTitleSim = computeTitleSimilarity(ytTitle, vodGameName);
      if (gameTitleSim >= 0.4) {
        score += Math.min(4, Math.round(gameTitleSim * 5));
        reasons.push('category_title_boost');
      }
    }

    scored.push({
      id: String(node.id),
      title: node.title || `VOD ${node.id}`,
      lengthSeconds: lenSec,
      createdAt: node.createdAt || null,
      broadcastType: node.broadcastType || 'ARCHIVE',
      gameName: node.game?.name || null,
      thumbnailUrl: node.previewThumbnailURL || null,
      channelLogin: channelInfo?.login || twitchLogin,
      channel: channelInfo?.displayName || twitchLogin,
      score: Number(score.toFixed(2)),
      reasons,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return { scored, restrictedCount };
}

export async function findCandidateVods({
  twitchLogin,
  ytUploadDate = null,
  ytDurationSeconds = 0,
  ytTitle = '',
  ytGame = null,
  preferredVodId = null,
  preferredAfterMs = null,
  maxPages = 4,
  windowDays = 45,
}) {
  if (!twitchLogin) {
    return {
      channel: null,
      candidates: [],
      totalScanned: 0,
      restrictedCount: 0,
      usedHighlights: false,
    };
  }

  const uploadMs = ytUploadDate ? Date.parse(ytUploadDate) : NaN;
  const hasUploadMs = Number.isFinite(uploadMs);
  const windowMs = Math.max(7, Number(windowDays) || 45) * 24 * 60 * 60 * 1000;
  const maxCreatedMs = hasUploadMs ? uploadMs + 6 * 60 * 60 * 1000 : null;
  const minCreatedMs = hasUploadMs ? uploadMs - windowMs : null;
  const isEpisodicTitle = /\b(parte?|ep(?:is[oó]dio|isode)?|cap[ií]tulo)\s*#?\d+\b|#\d+\b/i.test(
    ytTitle || ''
  );

  let { channelInfo, items } = await fetchChannelVideoPages(
    twitchLogin,
    'ARCHIVE',
    maxPages,
    minCreatedMs
  );

  let usedHighlights = false;
  const scoringCtx = {
    twitchLogin,
    channelInfo,
    ytDurationSeconds,
    ytTitle,
    ytGame,
    preferredVodId,
    preferredAfterMs,
    uploadMs,
    hasUploadMs,
    maxCreatedMs,
    minCreatedMs,
    isEpisodicTitle,
  };

  let { scored, restrictedCount } = scoreAndFilterCandidates(items, scoringCtx);

  // Fallback to HIGHLIGHTs if no accessible ARCHIVEs matched (e.g. older YouTube videos)
  if (scored.length === 0) {
    const hlResult = await fetchChannelVideoPages(twitchLogin, 'HIGHLIGHT', 2, minCreatedMs);
    if (!channelInfo && hlResult.channelInfo) {
      channelInfo = hlResult.channelInfo;
      scoringCtx.channelInfo = channelInfo;
    }
    if (hlResult.items.length > 0) {
      usedHighlights = true;
      const hlScored = scoreAndFilterCandidates(hlResult.items, scoringCtx);
      scored = hlScored.scored;
      restrictedCount += hlScored.restrictedCount;
      items = items.concat(hlResult.items);
    }
  }

  const chronologicalVods = items
    .filter((node) => node?.id && node.createdAt && Number(node.lengthSeconds) > 0)
    .slice(0, 80)
    .map((node) => ({
      id: String(node.id),
      title: node.title || `VOD ${node.id}`,
      lengthSeconds: Number(node.lengthSeconds) || 0,
      createdAt: node.createdAt,
      channelLogin: channelInfo?.login || twitchLogin,
      channel: channelInfo?.displayName || twitchLogin,
    }));

  return {
    channel: channelInfo,
    candidates: scored.slice(0, 12),
    chronologicalVods,
    totalScanned: items.length,
    restrictedCount,
    usedHighlights,
  };
}
