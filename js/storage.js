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

  const {
    STORAGE_KEYS,
    DEFAULT_SETTINGS,
    DEFAULT_CHARACTERS,
    QUOTA_RESET_MS,
    DEFAULT_QUOTA_LIMITS,
    AVATAR_EMOJIS,
    AVATAR_COLORS,
  } = window.AppConfig;
  const DB_NAME = "gemini_mobile_chat_db";
  const DB_VERSION = 2;
  const STORE_CONVS = "conversations";
  const STORE_CHARS = "characters";
  const STORE_PERSONAS = "personas";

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
  // 1b. THEO DÕI HẠN MỨC QUOTA (Tự reset sau 7 ngày)
  // --------------------------------------------------------------------------

  function getLocalDayKey(ts = Date.now()) {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function createFreshQuotaState(existingLimits = null, now = Date.now()) {
    const resetMs = Number(QUOTA_RESET_MS) || 7 * 24 * 60 * 60 * 1000;
    return {
      limits: {
        ...DEFAULT_QUOTA_LIMITS,
        ...(existingLimits && typeof existingLimits === "object" ? existingLimits : {}),
      },
      autoDetected: false,
      lastAutoSource: "",
      cycleStartAt: now,
      cycleResetAt: now + resetMs,
      weeklyTokens: 0,
      weeklyRequests: 0,
      dailyKey: getLocalDayKey(now),
      dailyRequests: 0,
      dailyTokens: 0,
      // Mảng log các request trong vòng 60s để ước lượng TPM/RPM trượt
      minuteEvents: [],
      lastUpdatedAt: now,
    };
  }

  function normalizeQuotaState(raw, now = Date.now()) {
    const base = createFreshQuotaState(raw?.limits, now);
    if (!raw || typeof raw !== "object") return base;

    const resetMs = Number(QUOTA_RESET_MS) || 7 * 24 * 60 * 60 * 1000;
    const cycleResetAt = Number(raw.cycleResetAt) || 0;

    // Tự động reset toàn bộ chu kỳ 7 ngày khi đến hạn
    if (!cycleResetAt || now >= cycleResetAt) {
      const fresh = createFreshQuotaState(raw.limits, now);
      fresh.autoDetected = Boolean(raw.autoDetected);
      fresh.lastAutoSource = raw.lastAutoSource || "";
      return fresh;
    }

    const todayKey = getLocalDayKey(now);
    const isSameDay = raw.dailyKey === todayKey;
    const minuteCutoff = now - 60000;
    const minuteEvents = Array.isArray(raw.minuteEvents)
      ? raw.minuteEvents.filter((ev) => ev && Number(ev.ts) >= minuteCutoff)
      : [];

    return {
      limits: {
        tpmLimit: Math.max(0, parseInt(raw.limits?.tpmLimit, 10) || 0),
        rpmLimit: Math.max(0, parseInt(raw.limits?.rpmLimit, 10) || 0),
        rpdLimit: Math.max(0, parseInt(raw.limits?.rpdLimit, 10) || 0),
        weeklyTokenLimit: Math.max(0, parseInt(raw.limits?.weeklyTokenLimit, 10) || 0),
        weeklyRequestLimit: Math.max(0, parseInt(raw.limits?.weeklyRequestLimit, 10) || 0),
      },
      autoDetected: Boolean(raw.autoDetected),
      lastAutoSource: typeof raw.lastAutoSource === "string" ? raw.lastAutoSource : "",
      cycleStartAt: Number(raw.cycleStartAt) || cycleResetAt - resetMs,
      cycleResetAt,
      weeklyTokens: Math.max(0, Number(raw.weeklyTokens) || 0),
      weeklyRequests: Math.max(0, Number(raw.weeklyRequests) || 0),
      dailyKey: todayKey,
      dailyRequests: isSameDay ? Math.max(0, Number(raw.dailyRequests) || 0) : 0,
      dailyTokens: isSameDay ? Math.max(0, Number(raw.dailyTokens) || 0) : 0,
      minuteEvents,
      lastUpdatedAt: Number(raw.lastUpdatedAt) || now,
    };
  }

  function getQuotaState() {
    const now = Date.now();
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.QUOTA_STATE);
      const parsed = raw ? JSON.parse(raw) : null;
      const state = normalizeQuotaState(parsed, now);
      // Nếu vừa tự reset chu kỳ 7 ngày hoặc sang ngày mới thì lưu lại luôn
      if (!parsed || state.cycleResetAt !== parsed.cycleResetAt || state.dailyKey !== parsed.dailyKey) {
        saveQuotaState(state);
      }
      return state;
    } catch {
      return createFreshQuotaState(null, now);
    }
  }

  function saveQuotaState(quotaState) {
    try {
      localStorage.setItem(STORAGE_KEYS.QUOTA_STATE, JSON.stringify(quotaState));
    } catch (err) {
      console.error("Không thể lưu trạng thái quota:", err);
    }
  }

  function recordQuotaUsage({ totalTokens = 0, rateLimitHeaders = null } = {}) {
    const now = Date.now();
    const state = getQuotaState();
    const tokens = Math.max(0, Math.round(Number(totalTokens) || 0));

    state.weeklyRequests += 1;
    state.weeklyTokens += tokens;
    state.dailyRequests += 1;
    state.dailyTokens += tokens;
    state.minuteEvents = state.minuteEvents.filter((ev) => ev && Number(ev.ts) >= now - 60000);
    state.minuteEvents.push({ ts: now, tokens });
    state.lastUpdatedAt = now;

    // Nếu API / proxy trả header rate-limit thì tự động cập nhật trần quota
    if (rateLimitHeaders && typeof rateLimitHeaders === "object") {
      let updatedAuto = false;
      if (rateLimitHeaders.tpmLimit > 0) {
        state.limits.tpmLimit = rateLimitHeaders.tpmLimit;
        updatedAuto = true;
      }
      if (rateLimitHeaders.rpmLimit > 0) {
        state.limits.rpmLimit = rateLimitHeaders.rpmLimit;
        updatedAuto = true;
      }
      if (rateLimitHeaders.rpdLimit > 0) {
        state.limits.rpdLimit = rateLimitHeaders.rpdLimit;
        updatedAuto = true;
      }
      if (updatedAuto) {
        state.autoDetected = true;
        state.lastAutoSource = "HTTP Header";
      }
    }

    saveQuotaState(state);
    return state;
  }

  function resetQuotaUsage() {
    const current = getQuotaState();
    const fresh = createFreshQuotaState(current.limits, Date.now());
    fresh.autoDetected = current.autoDetected;
    fresh.lastAutoSource = current.lastAutoSource;
    saveQuotaState(fresh);
    return fresh;
  }

  // --------------------------------------------------------------------------
  // 2. INDEXEDDB (Hội thoại, Persona/OC & Nhân vật) kèm fallback localStorage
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
          if (!db.objectStoreNames.contains(STORE_PERSONAS)) {
            db.createObjectStore(STORE_PERSONAS, { keyPath: "id" });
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
      if (!raw) return { conversations: [], characters: [], personas: [] };
      const data = JSON.parse(raw);
      return {
        conversations: Array.isArray(data.conversations) ? data.conversations : [],
        characters: Array.isArray(data.characters) ? data.characters : [],
        personas: Array.isArray(data.personas) ? data.personas : [],
      };
    } catch {
      return { conversations: [], characters: [], personas: [] };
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

  // API thao tác Persona / OC
  async function loadPersonas() {
    const list = await idbGetAll(STORE_PERSONAS);
    return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  const savePersona = (persona) => idbPut(STORE_PERSONAS, persona);
  const deletePersona = (id) => idbDelete(STORE_PERSONAS, id);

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
  function buildBackupPayload(conversations, characters, settings, personas = []) {
    return JSON.stringify(
      {
        app: "gemini-mobile-chat",
        version: 2,
        exportedAt: new Date().toISOString(),
        settings: {
          model: settings.model,
          thinkingLevel: settings.thinkingLevel,
          temperature: settings.temperature,
          topP: settings.topP,
          topK: settings.topK,
          maxOutputTokens: settings.maxOutputTokens,
          activePersonaId: settings.activePersonaId || null,
          defaultSystemPrompt: settings.defaultSystemPrompt,
          enterToSend: settings.enterToSend,
        },
        personas,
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

  /** Tìm tên nhân vật RP tiếp theo không trùng (RP1, RP2, RP3...) */
  function getNextRpCharacterName(existingCharacters = []) {
    let maxNum = 0;
    for (const ch of existingCharacters) {
      const m = String(ch?.name || "").trim().match(/^rp\s*(\d+)$/i);
      if (m) {
        const n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
    }
    return `RP${maxNum + 1}`;
  }

  /**
   * Chuyển đổi JSON xuất từ Google AI Studio (`runSettings`, `systemInstruction`, `chunkedPrompt`)
   * sang định dạng hội thoại dạng cây (`nodes`) + 1 nhân vật mới (RP1, RP2, ...) của ứng dụng.
   */
  function parseGoogleAIStudioPayload(
    parsed,
    fallbackTitle = "Google AI Studio",
    existingCharacters = []
  ) {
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
    let pendingTokenCount = 0;
    let totalImportedTokens = 0;
    let lastTs = Date.now() - rawChunks.length * 1000;
    let firstUserText = "";

    const appendNode = ({ role, text, thought, finishReason, createTime, tokenCount }) => {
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
      if (Number.isFinite(tokenCount) && tokenCount > 0) {
        node.tokenCount = Math.round(tokenCount);
        totalImportedTokens += node.tokenCount;
      }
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
      const chunkTokens = Number(chunk.tokenCount) > 0 ? Number(chunk.tokenCount) : 0;

      if (chunk.role === "user") {
        if (pendingThought) {
          appendNode({
            role: "model",
            text: "",
            thought: pendingThought,
            finishReason: "",
            createTime: chunk.createTime,
            tokenCount: pendingTokenCount,
          });
          pendingThought = "";
          pendingTokenCount = 0;
        }
        if (!text.trim()) continue;
        appendNode({
          role: "user",
          text,
          createTime: chunk.createTime,
          tokenCount: chunkTokens,
        });
      } else {
        // Chunk model dạng thought riêng -> gom lại để gắn vào câu trả lời model kế tiếp
        if (chunk.isThought || (thought && !text.trim())) {
          pendingThought = pendingThought ? `${pendingThought}\n\n${thought}` : thought;
          pendingTokenCount += chunkTokens;
          continue;
        }
        if (!text.trim() && !thought && !pendingThought) continue;

        const mergedThought = [pendingThought, thought].filter(Boolean).join("\n\n");
        const mergedTokens = pendingTokenCount + chunkTokens;
        pendingThought = "";
        pendingTokenCount = 0;
        appendNode({
          role: "model",
          text,
          thought: mergedThought,
          finishReason: typeof chunk.finishReason === "string" ? chunk.finishReason : "",
          createTime: chunk.createTime,
          tokenCount: mergedTokens,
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
        tokenCount: pendingTokenCount,
      });
    }

    const cleanTitle = firstUserText
      ? firstUserText.replace(/\s+/g, " ").slice(0, 42) + (firstUserText.length > 42 ? "…" : "")
      : String(fallbackTitle || "Google AI Studio").replace(/\.json$/i, "").slice(0, 42) ||
        "Google AI Studio";

    const now = Date.now();
    // Luôn tạo 1 nhân vật MỚI (RP1, RP2, ...) để không bao giờ ghi đè lên nhân vật có sẵn
    const rpName = getNextRpCharacterName(existingCharacters);
    const paletteIdx = existingCharacters.length;
    const emojis = Array.isArray(AVATAR_EMOJIS) && AVATAR_EMOJIS.length ? AVATAR_EMOJIS : ["✦"];
    const colors = Array.isArray(AVATAR_COLORS) && AVATAR_COLORS.length ? AVATAR_COLORS : ["#1a2e2b"];
    const newChar = {
      id: makeImportId("char"),
      name: rpName,
      description: `Nhập từ Google AI Studio${fallbackTitle ? ` (${String(fallbackTitle).replace(/\.json$/i, "").slice(0, 32)})` : ""}`,
      emoji: emojis[(paletteIdx + 3) % emojis.length] || "✦",
      color: colors[paletteIdx % colors.length] || "#1a2e2b",
      avatarImage: null,
      systemPrompt: sysPrompt || "",
      isDefault: false,
      createdAt: now,
    };

    const conv = {
      id: makeImportId("chat"),
      title: cleanTitle,
      characterId: newChar.id,
      personaId: null,
      model: importedSettings.model || DEFAULT_SETTINGS.model,
      customSystemPrompt: null, // Kế thừa trực tiếp từ nhân vật RP mới tạo
      lastUsageTotalTokens: totalImportedTokens > 0 ? totalImportedTokens : 0,
      lastUsageNodeCount: totalImportedTokens > 0 ? Object.keys(nodes).length : 0,
      summaryDismissedAt: 0,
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
      characters: [newChar],
      personas: [],
      settings: Object.keys(importedSettings).length ? importedSettings : null,
    };
  }

  /** Kiểm tra và parse file JSON import (hỗ trợ cả backup của app và JSON từ Google AI Studio) */
  function parseBackupPayload(jsonText, fallbackTitle = "", existingCharacters = []) {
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
      return parseGoogleAIStudioPayload(parsed, fallbackTitle, existingCharacters);
    }

    const conversations = Array.isArray(parsed.conversations)
      ? parsed.conversations.filter((c) => c && c.id && c.nodes && typeof c.nodes === "object")
      : [];
    const characters = Array.isArray(parsed.characters)
      ? parsed.characters.filter((ch) => ch && ch.id && ch.name)
      : [];
    const personas = Array.isArray(parsed.personas)
      ? parsed.personas.filter((p) => p && p.id && p.name)
      : [];

    if (!conversations.length && !characters.length && !personas.length) {
      throw new Error("Tệp sao lưu không chứa hội thoại, persona hoặc nhân vật hợp lệ.");
    }

    return {
      format: "app-backup",
      conversations,
      characters,
      personas,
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
    getQuotaState,
    saveQuotaState,
    recordQuotaUsage,
    resetQuotaUsage,
    loadConversations,
    saveConversation,
    deleteConversation,
    clearAllConversations,
    loadCharacters,
    saveCharacter,
    deleteCharacter,
    loadPersonas,
    savePersona,
    deletePersona,
    formatConversationToMarkdown,
    buildBackupPayload,
    parseBackupPayload,
  };
})();
