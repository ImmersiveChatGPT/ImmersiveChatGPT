/* =========================================
   Immersive ChatGPT
   Background Orchestrator
   Manifest V3 - ES Module Service Worker
========================================= */

import { openDatabase } from "./core/database.js";

import {
  getWebsiteKey,
  getConversationId,
  getWebsiteBinding,
  getWebsiteBindingsByConversation,
  getChatSessionByWebsite,
  getCreationClaim,
  bindConversationToWebsite,
  commitWebsiteBinding,
  recordWebsitePage,
  deleteSessionIfUnreferenced
} from "./core/site-manager.js";

import {
  normalizeChatUrl,
  registerChatSession,
  getSession
} from "./core/session-manager.js";

import {
  getTabContext,
  getAllTabContexts,
  attachTabToSession,
  replaceTabSession,
  updateTabActivity,
  beginSessionReplacement,
  updatePendingReplacementWebsite,
  removeTabAndHandoff
} from "./core/tab-manager.js";


/* =========================================
   1. Shared Runtime State
========================================= */

const DEFAULT_CHATGPT_URL = "https://chatgpt.com/";
const CHATGPT_RULE_ID = 1;

let databasePromise = null;
let migrationPromise = null;
let mutationQueue = Promise.resolve();

const LEGACY_MAPPING_KEY = "siteChatMappings";
const LEGACY_MIGRATION_MARKER = "immersiveChatGPT.legacyMappingsMigratedV1";

async function migrateLegacyMappings(db) {
  const stored = await chrome.storage.local.get([
    LEGACY_MAPPING_KEY,
    LEGACY_MIGRATION_MARKER
  ]);

  if (stored[LEGACY_MIGRATION_MARKER]) return 0;

  const legacyMappings = stored[LEGACY_MAPPING_KEY] || {};
  const entries = Object.entries(legacyMappings);

  if (entries.length === 0) {
    await chrome.storage.local.set({
      [LEGACY_MIGRATION_MARKER]: true
    });
    console.log("[Immersive ChatGPT] Legacy mapping migration: no old mappings found.");
    return 0;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ["chatSessions", "websiteBindings"],
      "readwrite"
    );

    const sessions = tx.objectStore("chatSessions");
    const bindings = tx.objectStore("websiteBindings");
    const sessionsRequest = sessions.getAll();
    const bindingsRequest = bindings.getAll();

    let existingSessions = null;
    let existingBindings = null;
    let readsComplete = 0;
    let migratedCount = 0;
    let failure = null;

    function applyMigrationIfReady() {
      if (readsComplete !== 2) return;

      const sessionById = new Map(
        existingSessions.map(session => [session.conversationId, session])
      );
      const bindingByWebsite = new Map(
        existingBindings.map(binding => [binding.websiteKey, binding])
      );

      for (const [rawWebsiteKey, legacyValue] of entries) {
        const websiteKey = getWebsiteKey(`https://${rawWebsiteKey}`);
        const rawChatUrl = typeof legacyValue === "string"
          ? legacyValue
          : legacyValue?.chatUrl;
        const chatUrl = normalizeChatUrl(rawChatUrl);
        const conversationId = getConversationId(chatUrl || "");

        if (!websiteKey || !chatUrl || !conversationId) continue;
        if (bindingByWebsite.has(websiteKey)) continue;

        const now = Date.now();
        const existingSession = sessionById.get(conversationId);

        const session = existingSession || {
          conversationId,
          chatUrl,
          ownerTabId: null,
          status: "pending",
          everBound: false,
          createdAt: now,
          updatedAt: now
        };

        session.chatUrl = chatUrl;
        session.status = "bound";
        delete session.websiteKey;
        session.everBound = true;
        session.updatedAt = now;

        sessions.put(session);
        bindings.put({
          websiteKey,
          conversationId,
          updatedAt: now
        });

        sessionById.set(conversationId, session);
        bindingByWebsite.set(websiteKey, { websiteKey, conversationId });
        migratedCount += 1;
      }
    }

    sessionsRequest.onsuccess = () => {
      existingSessions = sessionsRequest.result || [];
      readsComplete += 1;
      applyMigrationIfReady();
    };
    sessionsRequest.onerror = () => {
      failure = sessionsRequest.error;
      tx.abort();
    };

    bindingsRequest.onsuccess = () => {
      existingBindings = bindingsRequest.result || [];
      readsComplete += 1;
      applyMigrationIfReady();
    };
    bindingsRequest.onerror = () => {
      failure = bindingsRequest.error;
      tx.abort();
    };

    tx.oncomplete = () => {
      chrome.storage.local.set({
        [LEGACY_MIGRATION_MARKER]: true
      }).then(() => {
        console.log("[Immersive ChatGPT] Legacy mapping migration completed:", {
          migratedCount,
          legacyKeyPreserved: true
        });
        resolve(migratedCount);
      }).catch(reject);
    };

    tx.onabort = () => {
      reject(failure || tx.error || new Error("Legacy mapping migration aborted."));
    };
  });
}

async function getDatabase() {
  if (!databasePromise) {
    databasePromise = openDatabase().catch(error => {
      databasePromise = null;
      throw error;
    });
  }

  const db = await databasePromise;

  if (!migrationPromise) {
    migrationPromise = migrateLegacyMappings(db).catch(error => {
      migrationPromise = null;
      console.error("[Immersive ChatGPT] Legacy mapping migration failed:", error);
      throw error;
    });
  }

  await migrationPromise;
  return db;
}

/**
 * Serialize relationship mutations inside this service-worker instance.
 * IndexedDB transactions remain the cross-context persistence boundary.
 */
function enqueueMutation(task) {
  const result = mutationQueue.then(task, task);
  mutationQueue = result.catch(error => {
    console.error("[Immersive ChatGPT] Queued operation failed:", error);
  });
  return result;
}

function parseTabId(value) {
  if (value === null || value === undefined || value === "") return null;
  const tabId = Number(value);
  return Number.isInteger(tabId) && tabId >= 0 ? tabId : null;
}

function getTabWebsiteKey(tab) {
  return getWebsiteKey(tab?.url || tab?.pendingUrl || "");
}

function getRole(session, tabId) {
  return session?.ownerTabId === tabId ? "owner" : "viewer";
}

function makeSessionResponse(session, tabId, websiteKey) {
  return {
    success: true,
    tabId,
    websiteKey,
    conversationId: session?.conversationId || null,
    chatUrl: session?.chatUrl || DEFAULT_CHATGPT_URL,
    status: session?.status || "new",
    role: session ? getRole(session, tabId) : null
  };
}

function isTrustedAppMessage(sender) {
  if (sender?.id !== chrome.runtime.id || typeof sender.url !== "string") {
    return false;
  }

  return sender.url.startsWith(chrome.runtime.getURL("app/"));
}

function getMessageTabId(message, sender) {
  const suppliedTabId = parseTabId(message?.tabId);
  if (suppliedTabId === null || typeof sender?.url !== "string") {
    return null;
  }

  try {
    const senderUrl = new URL(sender.url);
    const senderTabId = parseTabId(senderUrl.searchParams.get("tabId"));
    return senderTabId === suppliedTabId ? suppliedTabId : null;
  } catch {
    return null;
  }
}


/* =========================================
   2. Resolve Current Tab's GPT
========================================= */

/**
 * Resolution priority:
 * 1. If this Tab already uses a GPT, keep that GPT.
 *    Its latest website navigation may move its website binding.
 * 2. Otherwise, reuse the GPT currently bound to this website.
 * 3. If neither relationship exists, show the new-chat home page.
 */
async function getInitialChatState(tabId) {
  const db = await getDatabase();
  const tab = await chrome.tabs.get(tabId);
  const websiteKey = getTabWebsiteKey(tab);
  let context = await getTabContext(db, tabId);

  // A pending replacement belongs to this Tab. Do not resurrect the old
  // conversation merely because the website had another previous mapping.
  if (context?.pendingReplacement) {
    await updatePendingReplacementWebsite(db, tabId, websiteKey);
    return {
      success: true,
      tabId,
      websiteKey,
      conversationId: null,
      chatUrl: DEFAULT_CHATGPT_URL,
      status: "pending-replacement",
      role: null,
      pendingReplacement: true
    };
  }

  // An already-open Tab keeps its own GPT, even if the Website now points
  // to a different conversation. Merely reopening its panel must not rewrite
  // the Website -> Conversation mapping.
  if (context?.conversationId) {
    const session = await getSession(db, context.conversationId);
    if (session) {
      await updateTabActivity(db, tabId);
      return makeSessionResponse(session, tabId, websiteKey);
    }
    await removeTabAndHandoff(db, tabId);
    context = null;
  }

  // A website with an active replacement claim waits for the first valid
  // URL to be committed. Keep the native ChatGPT home visible; do not revive
  // the mapping that the explicit New Chat operation is replacing.
  if (websiteKey) {
    const websiteClaim = await getCreationClaim(db, websiteKey);
    if (websiteClaim?.type === "pending-replacement") {
      return {
        success: true,
        tabId,
        websiteKey,
        conversationId: null,
        chatUrl: DEFAULT_CHATGPT_URL,
        status: "pending-replacement",
        role: null,
        pendingReplacement: true
      };
    }

    const websiteSession = await getChatSessionByWebsite(db, websiteKey);
    if (websiteSession) {
      await attachTabToSession(db, {
        tabId,
        conversationId: websiteSession.conversationId
      });
      await updateTabActivity(db, tabId);
      return makeSessionResponse(
        await getSession(db, websiteSession.conversationId),
        tabId,
        websiteKey
      );
    }
  }

  return makeSessionResponse(null, tabId, websiteKey);
}

/* =========================================
   3. Capture ChatGPT Conversation URL
========================================= */

/**
 * Called when the ChatGPT iframe reports a real /c/{id} URL.
 * A newly created conversation replaces this Tab's previous GPT relation.
 * If the Tab is on a website, the new GPT inherits that website binding.
 * If the Tab is on Chrome's home/new-tab page, the new GPT stays pending.
 */
async function captureChatGPTUrl(tabId, rawChatUrl) {
  const chatUrl = normalizeChatUrl(rawChatUrl);
  const conversationId = getConversationId(chatUrl || "");
  if (!chatUrl || !conversationId) {
    throw new Error("The reported ChatGPT URL is not a valid conversation URL.");
  }

  const db = await getDatabase();
  const tab = await chrome.tabs.get(tabId);
  const websiteKey = getTabWebsiteKey(tab);
  let currentContext = await getTabContext(db, tabId);

  // The actual browser Tab URL is authoritative when a pending replacement
  // finally produces a real GPT URL. This also clears a stale Website target
  // if the Tab has moved to a browser-internal page in the meantime.
  if (
    currentContext?.pendingReplacement &&
    (currentContext.replacementWebsiteKey || null) !== websiteKey
  ) {
    await updatePendingReplacementWebsite(db, tabId, websiteKey);
    currentContext = await getTabContext(db, tabId);
  }

  // Duplicate route reports are idempotent. Do not use them to rebind a
  // website: an old open Tab must not reclaim a mapping from a newer GPT.
  if (currentContext?.conversationId === conversationId) {
    const sameSession = await getSession(db, conversationId);
    if (sameSession) {
      await updateTabActivity(db, tabId);
      return makeSessionResponse(sameSession, tabId, websiteKey);
    }
  }

  const currentSession = currentContext?.conversationId
    ? await getSession(db, currentContext.conversationId)
    : null;
  const isPendingReplacement = currentContext?.pendingReplacement === true;
  const websiteClaim = websiteKey ? await getCreationClaim(db, websiteKey) : null;
  const hasPendingReplacementClaim = websiteClaim?.type === "pending-replacement";
  const isSwitchingConversationInExistingTab = Boolean(
    currentSession && currentContext.conversationId !== conversationId
  );
  // A pending Tab context can live indefinitely, but its Website-level
  // arbitration lease is finite. If that lease has expired and another GPT
  // has since won this Website, a late URL must adopt the current winner
  // rather than overwrite it. A fresh active pending claim still permits the
  // first valid URL to replace the Website mapping.
  const allowWebsiteReplacement =
    isSwitchingConversationInExistingTab || hasPendingReplacementClaim;

  // A first-created URL for an unassigned Tab must respect an existing mapping,
  // unless an explicit replacement claim is active for this website.
  if (websiteKey && !allowWebsiteReplacement && !currentContext) {
    const existingWebsiteSession = await getChatSessionByWebsite(db, websiteKey);
    if (existingWebsiteSession && existingWebsiteSession.conversationId !== conversationId) {
      await updateOrAttachWinner(db, tabId, existingWebsiteSession, websiteKey);
      return {
        ...makeSessionResponse(existingWebsiteSession, tabId, websiteKey),
        redirectedToWinner: true
      };
    }
  }

  const registration = await registerChatSession(db, { tabId, chatUrl });

  if (websiteKey) {
    const committed = await commitWebsiteBinding(db, {
      conversationId,
      websiteKey,
      allowReplace: allowWebsiteReplacement,
      // A user changing the conversation inside an already-attached Tab is
      // an explicit choice; only unassigned/pending Tabs are subject to the
      // first-URL-wins race lock.
      respectWinnerClaim: !isSwitchingConversationInExistingTab,
      tabId,
      pageUrl: tab?.url || null
    });

    if (!committed.committed) {
      const winnerId = committed.winnerConversationId;
      const winner = winnerId ? await getSession(db, winnerId) : null;

      if (winner && (!currentContext || isPendingReplacement)) {
        await updateOrAttachWinner(db, tabId, winner, websiteKey);
        await deleteSessionIfUnreferenced(db, conversationId);
        return {
          ...makeSessionResponse(winner, tabId, websiteKey),
          redirectedToWinner: true
        };
      }

      // A Tab that was already using a different GPT remains on its own page.
      // The rejected new conversation is not bound to the Website.
      await deleteSessionIfUnreferenced(db, conversationId);
      if (currentSession) {
        return makeSessionResponse(currentSession, tabId, websiteKey);
      }
      return makeSessionResponse(winner, tabId, websiteKey);
    }
  }

  await replaceTabSession(db, {
    tabId,
    conversationId
  });
  await updateTabActivity(db, tabId);

  const savedSession = await getSession(db, conversationId);
  console.log("[Immersive ChatGPT] GPT conversation captured:", {
    tabId,
    websiteKey,
    conversationId,
    created: registration.created,
    role: getRole(savedSession, tabId),
    wasPendingReplacement: isPendingReplacement,
    websiteBindingCommitted: Boolean(websiteKey)
  });

  const response = makeSessionResponse(savedSession, tabId, websiteKey);
  if (websiteKey) {
    chrome.runtime.sendMessage({
      type: "WEBSITE_SESSION_WINNER",
      websiteKey,
      conversationId,
      chatUrl,
      ownerTabId: tabId
    }).catch(() => {});
  }
  return response;
}

async function updateOrAttachWinner(db, tabId, winner, websiteKey) {
  const context = await getTabContext(db, tabId);
  if (context?.pendingReplacement) {
    await replaceTabSession(db, { tabId, conversationId: winner.conversationId });
  } else if (!context) {
    await attachTabToSession(db, { tabId, conversationId: winner.conversationId });
  } else if (context.conversationId !== winner.conversationId) {
    const existingSession = await getSession(db, context.conversationId);
    if (!existingSession) {
      await removeTabAndHandoff(db, tabId);
      await attachTabToSession(db, { tabId, conversationId: winner.conversationId });
    }
  }
  await updateTabActivity(db, tabId);
  return makeSessionResponse(winner, tabId, websiteKey);
}

/* =========================================
   4. Tab Navigation Relationship Updates
========================================= */

/**
 * A navigation by ANY Tab currently using a GPT moves that GPT's website
 * binding. It does not change the Tab's GPT or Owner / Viewer role.
 *
 * Navigations to chrome://newtab, about:blank, and other non-HTTP(S) pages
 * intentionally do not remove the previous website binding.
 */
async function handleTabWebsiteNavigation(tabId, url, { isActive = true } = {}) {
  const websiteKey = getWebsiteKey(url);
  const db = await getDatabase();
  const context = await getTabContext(db, tabId);

  console.log("[Immersive ChatGPT] Tab navigation observed:", {
    tabId,
    url,
    websiteKey,
    hasGPTContext: Boolean(context?.conversationId),
    pendingReplacement: context?.pendingReplacement === true
  });

  chrome.runtime.sendMessage({
    type: "TAB_WEBSITE_CONTEXT_CHANGED",
    tabId,
    websiteKey
  }).catch(() => {});

  // ChatGPT is the workspace host, not a Website. Its real conversation
  // routes use the Website Launcher; its new-chat home does not use a Side Panel.
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" && parsed.hostname === "chatgpt.com") {
      const conversationId = getConversationId(parsed.href);
      if (conversationId) {
        const launcherPath = `app/launcher.html?tabId=${encodeURIComponent(tabId)}&build=${encodeURIComponent(chrome.runtime.getManifest().version)}`;
        await chrome.sidePanel.setOptions({ tabId, path: launcherPath, enabled: true }).catch(() => {});
      } else if (parsed.pathname === "/" || parsed.pathname === "") {
        await chrome.sidePanel.setOptions({ tabId, enabled: false }).catch(() => {});
      }
    }
  } catch {}

  // Browser-internal pages do not erase an established Website binding for
  // ordinary sessions. A pending replacement is different: it follows the
  // Tab's latest location, so a non-website page clears its target Website.
  if (!websiteKey) {
    if (context?.pendingReplacement) {
      await updatePendingReplacementWebsite(db, tabId, null);
      console.log("[Immersive ChatGPT] Pending replacement has no Website target:", { tabId });
    }
    return;
  }

  if (context?.conversationId || context?.pendingReplacement) {
    const normalPanelPath = `app/app.html?tabId=${encodeURIComponent(tabId)}&build=${encodeURIComponent(chrome.runtime.getManifest().version)}`;
    await chrome.sidePanel.setOptions({ tabId, path: normalPanelPath, enabled: true }).catch(() => {});
  }

  if (context?.pendingReplacement) {
    // Keep this Tab's replacement pending and remember its latest website.
    // Other websites' existing mappings are not deleted while waiting.
    await updatePendingReplacementWebsite(db, tabId, websiteKey, { forceClaim: true });
    console.log("[Immersive ChatGPT] Pending replacement website updated:", {
      tabId,
      websiteKey
    });
    return;
  }

  if (!context?.conversationId) {
    // A Tab without a GPT adopts the current mapping for this website.
    const claim = await getCreationClaim(db, websiteKey);
    if (claim?.type === "pending-replacement") {
      console.log("[Immersive ChatGPT] Website is awaiting the first replacement URL:", websiteKey);
      return;
    }
    const websiteSession = await getChatSessionByWebsite(db, websiteKey);
    if (websiteSession) {
      await attachTabToSession(db, {
        tabId,
        conversationId: websiteSession.conversationId
      });
      await updateTabActivity(db, tabId);
      if (isActive) {
        await recordWebsitePage(db, {
          websiteKey,
          conversationId: websiteSession.conversationId,
          pageUrl: url
        });
      }
      const savedSession = await getSession(db, websiteSession.conversationId);
      chrome.runtime.sendMessage({
        type: "TAB_SESSION_RESOLVED",
        tabId,
        websiteKey,
        conversationId: websiteSession.conversationId,
        chatUrl: websiteSession.chatUrl,
        role: getRole(savedSession, tabId)
      }).catch(() => {});
    } else if (claim?.type === "pending-replacement") {
      console.log("[Immersive ChatGPT] Website is awaiting a replacement conversation:", websiteKey);
    }
    return;
  }

  const session = await getSession(db, context.conversationId);
  if (!session) {
    await removeTabAndHandoff(db, tabId);
    return;
  }

  const claim = await getCreationClaim(db, websiteKey);
  const currentBinding = await getWebsiteBinding(db, websiteKey);
  const bindingAlreadyMatches = currentBinding?.conversationId === session.conversationId;

  // An active creation/replacement winner must not be overwritten by a stale
  // already-open Tab that still displays an older GPT. Otherwise, a real Tab
  // navigation adds this GPT to the destination website without removing any
  // of its other website bindings.
  if (
    !bindingAlreadyMatches &&
    claim?.type === "pending-replacement"
  ) {
    await updateTabActivity(db, tabId);
    return;
  }

  if (!bindingAlreadyMatches) {
    const result = await bindConversationToWebsite(
      db,
      session.conversationId,
      websiteKey,
      isActive ? url : null
    );
    console.log("[Immersive ChatGPT] Website binding added or replaced:", {
      tabId,
      role: getRole(session, tabId),
      conversationId: session.conversationId,
      websiteKey,
      displacedConversationId: result.replacedConversationId || null,
      conflict: result.conflict === true
    });
  } else if (isActive) {
    await recordWebsitePage(db, {
      websiteKey,
      conversationId: session.conversationId,
      pageUrl: url
    });
  }

  await updateTabActivity(db, tabId);
}

/* =========================================
   4A. ChatGPT New-Chat Route Handling
========================================= */

async function beginChatGPTNewChat(tabId, expectedConversationId) {
  const db = await getDatabase();
  const tab = await chrome.tabs.get(tabId);
  const currentWebsiteKey = getTabWebsiteKey(tab);

  const result = await beginSessionReplacement(db, {
    tabId,
    expectedConversationId,
    currentWebsiteKey
  });

  // beginSessionReplacement now atomically detaches this Tab, releases only
  // the matching current Website binding, updates Owner state, and stores the
  // durable pending-replacement record. No second transaction is needed here.

  if (result.success) {
    console.log("[Immersive ChatGPT] New-chat replacement started:", {
      tabId,
      previousConversationId: result.previousConversationId || expectedConversationId,
      previousWebsiteKey: result.previousWebsiteKey || null,
      replacementWebsiteKey: result.replacementWebsiteKey || null,
      releasedBinding: result.releasedBinding === true,
      remainingWebsiteCount: result.remainingWebsiteCount,
      remainingTabCount: result.remainingTabCount,
      previousSessionPreserved: result.previousSessionPreserved
    });
  }

  return {
    ...result,
    tabId,
    websiteKey: result.replacementWebsiteKey || null,
    chatUrl: DEFAULT_CHATGPT_URL
  };
}


/* =========================================
   4B. Adopt A Committed Website Winner
========================================= */

async function adoptWebsiteSession(tabId, websiteKey, conversationId) {
  const db = await getDatabase();
  const tab = await chrome.tabs.get(tabId);
  const actualWebsiteKey = getTabWebsiteKey(tab);

  if (!websiteKey || actualWebsiteKey !== websiteKey) {
    return { success: false, switchToWinner: false, reason: "website-changed" };
  }

  const winner = await getChatSessionByWebsite(db, websiteKey);
  if (!winner || winner.conversationId !== conversationId) {
    return { success: false, switchToWinner: false, reason: "winner-no-longer-bound" };
  }

  const context = await getTabContext(db, tabId);

  if (context && !context.pendingReplacement && context.conversationId !== conversationId) {
    // An already-open GPT page stays on its existing conversation.
    return { success: true, switchToWinner: false, reason: "existing-tab-session-preserved" };
  }

  if (context?.pendingReplacement) {
    await replaceTabSession(db, { tabId, conversationId });
  } else if (!context) {
    await attachTabToSession(db, { tabId, conversationId });
  }

  await updateTabActivity(db, tabId);
  const savedWinner = await getSession(db, conversationId);

  return {
    success: true,
    switchToWinner: true,
    ...makeSessionResponse(savedWinner, tabId, websiteKey)
  };
}



/* =========================================
   4C. ChatGPT Main-Page Website Launcher
========================================= */

function getConversationFromTabUrl(url) {
  return getConversationId(url || "");
}

async function getChatLauncherState(tabId) {
  const db = await getDatabase();
  const tab = await chrome.tabs.get(tabId);
  const conversationId = getConversationFromTabUrl(tab.url || tab.pendingUrl || "");
  if (!conversationId) {
    return { success: true, isConversation: false, websites: [] };
  }

  const chatUrl = `https://chatgpt.com/c/${conversationId}`;
  await registerChatSession(db, { tabId, chatUrl });
  let bindings = await getWebsiteBindingsByConversation(db, conversationId);
  const liveTabs = await chrome.tabs.query({});
  for (const binding of bindings) {
    if (binding.websiteKey === "chatgpt.com" || binding.lastPageUrl) continue;
    const candidates = [];
    for (const candidate of liveTabs) {
      if (!Number.isInteger(candidate.id)) continue;
      if (getWebsiteKey(candidate.url || candidate.pendingUrl || "") !== binding.websiteKey) continue;
      const candidateContext = await getTabContext(db, candidate.id);
      if (candidateContext?.conversationId === conversationId && !candidateContext.pendingReplacement) {
        candidates.push(candidate);
      }
    }
    candidates.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    if (candidates[0]) {
      await recordWebsitePage(db, {
        websiteKey: binding.websiteKey,
        conversationId,
        pageUrl: candidates[0].url || candidates[0].pendingUrl || "",
        visitedAt: candidates[0].lastAccessed || Date.now()
      });
    }
  }

  bindings = await getWebsiteBindingsByConversation(db, conversationId);
  const websites = bindings
    .filter(binding => binding.websiteKey !== "chatgpt.com")
    .sort((a, b) =>
      (b.lastVisitedAt || b.updatedAt || 0) - (a.lastVisitedAt || a.updatedAt || 0)
    )
    .slice(0, 5)
    .map(binding => {
      let pageUrl = binding.lastPageUrl || `https://${binding.websiteKey}/`;
      try {
        const parsed = new URL(pageUrl);
        if (
          (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
          getWebsiteKey(parsed.href) !== binding.websiteKey
        ) pageUrl = `https://${binding.websiteKey}/`;
      } catch {
        pageUrl = `https://${binding.websiteKey}/`;
      }

      const firstPart = binding.websiteKey.split(".")[0] || binding.websiteKey;
      const brandLabels = {
        linkedin: "LinkedIn",
        youtube: "YouTube",
        mail: "Gmail",
        drive: "Google Drive",
        docs: "Google Docs"
      };
      const label = brandLabels[firstPart.toLowerCase()] || firstPart.split(/[-_]/).filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
      let pathLabel = binding.websiteKey;
      try {
        const parsed = new URL(pageUrl);
        pathLabel = parsed.pathname.length > 1 ? parsed.pathname : parsed.hostname;
      } catch {}

      return {
        websiteKey: binding.websiteKey,
        label,
        pageUrl,
        pathLabel,
        lastVisitedAt: binding.lastVisitedAt || binding.updatedAt || 0
      };
    });

  return { success: true, isConversation: true, conversationId, websites };
}

async function linkCurrentChatToWebsiteFlow(tabId) {
  const db = await getDatabase();
  const tab = await chrome.tabs.get(tabId);
  const conversationId = getConversationFromTabUrl(tab.url || tab.pendingUrl || "");
  if (!conversationId) return { success: false, reason: "not-a-chatgpt-conversation" };

  const existingBindings = await getWebsiteBindingsByConversation(db, conversationId);
  if (existingBindings.length > 0) {
    return { success: false, reason: "already-linked", websitesCount: existingBindings.length };
  }

  await registerChatSession(db, {
    tabId,
    chatUrl: `https://chatgpt.com/c/${conversationId}`
  });
  await replaceTabSession(db, { tabId, conversationId });

  console.log("[Immersive ChatGPT] Website linking armed:", { tabId, conversationId });
  return {
    success: true,
    conversationId,
    message: "Open a website in this Tab. The latest website you navigate to will be linked to this chat."
  };
}

async function openLinkedWebsite(tabId, conversationId, websiteKey) {
  const db = await getDatabase();
  const tab = await chrome.tabs.get(tabId);
  const currentConversationId = getConversationFromTabUrl(tab.url || tab.pendingUrl || "");
  if (!currentConversationId || currentConversationId !== conversationId) {
    return { success: false, reason: "chat-changed" };
  }

  const binding = await getWebsiteBinding(db, websiteKey);
  if (!binding || binding.conversationId !== conversationId) {
    return { success: false, reason: "binding-changed" };
  }

  let destination = binding.lastPageUrl || `https://${websiteKey}/`;
  try {
    const parsed = new URL(destination);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      getWebsiteKey(parsed.href) !== websiteKey
    ) destination = `https://${websiteKey}/`;
  } catch {
    destination = `https://${websiteKey}/`;
  }

  if (!(await getSession(db, conversationId))) {
    await registerChatSession(db, {
      tabId,
      chatUrl: `https://chatgpt.com/c/${conversationId}`
    });
  }

  await replaceTabSession(db, { tabId, conversationId });

  const panelPath = `app/app.html?tabId=${encodeURIComponent(tabId)}&build=${encodeURIComponent(chrome.runtime.getManifest().version)}`;
  await chrome.sidePanel.setOptions({ tabId, path: panelPath, enabled: true });
  await chrome.tabs.update(tabId, { url: destination });

  console.log("[Immersive ChatGPT] Linked website restored:", {
    tabId, conversationId, websiteKey, destination
  });
  return { success: true, destination, conversationId, websiteKey };
}

/* =========================================
   5. Runtime Message Bridge
========================================= */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  if (!isTrustedAppMessage(sender)) return false;

  const tabId = getMessageTabId(message, sender);
  if (tabId === null) {
    sendResponse({
      success: false,
      error: "Invalid or mismatched Tab ID."
    });
    return false;
  }

  if (message.type === "GET_INITIAL_CHAT_STATE") {
    enqueueMutation(() => getInitialChatState(tabId))
      .then(sendResponse)
      .catch(error => {
        console.error("[Immersive ChatGPT] Initial state failed:", error);
        sendResponse({ success: false, error: error.message });
      });
    return true;
  }

  if (message.type === "GET_CHAT_LAUNCHER_STATE") {
    enqueueMutation(() => getChatLauncherState(tabId))
      .then(sendResponse)
      .catch(error => {
        console.error("[Immersive ChatGPT] Chat launcher state failed:", error);
        sendResponse({ success: false, error: error.message });
      });
    return true;
  }

  if (message.type === "LINK_CURRENT_CHAT_TO_WEBSITE") {
    enqueueMutation(() => linkCurrentChatToWebsiteFlow(tabId))
      .then(sendResponse)
      .catch(error => {
        console.error("[Immersive ChatGPT] Link-current-chat action failed:", error);
        sendResponse({ success: false, error: error.message });
      });
    return true;
  }

  if (message.type === "OPEN_LINKED_WEBSITE") {
    const websiteKey = typeof message.websiteKey === "string" ? message.websiteKey : "";
    const conversationId = typeof message.conversationId === "string" ? message.conversationId : "";
    enqueueMutation(() => openLinkedWebsite(tabId, conversationId, websiteKey))
      .then(sendResponse)
      .catch(error => {
        console.error("[Immersive ChatGPT] Open linked website failed:", error);
        sendResponse({ success: false, error: error.message });
      });
    return true;
  }

  if (message.type === "CHATGPT_URL_CAPTURED") {
    enqueueMutation(() => captureChatGPTUrl(tabId, message.url))
      .then(sendResponse)
      .catch(error => {
        console.error("[Immersive ChatGPT] URL capture failed:", error);
        sendResponse({ success: false, error: error.message });
      });
    return true;
  }

  if (message.type === "CHATGPT_NEW_CHAT_STARTED") {
    enqueueMutation(() => beginChatGPTNewChat(
      tabId,
      message.previousConversationId || null
    ))
      .then(sendResponse)
      .catch(error => {
        console.error("[Immersive ChatGPT] New-chat replacement failed:", error);
        sendResponse({ success: false, error: error.message });
      });
    return true;
  }

  if (message.type === "ADOPT_WEBSITE_SESSION") {
    const websiteKey = typeof message.websiteKey === "string"
      ? message.websiteKey
      : null;
    const conversationId = typeof message.conversationId === "string"
      ? message.conversationId
      : null;

    enqueueMutation(() => adoptWebsiteSession(tabId, websiteKey, conversationId))
      .then(sendResponse)
      .catch(error => {
        console.error("[Immersive ChatGPT] Website session adoption failed:", error);
        sendResponse({ success: false, error: error.message });
      });
    return true;
  }

  return false;
});


/* =========================================
   6. Chrome Tab Events
========================================= */

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (typeof changeInfo.url !== "string") return;

  enqueueMutation(() => handleTabWebsiteNavigation(
    tabId,
    changeInfo.url || tab?.url || "",
    { isActive: tab?.active === true }
  )).catch(error => {
    console.error("[Immersive ChatGPT] Tab navigation handling failed:", error);
  });
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  enqueueMutation(async () => {
    const db = await getDatabase();
    await updateTabActivity(db, tabId);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return;
    const websiteKey = getTabWebsiteKey(tab);
    if (!websiteKey) return;
    const context = await getTabContext(db, tabId);
    if (!context?.conversationId || context.pendingReplacement) return;
    await recordWebsitePage(db, {
      websiteKey,
      conversationId: context.conversationId,
      pageUrl: tab.url || tab.pendingUrl || ""
    });
  }).catch(error => {
    console.error("[Immersive ChatGPT] Tab activation handling failed:", error);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  enqueueMutation(async () => {
    const db = await getDatabase();
    const result = await removeTabAndHandoff(db, tabId);

    if (result.removed) {
      console.log("[Immersive ChatGPT] Tab relationship removed:", result);
    }
  }).catch(error => {
    console.error("[Immersive ChatGPT] Tab removal handling failed:", error);
  });
});




/* =========================================
   6A. Reconcile Persisted Tab Contexts
========================================= */

/**
 * Browser shutdown may not deliver an onRemoved event for every Tab.
 * On browser startup or extension update, remove contexts whose Tab IDs are
 * no longer live. Pending-replacement claims are cleaned by removeTabAndHandoff
 * only when no other live pending Tab still targets that Website.
 */
async function reconcilePersistedTabContexts() {
  const db = await getDatabase();
  const [tabs, contexts] = await Promise.all([
    chrome.tabs.query({}),
    getAllTabContexts(db)
  ]);

  const liveTabIds = new Set(
    (tabs || []).map(tab => tab.id).filter(Number.isInteger)
  );

  const staleContexts = (contexts || []).filter(
    context => !liveTabIds.has(context.tabId)
  );

  for (const context of staleContexts) {
    const result = await removeTabAndHandoff(db, context.tabId);
    console.log("[Immersive ChatGPT] Stale Tab context reconciled:", {
      tabId: context.tabId,
      pendingReplacement: context.pendingReplacement === true,
      result
    });
  }

  console.log("[Immersive ChatGPT] Tab context reconciliation completed:", {
    liveTabs: liveTabIds.size,
    staleContextsRemoved: staleContexts.length
  });
}

chrome.runtime.onStartup.addListener(() => {
  enqueueMutation(reconcilePersistedTabContexts).catch(error => {
    console.error("[Immersive ChatGPT] Startup Tab reconciliation failed:", error);
  });
});

chrome.runtime.onInstalled.addListener(details => {
  if (details.reason !== "install" && details.reason !== "update") return;
  enqueueMutation(reconcilePersistedTabContexts).catch(error => {
    console.error("[Immersive ChatGPT] Install/update Tab reconciliation failed:", error);
  });
});


/* =========================================
   7. Click Extension Icon - Three-Step UX
========================================= */

const PANEL_OPEN_STATE_KEY = "immersiveChatGPT.panelOpenTabs";
const PANEL_OPEN_STATE_VERSION = chrome.runtime.getManifest().version;
const panelOpenTabs = new Map();

// Preserve click-cycle state across ordinary service-worker suspension, but
// never trust state written by a previous extension build. An old Side Panel
// document can remain visible after reload while its extension context is dead.
const panelStateReady = chrome.storage.session.get(PANEL_OPEN_STATE_KEY)
  .then(async stored => {
    const state = stored[PANEL_OPEN_STATE_KEY];
    if (!state || state.version !== PANEL_OPEN_STATE_VERSION) {
      panelOpenTabs.clear();
      await chrome.storage.session.set({
        [PANEL_OPEN_STATE_KEY]: { version: PANEL_OPEN_STATE_VERSION, openTabs: {} }
      });
      console.log("[Immersive ChatGPT] Stale Side Panel state cleared for build:", PANEL_OPEN_STATE_VERSION);
      return;
    }

    for (const [rawTabId, isOpen] of Object.entries(state.openTabs || {})) {
      const tabId = Number(rawTabId);
      if (Number.isInteger(tabId) && isOpen === true) panelOpenTabs.set(tabId, true);
    }
  })
  .catch(error => {
    console.warn("[Immersive ChatGPT] Could not restore Side Panel click state:", error);
  });

function persistPanelOpenState() {
  const value = Object.fromEntries(panelOpenTabs.entries());
  return chrome.storage.session.set({
    [PANEL_OPEN_STATE_KEY]: { version: PANEL_OPEN_STATE_VERSION, openTabs: value }
  });
}

function setPanelOpenState(tabId, isOpen) {
  if (!Number.isInteger(tabId)) return;
  if (isOpen) panelOpenTabs.set(tabId, true);
  else panelOpenTabs.delete(tabId);
  persistPanelOpenState().catch(error => {
    console.warn("[Immersive ChatGPT] Side Panel state save failed:", error);
  });
}

function isChromeWebStoreUrl(url) {
  const hostname = url.hostname.toLowerCase();

  // Chrome Web Store pages use HTTPS, but Chrome deliberately blocks
  // extension content-script injection into its extensions gallery.
  if (hostname === "chromewebstore.google.com") return true;

  // Legacy Chrome Web Store URL format.
  if (hostname === "chrome.google.com") {
    return /^\/webstore(?:\/|$)/i.test(url.pathname);
  }

  return false;
}

function isInjectableWebTab(tab) {
  const rawUrl = tab?.url || tab?.pendingUrl || "";
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (isChromeWebStoreUrl(url)) return false;
    return true;
  } catch {
    return false;
  }
}

async function isFloatingControlCenterReady(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "PING_FLOATING_UI" });
    return response?.ready === true;
  } catch {
    return false;
  }
}

async function ensureFloatingControlCenterInjected(tabId) {
  // First handshake with an existing page instance. This avoids reinjecting
  // duplicate event handlers on every toolbar click. A missing response also
  // detects content scripts invalidated by an extension reload.
  if (await isFloatingControlCenterReady(tabId)) return true;

  // activeTab permission is granted by the toolbar click. Only ordinary web
  // pages are injectable; Chrome pages, extension pages, and the Chrome Web
  // Store gallery are intentionally excluded.
  const tab = await chrome.tabs.get(tabId);
  const tabUrl = tab?.url || tab?.pendingUrl || "";
  if (!isInjectableWebTab(tab)) {
    console.info("[Immersive ChatGPT] Floating UI injection skipped for a restricted page:", {
      tabId,
      url: tabUrl
    });
    return false;
  }

  try {
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ["floating/floating-control.css"]
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["floating/floating-control.js"]
    });

    if (!(await isFloatingControlCenterReady(tabId))) {
      throw new Error("Floating Control Center was injected but did not respond to its readiness check.");
    }
    console.log("[Immersive ChatGPT] Floating Control Center connected:", { tabId });
    return true;
  } catch (error) {
    // A Tab can navigate between tabs.get() and the injection calls. Handle
    // Chrome Web Store's specific restriction as an expected skip, not a
    // Floating Control Center failure. Unexpected errors still propagate.
    const message = String(error?.message || error || "").toLowerCase();
    if (message.includes("extensions gallery cannot be scripted")) {
      console.info("[Immersive ChatGPT] Floating UI injection skipped: Chrome Web Store pages cannot be scripted.", {
        tabId,
        url: tabUrl
      });
      return false;
    }
    throw error;
  }
}

async function toggleFloatingControlCenter(tabId) {
  const injected = await ensureFloatingControlCenterInjected(tabId);
  if (!injected) return false;
  await chrome.tabs.sendMessage(tabId, { type: "TOGGLE_FLOATING_UI" });
  return true;
}

// Chrome 141+ reports Side Panel visibility. The project now targets 142+
// so manually closing the native panel resets the three-step click cycle.
if (chrome.sidePanel.onOpened) {
  chrome.sidePanel.onOpened.addListener(info => {
    if (Number.isInteger(info?.tabId)) setPanelOpenState(info.tabId, true);
  });
}

if (chrome.sidePanel.onClosed) {
  chrome.sidePanel.onClosed.addListener(info => {
    if (!Number.isInteger(info?.tabId)) return;
    setPanelOpenState(info.tabId, false);
    chrome.tabs.sendMessage(info.tabId, { type: "CLOSE_FLOATING_UI" }).catch(() => {});
  });
}

chrome.action.onClicked.addListener(tab => {
  if (!Number.isInteger(tab?.id)) return;

  const tabId = tab.id;
  const sidePanelAlreadyOpen = panelOpenTabs.get(tabId) === true;

  if (sidePanelAlreadyOpen) {
    toggleFloatingControlCenter(tabId).then(() => {
      console.log("[Immersive ChatGPT] Floating Control Center toggled:", { tabId });
    }).catch(error => {
      console.error("[Immersive ChatGPT] Floating Control Center failed:", error);
    });
    return;
  }

  const currentUrl = tab.url || tab.pendingUrl || "";
  let parsedCurrentUrl = null;
  try { parsedCurrentUrl = new URL(currentUrl); } catch {}
  const isChatGPTHost = parsedCurrentUrl?.protocol === "https:" &&
    parsedCurrentUrl.hostname === "chatgpt.com";
  const currentConversationId = isChatGPTHost
    ? getConversationFromTabUrl(currentUrl)
    : null;

  // ChatGPT's native new-chat home has no conversation URL: show only the
  // Floating UI and do not create a duplicate ChatGPT Side Panel.
  if (isChatGPTHost && !currentConversationId) {
    toggleFloatingControlCenter(tabId).then(() => {
      console.log("[Immersive ChatGPT] ChatGPT home Floating UI toggled:", { tabId });
    }).catch(error => {
      console.error("[Immersive ChatGPT] ChatGPT home Floating UI failed:", error);
    });
    return;
  }

  const panelPage = isChatGPTHost ? "app/launcher.html" : "app/app.html";
  const panelPath = `${panelPage}?tabId=${encodeURIComponent(tabId)}&build=${encodeURIComponent(PANEL_OPEN_STATE_VERSION)}`;

  try {
    const optionsPromise = chrome.sidePanel.setOptions({
      tabId,
      path: panelPath,
      enabled: true
    });

    // Keep sidePanel.open() directly inside the toolbar-click user gesture.
    const openPromise = chrome.sidePanel.open({ tabId });

    Promise.all([optionsPromise, openPromise])
      .then(() => {
        setPanelOpenState(tabId, true);
        // Install the floating control center helper on first activation.
        ensureFloatingControlCenterInjected(tabId).catch(error => {
          console.warn("[Immersive ChatGPT] Page helper injection failed:", error);
        });
        return chrome.sidePanel.getOptions({ tabId });
      })
      .then(panelOptions => {
        console.log("[Immersive ChatGPT] Side Panel opened:", {
          tabId,
          panelOptions
        });
      })
      .catch(error => {
        setPanelOpenState(tabId, false);
        console.error("[Immersive ChatGPT] Failed to open Side Panel:", error);
      });
  } catch (error) {
    setPanelOpenState(tabId, false);
    console.error("[Immersive ChatGPT] Failed to configure Side Panel:", error);
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  if (panelOpenTabs.has(tabId)) setPanelOpenState(tabId, false);
});

/* =========================================
   8. ChatGPT iframe Response Header Rule
========================================= */

async function setupChatGPTFrameRule() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [CHATGPT_RULE_ID],
    addRules: [
      {
        id: CHATGPT_RULE_ID,
        priority: 1,
        action: {
          type: "modifyHeaders",
          responseHeaders: [
            { header: "x-frame-options", operation: "remove" },
            { header: "content-security-policy", operation: "remove" }
          ]
        },
        condition: {
          requestDomains: ["chatgpt.com"],
          resourceTypes: ["sub_frame"],
          tabIds: [-1]
        }
      }
    ]
  });

  console.log("[Immersive ChatGPT] ChatGPT frame rule installed.");
}


/* =========================================
   9. Install / Browser Startup
========================================= */

chrome.runtime.onInstalled.addListener(() => {
  setupChatGPTFrameRule().catch(error => {
    console.error("[Immersive ChatGPT] Frame rule setup failed:", error);
  });

  getDatabase().catch(error => {
    console.error("[Immersive ChatGPT] Database initialization failed:", error);
  });
});

chrome.runtime.onStartup.addListener(() => {
  setupChatGPTFrameRule().catch(error => {
    console.error("[Immersive ChatGPT] Frame rule setup failed:", error);
  });

  getDatabase().catch(error => {
    console.error("[Immersive ChatGPT] Database initialization failed:", error);
  });
});

// Register database initialization without blocking event-listener setup.
getDatabase().then(() => {
  console.log("[Immersive ChatGPT] Background orchestrator ready.");
}).catch(error => {
  console.error("[Immersive ChatGPT] Database initialization failed:", error);
});
