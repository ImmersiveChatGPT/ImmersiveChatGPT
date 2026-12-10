/* =========================================
   Immersive ChatGPT
   Core - Shared Workspace State
========================================= */

import { requestToPromise, transactionDone } from "./database.js";

const GLOBAL_WORKSPACE_KEY = "global";

export async function getGlobalWorkspaceState(db) {
  const tx = db.transaction(["workspaceState"], "readonly");
  const request = tx.objectStore("workspaceState").get(GLOBAL_WORKSPACE_KEY);
  const [result] = await Promise.all([requestToPromise(request), transactionDone(tx)]);
  return result || { key: GLOBAL_WORKSPACE_KEY, status: "empty", conversationId: null };
}

export function setGlobalWorkspaceConversation(db, { conversationId, sourceTabId = null }) {
  if (typeof conversationId !== "string" || !conversationId) {
    return Promise.reject(new Error("A valid global workspace Conversation ID is required."));
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["workspaceState"], "readwrite");
    const store = tx.objectStore("workspaceState");
    let previous = null;
    const request = store.get(GLOBAL_WORKSPACE_KEY);
    request.onsuccess = () => {
      previous = request.result || null;
      store.put({
        key: GLOBAL_WORKSPACE_KEY,
        status: "ready",
        conversationId,
        sourceTabId,
        previousConversationId: previous?.conversationId || previous?.previousConversationId || null,
        updatedAt: Date.now()
      });
    };
    request.onerror = () => tx.abort();
    tx.oncomplete = () => resolve(previous);
    tx.onabort = () => reject(tx.error || new Error("Global workspace update aborted."));
  });
}

export function clearGlobalWorkspace(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["workspaceState"], "readwrite");
    tx.objectStore("workspaceState").put({
      key: GLOBAL_WORKSPACE_KEY,
      status: "empty",
      conversationId: null,
      updatedAt: Date.now()
    });
    tx.oncomplete = () => resolve(true);
    tx.onabort = () => reject(tx.error || new Error("Global workspace clear aborted."));
  });
}
