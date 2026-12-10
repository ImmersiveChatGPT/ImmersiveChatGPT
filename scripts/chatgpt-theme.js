(() => {
  // ChatGPT DOM-dependent features live in /features.
  // This script retains the existing theme and conversation-route bridge.

  if (window === window.top) return;

  let lastReportedColor = "";
  let debounceTimer = null;
  let retryTimer = null;
  let initialColorDetected = false;
  let retryCount = 0;

  // 判断背景是否透明
  function isTransparent(color) {
    return (
      !color ||
      color === "transparent" ||
      color === "rgba(0, 0, 0, 0)"
    );
  }

  // 解析 CSS 颜色
  function resolveColor(value) {
    if (!value) return null;

    const probe = document.createElement("span");
    probe.style.backgroundColor = value;

    if (!probe.style.backgroundColor) {
      return null;
    }

    probe.style.position = "fixed";
    probe.style.visibility = "hidden";

    const parent = document.body || document.documentElement;

    parent.appendChild(probe);

    const color = getComputedStyle(probe).backgroundColor;

    probe.remove();

    return isTransparent(color) ? null : color;
  }

  // 获取 ChatGPT 实际背景色
  function getBackgroundColor() {
    const rootStyle = getComputedStyle(
      document.documentElement
    );

    // 优先读取 ChatGPT 主题变量
    const variables = [
      "--main-surface-primary",
      "--main-surface-background"
    ];

    for (const variable of variables) {
      const value = rootStyle.getPropertyValue(variable).trim();

      if (value) {
        const color = resolveColor(value);

        if (color) return color;
      }
    }

    // 备用方案：读取实际页面元素背景
    const selectors = [
      "main",
      "[data-testid='conversation-panel']",
      "body",
      "html"
    ];

    for (const selector of selectors) {
      const element = document.querySelector(selector);

      if (!element) continue;

      const color = getComputedStyle(element).backgroundColor;

      if (!isTransparent(color)) {
        return color;
      }
    }

    return null;
  }

  // 发送背景色
  function reportBackgroundColor(color) {
    if (!color || color === lastReportedColor) {
      return;
    }

    lastReportedColor = color;

    window.parent.postMessage(
      {
        source: "immersive-chatgpt",
        type: "background-color",
        color: color
      },
      "*"
    );

    console.log(
      "[Immersive ChatGPT] Background:",
      color
    );
  }

  // 首次检测：不等待防抖，立即执行
  function detectInitialColor() {
    if (initialColorDetected) return;

    const color = getBackgroundColor();

    if (color) {
      initialColorDetected = true;

      clearTimeout(retryTimer);

      reportBackgroundColor(color);

      console.log(
        "[Immersive ChatGPT] Initial theme detected immediately."
      );

      return;
    }

    // 如果页面样式还没准备好，每隔 50ms 重试
    if (retryCount < 100) {
      retryCount++;

      retryTimer = setTimeout(
        detectInitialColor,
        50
      );
    }
  }

  // 后续主题变化：300ms 防抖
  function scheduleThemeUpdate() {
    clearTimeout(debounceTimer);

    debounceTimer = setTimeout(() => {
      const color = getBackgroundColor();

      if (color) {
        reportBackgroundColor(color);
      }
    }, 300);
  }

  // 监听页面变化
  const observer = new MutationObserver(() => {
    if (!initialColorDetected) {
      detectInitialColor();
    } else {
      scheduleThemeUpdate();
    }
  });

  observer.observe(document.documentElement, {
    attributes: true,
    subtree: true,
    attributeFilter: [
      "class",
      "style",
      "data-theme"
    ]
  });

  // 立即尝试检测
  detectInitialColor();

  // 页面加载完成时再检查一次
  window.addEventListener("load", () => {
    if (!initialColorDetected) {
      detectInitialColor();
    }
  }, { once: true });

  
  // =====================================
  // ChatGPT Conversation / New-Chat Route Detection
  // =====================================

  let lastReportedChatUrl = "";
  let lastReportedHome = false;

  function reportRoute(type, payload = {}) {
    window.parent.postMessage(
      {
        source: "immersive-chatgpt",
        type,
        ...payload
      },
      "*"
    );
  }

  function detectChatUrl() {
    try {
      const currentUrl = new URL(window.location.href);
      if (currentUrl.hostname !== "chatgpt.com") return;

      const match = currentUrl.pathname.match(
        /^\/c\/([a-zA-Z0-9-]+)\/?$/
      );

      if (match) {
        const chatUrl = `https://chatgpt.com/c/${match[1]}`;
        lastReportedHome = false;

        if (chatUrl === lastReportedChatUrl) return;
        lastReportedChatUrl = chatUrl;

        reportRoute("chat-url", { url: chatUrl });

        console.log(
          "[Immersive ChatGPT] Chat URL detected:",
          chatUrl
        );
        return;
      }

      // Only the canonical ChatGPT home route represents the new-chat
      // state for this feature. Initial home loads are harmless: app.js
      // ignores this event unless it currently tracks a real conversation.
      if (currentUrl.pathname === "/" && !lastReportedHome) {
        lastReportedHome = true;
        lastReportedChatUrl = "";

        reportRoute("chat-home");

        console.log(
          "[Immersive ChatGPT] ChatGPT returned to the new-chat home route."
        );
      }
    } catch (error) {
      console.error(
        "[Immersive ChatGPT] Chat URL detection failed:",
        error
      );
    }
  }

  // Initial route detection.
  detectChatUrl();

  // Browser back/forward navigation.
  window.addEventListener("popstate", detectChatUrl);

  // ChatGPT is an SPA and pushState does not emit popstate.
  // Keep the route watcher lightweight so a brief /c -> / transition is caught.
  const chatUrlDetectionInterval = setInterval(
    detectChatUrl,
    150
  );



})();
