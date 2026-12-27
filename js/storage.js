/**
 * ============================================================================
 * STORAGE.JS — Quản lý lưu trữ cục bộ hoàn toàn trên trình duyệt
 * - API Key & Cài đặt nhẹ: lưu ở `localStorage`
 * - Hội thoại (kèm cây nhánh) & Nhân vật (kèm ảnh avatar nén): lưu ở `IndexedDB`
 *   (tự động fallback sang `localStorage` nếu trình duyệt chặn IndexedDB).
 * ============================================================================
 */
window.AppStorage = (function () {
  "use strict";

  const { STORAGE_KEYS, DEFAULT_SETTINGS, DEFAULT_CHARACTERS } = window.AppConfig;
  const DB_NAME = "gemini_mobile_chat_db";
  const DB_VERSION = 1;
  const STORE_CONVS = "conversations";
  const STORE_CHARS = "characters";

  let dbInstance = null;
  let useFallback = false;

  // --------------------------------------------------------------------------
  // 1. API KEY & CÀI ĐẶT (localStorage)
  // --------------------------------------------------------------------------

  function getApiKey() {
    try {
      return (localStorage.getItem(STORAGE_KEYS.API_KEY) || "").trim();
    } catch {
      return "";
    }
  }

  function saveApiKey(key) {
    try {
      localStorage.setItem(STORAGE_KEYS.API_KEY, String(key || "").trim());
    } catch (err) {
      console.error("Không thể lưu API Key vào localStorage:", err);
    }
  }

  function clearApiKey() {
    try {
      localStorage.removeItem(STORAGE_KEYS.API_KEY);
    } catch (err) {
      console.error("Không thể xóa API Key:", err);
    }
  }

  function getSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
      if (!raw) return { ...DEFAULT_SETTINGS };
      return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(settings) {
    try {
      localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
    } catch (err) {
      console.error("Không thể lưu cài đặt:", err);
    }
  }

  function getActiveChatId() {
    try {
      return localStorage.getItem(STORAGE_KEYS.ACTIVE_CHAT_ID) || "";
    } catch {
      return "";
    }
  }

  function saveActiveChatId(id) {
    try {
      if (id) localStorage.setItem(STORAGE_KEYS.ACTIVE_CHAT_ID, id);
      else localStorage.removeItem(STORAGE_KEYS.ACTIVE_CHAT_ID);
    } catch {
      // ignore
    }
  }

  function getCachedModels() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.MODELS_CACHE);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveCachedModels(models) {
    try {
      localStorage.setItem(STORAGE_KEYS.MODELS_CACHE, JSON.stringify(models || []));
    } catch {
      // ignore
    }
  }

  // --------------------------------------------------------------------------
  // 2. INDEXEDDB (Hội thoại & Nhân vật) kèm fallback localStorage
  // --------------------------------------------------------------------------

  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);
    if (useFallback || typeof indexedDB === "undefined") {
      useFallback = true;
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(STORE_CONVS)) {
            db.createObjectStore(STORE_CONVS, { keyPath: "id" });
          }
          if (!db.objectStoreNames.contains(STORE_CHARS)) {
            db.createObjectStore(STORE_CHARS, { keyPath: "id" });
          }
        };

        req.onsuccess = () => {
          dbInstance = req.result;
          resolve(dbInstance);
        };

        req.onerror = () => {
          console.warn("IndexedDB không khả dụng, chuyển sang localStorage:", req.error);
          useFallback = true;
          resolve(null);
        };
      } catch (err) {
        console.warn("Lỗi mở IndexedDB, chuyển sang localStorage:", err);
        useFallback = true;
        resolve(null);
      }
    });
  }

  function readFallbackData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.FALLBACK_DB);
      if (!raw) return { conversations: [], characters: [] };
      const data = JSON.parse(raw);
      return {
        conversations: Array.isArray(data.conversations) ? data.conversations : [],
        characters: Array.isArray(data.characters) ? data.characters : [],
      };
    } catch {
      return { conversations: [], characters: [] };
    }
  }

  function writeFallbackData(data) {
    try {
      localStorage.setItem(STORAGE_KEYS.FALLBACK_DB, JSON.stringify(data));
    } catch (err) {
      console.error("Bộ nhớ localStorage đã đầy:", err);
    }
  }

  async function idbGetAll(storeName) {
    const db = await openDB();
    if (!db) {
      const fb = readFallbackData();
      return fb[storeName] || [];
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPut(storeName, item) {
    const db = await openDB();
    if (!db) {
      const fb = readFallbackData();
      const list = fb[storeName] || [];
      const idx = list.findIndex((x) => x.id === item.id);
      if (idx >= 0) list[idx] = item;
      else list.push(item);
      fb[storeName] = list;
      writeFallbackData(fb);
      return item;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const req = tx.objectStore(storeName).put(item);
      req.onsuccess = () => resolve(item);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbDelete(storeName, id) {
    const db = await openDB();
    if (!db) {
      const fb = readFallbackData();
      fb[storeName] = (fb[storeName] || []).filter((x) => x.id !== id);
      writeFallbackData(fb);
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const req = tx.objectStore(storeName).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function idbClear(storeName) {
    const db = await openDB();
    if (!db) {
      const fb = readFallbackData();
      fb[storeName] = [];
      writeFallbackData(fb);
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const req = tx.objectStore(storeName).clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  // API thao tác Hội thoại
  async function loadConversations() {
    const list = await idbGetAll(STORE_CONVS);
    return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  const saveConversation = (conv) => idbPut(STORE_CONVS, conv);
  const deleteConversation = (id) => idbDelete(STORE_CONVS, id);
  const clearAllConversations = () => idbClear(STORE_CONVS);

  // API thao tác Nhân vật (tự khởi tạo bộ nhân vật mẫu ở lần chạy đầu)
  async function loadCharacters() {
    let list = await idbGetAll(STORE_CHARS);
    if (!list.length) {
      list = DEFAULT_CHARACTERS.map((c) => ({ ...c, createdAt: Date.now() }));
      for (const char of list) {
        await idbPut(STORE_CHARS, char);
      }
    }
    return list.sort((a, b) => {
      if (a.isDefault && !b.isDefault) return -1;
      if (!a.isDefault && b.isDefault) return 1;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });
  }

  const saveCharacter = (char) => idbPut(STORE_CHARS, char);
  const deleteCharacter = (id) => idbDelete(STORE_CHARS, id);

  // --------------------------------------------------------------------------
  // 3. XUẤT / NHẬP DỮ LIỆU (JSON & MARKDOWN)
  // --------------------------------------------------------------------------

  /** Tạo chuỗi Markdown đẹp từ nhánh tin nhắn đang xem của một hội thoại */
  function formatConversationToMarkdown(conv, messages, character) {
    const lines = [];
    lines.push(`# ${conv.title || "Cuộc trò chuyện"}`);
    lines.push("");
    lines.push(`- **Nhân vật:** ${character ? character.name : "Mặc định"}`);
    lines.push(`- **Model:** ${conv.model || "Gemini"}`);
    lines.push(`- **Cập nhật:** ${new Date(conv.updatedAt || Date.now()).toLocaleString("vi-VN")}`);
    if (conv.systemPrompt) {
      lines.push(`- **System Prompt:** ${conv.systemPrompt.replace(/\n/g, " ")}`);
    }
    lines.push("");
    lines.push("---");
    lines.push("");

    for (const msg of messages) {
      const roleTitle = msg.role === "user" ? "### 👤 Bạn" : `### ✦ ${character ? character.name : "AI"}`;
      const timeStr = msg.createdAt
        ? ` _(${new Date(msg.createdAt).toLocaleString("vi-VN")})_`
        : "";
      lines.push(`${roleTitle}${timeStr}`);
      lines.push("");
      lines.push(msg.text || (msg.error ? `> Lỗi: ${msg.error}` : "_(Trống)_"));
      lines.push("");
      lines.push("---");
      lines.push("");
    }

    return lines.join("\n");
  }

  /** Đóng gói toàn bộ dữ liệu để xuất file JSON (tuyệt đối KHÔNG xuất API Key) */
  function buildBackupPayload(conversations, characters, settings) {
    return JSON.stringify(
      {
        app: "gemini-mobile-chat",
        version: 1,
        exportedAt: new Date().toISOString(),
        settings: {
          model: settings.model,
          temperature: settings.temperature,
          maxOutputTokens: settings.maxOutputTokens,
          defaultSystemPrompt: settings.defaultSystemPrompt,
          enterToSend: settings.enterToSend,
        },
        characters,
        conversations,
      },
      null,
      2
    );
  }

  /** Kiểm tra và parse file JSON import */
  function parseBackupPayload(jsonText) {
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new Error("Tệp không phải định dạng JSON hợp lệ.");
    }

    if (!parsed || typeof parsed !== "object") {
      throw new Error("Cấu trúc tệp sao lưu không hợp lệ.");
    }

    const conversations = Array.isArray(parsed.conversations)
      ? parsed.conversations.filter((c) => c && c.id && c.nodes && typeof c.nodes === "object")
      : [];
    const characters = Array.isArray(parsed.characters)
      ? parsed.characters.filter((ch) => ch && ch.id && ch.name)
      : [];

    if (!conversations.length && !characters.length) {
      throw new Error("Tệp sao lưu không chứa hội thoại hoặc nhân vật hợp lệ.");
    }

    return {
      conversations,
      characters,
      settings: parsed.settings && typeof parsed.settings === "object" ? parsed.settings : null,
    };
  }

  return {
    getApiKey,
    saveApiKey,
    clearApiKey,
    getSettings,
    saveSettings,
    getActiveChatId,
    saveActiveChatId,
    getCachedModels,
    saveCachedModels,
    loadConversations,
    saveConversation,
    deleteConversation,
    clearAllConversations,
    loadCharacters,
    saveCharacter,
    deleteCharacter,
    formatConversationToMarkdown,
    buildBackupPayload,
    parseBackupPayload,
  };
})();
