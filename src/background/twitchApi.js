import { LOG_PREFIX, VIDEO_COMMENTS_PERSISTED_HASH } from './constants.js';
import { arrayBufferToBase64, t, twitchGqlRequest } from './utils.js';

let persistedChatQueryDisabled = false;

export async function fetchVodMetadataAndStoryboards(vodId) {
  const query = `
    query VideoStoryboardMetadata($id: ID!) {
      video(id: $id) {
        id
        title
        lengthSeconds
        seekPreviewsURL
        animatedPreviewURL
        resourceRestriction {
          type
        }
        owner {
          id
          login
          displayName
        }
      }
    }
  `;

  const gqlResult = await twitchGqlRequest({
    operationName: 'VideoStoryboardMetadata',
    variables: { id: String(vodId) },
    query,
  });

  const video = gqlResult?.data?.video;
  if (!video) {
    const err = new Error(t('bgVodNotFound', [String(vodId)], `VOD "${vodId}" not found on Twitch.`));
    err.code = 'VOD_NOT_FOUND';
    throw err;
  }

  if (!video.seekPreviewsURL) {
    const restrictionType = video.resourceRestriction?.type || '';
    const isSubOnly = restrictionType.toUpperCase().includes('SUB');
    const err = new Error(
      isSubOnly
        ? t('bgVodSubOnly', [], 'This VOD is restricted to subscribers only and cannot be accessed.')
        : t('bgMissingSeekPreviews', [], 'Twitch did not return seekPreviewsURL for this VOD.')
    );
    err.code = isSubOnly ? 'VOD_SUB_ONLY' : 'VOD_NO_STORYBOARDS';
    throw err;
  }

  const specResponse = await fetch(video.seekPreviewsURL);
  if (!specResponse.ok) {
    const err = new Error(
      t('bgStoryboardManifestHttp', [String(specResponse.status)], `Failed to download storyboard manifest (HTTP ${specResponse.status}).`)
    );
    if (specResponse.status === 401 || specResponse.status === 403) {
      err.code = 'VOD_RESTRICTED';
    }
    throw err;
  }

  const specs = await specResponse.json();
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new Error(t('bgStoryboardManifestEmpty', [], 'Storyboard manifest is empty or has an unexpected format.'));
  }

  const validSpecs = specs.filter(
    (s) => Array.isArray(s.images) && s.images.length > 0 && Number(s.count) > 0
  );
  if (validSpecs.length === 0) {
    throw new Error(t('bgNoValidStoryboardTier', [], 'No valid storyboard tier found in manifest.'));
  }

  const sortedSpecs = [...validSpecs].sort((a, b) => {
    const intA = Number(a.interval) || Infinity;
    const intB = Number(b.interval) || Infinity;
    if (intA !== intB) return intA - intB;

    const countA = Number(a.count) || 0;
    const countB = Number(b.count) || 0;
    if (countA !== countB) return countB - countA;

    const lightA = a.images.length <= 12 ? 1 : 0;
    const lightB = b.images.length <= 12 ? 1 : 0;
    if (lightA !== lightB) return lightB - lightA;
    if (lightA && lightB) return (Number(b.width) || 0) - (Number(a.width) || 0);

    return (Number(a.width) || 0) - (Number(b.width) || 0);
  });

  const selectedSpec = sortedSpecs[0];

  const availableTiers = validSpecs.map((s) => ({
    quality: s.quality || 'default',
    width: Number(s.width),
    height: Number(s.height),
    count: Number(s.count),
    interval: Number(s.interval),
    sheets: s.images.length,
  }));

  const baseUrl = video.seekPreviewsURL.substring(
    0,
    video.seekPreviewsURL.lastIndexOf('/') + 1
  );

  const imageUrls = (selectedSpec.images || []).map((imgPath) => {
    if (/^https?:\/\//i.test(imgPath)) {
      return imgPath;
    }
    return `${baseUrl}${imgPath.replace(/^\//, '')}`;
  });

  return {
    vod: {
      id: video.id,
      title: video.title || `VOD ${video.id}`,
      lengthSeconds: Number(video.lengthSeconds) || 0,
      channel: video.owner?.displayName || video.owner?.login || 'Twitch',
      channelLogin: video.owner?.login || null,
      channelId: video.owner?.id || null,
    },
    storyboard: {
      quality: selectedSpec.quality || 'default',
      width: Number(selectedSpec.width),
      height: Number(selectedSpec.height),
      cols: Number(selectedSpec.cols),
      rows: Number(selectedSpec.rows),
      count: Number(selectedSpec.count),
      interval: Number(selectedSpec.interval) || 10,
      imageUrls,
      availableTiers,
    },
  };
}

export async function fetchSpriteBatch(urls) {
  const results = await Promise.all(
    urls.map(async (url) => {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          return { url, error: `HTTP ${res.status}`, dataUrl: null, byteLength: 0 };
        }
        const contentType = res.headers.get('content-type') || 'image/jpeg';
        const buffer = await res.arrayBuffer();
        const base64 = arrayBufferToBase64(buffer);
        return {
          url,
          error: null,
          dataUrl: `data:${contentType};base64,${base64}`,
          byteLength: buffer.byteLength,
        };
      } catch (err) {
        return { url, error: err.message || String(err), dataUrl: null, byteLength: 0 };
      }
    })
  );
  return results;
}

async function fetchChatPageRaw(vodId, offsetSeconds, cursor) {
  const variables = { videoID: String(vodId) };
  if (cursor) {
    variables.cursor = cursor;
  } else {
    variables.contentOffsetSeconds = Math.max(0, Math.floor(offsetSeconds));
  }

  if (!persistedChatQueryDisabled) {
    try {
      const persistedRes = await twitchGqlRequest({
        operationName: 'VideoCommentsByOffsetOrCursor',
        variables,
        extensions: {
          persistedQuery: {
            version: 1,
            sha256Hash: VIDEO_COMMENTS_PERSISTED_HASH,
          },
        },
      });

      const hasPersistedError = persistedRes?.errors?.some((e) =>
        String(e.message || '').includes('PersistedQueryNotFound')
      );

      if (hasPersistedError) {
        persistedChatQueryDisabled = true;
      } else if (persistedRes?.data?.video?.comments) {
        return {
          comments: persistedRes.data.video.comments,
          usedOffsetMode: false,
        };
      }
    } catch (err) {
      if (String(err?.message || '').includes('PersistedQueryNotFound')) {
        persistedChatQueryDisabled = true;
      }
      console.warn(`${LOG_PREFIX} PersistedQuery failed, falling back to inline query:`, err.message);
    }
  }

  const inlineVariables = {
    videoID: String(vodId),
    contentOffsetSeconds: Math.max(0, Math.floor(offsetSeconds || 0)),
  };

  const inlineQuery = `
    query VideoCommentsByOffsetOrCursor($videoID: ID!, $contentOffsetSeconds: Int) {
      video(id: $videoID) {
        comments(contentOffsetSeconds: $contentOffsetSeconds) {
          edges {
            cursor
            node {
              id
              contentOffsetSeconds
              createdAt
              commenter {
                displayName
                login
              }
              message {
                userColor
                userBadges {
                  setID
                  version
                }
                fragments {
                  text
                  emote {
                    emoteID
                  }
                }
              }
            }
          }
          pageInfo {
            hasNextPage
          }
        }
      }
    }
  `;

  const inlineRes = await twitchGqlRequest({
    operationName: 'VideoCommentsByOffsetOrCursor',
    variables: inlineVariables,
    query: inlineQuery,
  });

  return {
    comments: inlineRes?.data?.video?.comments || null,
    usedOffsetMode: true,
  };
}

function isSubscriptionNoticeText(text) {
  if (!text) return false;
  return /^(?:\S+\s+(?:subscribed\s+(?:with\s+Prime|at\s+Tier\s+\d)|gifted\s+a\s+Tier\s+\d+\s+sub|is\s+gifting\s+\d+|converted\s+from\s+a\s+Prime|extended\s+their\s+Tier|continued\s+the\s+Gift\s+Sub|se\s+inscreveu\s+(?:com\s+Prime|no\s+Grupo)|presenteou|está\s+presenteando)|An\s+anonymous\s+(?:user|gifter)\s+gifted|They've\s+subscribed\s+for\s+\d+\s+month)/i.test(
    text.trim()
  );
}

function normalizeCommentNode(edge) {
  const node = edge?.node;
  if (!node || !node.message) return null;

  const rawFragments = Array.isArray(node.message.fragments) ? node.message.fragments : [];
  const fragments = rawFragments.map((f) => ({
    text: f?.text || '',
    emoteId: f?.emote?.emoteID || null,
  }));
  const text = fragments.map((f) => f.text).join('').trim();
  if (!text) return null;

  const rawBadges = Array.isArray(node.message.userBadges) ? node.message.userBadges : [];
  const badges = rawBadges
    .filter((b) => b && b.setID)
    .map((b) => ({
      setID: String(b.setID),
      version: String(b.version ?? ''),
    }));

  const author =
    node.commenter?.displayName || node.commenter?.login || t('anonymousAuthor', [], 'Anonymous');
  const authorLogin = node.commenter?.login || null;

  const createdAtMs = node.createdAt ? Date.parse(node.createdAt) : NaN;

  return {
    id: node.id || `${node.contentOffsetSeconds}-${author}-${text.slice(0, 12)}`,
    offsetSeconds: Number(node.contentOffsetSeconds) || 0,
    createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : null,
    author,
    authorLogin,
    color: node.message.userColor || null,
    badges,
    fragments,
    isSubscription: isSubscriptionNoticeText(text),
    text,
  };
}

function applySubSecondOffsets(messages) {
  const groups = new Map();
  for (const msg of messages) {
    const sec = Math.floor(msg.offsetSeconds);
    let bucket = groups.get(sec);
    if (!bucket) {
      bucket = [];
      groups.set(sec, bucket);
    }
    bucket.push(msg);
  }

  for (const [sec, bucket] of groups.entries()) {
    if (bucket.length <= 1) continue;

    const withTs = bucket.filter((m) => typeof m.createdAtMs === 'number');
    if (withTs.length === bucket.length) {
      bucket.sort((a, b) => a.createdAtMs - b.createdAtMs);
      const minMs = bucket[0].createdAtMs;
      const spanMs = Math.max(1, bucket[bucket.length - 1].createdAtMs - minMs);
      for (let i = 0; i < bucket.length; i++) {
        const rel = spanMs > 1000 ? (i / bucket.length) * 0.96 : ((bucket[i].createdAtMs - minMs) / 1000);
        const frac = Math.min(0.98, Math.max(0, rel)) + (i / bucket.length) * 0.015;
        bucket[i].offsetSeconds = sec + Math.min(0.995, frac);
      }
    } else {
      for (let i = 0; i < bucket.length; i++) {
        bucket[i].offsetSeconds = sec + (i / bucket.length) * 0.96;
      }
    }
  }
}

export async function fetchChatRange({ vodId, startOffset, endOffset, cursor = null, maxPages = 16 }) {
  const messages = [];
  const seenIds = new Set();
  let currentCursor = cursor;
  let currentOffset = Math.max(0, Math.floor(startOffset || 0));
  let hasNextPage = true;
  let pagesFetched = 0;
  let lastOffset = currentOffset;
  let emptySteps = 0;

  while (hasNextPage && pagesFetched < maxPages) {
    const { comments, usedOffsetMode } = await fetchChatPageRaw(
      vodId,
      currentOffset,
      persistedChatQueryDisabled ? null : currentCursor
    );
    pagesFetched += 1;

    if (!comments || !Array.isArray(comments.edges) || comments.edges.length === 0) {
      if (usedOffsetMode && typeof endOffset === 'number' && currentOffset + 60 <= endOffset && emptySteps < 3) {
        emptySteps += 1;
        currentOffset += 60;
        lastOffset = Math.max(lastOffset, currentOffset);
        continue;
      }
      hasNextPage = Boolean(usedOffsetMode);
      break;
    }

    emptySteps = 0;
    let pageMaxOffset = currentOffset;
    let addedOnPage = 0;

    for (const edge of comments.edges) {
      const msg = normalizeCommentNode(edge);
      if (msg) {
        if (msg.offsetSeconds > pageMaxOffset) {
          pageMaxOffset = msg.offsetSeconds;
        }
        if (msg.offsetSeconds > lastOffset) {
          lastOffset = msg.offsetSeconds;
        }
        if (!seenIds.has(msg.id)) {
          seenIds.add(msg.id);
          messages.push(msg);
          addedOnPage += 1;
        }
      }
    }

    if (usedOffsetMode) {
      if (pageMaxOffset > currentOffset && addedOnPage > 0) {
        currentOffset = pageMaxOffset;
      } else {
        currentOffset += addedOnPage === 0 ? 2 : 1;
      }
      currentCursor = null;
      hasNextPage = true;
    } else {
      const lastEdge = comments.edges[comments.edges.length - 1];
      currentCursor = lastEdge?.cursor || null;
      hasNextPage = Boolean(comments.pageInfo?.hasNextPage && currentCursor);
    }

    if (typeof endOffset === 'number' && lastOffset >= endOffset) {
      break;
    }
  }

  applySubSecondOffsets(messages);
  messages.sort((a, b) => a.offsetSeconds - b.offsetSeconds);

  return {
    messages,
    nextCursor: currentCursor,
    hasNextPage,
    lastOffset,
    pagesFetched,
  };
}

export async function fetchHlsRefinementStub({ vodId, coarseOffsetSeconds }) {
  return {
    supported: false,
    vodId,
    offsetSeconds: coarseOffsetSeconds,
    message: t('bgHlsNotEnabled', [], 'HLS refinement is not enabled yet; using storyboard offset.'),
  };
}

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
  const scoreAndFilter = (rawItems) => {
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

      // Hard duration filter (only when YouTube video is > 60s and VOD is noticeably shorter)
      if (!isPreferred && ytDurationSeconds > 60 && lenSec > 0 && lenSec < ytDurationSeconds * 0.8) {
        continue;
      }

      const restrictionType = String(node.resourceRestriction?.type || '').toUpperCase();
      if (restrictionType.includes('SUB')) {
        restrictedCount += 1;
      }

      let score = 0;
      const reasons = [];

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
  };

  let { scored, restrictedCount } = scoreAndFilter(items);

  // Fallback to HIGHLIGHTs if no accessible ARCHIVEs matched (e.g. older YouTube videos)
  if (scored.length === 0) {
    const hlResult = await fetchChannelVideoPages(twitchLogin, 'HIGHLIGHT', 2, minCreatedMs);
    if (!channelInfo && hlResult.channelInfo) {
      channelInfo = hlResult.channelInfo;
    }
    if (hlResult.items.length > 0) {
      usedHighlights = true;
      const hlScored = scoreAndFilter(hlResult.items);
      scored = hlScored.scored;
      restrictedCount += hlScored.restrictedCount;
      items = items.concat(hlResult.items);
    }
  }

  return {
    channel: channelInfo,
    candidates: scored.slice(0, 12),
    totalScanned: items.length,
    restrictedCount,
    usedHighlights,
  };
}
