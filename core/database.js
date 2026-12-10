/* =========================================
   Immersive ChatGPT
   Core Database - IndexedDB schema V2
========================================= */

const DB_NAME = "immersive-chatgpt";
const DB_VERSION = 3;

let databasePromise = null;

export function openDatabase() {
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = event => {
      const db = request.result;
      const tx = request.transaction;
      let migratedLegacyBindingCount = 0;
      console.log("[Immersive ChatGPT] Upgrading database schema:", event.oldVersion, "->", DB_VERSION);

      // GPT sessions. Website membership is no longer stored on this record.
      let sessions;
      if (!db.objectStoreNames.contains("chatSessions")) {
        sessions = db.createObjectStore("chatSessions", {
          keyPath: "conversationId"
        });
      } else {
        sessions = tx.objectStore("chatSessions");
      }

      if (sessions.indexNames.contains("byWebsiteKey")) {
        sessions.deleteIndex("byWebsiteKey");
      }
      if (!sessions.indexNames.contains("byOwnerTabId")) {
        sessions.createIndex("byOwnerTabId", "ownerTabId", { unique: false });
      }

      // One website -> one conversation; conversationId is intentionally non-unique.
      let bindings;
      if (!db.objectStoreNames.contains("websiteBindings")) {
        bindings = db.createObjectStore("websiteBindings", {
          keyPath: "websiteKey"
        });
      } else {
        bindings = tx.objectStore("websiteBindings");
      }
      if (!bindings.indexNames.contains("byConversationId")) {
        bindings.createIndex("byConversationId", "conversationId", { unique: false });
      }

      // One current conversation per browser Tab.
      let contexts;
      if (!db.objectStoreNames.contains("tabContexts")) {
        contexts = db.createObjectStore("tabContexts", { keyPath: "tabId" });
      } else {
        contexts = tx.objectStore("tabContexts");
      }
      if (!contexts.indexNames.contains("byConversationId")) {
        contexts.createIndex("byConversationId", "conversationId", { unique: false });
      }

      if (!db.objectStoreNames.contains("creationClaims")) {
        db.createObjectStore("creationClaims", { keyPath: "websiteKey" });
      }

      // A single global GPT workspace is shared by Tabs without a Website.
      // This is independent of Website -> Conversation bindings.
      if (!db.objectStoreNames.contains("workspaceState")) {
        db.createObjectStore("workspaceState", { keyPath: "key" });
      }

      // V1 stored a single websiteKey on each session. Migrate that legacy
      // relationship into the V2 Website -> Conversation binding store.
      // Existing explicit bindings always win if a conflict is encountered.
      if (event.oldVersion < 2) {
        const cursorRequest = sessions.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) {
            console.log("[Immersive ChatGPT] V1 session mapping migration:", {
              migratedLegacyBindingCount,
              targetSchema: DB_VERSION
            });
            return;
          }

          const session = cursor.value;
          const legacyWebsiteKey = session.websiteKey;

          if (!legacyWebsiteKey) {
            cursor.continue();
            return;
          }

          const bindingRequest = bindings.get(legacyWebsiteKey);
          bindingRequest.onsuccess = () => {
            if (!bindingRequest.result) {
              bindings.put({
                websiteKey: legacyWebsiteKey,
                conversationId: session.conversationId,
                updatedAt: session.updatedAt || Date.now()
              });
              migratedLegacyBindingCount += 1;
            }

            delete session.websiteKey;
            cursor.update(session);
            cursor.continue();
          };
        };
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        databasePromise = null;
      };
      console.log("[Immersive ChatGPT] Database opened:", DB_NAME, "schema:", DB_VERSION);
      resolve(db);
    };

    request.onerror = () => {
      databasePromise = null;
      reject(request.error);
    };

    request.onblocked = () => {
      console.warn("[Immersive ChatGPT] Database upgrade blocked by another open connection.");
    };
  });

  return databasePromise;
}

export function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve(), { once: true });
    transaction.addEventListener("abort", () => reject(
      transaction.error || new Error("Database transaction aborted.")
    ), { once: true });
    transaction.addEventListener("error", () => reject(
      transaction.error || new Error("Database transaction failed.")
    ), { once: true });
  });
}
