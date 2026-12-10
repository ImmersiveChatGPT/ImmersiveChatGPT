
/* =========================================
   Immersive ChatGPT
   Core - Session Manager
========================================= */

import {
  getConversationId
} from "./site-manager.js";

import {
  requestToPromise,
  transactionDone
} from "./database.js";


/* =========================================
   1. Normalize ChatGPT URL
========================================= */

export function normalizeChatUrl(chatUrl) {

  const conversationId = getConversationId(chatUrl);

  if (!conversationId) {
    return null;
  }

  return `https://chatgpt.com/c/${conversationId}`;
}


/* =========================================
   2. Get Chat Session
========================================= */

export async function getSession(
  db,
  conversationId
) {

  const tx = db.transaction(
    ["chatSessions"],
    "readonly"
  );

  const request = tx
    .objectStore("chatSessions")
    .get(conversationId);

  const [result] = await Promise.all([
    requestToPromise(request),
    transactionDone(tx)
  ]);

  return result || null;

}


/* =========================================
   3. Register Chat Session
========================================= */

/**
 * 首次捕获 ChatGPT 真实会话 URL 时建立记录。
 *
 * 已存在的会话不会因为被其他 Tab 打开
 * 而改变原来的 Owner。
 *
 * 注意：
 * 这里只负责 GPT Session。
 * Tab 关系和 Website 关系由其他模块管理。
 */

export function registerChatSession(
  db,
  {
    tabId,
    chatUrl
  }
) {

  if (!Number.isInteger(tabId)) {

    return Promise.reject(
      new Error("Invalid Tab ID.")
    );

  }

  const normalizedUrl = normalizeChatUrl(chatUrl);

  if (!normalizedUrl) {

    return Promise.reject(
      new Error("Invalid ChatGPT conversation URL.")
    );

  }

  const conversationId = getConversationId(
    normalizedUrl
  );

  return new Promise((resolve, reject) => {

    const tx = db.transaction(
      ["chatSessions"],
      "readwrite"
    );

    const store = tx.objectStore("chatSessions");

    const request = store.get(conversationId);

    let result = null;


    request.onsuccess = () => {

      const existing = request.result;

      const now = Date.now();


      // ---------------------------------
      // A. 会话已经存在
      // ---------------------------------

      if (existing) {

        existing.chatUrl = normalizedUrl;

        existing.updatedAt = now;

        store.put(existing);

        result = {
          created: false,
          conversationId,
          chatUrl: normalizedUrl,
          session: existing
        };

        return;

      }


      // ---------------------------------
      // B. 首次发现真实 GPT URL
      // ---------------------------------

      const newSession = {

        conversationId,

        chatUrl: normalizedUrl,

        ownerTabId: tabId,

        status: "pending",

        everBound: false,

        createdAt: now,

        updatedAt: now

      };


      store.add(newSession);

      result = {

        created: true,

        conversationId,

        chatUrl: normalizedUrl,

        session: newSession

      };

    };


    // ---------------------------------
    // C. 事务完成
    // ---------------------------------

    tx.oncomplete = () => {

      resolve(result);

    };


    tx.onerror = () => {

      reject(
        tx.error ||
        new Error("Session registration failed.")
      );

    };


    tx.onabort = () => {

      reject(
        tx.error ||
        new Error("Session transaction aborted.")
      );

    };

  });

}


/* =========================================
   4. Check Session Status
========================================= */

export async function getSessionStatus(
  db,
  conversationId
) {

  const session = await getSession(
    db,
    conversationId
  );

  if (!session) {
    return "not-found";
  }

  return session.status;

}


/* =========================================
   5. Find Sessions By Owner Tab
========================================= */

export async function getSessionsByOwnerTab(
  db,
  tabId
) {

  const tx = db.transaction(
    ["chatSessions"],
    "readonly"
  );

  const index = tx
    .objectStore("chatSessions")
    .index("byOwnerTabId");

  const request = index.getAll(tabId);

  const [result] = await Promise.all([
    requestToPromise(request),
    transactionDone(tx)
  ]);

  return result;

}
