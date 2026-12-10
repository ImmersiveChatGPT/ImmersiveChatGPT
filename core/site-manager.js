/* =========================================
   Immersive ChatGPT
   Core - Site Manager (V2)

   Relationship model:
   - One Website -> at most one Conversation.
   - One Conversation -> zero or many Websites.
   - Website membership lives only in websiteBindings.
========================================= */

import { requestToPromise, transactionDone } from "./database.js";

const CLAIM_TTL_MS = 30 * 60 * 1000;

export function getWebsiteKey(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
    // ChatGPT is the workspace host, not a user Website relationship.
    if (hostname === "chatgpt.com") return null;
    return hostname;
  } catch {
    return null;
  }
}

export function getConversationId(chatUrl) {
  try {
    const url = new URL(chatUrl);
    if (url.protocol !== "https:" || url.hostname !== "chatgpt.com") return null;
    const match = url.pathname.match(/^\/c\/([a-zA-Z0-9-]+)\/?$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export async function getWebsiteBinding(db, websiteKey) {
  if (!websiteKey) return null;
  const tx = db.transaction(["websiteBindings"], "readonly");
  const request = tx.objectStore("websiteBindings").get(websiteKey);
  const [result] = await Promise.all([requestToPromise(request), transactionDone(tx)]);
  return result || null;
}

export async function getWebsiteBindingsByConversation(db, conversationId) {
  if (!conversationId) return [];
  const tx = db.transaction(["websiteBindings"], "readonly");
  const request = tx.objectStore("websiteBindings").index("byConversationId").getAll(conversationId);
  const [result] = await Promise.all([requestToPromise(request), transactionDone(tx)]);
  return (result || []).sort((a, b) =>
    (b.lastVisitedAt || b.updatedAt || 0) - (a.lastVisitedAt || a.updatedAt || 0)
  );
}

/**
 * Update the last concrete page for a Website only when its current binding
 * still points to the supplied Conversation. This prevents stale Tabs from
 * overwriting a newer Website -> GPT relationship.
 */
export function recordWebsitePage(db, { websiteKey, conversationId, pageUrl, visitedAt = Date.now() }) {
  if (!websiteKey || !conversationId || typeof pageUrl !== "string") {
    return Promise.resolve(false);
  }

  let parsed;
  try {
    parsed = new URL(pageUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return Promise.resolve(false);
    if (getWebsiteKey(parsed.href) !== websiteKey) return Promise.resolve(false);
    parsed.username = "";
    parsed.password = "";
    // Remove common tracking parameters while preserving application routing parameters.
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_[a-z0-9_]+|gclid|dclid|fbclid|msclkid|mc_cid|mc_eid)$/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
  } catch {
    return Promise.resolve(false);
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(["websiteBindings"], "readwrite");
    const store = tx.objectStore("websiteBindings");
    const request = store.get(websiteKey);
    let updated = false;
    request.onsuccess = () => {
      const binding = request.result || null;
      if (!binding || binding.conversationId !== conversationId) return;
      binding.lastPageUrl = parsed.href;
      binding.lastVisitedAt = visitedAt;
      binding.updatedAt = Date.now();
      store.put(binding);
      updated = true;
    };
    request.onerror = () => tx.abort();
    tx.oncomplete = () => resolve(updated);
    tx.onabort = () => reject(tx.error || new Error("Website page tracking failed."));
  });
}

export async function getCreationClaim(db, websiteKey) {
  if (!websiteKey) return null;
  const tx = db.transaction(["creationClaims"], "readonly");
  const request = tx.objectStore("creationClaims").get(websiteKey);
  const [result] = await Promise.all([requestToPromise(request), transactionDone(tx)]);
  if (!result || (result.expiresAt && result.expiresAt < Date.now())) return null;
  return result;
}

export async function getChatSession(db, conversationId) {
  if (!conversationId) return null;
  const tx = db.transaction(["chatSessions"], "readonly");
  const request = tx.objectStore("chatSessions").get(conversationId);
  const [result] = await Promise.all([requestToPromise(request), transactionDone(tx)]);
  return result || null;
}

export async function getChatSessionByWebsite(db, websiteKey) {
  const binding = await getWebsiteBinding(db, websiteKey);
  if (!binding) return null;
  return getChatSession(db, binding.conversationId);
}

export function deleteSessionIfUnreferenced(db, conversationId) {
  if (!conversationId) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["chatSessions", "websiteBindings", "tabContexts", "workspaceState"], "readwrite");
    const sessions = tx.objectStore("chatSessions");
    const bindings = tx.objectStore("websiteBindings");
    const contexts = tx.objectStore("tabContexts");
    const workspace = tx.objectStore("workspaceState");
    let referenced = true;
    let reads = 3;
    let failure = null;
    const finish = () => {
      reads -= 1;
      if (reads !== 0) return;
      referenced = (bindingRows || []).length > 0 ||
        (tabRows || []).length > 0 ||
        workspaceState?.conversationId === conversationId ||
        (workspaceState?.status === "pending" && workspaceState?.previousConversationId === conversationId);
      if (!referenced) sessions.delete(conversationId);
    };
    let bindingRows = null;
    let tabRows = null;
    let workspaceState = null;
    const bindingRequest = bindings.index("byConversationId").getAll(conversationId);
    bindingRequest.onsuccess = () => { bindingRows = bindingRequest.result || []; finish(); };
    bindingRequest.onerror = () => { failure = bindingRequest.error; tx.abort(); };
    const tabRequest = contexts.index("byConversationId").getAll(conversationId);
    tabRequest.onsuccess = () => { tabRows = tabRequest.result || []; finish(); };
    tabRequest.onerror = () => { failure = tabRequest.error; tx.abort(); };
    const workspaceRequest = workspace.get("global");
    workspaceRequest.onsuccess = () => { workspaceState = workspaceRequest.result || null; finish(); };
    workspaceRequest.onerror = () => { failure = workspaceRequest.error; tx.abort(); };
    tx.oncomplete = () => resolve(!referenced);
    tx.onabort = () => reject(failure || tx.error || new Error("Orphan session cleanup aborted."));
  });
}

function settleDisplacedSession({ sessions, bindings, contexts, displacedSession, websiteKey, tabs, boundSites, workspaceState }) {
  if (!displacedSession) return;
  const otherBindings = (boundSites || []).filter(item => item.websiteKey !== websiteKey);
  const activeTabs = tabs || [];
  const isGlobalWorkspace = workspaceState?.conversationId === displacedSession.conversationId ||
    (workspaceState?.status === "pending" && workspaceState?.previousConversationId === displacedSession.conversationId);
  const now = Date.now();

  if (otherBindings.length === 0 && activeTabs.length === 0 && !isGlobalWorkspace) {
    sessions.delete(displacedSession.conversationId);
    return;
  }

  displacedSession.status = otherBindings.length > 0 ? "bound" : "detached";
  if (activeTabs.length === 0) {
    displacedSession.ownerTabId = null;
  } else if (!activeTabs.some(item => item.tabId === displacedSession.ownerTabId)) {
    activeTabs.sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0) || a.tabId - b.tabId);
    displacedSession.ownerTabId = activeTabs[0].tabId;
  }
  displacedSession.updatedAt = now;
  sessions.put(displacedSession);
}

/**
 * Add or replace exactly one Website -> Conversation binding.
 * Existing bindings for the same Conversation on other websites are retained.
 */
export function bindConversationToWebsite(db, conversationId, websiteKey, pageUrl = null) {
  return commitWebsiteBinding(db, {
    conversationId,
    websiteKey,
    pageUrl,
    allowReplace: true,
    recordWinner: false,
    respectWinnerClaim: false
  }).then(result => {
    if (result.conflict) {
      return {
        success: false,
        conflict: true,
        conversationId,
        websiteKey,
        replacedConversationId: result.winnerConversationId || null
      };
    }
    return {
      success: true,
      conversationId,
      websiteKey,
      replacedConversationId: result.replacedConversationId || null
    };
  });
}

/**
 * Atomically arbitrate the first URL for a website.
 * A pending replacement claim lets the first valid URL replace that site's
 * old binding. Otherwise, an existing binding wins unless the caller is the
 * Tab that explicitly entered pending-replacement state.
 */
export function commitWebsiteBinding(db, {
  conversationId,
  websiteKey,
  allowReplace = false,
  recordWinner = true,
  respectWinnerClaim = true,
  tabId = null,
  pageUrl = null
}) {
  if (!conversationId || !websiteKey) {
    return Promise.reject(new Error("Invalid conversation or website key."));
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ["chatSessions", "websiteBindings", "tabContexts", "creationClaims", "workspaceState"],
      "readwrite"
    );
    const sessions = tx.objectStore("chatSessions");
    const bindings = tx.objectStore("websiteBindings");
    const contexts = tx.objectStore("tabContexts");
    const claims = tx.objectStore("creationClaims");
    const workspace = tx.objectStore("workspaceState");

    let session = null;
    let binding = null;
    let claim = null;
    let pending = 3;
    let result = null;
    let failure = null;

    const finishRead = () => {
      pending -= 1;
      if (pending !== 0) return;
      if (!session) {
        failure = new Error(`GPT session not found: ${conversationId}`);
        tx.abort();
        return;
      }

      const now = Date.now();
      const activeClaim = claim && (!claim.expiresAt || claim.expiresAt >= now) ? claim : null;
      const claimHasWinner = activeClaim && ["creation-winner", "replacement-winner", "navigation-winner"].includes(activeClaim.type);
      const pendingReplacement = activeClaim?.type === "pending-replacement";

      if (
        respectWinnerClaim &&
        binding &&
        binding.conversationId !== conversationId &&
        claimHasWinner &&
        activeClaim.winnerConversationId === binding.conversationId
      ) {
        result = {
          committed: false,
          conflict: true,
          winnerConversationId: binding.conversationId,
          winnerTabId: activeClaim.winnerTabId || null,
          reason: "active-winner"
        };
        return;
      }

      const mayReplace = allowReplace || pendingReplacement;
      if (binding && binding.conversationId !== conversationId && !mayReplace) {
        result = {
          committed: false,
          conflict: true,
          winnerConversationId: binding.conversationId,
          winnerTabId: null,
          reason: "website-already-bound"
        };
        return;
      }

      if (binding?.conversationId === conversationId) {
        if (typeof pageUrl === "string") {
          try {
            const parsedPage = new URL(pageUrl);
            if (
              (parsedPage.protocol === "http:" || parsedPage.protocol === "https:") &&
              getWebsiteKey(parsedPage.href) === websiteKey
            ) {
              parsedPage.username = "";
              parsedPage.password = "";
              for (const key of [...parsedPage.searchParams.keys()]) {
                if (/^(utm_[a-z0-9_]+|gclid|dclid|fbclid|msclkid|mc_cid|mc_eid)$/i.test(key)) {
                  parsedPage.searchParams.delete(key);
                }
              }
              binding.lastPageUrl = parsedPage.href;
              binding.lastVisitedAt = now;
            }
          } catch {}
        }
        binding.updatedAt = now;
        bindings.put(binding);
        session.status = "bound";
        session.everBound = true;
        session.updatedAt = now;
        delete session.websiteKey;
        sessions.put(session);
        result = { committed: true, alreadyBound: true, conversationId, websiteKey };
        return;
      }

      const finishCommit = (displacedSession, displacedBindings, displacedTabs) => {
        if (displacedSession) {
          settleDisplacedSession({
            sessions,
            bindings,
            contexts,
            displacedSession,
            websiteKey,
            tabs: displacedTabs,
            boundSites: displacedBindings,
            workspaceState: displacedWorkspaceState
          });
        }

        let lastPageUrl = null;
        try {
          if (typeof pageUrl === "string") {
            const parsedPage = new URL(pageUrl);
            if (
              (parsedPage.protocol === "http:" || parsedPage.protocol === "https:") &&
              getWebsiteKey(parsedPage.href) === websiteKey
            ) {
              parsedPage.username = "";
              parsedPage.password = "";
              for (const key of [...parsedPage.searchParams.keys()]) {
                if (/^(utm_[a-z0-9_]+|gclid|dclid|fbclid|msclkid|mc_cid|mc_eid)$/i.test(key)) {
                  parsedPage.searchParams.delete(key);
                }
              }
              lastPageUrl = parsedPage.href;
            }
          }
        } catch {}
        bindings.put({
          websiteKey,
          conversationId,
          lastPageUrl,
          lastVisitedAt: now,
          updatedAt: now
        });
        session.status = "bound";
        session.everBound = true;
        session.updatedAt = now;
        delete session.websiteKey; // V1 field; V2 relationships live in websiteBindings.
        sessions.put(session);

        if (recordWinner || pendingReplacement) {
          const winnerType = pendingReplacement ? "replacement-winner" : "creation-winner";
          claims.put({
            websiteKey,
            type: winnerType,
            initiatedByTabId: activeClaim?.initiatedByTabId ?? tabId,
            previousConversationId: activeClaim?.previousConversationId || null,
            winnerConversationId: conversationId,
            winnerChatUrl: session.chatUrl,
            winnerTabId: tabId,
            createdAt: activeClaim?.createdAt || now,
            updatedAt: now,
            expiresAt: now + CLAIM_TTL_MS
          });
        }

        result = {
          committed: true,
          conversationId,
          websiteKey,
          replacedConversationId: binding?.conversationId || null,
          winnerTabId: tabId
        };
      };

      if (!binding || binding.conversationId === conversationId) {
        finishCommit(null, [], []);
        return;
      }

      const displacedId = binding.conversationId;
      let displacedSession = null;
      let displacedBindings = null;
      let displacedTabs = null;
      let displacedWorkspaceState = null;
      let reads = 4;
      const maybeFinish = () => {
        reads -= 1;
        if (reads === 0) finishCommit(displacedSession, displacedBindings, displacedTabs);
      };

      const displacedSessionRequest = sessions.get(displacedId);
      displacedSessionRequest.onsuccess = () => {
        displacedSession = displacedSessionRequest.result || null;
        maybeFinish();
      };
      displacedSessionRequest.onerror = () => { failure = displacedSessionRequest.error; tx.abort(); };

      const displacedBindingsRequest = bindings.index("byConversationId").getAll(displacedId);
      displacedBindingsRequest.onsuccess = () => {
        displacedBindings = displacedBindingsRequest.result || [];
        maybeFinish();
      };
      displacedBindingsRequest.onerror = () => { failure = displacedBindingsRequest.error; tx.abort(); };

      const displacedTabsRequest = contexts.index("byConversationId").getAll(displacedId);
      displacedTabsRequest.onsuccess = () => {
        displacedTabs = displacedTabsRequest.result || [];
        maybeFinish();
      };
      displacedTabsRequest.onerror = () => { failure = displacedTabsRequest.error; tx.abort(); };

      const displacedWorkspaceRequest = workspace.get("global");
      displacedWorkspaceRequest.onsuccess = () => {
        displacedWorkspaceState = displacedWorkspaceRequest.result || null;
        maybeFinish();
      };
      displacedWorkspaceRequest.onerror = () => { failure = displacedWorkspaceRequest.error; tx.abort(); };
    };

    const sessionRequest = sessions.get(conversationId);
    sessionRequest.onsuccess = () => { session = sessionRequest.result || null; finishRead(); };
    sessionRequest.onerror = () => { failure = sessionRequest.error; tx.abort(); };

    const bindingRequest = bindings.get(websiteKey);
    bindingRequest.onsuccess = () => { binding = bindingRequest.result || null; finishRead(); };
    bindingRequest.onerror = () => { failure = bindingRequest.error; tx.abort(); };

    const claimRequest = claims.get(websiteKey);
    claimRequest.onsuccess = () => { claim = claimRequest.result || null; finishRead(); };
    claimRequest.onerror = () => { failure = claimRequest.error; tx.abort(); };

    tx.oncomplete = () => resolve(result || { committed: false, conflict: true, reason: "not-committed" });
    tx.onabort = () => reject(failure || tx.error || new Error("Website binding commit aborted."));
  });
}
