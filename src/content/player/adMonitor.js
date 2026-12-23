(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});

  function getPlayerContainer() {
    return (
      document.querySelector('#movie_player') ||
      document.querySelector('.html5-video-player')
    );
  }

  function isAdShowing() {
    const playerContainer = getPlayerContainer();
    return Boolean(
      playerContainer &&
        (playerContainer.classList.contains('ad-showing') ||
          playerContainer.classList.contains('ad-interrupting'))
    );
  }

  function parseYoutubeTimestampParam(raw) {
    if (!raw || typeof raw !== 'string') return 0;
    const trimmed = raw.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return Math.max(0, Math.floor(Number(trimmed)));
    }
    const match = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i);
    if (!match) return 0;
    const hours = Number(match[1]) || 0;
    const mins = Number(match[2]) || 0;
    const secs = Number(match[3]) || 0;
    return hours * 3600 + mins * 60 + secs;
  }

  function getUrlTimestampSeconds() {
    try {
      const url = new URL(window.location.href);
      const tParam = url.searchParams.get('t') || url.searchParams.get('start');
      if (tParam) return parseYoutubeTimestampParam(tParam);
      if (url.hash && url.hash.includes('t=')) {
        const m = url.hash.match(/t=([^&]+)/i);
        if (m) return parseYoutubeTimestampParam(m[1]);
      }
    } catch {
      // Ignore malformed URLs.
    }
    return 0;
  }

  function getSafePlaybackTime(videoEl) {
    if (isAdShowing()) {
      return getUrlTimestampSeconds();
    }
    const cur = Number(videoEl?.currentTime);
    return Number.isFinite(cur) && cur >= 0 ? cur : 0;
  }

  function watchAdState(onChange) {
    if (typeof onChange !== 'function') return () => {};
    let lastAdState = isAdShowing();
    let observedEl = getPlayerContainer();

    const notifyIfChanged = () => {
      const next = isAdShowing();
      if (next !== lastAdState) {
        lastAdState = next;
        onChange(next);
      }
    };

    const observer =
      typeof MutationObserver === 'function'
        ? new MutationObserver(notifyIfChanged)
        : null;

    const attachObserver = (el) => {
      if (!observer) return;
      observer.disconnect();
      if (el) {
        observer.observe(el, { attributes: true, attributeFilter: ['class'] });
      }
    };

    attachObserver(observedEl);

    const poll = setInterval(() => {
      const currentEl = getPlayerContainer();
      if (currentEl !== observedEl) {
        observedEl = currentEl;
        attachObserver(observedEl);
      }
      notifyIfChanged();
    }, 300);

    return () => {
      clearInterval(poll);
      if (observer) observer.disconnect();
    };
  }

  function createAdWaiter({ abortId } = {}) {
    let settled = false;
    let resolveFn = null;
    let stopWatch = null;
    let abortPoll = null;

    const finish = (status) => {
      if (settled) return;
      settled = true;
      if (stopWatch) {
        stopWatch();
        stopWatch = null;
      }
      if (abortPoll !== null) {
        clearInterval(abortPoll);
        abortPoll = null;
      }
      if (resolveFn) {
        resolveFn({ status });
        resolveFn = null;
      }
    };

    const promise = new Promise((resolve) => {
      resolveFn = resolve;

      if (abortId !== undefined && TCS.state.syncAbortId !== abortId) {
        finish('aborted');
        return;
      }
      if (!isAdShowing()) {
        finish('ended');
        return;
      }

      stopWatch = watchAdState((adShowing) => {
        if (abortId !== undefined && TCS.state.syncAbortId !== abortId) {
          finish('aborted');
          return;
        }
        if (!adShowing) {
          finish('ended');
        }
      });

      abortPoll = setInterval(() => {
        if (abortId !== undefined && TCS.state.syncAbortId !== abortId) {
          finish('aborted');
          return;
        }
        if (!isAdShowing()) {
          finish('ended');
        }
      }, 250);
    });

    return {
      promise,
      skip: () => finish('skipped'),
      cancel: () => finish('aborted'),
    };
  }

  TCS.adMonitor = {
    isAdShowing,
    getSafePlaybackTime,
    watchAdState,
    createAdWaiter,
  };
})();
