(() => {
  "use strict";

  const TCS = (globalThis.TCS = globalThis.TCS || {});
  const {
    FULLSCREEN_MIN_WIDTH,
    FULLSCREEN_MIN_HEIGHT,
    FULLSCREEN_DEFAULT_WIDTH,
    FULLSCREEN_DEFAULT_HEIGHT,
  } = TCS.constants;
  const { saveSettings } = TCS.storage;

  function hexToRgb(hex) {
    const clean = String(hex || "").replace("#", "");
    if (clean.length !== 6) return { r: 24, g: 24, b: 27 };
    const num = parseInt(clean, 16);
    if (!Number.isFinite(num)) return { r: 24, g: 24, b: 27 };
    return {
      r: (num >> 16) & 255,
      g: (num >> 8) & 255,
      b: num & 255,
    };
  }

  function clampFullscreenRect(rect) {
    const vw = Math.max(FULLSCREEN_MIN_WIDTH, window.innerWidth || 1280);
    const vh = Math.max(FULLSCREEN_MIN_HEIGHT, window.innerHeight || 720);
    const width = Math.min(
      vw,
      Math.max(FULLSCREEN_MIN_WIDTH, Math.round(rect.width)),
    );
    const height = Math.min(
      vh,
      Math.max(FULLSCREEN_MIN_HEIGHT, Math.round(rect.height)),
    );
    const left = Math.min(
      Math.max(0, Math.round(rect.left)),
      Math.max(0, vw - width),
    );
    const top = Math.min(
      Math.max(0, Math.round(rect.top)),
      Math.max(0, vh - height),
    );
    return { left, top, width, height };
  }

  function getDefaultFullscreenRect() {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const width = Math.min(FULLSCREEN_DEFAULT_WIDTH, vw);
    const height = Math.min(
      FULLSCREEN_DEFAULT_HEIGHT,
      Math.max(FULLSCREEN_MIN_HEIGHT, vh - 80),
    );
    return clampFullscreenRect({
      left: vw - width - 24,
      top: 24,
      width,
      height,
    });
  }

  function applyFullscreenRect(rectOverride) {
    const state = TCS.state;
    if (!state.ui || !state.ui.root) return null;
    const root = state.ui.root;
    if (!root.classList.contains("tcs-fullscreen-floating")) return null;

    const rect = clampFullscreenRect(
      rectOverride ||
        state.settings.fullscreenRect ||
        getDefaultFullscreenRect(),
    );
    root.style.left = `${rect.left}px`;
    root.style.top = `${rect.top}px`;
    root.style.width = `${rect.width}px`;
    if (root.classList.contains("tcs-collapsed")) {
      root.style.height = "";
    } else {
      root.style.height = `${rect.height}px`;
    }
    return rect;
  }

  function clearFullscreenInlineStyles() {
    const state = TCS.state;
    if (!state.ui || !state.ui.root) return;
    const root = state.ui.root;
    root.style.left = "";
    root.style.top = "";
    root.style.width = "";
  }

  function computeResizedRect(startRect, dir, dx, dy, vw, vh) {
    let left = startRect.left;
    let top = startRect.top;
    let width = startRect.width;
    let height = startRect.height;

    if (dir.includes("e")) {
      const right = Math.min(
        vw,
        Math.max(
          left + FULLSCREEN_MIN_WIDTH,
          startRect.left + startRect.width + dx,
        ),
      );
      width = right - left;
    }
    if (dir.includes("s")) {
      const bottom = Math.min(
        vh,
        Math.max(
          top + FULLSCREEN_MIN_HEIGHT,
          startRect.top + startRect.height + dy,
        ),
      );
      height = bottom - top;
    }
    if (dir.includes("w")) {
      const right = startRect.left + startRect.width;
      left = Math.max(
        0,
        Math.min(right - FULLSCREEN_MIN_WIDTH, startRect.left + dx),
      );
      width = right - left;
    }
    if (dir.includes("n")) {
      const bottom = startRect.top + startRect.height;
      top = Math.max(
        0,
        Math.min(bottom - FULLSCREEN_MIN_HEIGHT, startRect.top + dy),
      );
      height = bottom - top;
    }

    return clampFullscreenRect({ left, top, width, height });
  }

  function bindHeaderDrag(ui) {
    const state = TCS.state;
    const { root, header } = ui;

    header.addEventListener("pointerdown", (e) => {
      if (!root.classList.contains("tcs-fullscreen-floating")) return;
      if (e.button !== 0) return;
      if (e.target.closest("button, input, a")) return;

      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const startY = e.clientY;
      const startRect = clampFullscreenRect(
        state.settings.fullscreenRect || getDefaultFullscreenRect(),
      );
      let currentRect = startRect;
      root.classList.add("tcs-dragging");

      const onMove = (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        currentRect = clampFullscreenRect({
          ...startRect,
          left: startRect.left + dx,
          top: startRect.top + dy,
        });
        applyFullscreenRect(currentRect);
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        root.classList.remove("tcs-dragging");
        state.settings.fullscreenRect = currentRect;
        saveSettings(state.settings);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  }

  function bindResizeHandles(ui) {
    const state = TCS.state;
    const { root, resizeHandles } = ui;

    resizeHandles.forEach((handle) => {
      handle.addEventListener("pointerdown", (e) => {
        if (!root.classList.contains("tcs-fullscreen-floating")) return;
        if (e.button !== 0) return;

        e.preventDefault();
        e.stopPropagation();

        const dir = handle.dataset.dir || "";
        const startX = e.clientX;
        const startY = e.clientY;
        const startRect = clampFullscreenRect(
          state.settings.fullscreenRect || getDefaultFullscreenRect(),
        );
        let currentRect = startRect;
        root.classList.add("tcs-resizing");

        const vw = Math.max(FULLSCREEN_MIN_WIDTH, window.innerWidth || 1280);
        const vh = Math.max(FULLSCREEN_MIN_HEIGHT, window.innerHeight || 720);

        const onMove = (moveEvent) => {
          currentRect = computeResizedRect(
            startRect,
            dir,
            moveEvent.clientX - startX,
            moveEvent.clientY - startY,
            vw,
            vh,
          );
          applyFullscreenRect(currentRect);
        };

        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          root.classList.remove("tcs-resizing");
          state.settings.fullscreenRect = currentRect;
          saveSettings(state.settings);
          if (state.isSynced && !state.isAutoScrollPaused) {
            TCS.chat.renderer.scheduleScrollToBottom();
          }
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });
    });
  }

  function bindFullscreenInteractions(ui) {
    const { root } = ui;
    root.addEventListener("dblclick", (e) => {
      e.stopPropagation();
    });
    for (const evtName of ["click", "mousedown", "pointerdown"]) {
      root.addEventListener(evtName, (e) => {
        if (root.classList.contains("tcs-fullscreen-floating")) {
          e.stopPropagation();
        }
      });
    }
    bindHeaderDrag(ui);
    bindResizeHandles(ui);
  }

  TCS.ui = TCS.ui || {};
  TCS.ui.fullscreen = {
    hexToRgb,
    clampFullscreenRect,
    getDefaultFullscreenRect,
    applyFullscreenRect,
    clearFullscreenInlineStyles,
    bindFullscreenInteractions,
  };
})();
