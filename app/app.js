(() => {
  const STORAGE_KEY = "immersiveChatGPT.lastBackgroundColor";
  const DEFAULT_CHAT_URL = "https://chatgpt.com/";
  const root = document.documentElement;

  const params = new URLSearchParams(window.location.search);
  const tabIdValue = params.get("tabId");
  const tabId = tabIdValue === null ? null : Number(tabIdValue);
  let currentWebsiteKey = null;
  let currentConversationId = null;
  let replacementStartInFlight = false;
  let sessionResolutionRevision = 0;

  function getSafeChatUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.hostname !== "chatgpt.com") {
        return DEFAULT_CHAT_URL;
      }
      return url.href;
    } catch {
      return DEFAULT_CHAT_URL;
    }
  }

  function isValidConversationUrl(value) {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.hostname === "chatgpt.com" &&
        /^\/c\/[a-zA-Z0-9-]+\/?$/.test(url.pathname)
      );
    } catch {
      return false;
    }
  }


  /* =====================================
     1. Restore Last Background Color
  ===================================== */

  function getSavedColor() {
    try {
      const color = localStorage.getItem(STORAGE_KEY);
      if (color && CSS.supports("background-color", color)) {
        return color;
      }
    } catch (error) {
      console.error("[Immersive ChatGPT] Theme read error:", error);
    }

    return "#ffffff";
  }

  root.style.setProperty("--startup-bg", getSavedColor());


  /* =====================================
     2. Receive ChatGPT iframe Messages
  ===================================== */

  window.addEventListener("message", async event => {
    const frame = document.getElementById("chatgpt-frame");
    const cover = document.getElementById("loading-cover");

    if (!frame || event.source !== frame.contentWindow) return;
    if (event.origin !== "https://chatgpt.com") return;

    const data = event.data;
    if (!data || data.source !== "immersive-chatgpt") return;

    if (data.type === "background-color") {
      const color = data.color;
      if (typeof color !== "string" || !CSS.supports("background-color", color)) {
        return;
      }

      root.style.setProperty("--startup-bg", color);

      try {
        if (localStorage.getItem(STORAGE_KEY) !== color) {
          localStorage.setItem(STORAGE_KEY, color);
        }
      } catch (error) {
        console.error("[Immersive ChatGPT] Theme save error:", error);
      }

      if (cover) cover.classList.add("is-hidden");
      return;
    }

    if (data.type === "chat-url") {
      const chatUrl = getSafeChatUrl(data.url);
      if (!isValidConversationUrl(chatUrl)) return;
      if (!Number.isInteger(tabId) || tabId < 0) return;

      console.log("[Immersive ChatGPT] Received Chat URL:", chatUrl);

      try {
        const result = await chrome.runtime.sendMessage({
          type: "CHATGPT_URL_CAPTURED",
          tabId,
          url: chatUrl
        });

        if (!result?.success) {
          console.error(
            "[Immersive ChatGPT] Chat URL was not registered:",
            result?.error || "Unknown background error"
          );
          return;
        }

        if (result.redirectedToWinner && result.chatUrl) {
          console.log(
            "[Immersive ChatGPT] Switching to the winning website conversation:",
            result.conversationId
          );
          frame.src = getSafeChatUrl(result.chatUrl);
          currentConversationId = result.conversationId;
        }
        currentConversationId = result.conversationId || currentConversationId;
        if (result.websiteKey !== undefined) {
          currentWebsiteKey = result.websiteKey;
        }
      } catch (error) {
        console.error("[Immersive ChatGPT] Chat URL message failed:", error);
      }
      return;
    }

    // ChatGPT navigated from a real /c/{id} conversation to its native
    // new-chat home route. The app does not replace the iframe: ChatGPT
    // already displays its own native new-chat page.
    if (data.type === "chat-home") {
      if (!currentConversationId || replacementStartInFlight) return;
      if (!Number.isInteger(tabId) || tabId < 0) return;

      const previousConversationId = currentConversationId;
      replacementStartInFlight = true;

      chrome.runtime.sendMessage({
        type: "CHATGPT_NEW_CHAT_STARTED",
        tabId,
        previousConversationId
      }).then(result => {
        if (!result?.success) {
          console.error(
            "[Immersive ChatGPT] New-chat start was not registered:",
            result?.reason || result?.error || "Unknown background error"
          );
          return;
        }

        currentConversationId = null;
        if (result.websiteKey !== undefined) {
          currentWebsiteKey = result.websiteKey;
        }

        console.log("[Immersive ChatGPT] New-chat replacement is pending:", {
          tabId,
          previousConversationId,
          websiteKey: currentWebsiteKey
        });
      }).catch(error => {
        console.error("[Immersive ChatGPT] New-chat start message failed:", error);
      }).finally(() => {
        replacementStartInFlight = false;
      });
    }
  });


  /* =====================================
     3. Receive Background Relationship Updates
  ===================================== */

  chrome.runtime.onMessage.addListener(message => {
    if (!message || typeof message.type !== "string") return;

    if (message.type === "TAB_WEBSITE_CONTEXT_CHANGED") {
      if (message.tabId === tabId) {
        currentWebsiteKey = message.websiteKey || null;
      }
      return;
    }

    if (message.type === "GLOBAL_WORKSPACE_PENDING") {
      if (message.tabId !== tabId) return;
      sessionResolutionRevision += 1;
      currentConversationId = null;
      currentWebsiteKey = null;
      const frame = document.getElementById("chatgpt-frame");
      if (frame && frame.src !== DEFAULT_CHAT_URL) frame.src = DEFAULT_CHAT_URL;
      console.log("[Immersive ChatGPT] Global workspace is awaiting its replacement conversation:", {
        tabId,
        previousConversationId: message.previousConversationId || null
      });
      return;
    }

    if (message.type === "TAB_SESSION_RESOLVED") {
      if (message.tabId !== tabId) return;
      sessionResolutionRevision += 1;
      if (typeof message.chatUrl !== "string" || !isValidConversationUrl(message.chatUrl)) return;

      const frame = document.getElementById("chatgpt-frame");
      if (!frame) return;

      currentWebsiteKey = message.websiteKey || null;
      currentConversationId = message.conversationId || null;
      frame.src = getSafeChatUrl(message.chatUrl);
      console.log("[Immersive ChatGPT] Current Tab attached to website session:", {
        tabId,
        websiteKey: currentWebsiteKey,
        conversationId: currentConversationId,
        role: message.role
      });
      return;
    }

    if (message.type !== "WEBSITE_SESSION_WINNER") return;
    if (!currentWebsiteKey || message.websiteKey !== currentWebsiteKey) return;
    if (message.ownerTabId === tabId) return;
    if (typeof message.chatUrl !== "string" || !isValidConversationUrl(message.chatUrl)) return;
    if (message.conversationId === currentConversationId) return;

    // Ask Background whether this Tab is unassigned / pending replacement.
    // Existing Tabs already using another GPT deliberately remain unchanged.
    chrome.runtime.sendMessage({
      type: "ADOPT_WEBSITE_SESSION",
      tabId,
      websiteKey: message.websiteKey,
      conversationId: message.conversationId
    }).then(result => {
      if (!result?.success || !result.switchToWinner) return;

      const frame = document.getElementById("chatgpt-frame");
      if (!frame) return;

      console.log(
        "[Immersive ChatGPT] Applying winning website conversation:",
        message.conversationId
      );

      currentConversationId = message.conversationId;
      currentWebsiteKey = message.websiteKey;
      frame.src = getSafeChatUrl(message.chatUrl);
    }).catch(error => {
      console.error("[Immersive ChatGPT] Winner adoption failed:", error);
    });
  });


  /* =====================================
     4. Load GPT Selected By Background
  ===================================== */

  async function initializeChatGPT() {
    const frame = document.getElementById("chatgpt-frame");
    if (!frame) return;

    if (!Number.isInteger(tabId) || tabId < 0) {
      console.error("[Immersive ChatGPT] Missing or invalid tabId in panel URL.");
      frame.src = DEFAULT_CHAT_URL;
      return;
    }

    try {
      const requestRevision = sessionResolutionRevision;
      const state = await chrome.runtime.sendMessage({
        type: "GET_INITIAL_CHAT_STATE",
        tabId
      });

      // A cross-Tab synchronization can arrive while the initial lookup is
      // pending. Never let the older lookup overwrite that newer resolution.
      if (requestRevision !== sessionResolutionRevision) return;

      if (!state?.success) {
        throw new Error(state?.error || "Background did not return a chat state.");
      }

      const chatUrl = getSafeChatUrl(state.chatUrl || DEFAULT_CHAT_URL);
      currentWebsiteKey = state.websiteKey || null;
      currentConversationId = state.conversationId || null;

      console.log("[Immersive ChatGPT] Initialized:", {
        tabId,
        websiteKey: state.websiteKey,
        conversationId: state.conversationId,
        role: state.role,
        status: state.status,
        pendingReplacement: state.pendingReplacement === true,
        chatUrl
      });

      frame.src = chatUrl;
    } catch (error) {
      console.error("[Immersive ChatGPT] Initial chat lookup failed:", error);
      frame.src = DEFAULT_CHAT_URL;
    }
  }


  /* =====================================
     4. Initialize
  ===================================== */

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeChatGPT, { once: true });
  } else {
    initializeChatGPT();
  }
})();
