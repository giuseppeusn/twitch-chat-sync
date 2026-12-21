(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    SIG_GRID_W,
    SIG_GRID_H,
    TARGET_CAPTURE_SECOND,
    MAX_SAMPLE_FRAMES,
    EDGE_CROP_RATIO,
    VIDEO_SAMPLE_W,
    VIDEO_SAMPLE_H,
  } = TCS.constants;
  const { t } = TCS.i18n;
  const { computeFrameSignature, computeSignatureFromRgba } =
    TCS.sync.signature;

  function waitForSeekAndFrame(videoEl, targetTime, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(
            new Error(
              t(
                'errorSeekTimeout',
                [],
                'Timed out waiting for YouTube player to load frame at 00:05.'
              )
            )
          );
        }
      }, timeoutMs);

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        if (typeof videoEl.requestVideoFrameCallback === 'function') {
          let rvfcDone = false;
          const fallback = setTimeout(() => {
            if (!rvfcDone) {
              rvfcDone = true;
              resolve();
            }
          }, 180);
          videoEl.requestVideoFrameCallback(() => {
            if (!rvfcDone) {
              rvfcDone = true;
              clearTimeout(fallback);
              resolve();
            }
          });
        } else {
          setTimeout(() => requestAnimationFrame(() => resolve()), 120);
        }
      };

      const onSeeked = () => {
        if (videoEl.readyState >= 2) {
          finish();
        } else {
          videoEl.addEventListener('loadeddata', finish, { once: true });
          videoEl.addEventListener('canplay', finish, { once: true });
          videoEl.addEventListener('canplaythrough', finish, { once: true });
        }
      };

      const cleanup = () => {
        videoEl.removeEventListener('seeked', onSeeked);
        videoEl.removeEventListener('loadeddata', finish);
        videoEl.removeEventListener('canplay', finish);
        videoEl.removeEventListener('canplaythrough', finish);
      };

      if (!videoEl.isConnected) {
        reject(new Error('Video element disconnected.'));
        return;
      }

      if (
        Math.abs(videoEl.currentTime - targetTime) < 0.2 &&
        videoEl.readyState >= 2
      ) {
        finish();
        return;
      }

      videoEl.addEventListener('seeked', onSeeked, { once: true });
      videoEl.currentTime = targetTime;
    });
  }

  function drawCroppedToHashCanvas(ctx, source, sx, sy, sw, sh, dstW, dstH) {
    const padX = sw * EDGE_CROP_RATIO;
    const padY = sh * EDGE_CROP_RATIO;
    ctx.drawImage(
      source,
      sx + padX,
      sy + padY,
      Math.max(1, sw - padX * 2),
      Math.max(1, sh - padY * 2),
      0,
      0,
      dstW,
      dstH
    );
  }

  async function captureYoutubeTargetFrames(videoEl, effectiveInterval) {
    if (isAdShowing()) {
      throw new Error(
        t(
          'errorAdShowing',
          [],
          'An ad is playing on YouTube. Wait or skip the ad and try again.'
        )
      );
    }

    if (!videoEl || videoEl.readyState < 1 || !videoEl.videoWidth) {
      throw new Error(
        t('errorPlayerNotReady', [], 'YouTube video player is not ready yet.')
      );
    }

    const originalTime = videoEl.currentTime;
    const wasPaused = videoEl.paused;
    const duration = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;

    const baseTime =
      duration > 0 && duration < TARGET_CAPTURE_SECOND + 1
        ? Math.max(0, duration / 2)
        : TARGET_CAPTURE_SECOND;

    const maxSpan = Math.max(
      0,
      Math.min(effectiveInterval * 1.05, duration - baseTime - 2)
    );
    const sampleCount =
      maxSpan < 10
        ? 1
        : Math.min(MAX_SAMPLE_FRAMES, Math.max(3, Math.ceil(maxSpan / 12) + 1));

    const sampleTimes = [];
    if (sampleCount === 1) {
      sampleTimes.push(baseTime);
    } else {
      const step = maxSpan / (sampleCount - 1);
      for (let i = 0; i < sampleCount; i++) {
        sampleTimes.push(Math.round((baseTime + i * step) * 10) / 10);
      }
    }

    if (!wasPaused) {
      videoEl.pause();
    }

    const canvas = document.createElement('canvas');
    canvas.width = SIG_GRID_W;
    canvas.height = SIG_GRID_H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const frames = [];
    try {
      for (const timePoint of sampleTimes) {
        await waitForSeekAndFrame(videoEl, timePoint);
        drawCroppedToHashCanvas(
          ctx,
          videoEl,
          0,
          0,
          videoEl.videoWidth,
          videoEl.videoHeight,
          canvas.width,
          canvas.height
        );
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const sig = computeFrameSignature(imageData);
        frames.push({ captureTime: timePoint, sig });
      }
    } finally {
      videoEl.currentTime = originalTime;
      if (!wasPaused) {
        videoEl.play().catch(() => {});
      }
    }

    const nonBlack = frames.filter((f) => f.sig.avgLum >= 8);
    return nonBlack.length > 0 ? nonBlack : frames;
  }

  function captureVideoFrameSignature(ctx, videoEl) {
    ctx.drawImage(videoEl, 0, 0, VIDEO_SAMPLE_W, VIDEO_SAMPLE_H);
    const pixels = ctx.getImageData(0, 0, VIDEO_SAMPLE_W, VIDEO_SAMPLE_H).data;
    return computeSignatureFromRgba(
      pixels,
      VIDEO_SAMPLE_W,
      VIDEO_SAMPLE_H,
      0,
      0,
      VIDEO_SAMPLE_W,
      VIDEO_SAMPLE_H
    );
  }

  function isAdShowing() {
    if (TCS.adMonitor?.isAdShowing) {
      return TCS.adMonitor.isAdShowing();
    }
    const playerContainer = document.querySelector('.html5-video-player');
    return Boolean(
      playerContainer &&
        (playerContainer.classList.contains('ad-showing') ||
          playerContainer.classList.contains('ad-interrupting'))
    );
  }

  function resolveActiveVideoEl(videoEl) {
    if (videoEl && videoEl.isConnected) return videoEl;
    return document.querySelector('video.html5-main-video') || videoEl || null;
  }

  function waitForVideoMetadataReady(videoEl, abortId, timeoutMs = 6000) {
    const inspect = (allowMetadataOnly = false) => {
      if (TCS.state.syncAbortId !== abortId) {
        return { status: 'aborted' };
      }
      if (isAdShowing()) {
        return { status: 'ad-showing' };
      }
      const el = resolveActiveVideoEl(videoEl);
      const duration = Number.isFinite(el?.duration) ? el.duration : 0;
      const minReadyState = allowMetadataOnly ? 1 : 2;
      if (el && el.readyState >= minReadyState && el.videoWidth > 0 && duration > 0) {
        if (duration < 15) {
          return { status: 'video-too-short', videoEl: el };
        }
        return { status: 'ready', videoEl: el };
      }
      return { status: 'pending', videoEl: el };
    };

    const initial = inspect(false);
    if (initial.status !== 'pending') {
      return Promise.resolve(initial);
    }

    return new Promise((resolve) => {
      let settled = false;
      let listenedEl = initial.videoEl;
      const events = [
        'loadedmetadata',
        'loadeddata',
        'canplay',
        'canplaythrough',
        'durationchange',
        'resize',
      ];

      const detach = (el) => {
        if (!el) return;
        for (const ev of events) {
          el.removeEventListener(ev, check);
        }
      };

      const attach = (el) => {
        if (!el) return;
        for (const ev of events) {
          el.addEventListener(ev, check);
        }
      };

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(poll);
        detach(listenedEl);
        resolve(result);
      };

      const check = () => {
        const res = inspect();
        if (res.status !== 'pending') {
          finish(res);
          return;
        }
        if (res.videoEl !== listenedEl) {
          detach(listenedEl);
          listenedEl = res.videoEl;
          attach(listenedEl);
        }
      };

      attach(listenedEl);
      const poll = setInterval(check, 150);
      const timer = setTimeout(() => {
        const res = inspect(true);
        if (res.status === 'pending') {
          const el = res.videoEl;
          const diag = el
            ? `rs=${el.readyState},w=${el.videoWidth},d=${Number.isFinite(el.duration) ? Math.round(el.duration) : el.duration},p=${el.paused}`
            : 'no-el';
          finish({
            status: `video-not-ready(${diag})`,
            videoEl: el,
          });
        } else {
          finish(res);
        }
      }, timeoutMs);
    });
  }

  TCS.sync = TCS.sync || {};
  TCS.sync.videoSampler = {
    waitForSeekAndFrame,
    drawCroppedToHashCanvas,
    captureYoutubeTargetFrames,
    captureVideoFrameSignature,
    isAdShowing,
    resolveActiveVideoEl,
    waitForVideoMetadataReady,
  };
})();
