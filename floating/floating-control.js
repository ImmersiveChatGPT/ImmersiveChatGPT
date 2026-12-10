(() => {
  // The background script pings this content script before injecting it.
  // Do not use a permanent window flag here: after an extension reload, an
  // old flag can survive while its Chrome API context has been invalidated.

  const SETTINGS_KEY = "immersiveChatGPT.floatingSettings";
  const CONFIG = Object.freeze({
    // The panel width is derived from the page viewport height.
    panelWidthViewportHeightRatio: 0.39,
    minPanelWidth: 286,
    maxPanelWidth: 430,
    topOffsetWidthRatio: 0.045,
    rightOffsetWidthRatio: 0.045,
    backdropBlurPx: 6,
    backdropSaturate: 1.15,
    backdropDimOpacity: 0.42,
    // Update this single value to change the future one-time purchase price.
    oneTimePriceUsd: 120,
    promptLimit: 5
  });

  function formatOneTimePrice() {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    }).format(CONFIG.oneTimePriceUsd);
  }

  const DEFAULT_SETTINGS = Object.freeze({
    hideChatGPTSidebar: false,
    backgroundBlur: true,
    darkMode: false,
    prompts: []
  });

  const ICONS = {
    plus: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.7"/><path d="M12 8v8M8 12h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m14.2 5.2 4.6 4.6M4.5 19.5l4-.9L19 8.1a2.1 2.1 0 0 0-3-3L5.5 15.5l-1 4Z" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4.5 7h15M9 7V4.8h6V7m3 0-.8 12.2H6.8L6 7m4 4v5m4-5v5" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  let settings = { ...DEFAULT_SETTINGS, prompts: [] };
  let root = null;
  let backdrop = null;
  let panel = null;
  let handlersAttachedRoot = null;
  let globalHandlersAttached = false;
  let promptList = null;
  let promptCount = null;
  let addButton = null;
  let editingPromptId = null;
  let editorOpen = false;
  let editorDraft = "";
  let promptFeedbackTimer = null;
  let activePromptFeedbackId = null;
  let copyRequestVersion = 0;

  function normalizeSettings(value) {
    const hasSavedSettings = Boolean(value && typeof value === "object");
    const source = hasSavedSettings ? value : {};
    const prompts = Array.isArray(source.prompts)
      ? source.prompts.slice(0, CONFIG.promptLimit).map(item => ({
          id: typeof item?.id === "string" ? item.id : crypto.randomUUID(),
          text: typeof item?.text === "string" ? item.text.slice(0, 12000) : ""
        })).filter(item => item.text.trim())
      : [];

    // New installs receive DEFAULT_SETTINGS. Existing saved preferences keep
    // their previous interpretation, including legacy defaults for missing keys.
    return {
      hideChatGPTSidebar: hasSavedSettings
        ? source.hideChatGPTSidebar === true
        : DEFAULT_SETTINGS.hideChatGPTSidebar,
      backgroundBlur: hasSavedSettings
        ? source.backgroundBlur !== false
        : DEFAULT_SETTINGS.backgroundBlur,
      darkMode: hasSavedSettings
        ? source.darkMode !== false
        : DEFAULT_SETTINGS.darkMode,
      prompts
    };
  }

  async function loadSettings() {
    try {
      const stored = await chrome.storage.local.get(SETTINGS_KEY);
      settings = normalizeSettings(stored[SETTINGS_KEY]);
      // Normalize and rewrite only supported preferences. This also removes
      // obsolete fields left by older builds without naming retired features.
      if (stored[SETTINGS_KEY] && Object.keys(stored[SETTINGS_KEY]).some(key => !(key in settings))) {
        await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
      }
      if (root) render();
    } catch (error) {
      console.warn("[Immersive ChatGPT] Floating settings read failed:", error);
    }
  }

  function isInvalidatedExtensionContext(error) {
    return /extension context invalidated|context invalidated/i.test(
      String(error?.message || error || "")
    );
  }

  async function saveSettings() {
    try {
      await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
      return true;
    } catch (error) {
      // This can happen briefly when Chrome reloads/updates the extension
      // while the old page content-script instance is still on screen. The
      // old instance cannot write anymore; the next toolbar activation
      // reinjects a fresh instance which reloads the last persisted settings.
      if (isInvalidatedExtensionContext(error)) {
        console.info("[Immersive ChatGPT] Extension was reloaded. Reopen the control center to reconnect it.");
        return false;
      }
      console.error("[Immersive ChatGPT] Floating settings save failed:", error);
      return false;
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function createUI() {
    // A previous injection or an SPA page transition may leave the UI DOM
    // behind while this content-script instance has no live references.
    const existingRoot = document.getElementById("ic-floating-root");
    if (existingRoot?.isConnected) {
      root = existingRoot;
      backdrop = root.querySelector("#ic-floating-backdrop");
      panel = root.querySelector("#ic-floating-panel");
      promptList = root.querySelector("#ic-prompts-list");
      promptCount = root.querySelector("#ic-prompt-count");
      addButton = root.querySelector('[data-action="add-prompt"]');

      if (backdrop && panel && promptList && promptCount && addButton) {
        if (handlersAttachedRoot !== root) {
          root.addEventListener("click", handleClick);
          root.addEventListener("input", handleInput);
          handlersAttachedRoot = root;
        }
        if (!globalHandlersAttached) {
          document.addEventListener("click", handleOutsideClick, true);
          document.addEventListener("keydown", handleKeydown);
          window.addEventListener("resize", updatePanelGeometry, { passive: true });
          globalHandlersAttached = true;
        }
        return;
      }

      existingRoot.remove();
    }

    // Remove incomplete orphan nodes from an interrupted previous mount.
    document.getElementById("ic-floating-backdrop")?.remove();
    document.getElementById("ic-floating-panel")?.remove();

    root = document.createElement("div");
    root.id = "ic-floating-root";
    root.innerHTML = `
      <div id="ic-floating-backdrop" aria-hidden="true"></div>
      <section id="ic-floating-panel" role="region" aria-label="Immersive ChatGPT settings" aria-modal="false">
        <div class="ic-page-inner">
          <header class="ic-header">
            <div class="ic-header-title">Immersive ChatGPT</div>
          </header>

          <section class="ic-group" aria-label="Preferences">
            <div class="ic-setting-row">
              <div class="ic-setting-copy"><div class="ic-setting-label">Hide ChatGPT Sidebar</div></div>
              <button class="ic-switch" type="button" role="switch" data-setting="hideChatGPTSidebar" aria-label="Hide ChatGPT Sidebar" aria-checked="false"></button>
            </div>
            <div class="ic-setting-row">
              <div class="ic-setting-copy"><div class="ic-setting-label">Background Blur</div></div>
              <button class="ic-switch" type="button" role="switch" data-setting="backgroundBlur" aria-label="Background Blur" aria-checked="true"></button>
            </div>
            <div class="ic-setting-row">
              <div class="ic-setting-copy"><div class="ic-setting-label">Dark</div></div>
              <button class="ic-switch" type="button" role="switch" data-setting="darkMode" aria-label="Dark" aria-checked="true"></button>
            </div>
          </section>
          <p class="ic-footnote">Your preferences are saved on this device.</p>

          <div class="ic-prompts-heading">
            <div class="ic-section-title">Prompts</div>
            <button class="ic-add-prompt" type="button" data-action="add-prompt">${ICONS.plus}<span>Add</span></button>
          </div>
          <section class="ic-group" id="ic-prompts-list" aria-label="Saved prompts"></section>
          <div class="ic-limit-note" id="ic-prompt-count">0 / 5</div>

          <footer class="ic-trial-offer" aria-label="Free trial and future pricing">
            <div class="ic-trial-label">FREE TRIAL</div>
            <p class="ic-trial-copy">After the trial, pay <strong>${formatOneTimePrice()}</strong> as a one-time fee to unlock permanent use, ongoing maintenance, and future updates.</p>
          </footer>
        </div>
      </section>
    `;

    document.documentElement.appendChild(root);
    backdrop = root.querySelector("#ic-floating-backdrop");
    panel = root.querySelector("#ic-floating-panel");
    promptList = root.querySelector("#ic-prompts-list");
    promptCount = root.querySelector("#ic-prompt-count");
    addButton = root.querySelector('[data-action="add-prompt"]');

    root.addEventListener("click", handleClick);
    root.addEventListener("input", handleInput);
    handlersAttachedRoot = root;
    // Clicks outside the floating panel close it, but are never cancelled.
    // The underlying website receives the original click normally.
    if (!globalHandlersAttached) {
      document.addEventListener("click", handleOutsideClick, true);
      document.addEventListener("keydown", handleKeydown);
      window.addEventListener("resize", updatePanelGeometry, { passive: true });
      globalHandlersAttached = true;
    }
    render();
    updatePanelGeometry();
  }

  function updatePanelGeometry() {
    if (!panel || !backdrop) return;
    const viewportHeight = Math.max(320, window.innerHeight || 800);
    const viewportWidth = Math.max(280, window.innerWidth || 800);
    const width = Math.max(
      Math.min(CONFIG.minPanelWidth, viewportWidth - 24),
      Math.min(
        viewportHeight * CONFIG.panelWidthViewportHeightRatio,
        CONFIG.maxPanelWidth,
        viewportWidth - 24
      )
    );
    const scale = width / 360;
    const top = width * CONFIG.topOffsetWidthRatio;
    const right = width * CONFIG.rightOffsetWidthRatio;

    panel.style.setProperty("--ic-panel-width", `${width}px`);
    panel.style.setProperty("--ic-scale", String(scale));
    panel.style.setProperty("--ic-top", `${top}px`);
    panel.style.setProperty("--ic-right", `${right}px`);
    backdrop.style.setProperty("--ic-blur", settings.backgroundBlur ? `${CONFIG.backdropBlurPx}px` : "0px");
    backdrop.style.setProperty("--ic-saturate", settings.backgroundBlur ? String(CONFIG.backdropSaturate) : "1");
    backdrop.style.setProperty("--ic-dim", String(CONFIG.backdropDimOpacity));
  }

  function renderPromptEditor() {
    const textareaValue = escapeHtml(editorDraft);
    return `
      <div class="ic-prompt-editor-inline" data-inline-editor="true">
        <textarea class="ic-editor-textarea" id="ic-prompt-text" maxlength="12000" placeholder="Write a prompt or a note…">${textareaValue}</textarea>
        <div class="ic-editor-actions">
          <button class="ic-editor-button" type="button" data-action="cancel-edit">Cancel</button>
          <button class="ic-editor-button ic-primary" type="button" data-action="save-prompt">Save</button>
        </div>
      </div>
    `;
  }

  function renderPromptList() {
    const rows = settings.prompts.map(prompt => {
      const rowIsBeingEdited = editorOpen && editingPromptId === prompt.id;
      if (rowIsBeingEdited) return renderPromptEditor();

      return `
        <div class="ic-prompt-row" data-prompt-row="${escapeHtml(prompt.id)}">
          <button class="ic-prompt-copy" type="button" data-action="copy-prompt" data-id="${escapeHtml(prompt.id)}" aria-label="Copy prompt">
            <span class="ic-prompt-preview" data-prompt-preview="${escapeHtml(prompt.id)}">${escapeHtml(String(prompt.text).replace(/\s+/g, " ").trim())}</span>
          </button>
          <button class="ic-icon-button" type="button" data-action="edit-prompt" data-id="${escapeHtml(prompt.id)}" aria-label="Edit prompt">${ICONS.edit}</button>
          <button class="ic-icon-button ic-delete-button" type="button" data-action="delete-prompt" data-id="${escapeHtml(prompt.id)}" aria-label="Delete prompt">${ICONS.trash}</button>
        </div>
      `;
    }).join("");

    if (editorOpen && !editingPromptId) {
      promptList.innerHTML = `${renderPromptEditor()}${rows}`;
      return;
    }

    if (!settings.prompts.length && !editorOpen) {
      promptList.innerHTML = '<div class="ic-empty-prompts">Add up to five prompts or notes. Select any saved item to copy its full text.</div>';
      return;
    }

    promptList.innerHTML = rows;
  }

  function render() {
    if (!root?.isConnected || !panel || !promptList || !promptCount || !addButton) return;
    panel.classList.toggle("ic-light", !settings.darkMode);
    panel.style.setProperty("--ic-page", settings.darkMode ? "#151517" : "#f2f2f7");
    panel.style.setProperty("--ic-card", settings.darkMode ? "#1c1c1e" : "#ffffff");
    panel.style.setProperty("--ic-primary", settings.darkMode ? "#f5f5f7" : "#000000");
    panel.style.setProperty("--ic-secondary", "#8e8e93");
    panel.style.setProperty("--ic-separator", settings.darkMode ? "#38383a" : "#d1d1d6");
    panel.style.setProperty("--ic-green", settings.darkMode ? "#30d158" : "#34c759");

    root.querySelectorAll("[data-setting]").forEach(button => {
      const key = button.dataset.setting;
      button.setAttribute("aria-checked", settings[key] ? "true" : "false");
    });

    promptCount.textContent = `${settings.prompts.length} / ${CONFIG.promptLimit}`;
    addButton.disabled = settings.prompts.length >= CONFIG.promptLimit;
    renderPromptList();
    updatePanelGeometry();
  }

  function openUI() {
    if (!root?.isConnected || !backdrop?.isConnected || !panel?.isConnected) {
      createUI();
    }
    if (!root || !backdrop || !panel) {
      console.error("[Immersive ChatGPT] Floating UI could not mount its required elements.");
      return;
    }

    render();
    updatePanelGeometry();
    backdrop.classList.add("ic-visible");
    panel.classList.add("ic-visible");
    backdrop.setAttribute("aria-hidden", "false");
    panel.setAttribute("aria-hidden", "false");
  }

  function closeUI() {
    if (!root?.isConnected || !backdrop?.isConnected || !panel?.isConnected) {
      const existingRoot = document.getElementById("ic-floating-root");
      if (existingRoot) {
        root = existingRoot;
        backdrop = root.querySelector("#ic-floating-backdrop");
        panel = root.querySelector("#ic-floating-panel");
      }
    }
    if (!backdrop || !panel) return;

    editorOpen = false;
    editingPromptId = null;
    editorDraft = "";
    backdrop.classList.remove("ic-visible");
    panel.classList.remove("ic-visible");
    backdrop.setAttribute("aria-hidden", "true");
    panel.setAttribute("aria-hidden", "true");
  }

  function toggleUI() {
    if (panel?.classList.contains("ic-visible")) closeUI();
    else openUI();
  }

  function handleOutsideClick(event) {
    if (!panel?.classList.contains("ic-visible")) return;
    if (panel.contains(event.target)) return;
    closeUI();
    // Intentionally do not call preventDefault() or stopPropagation().
  }

  function openEditor(promptId = null) {
    if (!promptId && settings.prompts.length >= CONFIG.promptLimit) return;
    editingPromptId = promptId;
    const prompt = settings.prompts.find(item => item.id === promptId);
    editorDraft = prompt?.text || "";
    editorOpen = true;
    render();
    requestAnimationFrame(() => root.querySelector("#ic-prompt-text")?.focus());
  }

  function closeEditor() {
    editorOpen = false;
    editingPromptId = null;
    editorDraft = "";
    render();
  }

  function handleInput(event) {
    if (event.target?.id === "ic-prompt-text") {
      editorDraft = event.target.value;
    }
  }

  function restorePromptFeedback() {
    clearTimeout(promptFeedbackTimer);
    promptFeedbackTimer = null;

    if (activePromptFeedbackId) {
      const preview = Array.from(root.querySelectorAll("[data-prompt-preview]"))
        .find(element => element.dataset.promptPreview === activePromptFeedbackId);
      const prompt = settings.prompts.find(item => item.id === activePromptFeedbackId);
      if (preview && prompt) {
        preview.textContent = String(prompt.text).replace(/\s+/g, " ").trim();
        preview.classList.remove("ic-prompt-feedback");
      }
    }

    activePromptFeedbackId = null;
  }

  function flashPromptFeedback(promptId, message) {
    restorePromptFeedback();

    const preview = Array.from(root.querySelectorAll("[data-prompt-preview]"))
      .find(element => element.dataset.promptPreview === promptId);
    const prompt = settings.prompts.find(item => item.id === promptId);
    if (!preview || !prompt) return;

    activePromptFeedbackId = promptId;
    preview.textContent = message;
    preview.classList.add("ic-prompt-feedback");
    promptFeedbackTimer = setTimeout(() => {
      if (activePromptFeedbackId === promptId) restorePromptFeedback();
    }, 1100);
  }

  async function copyPrompt(promptId) {
    const prompt = settings.prompts.find(item => item.id === promptId);
    if (!prompt) return;

    // Every new click supersedes any older pending feedback. The clipboard
    // write itself is invoked immediately in the click gesture, so the
    // most recently clicked prompt is the last requested clipboard value.
    const requestVersion = ++copyRequestVersion;
    restorePromptFeedback();
    const text = prompt.text;

    try {
      await navigator.clipboard.writeText(text);
      if (requestVersion === copyRequestVersion) {
        flashPromptFeedback(promptId, "Copied");
      }
    } catch (error) {
      // Do not let an older failed request overwrite a newer copy request.
      if (requestVersion !== copyRequestVersion) return;

      const helper = document.createElement("textarea");
      helper.value = text;
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      document.body.appendChild(helper);
      helper.select();
      const copied = document.execCommand("copy");
      helper.remove();
      if (copied && requestVersion === copyRequestVersion) {
        flashPromptFeedback(promptId, "Copied");
      } else if (!copied) {
        console.warn("[Immersive ChatGPT] Prompt copy failed:", error);
      }
    }
  }

  async function handleClick(event) {
    const button = event.target.closest("button[data-action], button[data-setting]");
    if (!button) return;

    if (button.dataset.setting) {
      const key = button.dataset.setting;
      settings[key] = !settings[key];
      render();
      await saveSettings();
      return;
    }

    const action = button.dataset.action;
    const promptId = button.dataset.id;

    if (action === "add-prompt") openEditor();
    if (action === "edit-prompt") openEditor(promptId);
    if (action === "delete-prompt") {
      settings.prompts = settings.prompts.filter(item => item.id !== promptId);
      if (editingPromptId === promptId) {
        editorOpen = false;
        editingPromptId = null;
        editorDraft = "";
      }
      render();
      await saveSettings();
    }
    if (action === "copy-prompt") copyPrompt(promptId);
    if (action === "cancel-edit") closeEditor();
    if (action === "save-prompt") {
      const text = root.querySelector("#ic-prompt-text")?.value.trim() || "";
      if (!text) {
        root.querySelector("#ic-prompt-text")?.focus();
        return;
      }

      let savedPromptId = editingPromptId;
      if (editingPromptId) {
        const existing = settings.prompts.find(item => item.id === editingPromptId);
        if (existing) existing.text = text;
      } else if (settings.prompts.length < CONFIG.promptLimit) {
        savedPromptId = crypto.randomUUID();
        settings.prompts.unshift({ id: savedPromptId, text });
      }

      editorOpen = false;
      editingPromptId = null;
      editorDraft = "";
      render();
      await saveSettings();
    }
  }

  function handleKeydown(event) {
    if (event.key !== "Escape") return;
    if (editorOpen) closeEditor();
    else closeUI();
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "PING_FLOATING_UI") {
      sendResponse({ ready: true });
      return false;
    }
    if (message?.type === "TOGGLE_FLOATING_UI") toggleUI();
    if (message?.type === "CLOSE_FLOATING_UI") closeUI();
    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[SETTINGS_KEY]) return;
    settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
    if (root) render();
  });

  loadSettings();
  console.log("[Immersive ChatGPT] Floating Control Center content script ready.");
})();
