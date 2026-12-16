(() => {
  "use strict";

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const { PLAYER_OVERLAY_ID } = TCS.constants;

  let alertTimerId = null;
  let alertTimerRemainingMs = 0;
  let alertTimerStartedAt = 0;

  function setStatus(kind, text) {
    const state = TCS.state;
    if (!state.ui) return;
    const effectiveKind =
      kind === "synced" &&
      state.activeAlertKey &&
      state.activeAlertType !== "info"
        ? "warn"
        : kind;
    state.ui.statusDot.className = `tcs-status-dot tcs-dot-${effectiveKind}`;
    state.ui.statusText.textContent = text;

    if (state.isSyncing && kind === "loading") {
      const overlayStatus = document.querySelector(
        `#${PLAYER_OVERLAY_ID} .tcs-overlay-status`,
      );
      if (overlayStatus) overlayStatus.textContent = text;
    }
  }

  function clearAlertTimer() {
    if (alertTimerId !== null) {
      clearTimeout(alertTimerId);
      alertTimerId = null;
    }
    alertTimerRemainingMs = 0;
    alertTimerStartedAt = 0;
    const bar = TCS.state.ui?.alertTimerBar;
    if (bar) {
      bar.style.animation = "none";
      bar.style.animationPlayState = "running";
    }
  }

  function scheduleAlertAutoClose(delayMs) {
    clearAlertTimer();
    if (!delayMs || delayMs <= 0) return;
    const bar = TCS.state.ui?.alertTimerBar;
    alertTimerRemainingMs = delayMs;
    alertTimerStartedAt = Date.now();
    if (bar) {
      bar.style.animation = "none";
      void bar.offsetWidth;
      bar.style.animation = `tcs-alert-countdown ${delayMs}ms linear forwards`;
      bar.style.animationPlayState = "running";
    }
    alertTimerId = setTimeout(() => {
      alertTimerId = null;
      alertTimerRemainingMs = 0;
      const state = TCS.state;
      if (state.activeAlertKey) {
        state.dismissedAlertKey = state.activeAlertKey;
      }
      setAlert(null, "", { force: true });
    }, delayMs);
  }

  function setAlert(key, text, options = {}) {
    const state = TCS.state;
    if (!state.ui?.alertBanner || !state.ui?.alertText) return;
    const {
      type = "warn",
      link = null,
      actionButton = null,
      autoCloseMs = 0,
      force = false,
    } = options;

    if (!key || !text) {
      if (!force && state.activeAlertType === "info") {
        return;
      }
      clearAlertTimer();
      state.activeAlertKey = null;
      state.activeAlertType = null;
      state.ui.alertBanner.classList.add("hidden");
      state.ui.alertBanner.classList.remove(
        "tcs-alert-info",
        "tcs-alert-error",
        "tcs-alert-has-timer",
      );
      state.ui.alertText.textContent = "";
      delete state.ui.alertText.dataset.alertBaseText;
      if (state.ui.statusDot && state.isSynced && !state.isSyncing) {
        state.ui.statusDot.className = "tcs-status-dot tcs-dot-synced";
      }
      return;
    }

    if (state.dismissedAlertKey === key) return;
    if (
      state.activeAlertKey === key &&
      state.activeAlertType === type &&
      state.ui.alertText.dataset.alertBaseText === text &&
      !link &&
      !actionButton
    ) {
      return;
    }

    clearAlertTimer();
    state.activeAlertKey = key;
    state.activeAlertType = type;

    state.ui.alertText.textContent = "";
    state.ui.alertText.dataset.alertBaseText = text;
    state.ui.alertText.appendChild(document.createTextNode(text));

    if (link?.href || (actionButton?.text && typeof actionButton.onClick === "function")) {
      const actionsWrap = document.createElement("div");
      actionsWrap.className = "tcs-alert-actions";

      if (link?.href && link?.text) {
        const anchor = document.createElement("a");
        anchor.className = "tcs-alert-link tcs-alert-action-primary";
        anchor.href = link.href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        anchor.textContent = link.text;
        actionsWrap.appendChild(anchor);
      }

      if (actionButton?.text && typeof actionButton.onClick === "function") {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tcs-alert-action-btn";
        btn.textContent = actionButton.text;
        btn.addEventListener("click", () => actionButton.onClick(btn));
        actionsWrap.appendChild(btn);
      }

      state.ui.alertText.appendChild(actionsWrap);
    }

    state.ui.alertBanner.classList.toggle("tcs-alert-info", type === "info");
    state.ui.alertBanner.classList.toggle("tcs-alert-error", type === "error");
    const hasTimer = Number(autoCloseMs) > 0;
    state.ui.alertBanner.classList.toggle("tcs-alert-has-timer", hasTimer);
    state.ui.alertBanner.classList.remove("hidden");

    if (hasTimer) {
      scheduleAlertAutoClose(Number(autoCloseMs));
    }

    if (state.ui.statusDot && state.isSynced && !state.isSyncing) {
      state.ui.statusDot.className =
        type === "info"
          ? "tcs-status-dot tcs-dot-synced"
          : "tcs-status-dot tcs-dot-warn";
    }
  }

  function setProgress(percent) {
    const state = TCS.state;
    if (!state.ui) return;
    const clamped = Math.max(0, Math.min(100, percent));
    state.ui.progressBar.style.width = `${clamped}%`;
    state.ui.progressBar.style.opacity =
      clamped > 0 && clamped < 100 ? "1" : "0";

    if (state.isSyncing) {
      const overlayBar = document.querySelector(
        `#${PLAYER_OVERLAY_ID} .tcs-overlay-progress-bar`,
      );
      if (overlayBar) overlayBar.style.width = `${clamped}%`;
    }
  }

  function bindAlertListeners(ui) {
    const state = TCS.state;

    ui.alertCloseBtn.addEventListener("click", () => {
      state.dismissedAlertKey = state.activeAlertKey;
      setAlert(null, "", { force: true });
    });

    ui.alertBanner.addEventListener("mouseenter", () => {
      if (alertTimerId === null) return;
      clearTimeout(alertTimerId);
      alertTimerId = null;
      alertTimerRemainingMs = Math.max(
        0,
        alertTimerRemainingMs - (Date.now() - alertTimerStartedAt),
      );
      if (ui.alertTimerBar) {
        ui.alertTimerBar.style.animationPlayState = "paused";
      }
    });

    ui.alertBanner.addEventListener("mouseleave", () => {
      if (
        alertTimerId !== null ||
        alertTimerRemainingMs <= 0 ||
        ui.alertBanner.classList.contains("hidden")
      ) {
        return;
      }
      alertTimerStartedAt = Date.now();
      if (ui.alertTimerBar) {
        ui.alertTimerBar.style.animationPlayState = "running";
      }
      alertTimerId = setTimeout(() => {
        alertTimerId = null;
        alertTimerRemainingMs = 0;
        if (state.activeAlertKey) {
          state.dismissedAlertKey = state.activeAlertKey;
        }
        setAlert(null, "", { force: true });
      }, alertTimerRemainingMs);
    });
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.alerts = {
    setStatus,
    setAlert,
    setProgress,
    bindAlertListeners,
  };
})();
