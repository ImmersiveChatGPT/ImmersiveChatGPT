(() => {
  const GLOBAL_KEY = "__IMMERSIVE_CHATGPT_SIDEBAR_MASK_V3__";
  if (window[GLOBAL_KEY]) return;
  window[GLOBAL_KEY] = true;

  const SETTINGS_KEY = "immersiveChatGPT.floatingSettings";
  const OVERLAY_ID = "immersive-chatgpt-sidebar-overlay";
  const STYLE_ID = "immersive-chatgpt-sidebar-overlay-style";
  const LEGACY_STYLE_ID = "immersive-chatgpt-sidebar-mask-style";
  const LEGACY_HOVER_ZONE_ID = "immersive-chatgpt-sidebar-hover-zone";
  const LEGACY_CLASSES = ["ic-chatgpt-sidebar-hidden", "ic-chatgpt-sidebar-visible"];

  let enabled = false;
  let sidebar = null;
  let overlay = null;
  let hideTimer = null;
  let refreshFrame = 0;
  let resizeObserver = null;
  let documentObserver = null;
  let sidebarObserver = null;
  let colorProbe = null;

  function getSidebar() {
    return document.querySelector('aside[data-app-shell-left-panel-appearance]') ||
      document.querySelector('aside.app-shell-left-panel') ||
      document.querySelector('#app-shell-sidebar')?.closest('aside') ||
      null;
  }

  function resolveColor(value) {
    if (!value) return null;

    // Reuse one hidden probe so resolving CSS variables does not repeatedly
    // add/remove DOM nodes or disturb the document observer.
    if (!colorProbe || !colorProbe.isConnected) {
      colorProbe = document.createElement("span");
      colorProbe.dataset.icColorProbe = "true";
      colorProbe.setAttribute("aria-hidden", "true");
      colorProbe.style.cssText = "position:fixed!important;left:-10000px!important;top:-10000px!important;width:0!important;height:0!important;visibility:hidden!important;pointer-events:none!important;contain:strict!important";
      (document.body || document.documentElement).appendChild(colorProbe);
    }

    colorProbe.style.backgroundColor = value;
    const color = getComputedStyle(colorProbe).backgroundColor;
    if (!color || color === "transparent") return null;

    const rgba = color.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/i);
    if (rgba && Number(rgba[1]) === 0) return null;
    return color;
  }

  function getChatGPTBackground() {
    // Always resolve against the current computed theme. ChatGPT can change
    // appearance while keeping the same sidebar DOM node alive.
    const root = document.documentElement;
    const body = document.body || root;
    const sidebarElement = getSidebar();
    const targets = [
      sidebarElement,
      root,
      body,
      document.querySelector("#root"),
      document.querySelector("#app"),
      document.querySelector("main")
    ].filter(Boolean);
    const variables = [
      "--sidebar-surface-primary",
      "--main-surface-primary",
      "--main-surface-background",
      "--surface-primary",
      "--background",
      "--bg-primary"
    ];

    for (const variable of variables) {
      for (const target of targets) {
        const value = getComputedStyle(target).getPropertyValue(variable).trim();
        const color = resolveColor(value);
        if (color) return color;
      }
    }

    for (const target of targets) {
      const color = resolveColor(getComputedStyle(target).backgroundColor);
      if (color) return color;
    }

    return "rgb(33, 33, 33)";
  }

  function removeLegacyImplementation() {
    document.getElementById(LEGACY_STYLE_ID)?.remove();
    document.getElementById(LEGACY_HOVER_ZONE_ID)?.remove();
    document.documentElement?.classList.remove("ic-chatgpt-sidebar-masked");
    document.querySelectorAll("aside").forEach(element => {
      LEGACY_CLASSES.forEach(className => element.classList.remove(className));
      delete element.dataset.icSidebarMaskListeners;
    });
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      #${OVERLAY_ID} {
        position: fixed !important;
        box-sizing: border-box !important;
        z-index: 2147483000 !important;
        opacity: 1;
        pointer-events: auto;
        border: 0 !important;
        margin: 0 !important;
        padding: 0 !important;
        overflow: hidden !important;
        transition: opacity 260ms cubic-bezier(.22, 1, .36, 1) !important;
        will-change: opacity;
        cursor: default !important;
        user-select: none !important;
      }
      #${OVERLAY_ID}.ic-sidebar-overlay-revealed {
        opacity: 0;
        pointer-events: none;
      }
      @media (prefers-reduced-motion: reduce) {
        #${OVERLAY_ID} { transition-duration: 0ms !important; }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureOverlay() {
    if (!document.documentElement) return null;
    ensureStyle();

    if (!overlay || !overlay.isConnected) {
      overlay = document.createElement("div");
      overlay.id = OVERLAY_ID;
      overlay.setAttribute("aria-hidden", "true");
      overlay.addEventListener("pointerenter", revealSidebar);
      document.documentElement.appendChild(overlay);
    }
    return overlay;
  }

  function showOverlay() {
    if (!overlay) return;
    overlay.classList.remove("ic-sidebar-overlay-revealed");
    overlay.style.pointerEvents = "auto";
  }

  function revealSidebar() {
    if (!enabled || !overlay) return;
    clearTimeout(hideTimer);
    overlay.classList.add("ic-sidebar-overlay-revealed");
    overlay.style.pointerEvents = "none";
  }

  function scheduleHide() {
    if (!enabled) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!enabled) return;
      showOverlay();
      updateOverlayGeometry();
    }, 170);
  }

  function attachSidebarListeners(target) {
    if (!target || target.dataset.icSidebarOverlayListenersV3 === "true") return;
    target.dataset.icSidebarOverlayListenersV3 = "true";

    target.addEventListener("pointerenter", () => {
      clearTimeout(hideTimer);
      revealSidebar();
    });

    target.addEventListener("pointerleave", scheduleHide);
  }

  function observeSidebar(target) {
    sidebarObserver?.disconnect();
    resizeObserver?.disconnect();

    sidebarObserver = null;
    resizeObserver = null;

    if (!target) return;

    attachSidebarListeners(target);

    sidebarObserver = new MutationObserver(() => {
      scheduleRefresh();
    });
    sidebarObserver.observe(target, {
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-hidden", "data-app-shell-left-panel-appearance"]
    });

    resizeObserver = new ResizeObserver(() => {
      updateOverlayGeometry();
    });
    resizeObserver.observe(target);
  }

  function updateOverlayGeometry() {
    if (!enabled) return;

    const target = getSidebar();
    if (!target) {
      if (sidebar) observeSidebar(null);
      sidebar = null;
      if (overlay) overlay.style.display = "none";
      return;
    }

    if (target !== sidebar) {
      sidebar = target;
      observeSidebar(target);
      showOverlay();
    }

    const mask = ensureOverlay();
    if (!mask) return;

    const rect = target.getBoundingClientRect();
    const nextStyles = {
      display: rect.width > 0 && rect.height > 0 ? "block" : "none",
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      backgroundColor: getChatGPTBackground()
    };

    for (const [property, value] of Object.entries(nextStyles)) {
      if (mask.style[property] !== value) mask.style[property] = value;
    }

  }

  function scheduleRefresh() {
    if (!enabled || refreshFrame) return;

    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      if (!enabled) return;

      const previousOverlay = overlay;
      const previousConnected = Boolean(previousOverlay?.isConnected);
      const nextSidebar = getSidebar();

      if (nextSidebar !== sidebar) {
        sidebar = nextSidebar;
        observeSidebar(nextSidebar);
        showOverlay();
      }

      ensureOverlay();
      if (!previousConnected) showOverlay();
      updateOverlayGeometry();
    });
  }

  function setupObservers() {
    const target = getSidebar();
    sidebar = target || null;
    observeSidebar(target);

    if (!documentObserver && document.documentElement) {
      documentObserver = new MutationObserver(records => {
        const relevant = records.some(record => {
          const target = record.target;
          const targetElement = target?.nodeType === Node.ELEMENT_NODE
            ? target
            : target?.parentElement;

          if (target === overlay || overlay?.contains(target)) return false;
          if (targetElement?.id === STYLE_ID || targetElement?.hasAttribute?.("data-ic-color-probe")) return false;

          if (record.type === "childList") {
            const changedNodes = [...record.addedNodes, ...record.removedNodes];
            if (changedNodes.length && changedNodes.every(node =>
              node.nodeType === Node.ELEMENT_NODE && node.hasAttribute("data-ic-color-probe")
            )) return false;
          }
          return true;
        });
        if (relevant) scheduleRefresh();
      });

      // Theme controls may update a class/data attribute on html, body, main,
      // or an app-shell ancestor. Observe those changes across the document.
      documentObserver.observe(document.documentElement, {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "data-theme", "data-color-scheme", "data-app-theme"]
      });
    }
  }

  function stopObservers() {
    documentObserver?.disconnect();
    sidebarObserver?.disconnect();
    resizeObserver?.disconnect();
    documentObserver = null;
    sidebarObserver = null;
    resizeObserver = null;
    if (refreshFrame) cancelAnimationFrame(refreshFrame);
    refreshFrame = 0;
  }

  function applySetting(value) {
    enabled = value === true;
    clearTimeout(hideTimer);
    removeLegacyImplementation();

    if (!enabled) {
      overlay?.remove();
      overlay = null;
      sidebar = null;
      document.getElementById(STYLE_ID)?.remove();
      stopObservers();
      colorProbe?.remove();
      colorProbe = null;
      return;
    }

    setupObservers();
    ensureOverlay();
    showOverlay();
    updateOverlayGeometry();
  }

  async function loadSetting() {
    try {
      const stored = await chrome.storage.local.get(SETTINGS_KEY);
      applySetting(stored[SETTINGS_KEY]?.hideChatGPTSidebar === true);
    } catch (error) {
      console.warn("[Immersive ChatGPT] Sidebar overlay settings unavailable:", error);
    }
  }

  loadSetting();

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[SETTINGS_KEY]) return;
    applySetting(changes[SETTINGS_KEY].newValue?.hideChatGPTSidebar === true);
  });

  window.addEventListener("resize", scheduleRefresh, { passive: true });
  window.addEventListener("scroll", scheduleRefresh, { passive: true, capture: true });

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", scheduleRefresh, { passive: true });
    window.visualViewport.addEventListener("scroll", scheduleRefresh, { passive: true });
  }

  console.log("[Immersive ChatGPT] Sidebar Mask V3 module ready.");
})();
