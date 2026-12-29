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
          thinkingLevel: settings.thinkingLevel,
          temperature: settings.temperature,
          topP: settings.topP,
          topK: settings.topK,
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

  /** Tạo ID ngắn an toàn khi import hội thoại (hoạt động cả khi không có crypto) */
  function makeImportId(prefix) {
    if (typeof crypto !== "undefined" && crypto.randomUUID) {
      return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /** Trích xuất text từ systemInstruction dạng object/parts/string của Google AI Studio */
  function extractSystemInstructionText(sys) {
    if (!sys) return null;
    if (typeof sys === "string") return sys.trim() || null;
    if (typeof sys.text === "string" && sys.text.trim()) return sys.text.trim();
    if (Array.isArray(sys.parts)) {
      const joined = sys.parts
        .map((p) => (p && typeof p.text === "string" ? p.text : ""))
        .join("")
        .trim();
      return joined || null;
    }
    return null;
  }

  /**
   * Trích xuất text và thought từ một chunk của Google AI Studio.
   * Tránh nhân đôi nội dung khi chunk có cả `text` lẫn `parts`.
   */
  function extractChunkContent(chunk) {
    let text = "";
    let thought = "";

    if (Array.isArray(chunk.parts) && chunk.parts.length > 0) {
      for (const p of chunk.parts) {
        if (!p || typeof p.text !== "string") continue;
        if (p.thought || chunk.isThought) thought += p.text;
        else text += p.text;
      }
    }

    if (typeof chunk.text === "string" && chunk.text) {
      if (chunk.isThought) {
        if (!thought) thought = chunk.text;
      } else if (!text) {
        text = chunk.text;
      }
    }

    return { text, thought };
  }

  /** Parse thời gian ISO sang ms, đảm bảo luôn tăng dần nếu thiếu hoặc trùng */
  function parseTimestampMs(rawTime, fallbackMs) {
    if (rawTime) {
      const ms = Date.parse(rawTime);
      if (Number.isFinite(ms)) return ms;
    }
    return fallbackMs;
  }

  /**
   * Chuyển đổi JSON xuất từ Google AI Studio (`runSettings`, `systemInstruction`, `chunkedPrompt`)
   * sang định dạng hội thoại dạng cây (`nodes`) của ứng dụng.
   */
  function parseGoogleAIStudioPayload(parsed, fallbackTitle = "Google AI Studio") {
    const rs = parsed.runSettings && typeof parsed.runSettings === "object" ? parsed.runSettings : {};
    const sysPrompt = extractSystemInstructionText(parsed.systemInstruction);
    const rawChunks = Array.isArray(parsed.chunkedPrompt?.chunks)
      ? parsed.chunkedPrompt.chunks
      : [];

    const importedSettings = {};
    if (typeof rs.model === "string" && rs.model.trim()) {
      importedSettings.model = rs.model.replace(/^models\//, "").trim();
    }
    if (Number.isFinite(Number(rs.temperature))) {
      importedSettings.temperature = Math.min(2, Math.max(0, Number(rs.temperature)));
    }
    if (Number.isFinite(Number(rs.topP)) && Number(rs.topP) > 0 && Number(rs.topP) <= 1) {
      importedSettings.topP = Number(rs.topP);
    }
    if (Number.isFinite(parseInt(rs.topK, 10)) && parseInt(rs.topK, 10) >= 1) {
      importedSettings.topK = parseInt(rs.topK, 10);
    }
    if (Number.isFinite(parseInt(rs.maxOutputTokens, 10)) && parseInt(rs.maxOutputTokens, 10) >= 64) {
      importedSettings.maxOutputTokens = Math.min(1048576, parseInt(rs.maxOutputTokens, 10));
    }
    const rawThinkingLevel =
      rs.thinkingLevel || rs.thinkingConfig?.thinkingLevel || rs.thinking_level;
    if (typeof rawThinkingLevel === "string" && rawThinkingLevel.trim()) {
      importedSettings.thinkingLevel = rawThinkingLevel.trim().toUpperCase();
    }

    const nodes = {};
    let parentId = null;
    let pendingThought = "";
    let lastTs = Date.now() - rawChunks.length * 1000;
    let firstUserText = "";

    const appendNode = ({ role, text, thought, finishReason, createTime }) => {
      const id = makeImportId("msg");
      const parsedTs = parseTimestampMs(createTime, lastTs + 1);
      const createdAt = parsedTs > lastTs ? parsedTs : lastTs + 1;
      lastTs = createdAt;

      const node = {
        id,
        parentId,
        role,
        text: text || "",
        createdAt,
      };
      if (role === "model") {
        node.thought = thought || "";
        node.model = importedSettings.model || DEFAULT_SETTINGS.model;
        node.finishReason = finishReason || "";
        node.stopped = false;
        node.error = null;
        node.errorCode = null;
      }

      nodes[id] = node;
      parentId = id;
      if (role === "user" && !firstUserText && node.text.trim()) {
        firstUserText = node.text.trim();
      }
    };

    for (const chunk of rawChunks) {
      if (!chunk || (chunk.role !== "user" && chunk.role !== "model")) continue;
      const { text, thought } = extractChunkContent(chunk);

      if (chunk.role === "user") {
        if (pendingThought) {
          appendNode({
            role: "model",
            text: "",
            thought: pendingThought,
            finishReason: "",
            createTime: chunk.createTime,
          });
          pendingThought = "";
        }
        if (!text.trim()) continue;
        appendNode({
          role: "user",
          text,
          createTime: chunk.createTime,
        });
      } else {
        // Chunk model dạng thought riêng -> gom lại để gắn vào câu trả lời model kế tiếp
        if (chunk.isThought || (thought && !text.trim())) {
          pendingThought = pendingThought ? `${pendingThought}\n\n${thought}` : thought;
          continue;
        }
        if (!text.trim() && !thought && !pendingThought) continue;

        const mergedThought = [pendingThought, thought].filter(Boolean).join("\n\n");
        pendingThought = "";
        appendNode({
          role: "model",
          text,
          thought: mergedThought,
          finishReason: typeof chunk.finishReason === "string" ? chunk.finishReason : "",
          createTime: chunk.createTime,
        });
      }
    }

    if (pendingThought) {
      appendNode({
        role: "model",
        text: "",
        thought: pendingThought,
        finishReason: "",
        createTime: null,
      });
    }

    const cleanTitle = firstUserText
      ? firstUserText.replace(/\s+/g, " ").slice(0, 42) + (firstUserText.length > 42 ? "…" : "")
      : String(fallbackTitle || "Google AI Studio").replace(/\.json$/i, "").slice(0, 42) ||
        "Google AI Studio";

    const now = Date.now();
    const conv = {
      id: makeImportId("chat"),
      title: cleanTitle,
      characterId: DEFAULT_CHARACTERS[0]?.id || null,
      model: importedSettings.model || DEFAULT_SETTINGS.model,
      customSystemPrompt: sysPrompt,
      nodes,
      currentLeafId: parentId,
      createdAt: Object.values(nodes)[0]?.createdAt || now,
      updatedAt: lastTs || now,
    };

    if (!Object.keys(nodes).length && !sysPrompt && !Object.keys(importedSettings).length) {
      throw new Error("Tệp Google AI Studio không chứa tin nhắn hoặc cài đặt hợp lệ.");
    }

    return {
      format: "google-ai-studio",
      conversations: [conv],
      characters: [],
      settings: Object.keys(importedSettings).length ? importedSettings : null,
    };
  }

  /** Kiểm tra và parse file JSON import (hỗ trợ cả backup của app và JSON từ Google AI Studio) */
  function parseBackupPayload(jsonText, fallbackTitle = "") {
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new Error("Tệp không phải định dạng JSON hợp lệ.");
    }

    if (!parsed || typeof parsed !== "object") {
      throw new Error("Cấu trúc tệp sao lưu không hợp lệ.");
    }

    // Tự nhận diện định dạng Google AI Studio (`runSettings` / `chunkedPrompt`)
    if (
      (parsed.chunkedPrompt && typeof parsed.chunkedPrompt === "object") ||
      (parsed.runSettings && typeof parsed.runSettings === "object" && !Array.isArray(parsed.conversations))
    ) {
      return parseGoogleAIStudioPayload(parsed, fallbackTitle);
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
      format: "app-backup",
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
