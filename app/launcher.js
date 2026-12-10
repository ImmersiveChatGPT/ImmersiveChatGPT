
(() => {
  const params = new URLSearchParams(location.search);
  const tabId = Number(params.get("tabId"));
  const list = document.getElementById("website-list");
  const empty = document.getElementById("empty-state");
  const linkButton = document.getElementById("link-chat");
  const status = document.getElementById("status");
  let currentConversationId = null;
  let busy = false;

  function setStatus(message) {
    status.textContent = message || "";
  }

  function setBusy(value) {
    busy = value;
    linkButton.disabled = value;
    linkButton.style.opacity = value ? ".55" : "1";
  }

  function render(websites) {
    list.replaceChildren();
    const items = (websites || []).slice(0, 5);
    if (!items.length) {
      list.hidden = true;
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    list.hidden = false;
    list.style.setProperty("--site-count", String(items.length));

    for (const site of items) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "website-card";
      button.setAttribute("aria-label", `Open ${site.label}`);
      const mark = document.createElement("span");
      mark.className = "site-mark";
      mark.textContent = (site.label || site.websiteKey || "?").trim().charAt(0).toUpperCase();
      const copy = document.createElement("span");
      copy.className = "site-copy";
      const name = document.createElement("span");
      name.className = "site-name";
      name.textContent = site.label || site.websiteKey;
      const path = document.createElement("span");
      path.className = "site-path";
      path.textContent = site.pathLabel || site.websiteKey;
      const chevron = document.createElement("span");
      chevron.className = "chevron";
      chevron.textContent = "›";
      copy.append(name, path);
      button.append(mark, copy, chevron);
      button.addEventListener("click", () => openWebsite(site.websiteKey, button));
      list.append(button);
    }
  }

  async function load() {
    try {
      const saved = await chrome.storage.local.get("immersiveChatGPT.floatingSettings");
      const darkMode = saved["immersiveChatGPT.floatingSettings"]?.darkMode === true;
      document.documentElement.dataset.theme = darkMode ? "dark" : "light";
    } catch {
      document.documentElement.dataset.theme = "light";
    }

    if (!Number.isInteger(tabId) || tabId < 0) {
      setStatus("This tab could not be identified. Close and reopen the panel.");
      return;
    }
    try {
      const result = await chrome.runtime.sendMessage({
        type: "GET_CHAT_LAUNCHER_STATE",
        tabId
      });
      if (!result?.success) throw new Error(result?.error || "Could not load linked websites.");
      currentConversationId = result.conversationId || null;
      render(result.websites || []);
    } catch (error) {
      setStatus(error.message || "Could not load linked websites.");
    }
  }

  async function openWebsite(websiteKey, button) {
    if (busy) return;
    busy = true;
    button.style.opacity = ".55";
    setStatus("Opening website…");
    try {
      const result = await chrome.runtime.sendMessage({
        type: "OPEN_LINKED_WEBSITE",
        tabId,
        websiteKey,
        conversationId: currentConversationId
      });
      if (!result?.success) {
        const messages = {
          "chat-changed": "The ChatGPT conversation changed. Reopen the launcher.",
          "binding-changed": "This website is no longer linked to this chat. Refresh the panel."
        };
        throw new Error(messages[result?.reason] || result?.error || "Could not open this website.");
      }
    } catch (error) {
      setStatus(error.message || "Could not open this website.");
      button.style.opacity = "1";
      busy = false;
    }
  }

  linkButton.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    setStatus("Preparing this conversation…");
    try {
      const result = await chrome.runtime.sendMessage({
        type: "LINK_CURRENT_CHAT_TO_WEBSITE",
        tabId
      });
      if (!result?.success) {
        const messages = {
          "already-linked": "This conversation already has linked websites. Reopen the panel.",
          "not-a-chatgpt-conversation": "Open a ChatGPT conversation first."
        };
        throw new Error(messages[result?.reason] || result?.error || "Could not prepare this conversation.");
      }
      setStatus("Ready. Open a website in this tab to link it to this chat.");
    } catch (error) {
      setStatus(error.message || "Could not prepare this conversation.");
      setBusy(false);
    }
  });

  load();
})();
