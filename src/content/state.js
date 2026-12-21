(() => {
  'use strict';

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const initialSettings = TCS.storage.loadSettings();

  TCS.state = {
    currentYoutubeId: null,
    vodId: null,
    vodMeta: null,
    isSyncing: false,
    isDiscovering: false,
    hasAttemptedDiscovery: false,
    syncAbortId: 0,
    onSyncAbort: null,
    isSynced: false,
    isPanelVisible: false,
    autoSyncedYoutubeId: null,
    autoSequenceCheckedYoutubeId: null,
    pendingAutoDiscovery: false,
    discoveryCandidates: [],
    lastDiscoveryCandidates: [],
    currentYtContext: null,
    lastSyncedSession: TCS.storage.getLastSyncedSession(),

    calculatedOffset: 0,
    syncSegments: [],
    manualAdjustment: 0,
    matchConfidence: 0,
    lastSyncDiagnostics: null,
    lastDiscoveryDiagnostics: null,
    reportedTriggerKeys: new Set(),

    chatMessages: [],
    chatMessageIds: new Set(),
    vodChatCache: {},
    chatCursor: null,
    chatCursorOffset: 0,
    chatHasNextPage: false,
    loadedChatRanges: [],
    pendingChatSeekTime: null,
    isFetchingChat: false,
    isContextInvalidated: false,
    chatPrefetchRetryAfter: 0,
    chatPrefetchFailCount: 0,
    chatEndedOffset: null,
    activeAlertKey: null,
    activeAlertType: null,
    dismissedAlertKey: null,

    badgesMap: {},
    emotesMap: {},
    settings: initialSettings,

    lastRenderedIndex: -1,
    isAutoScrollPaused: false,
    lastProgrammaticScrollAt: 0,
    scrollRafId: null,
    renderRafId: null,
    lastRenderTickAt: 0,

    videoEl: null,
    boundTimeUpdate: null,
    boundSeeked: null,
    boundPlay: null,
    boundPause: null,
    boundAdObserverCleanup: null,
    playerResizeObserver: null,
    ui: null,
  };
})();
