import { arrayBufferToBase64, fetchWithRetry, t, twitchGqlRequest } from './utils.js';

export async function fetchVodMetadataAndStoryboards(vodId) {
  const query = `
    query VideoStoryboardMetadata($id: ID!) {
      video(id: $id) {
        id
        title
        lengthSeconds
        createdAt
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
        ? t(
            'bgMissingSeekPreviewsSubHint',
            [],
            'Twitch did not return storyboards for this VOD. It may still be processing, unavailable, or restricted.'
          )
        : t('bgMissingSeekPreviews', [], 'Twitch did not return seekPreviewsURL for this VOD.')
    );
    err.code = 'VOD_NO_STORYBOARDS';
    throw err;
  }

  const specResponse = await fetchWithRetry(video.seekPreviewsURL);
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
      createdAt: video.createdAt || null,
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
        const res = await fetchWithRetry(url);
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

export async function fetchHlsRefinementStub({ vodId, coarseOffsetSeconds }) {
  return {
    supported: false,
    vodId,
    offsetSeconds: coarseOffsetSeconds,
    message: t('bgHlsNotEnabled', [], 'HLS refinement is not enabled yet; using storyboard offset.'),
  };
}
