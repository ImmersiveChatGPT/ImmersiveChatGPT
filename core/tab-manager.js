/* =========================================
   Immersive ChatGPT
   Core - Tab Manager
========================================= */

import {
  requestToPromise,
  transactionDone
} from "./database.js";


/* =========================================
   1. Read Tab Relationships
========================================= */

export async function getTabContext(db, tabId) {
  const tx = db.transaction(["tabContexts"], "readonly");
  const request = tx.objectStore("tabContexts").get(tabId);

  const [result] = await Promise.all([
    requestToPromise(request),
    transactionDone(tx)
  ]);

  return result || null;
}

export async function getTabsByConversation(db, conversationId) {
  const tx = db.transaction(["tabContexts"], "readonly");
  const request = tx
    .objectStore("tabContexts")
    .index("byConversationId")
    .getAll(conversationId);

  const [result] = await Promise.all([
    requestToPromise(request),
    transactionDone(tx)
  ]);

  return result || [];
}

export async function getAllTabContexts(db) {
  const tx = db.transaction(["tabContexts"], "readonly");
  const request = tx.objectStore("tabContexts").getAll();

  const [result] = await Promise.all([
    requestToPromise(request),
    transactionDone(tx)
  ]);

  return result || [];
}

export function updateTabWebsiteKey(db, tabId, websiteKey) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["tabContexts"], "readwrite");
    const store = tx.objectStore("tabContexts");
    let updated = false;
    const request = store.get(tabId);
    request.onsuccess = () => {
      const context = request.result || null;
      if (!context) return;
      context.websiteKey = websiteKey || null;
      context.lastActiveAt = Date.now();
      store.put(context);
      updated = true;
    };
    request.onerror = () => tx.abort();
    tx.oncomplete = () => resolve(updated);
    tx.onabort = () => reject(tx.error || new Error("Tab Website context update aborted."));
  });
}


/* =========================================
   1A. Begin New-Chat Replacement
========================================= */

/**
 * The iframe moved from /c/{id} to ChatGPT's new-chat home route.
 * Immediately release the old Website ↔ GPT binding, detach this Tab
 * from the old GPT, and preserve a pending replacement context for this Tab.
 *
 * The replacement website is the Tab's CURRENT website. If the browser Tab
 * is on Chrome's home page, the replacement remains pending without a site.
 */
export function beginSessionReplacement(
  db,
  { tabId, expectedConversationId, currentWebsiteKey = null, globalWorkspace = false }
) {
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

    let result = { success: false, reason: "no-context" };
    let failure = null;

    const abortWith = error => {
      failure = error;
      try { tx.abort(); } catch { /* transaction may already be inactive */ }
    };

    const contextRequest = contexts.get(tabId);
    contextRequest.onsuccess = () => {
      const context = contextRequest.result || null;
      if (!context) return;

      if (context.pendingReplacement) {
        result = {
          success: true,
          alreadyPending: true,
          previousConversationId: context.previousConversationId || null,
          replacementWebsiteKey: context.replacementWebsiteKey || null
        };
        return;
      }

      const previousConversationId = context.conversationId || null;
      if (!previousConversationId) return;
      if (expectedConversationId && expectedConversationId !== previousConversationId) {
        result = { success: false, reason: "stale-conversation" };
        return;
      }

      const replacementWebsiteKey = currentWebsiteKey || null;
      const now = Date.now();

      // This Tab leaves the old GPT immediately. The pending record is durable
      // and survives Service Worker suspension/restart.
      contexts.put({
        tabId,
        conversationId: null,
        pendingReplacement: true,
        lifecycleState: "pending-replacement",
        previousConversationId,
        replacementWebsiteKey,
        websiteKey: replacementWebsiteKey,
        replacementStartedAt: now,
        lastActiveAt: now
      });

      let session = null;
      let binding = null;
      let claim = null;
      let reads = replacementWebsiteKey ? 3 : 1;

      const finishInitialReads = () => {
        reads -= 1;
        if (reads !== 0) return;

        // Release only the Website currently being replaced, and only when
        // that Website still points to the GPT this Tab just left.
        const releasedBinding = Boolean(
          replacementWebsiteKey &&
          binding &&
          binding.conversationId === previousConversationId
        );
        if (releasedBinding) bindings.delete(replacementWebsiteKey);

        // Keep an existing pending claim from another live Tab. Otherwise,
        // this explicit New Chat action owns a 30-minute Website lease. The
        // Tab-local pending context itself remains durable beyond that lease.
        if (replacementWebsiteKey) {
          const anotherPendingReplacement =
            claim?.type === "pending-replacement" &&
            claim.initiatedByTabId !== tabId &&
            (!claim.expiresAt || claim.expiresAt >= now);

          if (!anotherPendingReplacement) {
            claims.put({
              websiteKey: replacementWebsiteKey,
              type: "pending-replacement",
              initiatedByTabId: tabId,
              previousConversationId,
              createdAt: now,
              updatedAt: now,
              expiresAt: now + 30 * 60 * 1000
            });
          }
        }

        let globalWorkspacePending = false;
        if (globalWorkspace && !replacementWebsiteKey) {
          const workspaceRequest = workspace.get("global");
          workspaceRequest.onsuccess = () => {
            const state = workspaceRequest.result || null;
            const workspaceIsEmpty = !state || state.status === "empty";
            const workspaceOwnsThisConversation =
              state?.status === "ready" && state.conversationId === previousConversationId;
            const alreadyPendingForThisTab =
              state?.status === "pending" && state.sourceTabId === tabId;

            if (workspaceIsEmpty || workspaceOwnsThisConversation) {
              workspace.put({
                key: "global",
                status: "pending",
                conversationId: null,
                sourceTabId: tabId,
                previousConversationId,
                updatedAt: now
              });
              globalWorkspacePending = true;
            } else if (alreadyPendingForThisTab) {
              globalWorkspacePending = true;
            }
          };
          workspaceRequest.onerror = () => abortWith(workspaceRequest.error);
        }

        if (!session) {
          result = {
            success: true,
            previousConversationId,
            previousWebsiteKey: replacementWebsiteKey,
            replacementWebsiteKey,
            releasedBinding,
            previousSessionFound: false,
            globalWorkspacePending
          };
          return;
        }

        // Recalculate references after the current Tab and (if applicable)
        // its Website binding have been removed, all within this transaction.
        let remainingTabs = null;
        let remainingBindings = null;
        let workspaceState = null;
        let pendingQueries = 3;

        const finishReferenceCheck = () => {
          pendingQueries -= 1;
          if (pendingQueries !== 0) return;

          const tabs = remainingTabs || [];
          const sites = remainingBindings || [];
          const globalWorkspacePreserved = workspaceState?.conversationId === previousConversationId ||
            (workspaceState?.status === "pending" && workspaceState?.previousConversationId === previousConversationId);

          if (tabs.length === 0 && sites.length === 0 && !globalWorkspacePreserved) {
            // Only the extension's local metadata is removed. ChatGPT account
            // history is never touched by this extension.
            sessions.delete(previousConversationId);
          } else {
            if (session.ownerTabId === tabId || !tabs.some(item => item.tabId === session.ownerTabId)) {
              if (tabs.length > 0) {
                tabs.sort((a, b) =>
                  (b.lastActiveAt || 0) - (a.lastActiveAt || 0) || a.tabId - b.tabId
                );
                session.ownerTabId = tabs[0].tabId;
              } else {
                session.ownerTabId = null;
              }
            }
            session.status = sites.length > 0 ? "bound" : "detached";
            session.updatedAt = now;
            sessions.put(session);
          }

          result = {
            success: true,
            previousConversationId,
            previousWebsiteKey: replacementWebsiteKey,
            replacementWebsiteKey,
            releasedBinding,
            remainingWebsiteCount: sites.length,
            remainingTabCount: tabs.length,
            previousSessionPreserved: tabs.length > 0 || sites.length > 0 || globalWorkspacePreserved,
            globalWorkspacePending,
            globalWorkspacePreserved
          };
        };

        const tabsRequest = contexts.index("byConversationId").getAll(previousConversationId);
        tabsRequest.onsuccess = () => {
          remainingTabs = tabsRequest.result || [];
          finishReferenceCheck();
        };
        tabsRequest.onerror = () => abortWith(tabsRequest.error);

        const bindingsRequest = bindings.index("byConversationId").getAll(previousConversationId);
        bindingsRequest.onsuccess = () => {
          remainingBindings = bindingsRequest.result || [];
          finishReferenceCheck();
        };
        bindingsRequest.onerror = () => abortWith(bindingsRequest.error);

        const workspaceStateRequest = workspace.get("global");
        workspaceStateRequest.onsuccess = () => {
          workspaceState = workspaceStateRequest.result || null;
          finishReferenceCheck();
        };
        workspaceStateRequest.onerror = () => abortWith(workspaceStateRequest.error);
      };

      const sessionRequest = sessions.get(previousConversationId);
      sessionRequest.onsuccess = () => {
        session = sessionRequest.result || null;
        finishInitialReads();
      };
      sessionRequest.onerror = () => abortWith(sessionRequest.error);

      if (replacementWebsiteKey) {
        const bindingRequest = bindings.get(replacementWebsiteKey);
        bindingRequest.onsuccess = () => {
          binding = bindingRequest.result || null;
          finishInitialReads();
        };
        bindingRequest.onerror = () => abortWith(bindingRequest.error);

        const claimRequest = claims.get(replacementWebsiteKey);
        claimRequest.onsuccess = () => {
          claim = claimRequest.result || null;
          finishInitialReads();
        };
        claimRequest.onerror = () => abortWith(claimRequest.error);
      }
    };
    contextRequest.onerror = () => abortWith(contextRequest.error);

    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || tx.error || new Error("Begin session replacement aborted."));
    tx.onerror = () => reject(failure || tx.error || new Error("Begin session replacement failed."));
  });
}

/* =========================================
   1B. Update Pending Replacement Website
========================================= */

export function updatePendingReplacementWebsite(db, tabId, websiteKey, { forceClaim = false } = {}) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["tabContexts", "creationClaims"], "readwrite");
    const contexts = tx.objectStore("tabContexts");
    const claims = tx.objectStore("creationClaims");
    let result = { updated: false };
    let failure = null;

    const contextRequest = contexts.get(tabId);
    contextRequest.onsuccess = () => {
      const context = contextRequest.result || null;
      if (!context?.pendingReplacement) return;

      const previousWebsiteKey = context.replacementWebsiteKey || null;
      const nextWebsiteKey = websiteKey || null;
      const now = Date.now();

      context.replacementWebsiteKey = nextWebsiteKey;
      context.websiteKey = nextWebsiteKey;
      context.lifecycleState = "pending-replacement";
      context.lastActiveAt = now;
      contexts.put(context);

      if (previousWebsiteKey && previousWebsiteKey !== nextWebsiteKey) {
        const allRequest = contexts.getAll();
        allRequest.onsuccess = () => {
          const anotherPendingTab = (allRequest.result || []).some(item =>
            item.tabId !== tabId &&
            item.pendingReplacement &&
            item.replacementWebsiteKey === previousWebsiteKey
          );
          if (!anotherPendingTab) {
            const oldClaimRequest = claims.get(previousWebsiteKey);
            oldClaimRequest.onsuccess = () => {
              if (
                oldClaimRequest.result?.type === "pending-replacement" &&
                oldClaimRequest.result.initiatedByTabId === tabId
              ) {
                claims.delete(previousWebsiteKey);
              }
            };
            oldClaimRequest.onerror = () => {
              failure = oldClaimRequest.error;
              tx.abort();
            };
          }
        };
        allRequest.onerror = () => {
          failure = allRequest.error;
          tx.abort();
        };
      }

      if (nextWebsiteKey) {
        const existingClaimRequest = claims.get(nextWebsiteKey);
        existingClaimRequest.onsuccess = () => {
          const existingClaim = existingClaimRequest.result || null;
          const anotherActiveReplacement =
            existingClaim?.type === "pending-replacement" &&
            existingClaim.initiatedByTabId !== tabId &&
            (!existingClaim.expiresAt || existingClaim.expiresAt >= now);
          const activeWinner =
            ["creation-winner", "replacement-winner", "navigation-winner"].includes(existingClaim?.type) &&
            (!existingClaim.expiresAt || existingClaim.expiresAt >= now);

          // Reopening or navigating a pending panel must not overwrite a
          // winner already committed by another Tab. A fresh explicit New
          // Chat event is handled separately in beginSessionReplacement().
          if (!anotherActiveReplacement && (!activeWinner || forceClaim)) {
            claims.put({
              websiteKey: nextWebsiteKey,
              type: "pending-replacement",
              initiatedByTabId: tabId,
              previousConversationId: context.previousConversationId || null,
              createdAt: now,
              updatedAt: now,
              expiresAt: now + 30 * 60 * 1000
            });
          }
        };
        existingClaimRequest.onerror = () => {
          failure = existingClaimRequest.error;
          tx.abort();
        };
      }

      result = {
        updated: true,
        previousWebsiteKey,
        replacementWebsiteKey: nextWebsiteKey
      };
    };
    contextRequest.onerror = () => {
      failure = contextRequest.error;
      tx.abort();
    };

    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || tx.error || new Error("Pending replacement update aborted."));
  });
}


/* =========================================
   2. Attach Tab To GPT
========================================= */

/**
 * Create or refresh a Tab ↔ GPT relationship.
 *
 * The existing owner is preserved while its Tab is still attached.
 * If the stored owner is no longer attached, the first live Tab becomes owner.
 */
export function attachTabToSession(db, { tabId, conversationId, websiteKey = null }) {
  if (!Number.isInteger(tabId) || !conversationId) {
    return Promise.reject(new Error("Invalid Tab or Conversation ID."));
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(["chatSessions", "tabContexts"], "readwrite");
    const completion = transactionDone(tx);
    const sessions = tx.objectStore("chatSessions");
    const contexts = tx.objectStore("tabContexts");

    let result = null;
    let failure = null;

    const sessionRequest = sessions.get(conversationId);
    sessionRequest.onsuccess = () => {
      const session = sessionRequest.result;
      if (!session) {
        failure = new Error(`Chat session does not exist: ${conversationId}`);
        tx.abort();
        return;
      }

      const contextRequest = contexts.get(tabId);
      contextRequest.onsuccess = () => {
        const existing = contextRequest.result || null;

        if (
          existing &&
          existing.conversationId !== conversationId &&
          !existing.pendingReplacement
        ) {
          failure = new Error(
            "Tab already belongs to another GPT session. Replace its relationship first."
          );
          tx.abort();
          return;
        }

        const allTabsRequest = contexts
          .index("byConversationId")
          .getAll(conversationId);

        allTabsRequest.onsuccess = () => {
          const attachedTabs = allTabsRequest.result || [];
          const ownerIsAttached = attachedTabs.some(
            item => item.tabId === session.ownerTabId
          );

          if (!session.ownerTabId || !ownerIsAttached) {
            session.ownerTabId = tabId;
            session.updatedAt = Date.now();
            sessions.put(session);
          }

          result = {
            tabId,
            conversationId,
            websiteKey: websiteKey || null,
            pendingReplacement: false,
            lastActiveAt: Date.now()
          };

          contexts.put(result);
        };

        allTabsRequest.onerror = () => {
          failure = allTabsRequest.error;
          tx.abort();
        };
      };

      contextRequest.onerror = () => {
        failure = contextRequest.error;
        tx.abort();
      };
    };

    sessionRequest.onerror = () => {
      failure = sessionRequest.error;
      tx.abort();
    };

    completion.then(() => resolve(result)).catch(error => {
      reject(failure || error);
    });
  });
}


/* =========================================
   3. Replace Tab's Current GPT
========================================= */

/**
 * Move one Tab from its current GPT to another GPT.
 *
 * The old GPT is handed to one of its remaining Viewers if needed.
 * The new GPT's owner is preserved if already active.
 */
export async function replaceTabSession(db, { tabId, conversationId, websiteKey = null }) {
  const current = await getTabContext(db, tabId);

  // A pending-replacement context has already been detached from its old GPT.
  if (current?.pendingReplacement) {
    return attachTabToSession(db, { tabId, conversationId, websiteKey });
  }

  if (current && current.conversationId !== conversationId) {
    await removeTabAndHandoff(db, tabId);
  }

  return attachTabToSession(db, { tabId, conversationId, websiteKey });
}


/* =========================================
   4. Update Tab Activity
========================================= */

export function updateTabActivity(db, tabId) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["tabContexts"], "readwrite");
    const completion = transactionDone(tx);
    const store = tx.objectStore("tabContexts");
    const request = store.get(tabId);
    let result = null;

    request.onsuccess = () => {
      const context = request.result;
      if (!context) return;

      context.lastActiveAt = Date.now();
      store.put(context);
      result = context;
    };

    request.onerror = () => tx.abort();

    completion.then(() => resolve(result)).catch(reject);
  });
}


/* =========================================
   5. Remove Tab And Handoff Owner
========================================= */

/**
 * Remove a Tab ↔ GPT relationship.
 *
 * If this Tab owns the GPT and Viewers remain, the most recently active
 * Viewer becomes owner. If no Tabs remain, local extension data is removed.
 *
 * preserveBindingWhenOrphaned is used only when a Tab replaces its GPT while
 * on a browser page without a website key. In that case the old website
 * binding remains available for another Tab to reopen later.
 */
export function removeTabAndHandoff(db, tabId) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ["chatSessions", "websiteBindings", "tabContexts", "creationClaims", "workspaceState"],
      "readwrite"
    );
    const completion = transactionDone(tx);
    const sessions = tx.objectStore("chatSessions");
    const bindings = tx.objectStore("websiteBindings");
    const contexts = tx.objectStore("tabContexts");
    const claims = tx.objectStore("creationClaims");
    const workspace = tx.objectStore("workspaceState");

    let result = { removed: false };
    let failure = null;

    const contextRequest = contexts.get(tabId);
    contextRequest.onsuccess = () => {
      const context = contextRequest.result || null;
      if (!context) return;

      contexts.delete(tabId);

      if (context.pendingReplacement) {
        const websiteKey = context.replacementWebsiteKey || null;
        if (!websiteKey) {
          const workspaceRequest = workspace.get("global");
          workspaceRequest.onsuccess = () => {
            const state = workspaceRequest.result || null;
            if (state?.status === "pending" && state.sourceTabId === tabId) {
              const previousConversationId = state.previousConversationId || null;
              if (previousConversationId) {
                const previousSessionRequest = sessions.get(previousConversationId);
                previousSessionRequest.onsuccess = () => {
                  const previousSession = previousSessionRequest.result || null;
                  if (previousSession) {
                    workspace.put({
                      key: "global",
                      status: "ready",
                      conversationId: previousConversationId,
                      sourceTabId: null,
                      previousConversationId: null,
                      updatedAt: Date.now()
                    });
                    result = {
                      removed: true,
                      pendingReplacementRemoved: true,
                      globalWorkspaceRestoredConversationId: previousConversationId
                    };
                  } else {
                    workspace.put({ key: "global", status: "empty", conversationId: null, updatedAt: Date.now() });
                    result = { removed: true, pendingReplacementRemoved: true, globalWorkspaceRestoredConversationId: null };
                  }
                };
                previousSessionRequest.onerror = () => { failure = previousSessionRequest.error; tx.abort(); };
              } else {
                workspace.put({ key: "global", status: "empty", conversationId: null, updatedAt: Date.now() });
                result = { removed: true, pendingReplacementRemoved: true, globalWorkspaceRestoredConversationId: null };
              }
            } else {
              result = { removed: true, pendingReplacementRemoved: true };
            }
          };
          workspaceRequest.onerror = () => { failure = workspaceRequest.error; tx.abort(); };
          return;
        }

        const allRequest = contexts.getAll();
        allRequest.onsuccess = () => {
          const anotherPendingTab = (allRequest.result || []).some(item =>
            item.tabId !== tabId && item.pendingReplacement &&
            item.replacementWebsiteKey === websiteKey
          );
          if (!anotherPendingTab) {
            const claimRequest = claims.get(websiteKey);
            claimRequest.onsuccess = () => {
              if (
                claimRequest.result?.type === "pending-replacement" &&
                claimRequest.result.initiatedByTabId === tabId
              ) {
                claims.delete(websiteKey);
              }
            };
            claimRequest.onerror = () => { failure = claimRequest.error; tx.abort(); };
          }
          result = {
            removed: true,
            pendingReplacementRemoved: true,
            claimPreserved: anotherPendingTab,
            websiteKey
          };
        };
        allRequest.onerror = () => { failure = allRequest.error; tx.abort(); };
        return;
      }

      const conversationId = context.conversationId;
      if (!conversationId) {
        result = { removed: true, sessionFound: false };
        return;
      }

      const sessionRequest = sessions.get(conversationId);
      sessionRequest.onsuccess = () => {
        const session = sessionRequest.result || null;
        if (!session) {
          result = { removed: true, sessionFound: false };
          return;
        }

        let remainingTabs = null;
        let remainingBindings = null;
        let workspaceState = null;
        let reads = 3;
        const finish = () => {
          reads -= 1;
          if (reads !== 0) return;

          const tabs = remainingTabs || [];
          const sites = remainingBindings || [];
          const isGlobalWorkspace = workspaceState?.conversationId === conversationId ||
            (workspaceState?.status === "pending" && workspaceState?.previousConversationId === conversationId);
          const now = Date.now();

          if (tabs.length > 0) {
            if (session.ownerTabId === tabId || !tabs.some(item => item.tabId === session.ownerTabId)) {
              tabs.sort((a, b) =>
                (b.lastActiveAt || 0) - (a.lastActiveAt || 0) || a.tabId - b.tabId
              );
              session.ownerTabId = tabs[0].tabId;
              result.ownerTransferred = true;
              result.newOwnerTabId = tabs[0].tabId;
            }
            session.status = sites.length > 0 ? "bound" : "detached";
            session.updatedAt = now;
            sessions.put(session);
            result.removed = true;
            result.sessionPreserved = true;
            result.conversationId = conversationId;
            return;
          }

          if (sites.length > 0 || isGlobalWorkspace) {
            // No open Tabs, but a Website or the global workspace still refers to this GPT.
            session.ownerTabId = null;
            session.status = sites.length > 0 ? "bound" : "detached";
            session.updatedAt = now;
            sessions.put(session);
            result = {
              removed: true,
              sessionPreserved: true,
              bindingPreserved: sites.length > 0,
              globalWorkspacePreserved: isGlobalWorkspace,
              remainingWebsiteCount: sites.length,
              conversationId
            };
            return;
          }

          sessions.delete(conversationId);
          result = {
            removed: true,
            sessionDeleted: true,
            conversationId
          };
        };

        const tabsRequest = contexts.index("byConversationId").getAll(conversationId);
        tabsRequest.onsuccess = () => { remainingTabs = tabsRequest.result || []; finish(); };
        tabsRequest.onerror = () => { failure = tabsRequest.error; tx.abort(); };

        const bindingsRequest = bindings.index("byConversationId").getAll(conversationId);
        bindingsRequest.onsuccess = () => { remainingBindings = bindingsRequest.result || []; finish(); };
        bindingsRequest.onerror = () => { failure = bindingsRequest.error; tx.abort(); };

        const workspaceRequest = workspace.get("global");
        workspaceRequest.onsuccess = () => { workspaceState = workspaceRequest.result || null; finish(); };
        workspaceRequest.onerror = () => { failure = workspaceRequest.error; tx.abort(); };
      };
      sessionRequest.onerror = () => { failure = sessionRequest.error; tx.abort(); };
    };
    contextRequest.onerror = () => { failure = contextRequest.error; tx.abort(); };

    completion.then(() => resolve(result)).catch(error => {
      reject(failure || error);
    });
  });
}
