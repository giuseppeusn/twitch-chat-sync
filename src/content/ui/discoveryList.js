(() => {
  "use strict";

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { t } = TCS.i18n;
  const { formatTimestamp, buildTwitchTimestampUrl } = TCS.utils;

  function formatShortDate(isoStr) {
    if (!isoStr) return "";
    const ms = Date.parse(isoStr);
    if (!Number.isFinite(ms)) return "";
    try {
      return new Date(ms).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
    } catch {
      return "";
    }
  }

  function buildDiscoveryRow(cand, videoEl) {
    const row = document.createElement("div");
    row.className = "tcs-discovery-row";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tcs-discovery-item";
    btn.title = cand.title || `VOD ${cand.id}`;

    const titleEl = document.createElement("span");
    titleEl.className = "tcs-discovery-item-title";
    titleEl.textContent = cand.title || `VOD ${cand.id}`;

    const metaEl = document.createElement("span");
    metaEl.className = "tcs-discovery-item-meta";
    const metaNodes = [];

    const shortDate = formatShortDate(cand.createdAt);
    if (shortDate) {
      const dateEl = document.createElement("span");
      dateEl.textContent = shortDate;
      metaNodes.push(dateEl);
    }

    if (cand.lengthSeconds > 0) {
      const durEl = document.createElement("span");
      durEl.textContent = formatTimestamp(cand.lengthSeconds);
      metaNodes.push(durEl);
    }

    const resolveVodUrl = () => {
      if (Number.isFinite(cand.offset)) {
        const ytTime =
          videoEl && Number.isFinite(videoEl.currentTime)
            ? videoEl.currentTime
            : 0;
        const targetSec = Math.max(0, Math.floor(cand.offset + ytTime));
        return {
          url: buildTwitchTimestampUrl(cand.id, targetSec),
          targetSec,
        };
      }
      return {
        url: `https://www.twitch.tv/videos/${encodeURIComponent(cand.id)}`,
        targetSec: null,
      };
    };

    const initialTarget = resolveVodUrl();
    let offsetTextNode = null;

    if (initialTarget.targetSec !== null) {
      const offsetEl = document.createElement("span");
      offsetEl.className = "tcs-discovery-offset";
      offsetEl.innerHTML = `<svg class="tcs-discovery-clock-icon" viewBox="0 0 16 16" width="11" height="11" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.6V8l2.2 1.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      offsetTextNode = document.createTextNode(
        formatTimestamp(initialTarget.targetSec),
      );
      offsetEl.append(offsetTextNode);
      metaNodes.push(offsetEl);
    }

    if (
      typeof cand.confidence === "number" &&
      Number.isFinite(cand.confidence)
    ) {
      const pct = Math.round(cand.confidence);
      const matchEl = document.createElement("span");
      const tierClass =
        pct >= 50
          ? "tcs-match-high"
          : pct >= 25
            ? "tcs-match-med"
            : "tcs-match-low";
      matchEl.className = `tcs-discovery-match ${tierClass}`;
      matchEl.textContent = `${pct}%`;
      metaNodes.push(matchEl);
    }

    metaNodes.forEach((node, idx) => {
      if (idx > 0) {
        const sep = document.createElement("span");
        sep.className = "tcs-discovery-sep";
        sep.setAttribute("aria-hidden", "true");
        sep.textContent = "•";
        metaEl.append(sep);
      }
      metaEl.append(node);
    });

    btn.append(titleEl, metaEl);
    btn.addEventListener("click", () => {
      TCS.actions.selectDiscoveredVod(cand.id);
    });

    const openLink = document.createElement("a");
    openLink.className = "tcs-discovery-open-btn";
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    openLink.href = initialTarget.url;
    openLink.title =
      initialTarget.targetSec !== null
        ? t(
            "openTwitchTimestampTitle",
            [formatTimestamp(initialTarget.targetSec)],
            `Open VOD on Twitch at ${formatTimestamp(initialTarget.targetSec)}`,
          )
        : t("discoveryOpenVodTitle", [], "Open VOD on Twitch");
    openLink.setAttribute("aria-label", openLink.title);
    openLink.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true"><path d="M6.5 3.5H3.75A1.25 1.25 0 0 0 2.5 4.75v7.5A1.25 1.25 0 0 0 3.75 13.5h7.5a1.25 1.25 0 0 0 1.25-1.25V9.5M9.5 2.5h4m0 0v4m0-4L7.5 8.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    const syncLinkTimestamp = () => {
      const latest = resolveVodUrl();
      openLink.href = latest.url;
      if (latest.targetSec !== null) {
        const tsLabel = formatTimestamp(latest.targetSec);
        if (offsetTextNode) offsetTextNode.textContent = tsLabel;
        openLink.title = t(
          "openTwitchTimestampTitle",
          [tsLabel],
          `Open VOD on Twitch at ${tsLabel}`,
        );
        openLink.setAttribute("aria-label", openLink.title);
      }
    };
    openLink.addEventListener("pointerenter", syncLinkTimestamp);
    openLink.addEventListener("click", (e) => {
      e.stopPropagation();
      syncLinkTimestamp();
    });

    row.append(btn, openLink);
    return row;
  }

  function setDiscoveryCandidates(candidates) {
    const state = TCS.state;
    state.discoveryCandidates = Array.isArray(candidates) ? candidates : [];
    const listEl = state.ui?.discoveryList;
    if (!listEl) return;

    listEl.innerHTML = "";
    if (state.discoveryCandidates.length === 0) {
      listEl.classList.add("hidden");
      return;
    }

    const header = document.createElement("div");
    header.className = "tcs-discovery-header";
    const titleSpan = document.createElement("span");
    titleSpan.textContent = t(
      "discoverySuggestionsHeader",
      [],
      "Suggested VODs (click to sync):",
    );
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "tcs-discovery-close";
    closeBtn.title = t("closeLabel", [], "Close");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => setDiscoveryCandidates([]));
    header.append(titleSpan, closeBtn);
    listEl.appendChild(header);

    const videoEl = document.querySelector("video.html5-main-video");
    for (const cand of state.discoveryCandidates) {
      listEl.appendChild(buildDiscoveryRow(cand, videoEl));
    }

    listEl.classList.remove("hidden");
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.discoveryList = {
    setDiscoveryCandidates,
  };
})();
