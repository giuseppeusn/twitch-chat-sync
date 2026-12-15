import { LOG_PREFIX, VIDEO_COMMENTS_PERSISTED_HASH } from './constants.js';
import { t, twitchGqlRequest } from './utils.js';

let persistedChatQueryDisabled = false;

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
