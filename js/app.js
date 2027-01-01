/**
 * ============================================================================
 * APP.JS — Bộ điều phối chính của ứng dụng Gemini Chat (Mobile-First)
 * Quản lý:
 *   - Cổng xác thực API Key & Đổi Key / Đăng xuất
 *   - Cấu trúc hội thoại dạng cây (Branching thật cho Edit & Regenerate)
 *   - Streaming SSE mượt mà với requestAnimationFrame & nút Dừng tạo
 *   - Quản lý nhiều Nhân vật (Avatar emoji/màu/ảnh tải lên + System Prompt)
 *   - Cài đặt AI, Xuất/Nhập JSON & Markdown, Cử chỉ vuốt mở Sidebar trên mobile
 * ============================================================================
 */
(function () {
  "use strict";

  const Config = window.AppConfig;
  const UI = window.AppUI;
  const Storage = window.AppStorage;
  const API = window.GeminiAPI;
  const MD = window.AppMarkdown;
  const { $, $$ } = UI;

  // --------------------------------------------------------------------------
  // TRẠNG THÁI ỨNG DỤNG (SINGLE SOURCE OF TRUTH)
  // --------------------------------------------------------------------------
  const state = {
    apiKey: "",
    settings: { ...Config.DEFAULT_SETTINGS },
    models: [], // Danh sách model lấy từ API (hoặc fallback)
    conversations: [],
    personas: [],
    characters: [],
    activeChatId: null,
    drawerTab: "chats", // "chats" | "personas" | "characters"
    searchQuery: "",

    // Streaming state
    isStreaming: false,
    isSummarizing: false,
    abortController: null,
    streamingChatId: null,
    streamingNodeId: null,
    streamingStartedAt: 0,
    thinkingTimerId: null,
    rafId: null,

    // Auto-scroll state
    autoScroll: true,

    // Đang chỉnh sửa tin nhắn nào
    editingMessageId: null,

    // Chế độ nhập Persona/OC ("form" | "raw")
    personaMode: "form",

    // Trạng thái form chỉnh sửa nhân vật
    charDraft: {
      id: null,
      emoji: "✦",
      color: "#1a2e2b",
      avatarImage: null,
    },
  };

  // --------------------------------------------------------------------------
  // CÁC HÀM HỖ TRỢ CÂY HỘI THOẠI (BRANCHING) & PERSONA/OC
  // --------------------------------------------------------------------------

  /** Lấy object hội thoại đang mở */
  function getActiveChat() {
    if (!state.activeChatId) return null;
    return state.conversations.find((c) => c.id === state.activeChatId) || null;
  }

  /** Tìm nhân vật theo ID (fallback về nhân vật mặc định đầu tiên) */
  function getCharacterById(id) {
    return (
      state.characters.find((ch) => ch.id === id) ||
      state.characters.find((ch) => ch.isDefault) ||
      state.characters[0] ||
      Config.DEFAULT_CHARACTERS[0]
    );
  }

  /** Tìm Persona / OC theo ID */
  function getPersonaById(id) {
    if (!id) return null;
    return state.personas.find((p) => p.id === id) || null;
  }

  /** Lấy Persona / OC đang áp dụng cho cuộc trò chuyện */
  function getActivePersona(conv) {
    if (conv && conv.personaId) {
      const found = getPersonaById(conv.personaId);
      if (found) return found;
    }
    if (state.settings.activePersonaId) {
      return getPersonaById(state.settings.activePersonaId);
    }
    return null;
  }

  /** Ghép thông tin Persona / OC thành đoạn chỉ thị gọn gàng gửi kèm System Prompt */
  function buildPersonaPromptText(persona) {
    if (!persona) return "";
    if (persona.mode === "raw" && String(persona.rawText || "").trim()) {
      const head = persona.name ? `Tên: ${persona.name}\n` : "";
      return `[Persona / OC của người dùng]\n${head}${String(persona.rawText).trim()}`;
    }

    const lines = [];
    if (persona.name) lines.push(`- Tên: ${persona.name}`);
    if (persona.appearance) lines.push(`- Ngoại hình: ${persona.appearance}`);
    if (persona.abilities) lines.push(`- Năng lực / Kỹ năng: ${persona.abilities}`);
    if (persona.bio) lines.push(`- Tính cách & Tiểu sử / Ghi chú: ${persona.bio}`);
    if (!lines.length && String(persona.rawText || "").trim()) {
      return `[Persona / OC của người dùng]\n${String(persona.rawText).trim()}`;
    }
    if (!lines.length) return "";
    return `[Persona / OC của người dùng]\n${lines.join("\n")}`;
  }

  /** System Prompt gốc (không gồm phần tự động ghép Persona/OC) dùng cho ô Cài đặt */
  function getBaseSystemPrompt(conv) {
    if (conv && typeof conv.customSystemPrompt === "string") {
      return conv.customSystemPrompt;
    }
    if (conv) {
      const char = getCharacterById(conv.characterId);
      if (char && char.systemPrompt) return char.systemPrompt;
    }
    return state.settings.defaultSystemPrompt || "";
  }

  /** System Prompt hiệu lực gửi tới API (tự động ghép thêm Persona/OC nếu đang kích hoạt) */
  function getEffectiveSystemPrompt(conv) {
    const base = getBaseSystemPrompt(conv).trim();
    const personaText = buildPersonaPromptText(getActivePersona(conv));
    if (personaText && base) return `${base}\n\n${personaText}`;
    return base || personaText || "";
  }

  /** Format số token gọn đẹp (vd: 12450 -> 12.5k, 425100 -> 425.1k) */
  function formatCompactTokens(n) {
    const num = Math.max(0, Math.round(Number(n) || 0));
    if (num >= 1000000) return `${(num / 1000000).toFixed(2)}M`;
    if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
    return String(num);
  }

  /** Tính thống kê token & số tin nhắn user của nhánh đang xem */
  function computeChatStats(conv) {
    if (!conv) return { tokens: 0, userCount: 0, isRealTokens: false };
    const path = getActivePath(conv);
    const userCount = path.filter((n) => n.role === "user").length;
    const nodeCount = path.length;

    let estTokens = API.estimateTokens(getEffectiveSystemPrompt(conv));
    for (const node of path) {
      if (node.error) continue;
      if (typeof node.tokenCount === "number" && node.tokenCount > 0) {
        estTokens += node.tokenCount;
      } else {
        estTokens += API.estimateTokens(node.text || "");
        if (node.thought) estTokens += API.estimateTokens(node.thought);
      }
    }

    // Nếu đã có usageMetadata.totalTokenCount từ API và cùng độ dài hội thoại -> ưu tiên số thật
    const lastReal = Number(conv.lastUsageTotalTokens) || 0;
    const lastNodeCount = Number(conv.lastUsageNodeCount) || 0;
    if (lastReal > 0 && lastNodeCount === nodeCount) {
      return { tokens: lastReal, userCount, isRealTokens: true };
    }

    return { tokens: Math.max(estTokens, lastReal > 0 && nodeCount >= lastNodeCount ? lastReal : 0), userCount, isRealTokens: false };
  }

  /** Model hiệu lực cho cuộc trò chuyện */
  function getEffectiveModel(conv) {
    if (conv && conv.model) return conv.model;
    return state.settings.model || Config.DEFAULT_SETTINGS.model;
  }

  /** Truy ngược từ currentLeafId về root để lấy danh sách tin nhắn nhánh hiện tại */
  function getActivePath(conv) {
    if (!conv || !conv.nodes || !conv.currentLeafId) return [];
    const path = [];
    const visited = new Set();
    let currId = conv.currentLeafId;

    while (currId && conv.nodes[currId] && !visited.has(currId)) {
      visited.add(currId);
      path.push(conv.nodes[currId]);
      currId = conv.nodes[currId].parentId;
    }

    return path.reverse();
  }

  /** Lấy các tin nhắn anh em (cùng parentId) để hiển thị bộ chuyển nhánh < 1/2 > */
  function getSiblings(conv, nodeId) {
    const node = conv?.nodes?.[nodeId];
    if (!node) return [];
    return Object.values(conv.nodes)
      .filter((n) => (n.parentId || null) === (node.parentId || null))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  /** Đi xuống node lá mới nhất thuộc nhánh con của một node */
  function findNewestLeaf(conv, startId) {
    let currId = startId;
    const visited = new Set();
    while (currId && !visited.has(currId)) {
      visited.add(currId);
      const children = Object.values(conv.nodes)
        .filter((n) => n.parentId === currId)
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      if (!children.length) break;
      currId = children[0].id;
    }
    return currId;
  }

  /** Đảm bảo tạo mới một object hội thoại chuẩn */
  function createConversationObject(characterId) {
    const char = getCharacterById(characterId);
    const id = UI.uid("chat");
    const now = Date.now();
    return {
      id,
      title: "Đoạn chat mới",
      characterId: char ? char.id : null,
      personaId: state.settings.activePersonaId || null,
      model: state.settings.model,
      customSystemPrompt: null, // null = kế thừa System Prompt từ nhân vật
      lastUsageTotalTokens: 0,
      lastUsageNodeCount: 0,
      summaryDismissedAt: 0,
      nodes: {},
      currentLeafId: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  /** Lưu hội thoại xuống IndexedDB và cập nhật thứ tự mới nhất */
  async function persistConversation(conv) {
    conv.updatedAt = Date.now();
    const idx = state.conversations.findIndex((c) => c.id === conv.id);
    if (idx >= 0) state.conversations[idx] = conv;
    else state.conversations.unshift(conv);
    state.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    await Storage.saveConversation(conv);
  }

  // --------------------------------------------------------------------------
  // TỐI ƯU KHUNG NHÌN DI ĐỘNG (Xử lý bàn phím ảo với VisualViewport API)
  // --------------------------------------------------------------------------
  function setupMobileViewport() {
    const updateHeight = () => {
      const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
      document.documentElement.style.setProperty("--vvh", `${Math.round(h)}px`);
      if (state.autoScroll && state.isStreaming) {
        scrollToBottom(false);
      }
    };

    updateHeight();
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", updateHeight);
      window.visualViewport.addEventListener("scroll", updateHeight);
    } else {
      window.addEventListener("resize", updateHeight);
    }
  }

  // --------------------------------------------------------------------------
  // 1. CỔNG XÁC THỰC API KEY & ĐĂNG XUẤT
  // --------------------------------------------------------------------------

  function setAuthError(msg) {
    const alert = $("#auth-alert");
    const text = $("#auth-alert-text");
    if (!msg) {
      alert.classList.add("hidden");
      text.textContent = "";
      return;
    }
    text.textContent = msg;
    alert.classList.remove("hidden");
  }

  function setAuthLoading(loading) {
    const btn = $("#auth-submit-btn");
    const input = $("#auth-key-input");
    const spinner = $("#auth-submit-spinner");
    const label = $("#auth-submit-label");

    btn.disabled = loading;
    input.disabled = loading;
    spinner.classList.toggle("hidden", !loading);
    label.textContent = loading ? "Đang kiểm tra với Google..." : "Kiểm tra & Đăng nhập";
  }

  function showAuthGate(prefillError = "") {
    $("#app-shell").classList.add("hidden");
    const gate = $("#auth-gate");
    gate.classList.remove("hidden", "is-leaving");
    setAuthLoading(false);
    setAuthError(prefillError);
    $("#auth-key-input").value = "";
    setTimeout(() => $("#auth-key-input").focus(), 120);
  }

  async function enterMainApp() {
    const gate = $("#auth-gate");
    gate.classList.add("is-leaving");
    setTimeout(() => {
      gate.classList.add("hidden");
      gate.classList.remove("is-leaving");
    }, 220);

    $("#app-shell").classList.remove("hidden");
    $("#drawer-key-preview").textContent = UI.maskKey(state.apiKey);

    // Đảm bảo có ít nhất một đoạn chat đang mở
    const restoredId = Storage.getActiveChatId();
    if (restoredId && state.conversations.some((c) => c.id === restoredId)) {
      state.activeChatId = restoredId;
    } else if (state.conversations.length > 0) {
      state.activeChatId = state.conversations[0].id;
    } else {
      const firstChat = createConversationObject(state.characters[0]?.id);
      await persistConversation(firstChat);
      state.activeChatId = firstChat.id;
    }

    Storage.saveActiveChatId(state.activeChatId);
    ensureValidSelectedModel();
    updateComposerHint();
    renderAll();
    scrollToBottom(false);
  }

  function ensureValidSelectedModel() {
    if (!state.models.length) {
      state.models = [...Config.FALLBACK_MODELS];
    }

    const preferredModel = API.pickPreferredModel(state.models);
    const currentId = String(state.settings.model || "").replace(/^models\//, "").trim();
    const exists =
      currentId &&
      !API.isDeprecatedModelId(currentId) &&
      state.models.some((m) => m.id === currentId);

    if (!exists) {
      state.settings.model = preferredModel;
      Storage.saveSettings(state.settings);
    }

    // Đồng bộ model cho cuộc trò chuyện đang mở nếu model cũ đã bị khai tử / không còn khả dụng
    const activeConv = getActiveChat();
    if (activeConv && activeConv.model) {
      const convModelId = String(activeConv.model).replace(/^models\//, "").trim();
      const convValid =
        convModelId &&
        !API.isDeprecatedModelId(convModelId) &&
        state.models.some((m) => m.id === convModelId);
      if (!convValid) {
        activeConv.model = state.settings.model;
        Storage.saveConversation(activeConv).catch(() => {});
      }
    }
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    const key = $("#auth-key-input").value.trim();
    setAuthError("");
    setAuthLoading(true);

    try {
      // Gọi request thực tế GET /v1beta/models để kiểm tra key & tải danh sách model
      const models = await API.verifyKeyAndFetchModels(key);

      // CHỈ KHI xác thực thành công mới lưu API Key vào localStorage
      state.apiKey = key;
      state.models = models;
      Storage.saveApiKey(key);
      Storage.saveCachedModels(models);

      ensureValidSelectedModel();
      UI.toast("Đăng nhập thành công!", "success", 1800);
      await enterMainApp();
    } catch (err) {
      // Không cho vào ứng dụng khi key lỗi / mạng lỗi
      setAuthError(err.message || "Không thể xác thực API Key. Vui lòng thử lại.");
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleLogout() {
    const confirmed = await UI.showDialog({
      title: "Đăng xuất & Xóa API Key?",
      description:
        "API Key sẽ bị xóa khỏi trình duyệt này. Lịch sử hội thoại và nhân vật vẫn được giữ nguyên trên thiết bị.",
      confirmText: "Xóa Key & Đăng xuất",
      cancelText: "Hủy",
      danger: true,
    });
    if (!confirmed) return;

    stopGenerating();
    Storage.clearApiKey();
    state.apiKey = "";
    closeDrawer();
    UI.closeAllSheets();
    showAuthGate();
    UI.toast("Đã xóa API Key khỏi trình duyệt.");
  }

  async function handleChangeKeySubmit() {
    const input = $("#change-key-input");
    const alert = $("#change-key-alert");
    const alertText = $("#change-key-alert-text");
    const btn = $("#btn-confirm-change-key");
    const spinner = $("#change-key-spinner");
    const label = $("#change-key-label");

    const newKey = input.value.trim();
    alert.classList.add("hidden");
    btn.disabled = true;
    input.disabled = true;
    spinner.classList.remove("hidden");
    label.textContent = "Đang kiểm tra...";

    try {
      const models = await API.verifyKeyAndFetchModels(newKey);
      state.apiKey = newKey;
      state.models = models;
      Storage.saveApiKey(newKey);
      Storage.saveCachedModels(models);
      ensureValidSelectedModel();

      $("#drawer-key-preview").textContent = UI.maskKey(newKey);
      $("#settings-key-mask").textContent = UI.maskKey(newKey);
      populateModelSelect();
      renderHeader();
      UI.closeSheet("sheet-change-key");
      input.value = "";
      UI.toast("Đã cập nhật và xác thực API Key mới!", "success");
    } catch (err) {
      alertText.textContent = err.message || "Key mới không hợp lệ.";
      alert.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      input.disabled = false;
      spinner.classList.add("hidden");
      label.textContent = "Xác thực & Lưu";
    }
  }

  // --------------------------------------------------------------------------
  // 2. RENDER GIAO DIỆN CHÍNH (Header, Messages, Sidebar Drawer)
  // --------------------------------------------------------------------------

  function renderAll() {
    renderHeader();
    renderChatStatsBar();
    renderMessages();
    renderDrawerContent();
  }

  function renderHeader() {
    const conv = getActiveChat();
    const char = getCharacterById(conv?.characterId);
    UI.renderAvatarContent($("#header-avatar"), char);
    $("#header-title").textContent = char ? char.name : "Gemini Chat";
    const modelShort = getEffectiveModel(conv).replace(/^models\//, "");
    const hasCustomPrompt = conv && typeof conv.customSystemPrompt === "string";
    $("#header-meta").textContent = hasCustomPrompt ? `${modelShort} · Prompt riêng` : modelShort;
  }

  function renderChatStatsBar(convArg = null) {
    const bar = $("#chat-stats-bar");
    if (!bar) return;
    const conv = convArg || getActiveChat();
    const { tokens, userCount, isRealTokens } = computeChatStats(conv);
    const threshold = Config.SUMMARY_TOKEN_THRESHOLD || 400000;
    const overThreshold = tokens >= threshold;

    const tokenEl = $("#stats-token-count");
    const userEl = $("#stats-user-count");
    const personaBadge = $("#stats-persona-badge");
    const sumBtn = $("#btn-stats-summarize");

    if (tokenEl) {
      tokenEl.textContent = formatCompactTokens(tokens);
      tokenEl.title = `${tokens.toLocaleString("vi-VN")} tokens${isRealTokens ? " (từ API)" : " (ước lượng)"}`;
    }
    if (userEl) {
      userEl.textContent = String(userCount);
    }

    const activePersona = getActivePersona(conv);
    if (personaBadge) {
      if (activePersona && activePersona.name) {
        personaBadge.textContent = `OC: ${activePersona.name}`;
        personaBadge.classList.remove("hidden");
      } else {
        personaBadge.classList.add("hidden");
      }
    }

    bar.classList.toggle("is-warn", overThreshold);
    if (sumBtn) {
      sumBtn.classList.toggle("hidden", !overThreshold);
    }
  }

  function maybePromptSummary(conv) {
    if (!conv || state.isSummarizing || state.isStreaming) return;
    const threshold = Config.SUMMARY_TOKEN_THRESHOLD || 400000;
    const { tokens } = computeChatStats(conv);
    if (tokens < threshold) return;

    const dismissedAt = Number(conv.summaryDismissedAt) || 0;
    // Chỉ nhắc lại khi token tăng thêm ít nhất 100k so với lần user bấm "Để sau"
    if (dismissedAt > 0 && tokens < dismissedAt + 100000) return;

    openSummarizeSheet(tokens);
  }

  function updateComposerHint() {
    $("#composer-hint").textContent = state.settings.enterToSend
      ? "Enter để gửi · Shift+Enter xuống dòng"
      : "Bấm nút mũi tên để gửi · Enter xuống dòng";
  }

  function updateComposerButtons() {
    const input = $("#composer-input");
    const sendBtn = $("#btn-send-message");
    const stopBtn = $("#btn-stop-generating");

    if (state.isStreaming) {
      sendBtn.classList.add("hidden");
      stopBtn.classList.remove("hidden");
    } else {
      stopBtn.classList.add("hidden");
      sendBtn.classList.remove("hidden");
      sendBtn.disabled = !input.value.trim();
    }
  }

  function autoResizeComposer() {
    const input = $("#composer-input");
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
    updateComposerButtons();
  }

  function renderEmptyState(container, conv) {
    const char = getCharacterById(conv?.characterId);
    const avatarWrap = document.createElement("div");
    avatarWrap.className = "avatar avatar-lg";
    UI.renderAvatarContent(avatarWrap, char);

    const promptsHtml = Config.QUICK_PROMPTS.map(
      (p) => `
        <button type="button" class="quick-prompt-btn" data-quick-prompt="${UI.escapeHtml(p)}">
          <span>${UI.escapeHtml(p)}</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>
          </svg>
        </button>
      `
    ).join("");

    container.innerHTML = `
      <div class="empty-state">
        <div id="empty-avatar-slot"></div>
        <h2 class="empty-title">${UI.escapeHtml(char ? char.name : "Bắt đầu trò chuyện")}</h2>
        <p class="empty-desc">${UI.escapeHtml(char?.description || "Hãy đặt câu hỏi bất kỳ để bắt đầu cuộc trò chuyện với Gemini.")}</p>
        <div class="quick-prompts">${promptsHtml}</div>
      </div>
    `;
    const slot = $("#empty-avatar-slot", container);
    if (slot) slot.replaceWith(avatarWrap);
  }

  /** Tạo HTML hiển thị trạng thái kết thúc đặc biệt của phản hồi AI */
  function buildFinishBadgeHtml(node) {
    if (node.stopped) {
      return `<div class="msg-badge">Đã dừng tạo</div>`;
    }
    if (node.finishReason === "MAX_TOKENS") {
      return `<div class="msg-badge msg-badge-warn">Đã đạt giới hạn Max Output Tokens</div>`;
    }
    if (node.finishReason === "SAFETY" || node.finishReason === "PROHIBITED_CONTENT") {
      return `<div class="msg-badge msg-badge-warn">Nội dung bị giới hạn bởi bộ lọc an toàn</div>`;
    }
    if (node.finishReason === "RECITATION") {
      return `<div class="msg-badge msg-badge-warn">Phản hồi bị cắt do kiểm tra bản quyền</div>`;
    }
    return "";
  }

  /** Số giây đã trôi qua từ khi bắt đầu tạo phản hồi AI hiện tại */
  function getStreamingElapsedSeconds() {
    if (!state.streamingStartedAt) return 0;
    return Math.max(0, Math.floor((Date.now() - state.streamingStartedAt) / 1000));
  }

  function formatThinkingLabel(seconds, isStreamingText = false) {
    return isStreamingText
      ? `Đang trả lời... (${seconds} giây)`
      : `Thinking.... trong ${seconds} giây`;
  }

  function updateThinkingLabels() {
    if (!state.isStreaming || !state.streamingNodeId) return;
    const conv = getActiveChat();
    const node = conv?.nodes?.[state.streamingNodeId];
    const isStreamingText = Boolean(node && node.text);
    const text = formatThinkingLabel(getStreamingElapsedSeconds(), isStreamingText);
    const msgEl = $(`.msg[data-msg-id="${CSS.escape(state.streamingNodeId)}"]`);
    if (!msgEl) return;
    $$(".js-thinking-label", msgEl).forEach((el) => {
      el.textContent = text;
    });
  }

  /** Xây dựng nội dung bên trong block tin nhắn AI (hỗ trợ cập nhật mượt lúc stream) */
  function buildModelBodyHtml(node, isCurrentlyStreaming) {
    let html = "";
    const isStreamingText = Boolean(isCurrentlyStreaming && node.text);
    const thinkingLabel = isCurrentlyStreaming
      ? formatThinkingLabel(getStreamingElapsedSeconds(), isStreamingText)
      : "";

    // Khối quá trình suy nghĩ (nếu model trả về part.thought)
    if (node.thought && node.thought.trim()) {
      const label =
        isCurrentlyStreaming && !node.text
          ? `<span class="js-thinking-label">${thinkingLabel}</span>`
          : typeof node.thinkingSeconds === "number"
            ? `Quá trình suy nghĩ (${node.thinkingSeconds} giây)`
            : "Quá trình suy nghĩ";
      html += `
        <div class="thought-block" data-thought-id="${UI.escapeHtml(node.id)}">
          <button type="button" class="thought-toggle" aria-expanded="false">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>
            </svg>
            <span>${label}</span>
            <svg class="thought-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <polyline points="6 9 12 15 18 9"/>
            </svg>
          </button>
          <div class="thought-content">${UI.escapeHtml(node.thought)}</div>
        </div>
      `;
    }

    // Lỗi nếu có
    if (node.error) {
      if (node.text) {
        html += `<div class="markdown-body">${MD.render(node.text)}</div>`;
      }
      const isKeyErr = node.errorCode === "INVALID_KEY";
      html += `
        <div class="msg-error-card" style="margin-top:${node.text ? "8px" : "0"};">
          <span>${UI.escapeHtml(node.error)}</span>
          <div class="msg-error-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-action="regenerate" data-msg-id="${UI.escapeHtml(node.id)}">Thử lại</button>
            ${isKeyErr ? `<button type="button" class="btn btn-danger btn-sm" data-action="open-change-key">Đổi API Key</button>` : ""}
          </div>
        </div>
      `;
      return html;
    }

    // Đang chờ token đầu tiên
    if (isCurrentlyStreaming && !node.text) {
      html += `
        <div class="typing-indicator" aria-label="AI đang soạn trả lời">
          <span class="typing-dot"></span>
          <span class="typing-dot"></span>
          <span class="typing-dot"></span>
          <span class="typing-label js-thinking-label">${thinkingLabel}</span>
        </div>
      `;
      return html;
    }

    html += `<div class="markdown-body">${MD.render(node.text || "")}${isCurrentlyStreaming ? '<span class="streaming-cursor" aria-hidden="true"></span>' : ""}</div>`;
    if (isCurrentlyStreaming) {
      html += `<div class="typing-label typing-label-stream js-thinking-label">${thinkingLabel}</div>`;
    } else {
      html += buildFinishBadgeHtml(node);
    }
    return html;
  }

  /** Tạo thanh nút Copy / Edit / Regenerate và chuyển nhánh < 1/2 > */
  function buildMessageActionsHtml(conv, node, isCurrentlyStreaming) {
    if (isCurrentlyStreaming) return "";

    const siblings = getSiblings(conv, node.id);
    const hasBranches = siblings.length > 1;
    const siblingIndex = siblings.findIndex((s) => s.id === node.id);

    let html = `<div class="msg-actions">`;

    if (hasBranches) {
      html += `
        <div class="branch-switcher" aria-label="Chuyển nhánh hội thoại">
          <button type="button" class="branch-btn" data-action="branch-prev" data-msg-id="${UI.escapeHtml(node.id)}" ${siblingIndex <= 0 ? "disabled" : ""} aria-label="Nhánh trước">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <span>${siblingIndex + 1}/${siblings.length}</span>
          <button type="button" class="branch-btn" data-action="branch-next" data-msg-id="${UI.escapeHtml(node.id)}" ${siblingIndex >= siblings.length - 1 ? "disabled" : ""} aria-label="Nhánh tiếp">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
        </div>
      `;
    }

    // Copy
    if (node.text) {
      html += `
        <button type="button" class="msg-action-btn" data-action="copy-msg" data-msg-id="${UI.escapeHtml(node.id)}" aria-label="Sao chép nội dung">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          <span>Copy</span>
        </button>
      `;
    }

    // Edit (chỉ cho tin nhắn người dùng để tạo nhánh mới & gửi lại)
    if (node.role === "user") {
      html += `
        <button type="button" class="msg-action-btn" data-action="edit-msg" data-msg-id="${UI.escapeHtml(node.id)}" aria-label="Chỉnh sửa và gửi lại">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
          <span>Sửa</span>
        </button>
      `;
    }

    // Regenerate (chỉ cho tin nhắn AI)
    if (node.role === "model" && !node.error) {
      html += `
        <button type="button" class="msg-action-btn" data-action="regenerate" data-msg-id="${UI.escapeHtml(node.id)}" aria-label="Tạo lại câu trả lời">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
            <polyline points="21 3 21 9 15 9"/>
          </svg>
          <span>Tạo lại</span>
        </button>
      `;
    }

    // Xóa tin nhắn AI này kèm tin nhắn user đi kèm
    if (node.role === "model") {
      html += `
        <button type="button" class="msg-action-btn msg-action-danger" data-action="delete-msg" data-msg-id="${UI.escapeHtml(node.id)}" aria-label="Xóa đoạn AI này và tin nhắn người dùng đi kèm">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
            <path d="M10 11v6"/>
            <path d="M14 11v6"/>
          </svg>
          <span>Xóa</span>
        </button>
      `;
    }

    html += `</div>`;
    return html;
  }

  function renderMessages() {
    const container = $("#messages-container");
    const conv = getActiveChat();
    const path = getActivePath(conv);

    if (!conv || path.length === 0) {
      renderEmptyState(container, conv);
      updateScrollBottomBtn();
      return;
    }

    const char = getCharacterById(conv.characterId);
    const fragment = document.createDocumentFragment();

    for (const node of path) {
      const article = document.createElement("article");
      article.className = `msg ${node.role === "user" ? "msg-user" : "msg-model"}`;
      article.dataset.msgId = node.id;

      const isCurrStream = state.isStreaming && state.streamingNodeId === node.id;

      if (node.role === "user") {
        article.innerHTML = `
          <div class="msg-user-bubble">${UI.escapeHtml(node.text)}</div>
          ${buildMessageActionsHtml(conv, node, false)}
        `;
      } else {
        const avatarEl = document.createElement("div");
        avatarEl.className = "avatar avatar-sm";
        avatarEl.style.width = "24px";
        avatarEl.style.height = "24px";
        avatarEl.style.fontSize = "12px";
        avatarEl.style.borderRadius = "8px";
        UI.renderAvatarContent(avatarEl, char);

        const roleRow = document.createElement("div");
        roleRow.className = "msg-role-row";
        roleRow.appendChild(avatarEl);
        const nameSpan = document.createElement("span");
        nameSpan.className = "msg-role-name";
        nameSpan.textContent = char ? char.name : "Gemini";
        roleRow.appendChild(nameSpan);

        if (node.createdAt) {
          const timeSpan = document.createElement("span");
          timeSpan.className = "msg-time";
          timeSpan.textContent = UI.formatTime(node.createdAt);
          roleRow.appendChild(timeSpan);
        }

        const bodyEl = document.createElement("div");
        bodyEl.className = "msg-model-body";
        bodyEl.dataset.role = "model-body";
        bodyEl.innerHTML = buildModelBodyHtml(node, isCurrStream);

        article.appendChild(roleRow);
        article.appendChild(bodyEl);

        if (!isCurrStream) {
          const actionsWrap = document.createElement("div");
          actionsWrap.innerHTML = buildMessageActionsHtml(conv, node, false);
          if (actionsWrap.firstElementChild) {
            article.appendChild(actionsWrap.firstElementChild);
          }
        }
      }

      fragment.appendChild(article);
    }

    container.innerHTML = "";
    container.appendChild(fragment);
    updateScrollBottomBtn();
  }

  /** Cập nhật nhanh DOM của riêng bong bóng AI đang stream (tránh re-render cả danh sách) */
  function patchStreamingNode(node) {
    const bodyEl = $(`.msg[data-msg-id="${CSS.escape(node.id)}"] [data-role="model-body"]`);
    if (!bodyEl) {
      renderMessages();
      return;
    }

    // Lưu trạng thái mở/đóng khối thought để không bị thu lại khi stream
    const wasThoughtOpen = Boolean($(".thought-block.is-open", bodyEl));
    bodyEl.innerHTML = buildModelBodyHtml(node, true);
    if (wasThoughtOpen) {
      const tb = $(".thought-block", bodyEl);
      if (tb) tb.classList.add("is-open");
    }

    if (state.autoScroll) {
      scrollToBottom(false);
    } else {
      updateScrollBottomBtn();
    }
  }

  // --------------------------------------------------------------------------
  // CUỘN TỰ ĐỘNG THÔNG MINH
  // --------------------------------------------------------------------------
  function getDistanceFromBottom() {
    const el = $("#messages-container");
    return el.scrollHeight - el.scrollTop - el.clientHeight;
  }

  function scrollToBottom(smooth = true) {
    const el = $("#messages-container");
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
    state.autoScroll = true;
    updateScrollBottomBtn();
  }

  function updateScrollBottomBtn() {
    const btn = $("#btn-scroll-bottom");
    const dist = getDistanceFromBottom();
    btn.classList.toggle("is-visible", dist > 140);
  }

  // --------------------------------------------------------------------------
  // 3. SIDEBAR DRAWER & QUẢN LÝ HỘI THOẠI / NHÂN VẬT
  // --------------------------------------------------------------------------

  function openDrawer() {
    renderDrawerContent();
    $("#drawer-backdrop").classList.add("is-open");
    $("#sidebar-drawer").classList.add("is-open");
    $("#sidebar-drawer").setAttribute("aria-hidden", "false");
  }

  function closeDrawer() {
    $("#drawer-backdrop").classList.remove("is-open");
    $("#sidebar-drawer").classList.remove("is-open");
    $("#sidebar-drawer").setAttribute("aria-hidden", "true");
  }

  function renderDrawerContent() {
    const isChatsTab = state.drawerTab === "chats";
    const isPersonasTab = state.drawerTab === "personas";
    const isCharsTab = state.drawerTab === "characters";

    $("#tab-chats").classList.toggle("is-active", isChatsTab);
    $("#tab-chats").setAttribute("aria-selected", String(isChatsTab));
    const tabPersonas = $("#tab-personas");
    if (tabPersonas) {
      tabPersonas.classList.toggle("is-active", isPersonasTab);
      tabPersonas.setAttribute("aria-selected", String(isPersonasTab));
    }
    $("#tab-characters").classList.toggle("is-active", isCharsTab);
    $("#tab-characters").setAttribute("aria-selected", String(isCharsTab));

    $("#drawer-search-wrap").classList.toggle("hidden", !isChatsTab);
    $("#drawer-chats-panel").classList.toggle("hidden", !isChatsTab);
    const personasPanel = $("#drawer-personas-panel");
    if (personasPanel) personasPanel.classList.toggle("hidden", !isPersonasTab);
    $("#drawer-characters-panel").classList.toggle("hidden", !isCharsTab);

    if (isChatsTab) renderChatsList();
    else if (isPersonasTab) renderPersonasTab();
    else renderCharactersTab();
  }

  function renderPersonasTab() {
    const panel = $("#drawer-personas-panel");
    if (!panel) return;
    panel.innerHTML = "";

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn btn-secondary btn-block";
    addBtn.style.marginBottom = "12px";
    addBtn.textContent = "+ Tạo Persona / OC mới";
    addBtn.addEventListener("click", () => {
      closeDrawer();
      openPersonaEditor(null);
    });
    panel.appendChild(addBtn);

    if (!state.personas.length) {
      const empty = document.createElement("div");
      empty.className = "drawer-empty";
      empty.textContent = "Chưa có Persona / OC nào. Nhấn nút trên để tạo hồ sơ của bạn (tên, ngoại hình, năng lực hoặc dán văn bản tự do).";
      panel.appendChild(empty);
      return;
    }

    const activeConv = getActiveChat();
    const activePersonaId = getActivePersona(activeConv)?.id || null;

    for (const p of state.personas) {
      const isSelected = p.id === activePersonaId;
      const card = document.createElement("div");
      card.className = `char-card ${isSelected ? "is-selected" : ""}`;

      const avatar = document.createElement("div");
      avatar.className = "avatar";
      avatar.style.backgroundColor = isSelected ? "rgba(45, 212, 191, 0.22)" : "#1f262e";
      avatar.textContent = "🧑";

      const previewDesc =
        p.mode === "raw"
          ? String(p.rawText || "").slice(0, 90)
          : [p.appearance, p.abilities, p.bio].filter(Boolean).join(" · ").slice(0, 90);

      const info = document.createElement("div");
      info.className = "char-card-info";
      info.innerHTML = `
        <div class="char-card-name">${UI.escapeHtml(p.name || "Persona")}${isSelected ? '<span class="persona-active-pill">Đang dùng</span>' : ""}</div>
        <div class="char-card-desc">${UI.escapeHtml(previewDesc || "Chưa có mô tả")}</div>
      `;

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "icon-btn icon-btn-sm";
      editBtn.setAttribute("aria-label", `Sửa Persona ${p.name}`);
      editBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
        </svg>
      `;
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeDrawer();
        openPersonaEditor(p);
      });

      card.addEventListener("click", async () => {
        await toggleActivePersona(p.id);
      });

      card.appendChild(avatar);
      card.appendChild(info);
      card.appendChild(editBtn);
      panel.appendChild(card);
    }
  }

  function renderChatsList() {
    const panel = $("#drawer-chats-panel");
    const q = state.searchQuery.trim().toLowerCase();

    const filtered = state.conversations.filter((c) => {
      if (!q) return true;
      const char = getCharacterById(c.characterId);
      return (
        (c.title || "").toLowerCase().includes(q) ||
        (char?.name || "").toLowerCase().includes(q)
      );
    });

    if (!filtered.length) {
      panel.innerHTML = `<div class="drawer-empty">${q ? "Không tìm thấy cuộc trò chuyện nào." : "Chưa có cuộc trò chuyện nào."}</div>`;
      return;
    }

    // Gom nhóm theo thời gian (Hôm nay / Hôm qua / 7 ngày qua / Cũ hơn)
    const groups = new Map();
    for (const conv of filtered) {
      const label = UI.getDateGroupLabel(conv.updatedAt || conv.createdAt || Date.now());
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(conv);
    }

    panel.innerHTML = "";
    for (const [groupLabel, items] of groups.entries()) {
      const header = document.createElement("div");
      header.className = "group-label";
      header.textContent = groupLabel;
      panel.appendChild(header);

      for (const conv of items) {
        const char = getCharacterById(conv.characterId);
        const item = document.createElement("div");
        item.className = `chat-list-item ${conv.id === state.activeChatId ? "is-active" : ""}`;
        item.dataset.chatId = conv.id;

        const avatar = document.createElement("div");
        avatar.className = "avatar avatar-sm";
        UI.renderAvatarContent(avatar, char);

        const msgCount = Object.keys(conv.nodes || {}).length;
        const info = document.createElement("div");
        info.className = "chat-list-info";
        info.innerHTML = `
          <div class="chat-list-title">${UI.escapeHtml(conv.title || "Đoạn chat mới")}</div>
          <div class="chat-list-sub">${UI.escapeHtml(char ? char.name : "AI")} · ${msgCount} tin</div>
        `;

        const actions = document.createElement("div");
        actions.className = "chat-list-actions";
        actions.innerHTML = `
          <button type="button" class="icon-btn icon-btn-sm" data-chat-action="rename" data-chat-id="${UI.escapeHtml(conv.id)}" aria-label="Đổi tên hội thoại">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
            </svg>
          </button>
          <button type="button" class="icon-btn icon-btn-sm" data-chat-action="delete" data-chat-id="${UI.escapeHtml(conv.id)}" aria-label="Xóa hội thoại">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
            </svg>
          </button>
        `;

        item.appendChild(avatar);
        item.appendChild(info);
        item.appendChild(actions);
        panel.appendChild(item);
      }
    }
  }

  function renderCharactersTab() {
    const panel = $("#drawer-characters-panel");
    panel.innerHTML = "";

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn btn-secondary btn-block";
    addBtn.style.marginBottom = "12px";
    addBtn.innerHTML = `+ Tạo nhân vật mới`;
    addBtn.addEventListener("click", () => {
      closeDrawer();
      openCharacterEditor(null);
    });
    panel.appendChild(addBtn);

    for (const char of state.characters) {
      const card = document.createElement("div");
      card.className = "char-card";

      const avatar = document.createElement("div");
      avatar.className = "avatar";
      UI.renderAvatarContent(avatar, char);

      const info = document.createElement("div");
      info.className = "char-card-info";
      info.innerHTML = `
        <div class="char-card-name">${UI.escapeHtml(char.name)}</div>
        <div class="char-card-desc">${UI.escapeHtml(char.description || char.systemPrompt || "Chưa có mô tả")}</div>
      `;

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "icon-btn icon-btn-sm";
      editBtn.setAttribute("aria-label", `Sửa nhân vật ${char.name}`);
      editBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
        </svg>
      `;
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeDrawer();
        openCharacterEditor(char);
      });

      card.addEventListener("click", async () => {
        closeDrawer();
        await startNewChatWithCharacter(char.id);
      });

      card.appendChild(avatar);
      card.appendChild(info);
      card.appendChild(editBtn);
      panel.appendChild(card);
    }
  }

  /** Mở Bottom Sheet chọn nhân vật khi bấm "New Chat" */
  function openNewChatPicker() {
    closeDrawer();
    const list = $("#picker-character-list");
    list.innerHTML = "";

    for (const char of state.characters) {
      const card = document.createElement("div");
      card.className = "char-card";

      const avatar = document.createElement("div");
      avatar.className = "avatar";
      UI.renderAvatarContent(avatar, char);

      const info = document.createElement("div");
      info.className = "char-card-info";
      info.innerHTML = `
        <div class="char-card-name">${UI.escapeHtml(char.name)}</div>
        <div class="char-card-desc">${UI.escapeHtml(char.description || char.systemPrompt || "")}</div>
      `;

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "icon-btn icon-btn-sm";
      editBtn.setAttribute("aria-label", `Chỉnh sửa ${char.name}`);
      editBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="19" r="1.5"/>
        </svg>
      `;
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        UI.closeSheet("sheet-picker");
        openCharacterEditor(char);
      });

      card.addEventListener("click", async () => {
        UI.closeSheet("sheet-picker");
        await startNewChatWithCharacter(char.id);
      });

      card.appendChild(avatar);
      card.appendChild(info);
      card.appendChild(editBtn);
      list.appendChild(card);
    }

    UI.openSheet("sheet-picker");
  }

  async function startNewChatWithCharacter(characterId) {
    if (state.isStreaming) stopGenerating();
    const conv = createConversationObject(characterId);
    await persistConversation(conv);
    state.activeChatId = conv.id;
    Storage.saveActiveChatId(conv.id);
    renderAll();
    scrollToBottom(false);
    setTimeout(() => $("#composer-input").focus(), 160);
  }

  async function switchConversation(chatId) {
    if (chatId === state.activeChatId) {
      closeDrawer();
      return;
    }
    if (state.isStreaming) stopGenerating();
    state.activeChatId = chatId;
    Storage.saveActiveChatId(chatId);
    closeDrawer();
    renderAll();
    scrollToBottom(false);
  }

  async function renameConversation(chatId) {
    const conv = state.conversations.find((c) => c.id === chatId);
    if (!conv) return;
    const newTitle = await UI.showDialog({
      title: "Đổi tên cuộc trò chuyện",
      inputMode: true,
      inputValue: conv.title || "",
      inputPlaceholder: "Nhập tên mới...",
      confirmText: "Lưu",
      cancelText: "Hủy",
    });
    if (!newTitle) return;
    conv.title = newTitle.slice(0, 80);
    await persistConversation(conv);
    renderDrawerContent();
    UI.toast("Đã đổi tên hội thoại.", "success");
  }

  async function deleteConversationById(chatId) {
    const conv = state.conversations.find((c) => c.id === chatId);
    if (!conv) return;
    const confirmed = await UI.showDialog({
      title: "Xóa cuộc trò chuyện?",
      description: `"${conv.title || "Đoạn chat này"}" sẽ bị xóa vĩnh viễn khỏi thiết bị.`,
      confirmText: "Xóa",
      cancelText: "Hủy",
      danger: true,
    });
    if (!confirmed) return;

    if (state.isStreaming && state.streamingChatId === chatId) {
      stopGenerating();
    }

    state.conversations = state.conversations.filter((c) => c.id !== chatId);
    await Storage.deleteConversation(chatId);

    if (state.activeChatId === chatId) {
      if (state.conversations.length > 0) {
        state.activeChatId = state.conversations[0].id;
      } else {
        const fresh = createConversationObject(state.characters[0]?.id);
        await persistConversation(fresh);
        state.activeChatId = fresh.id;
      }
      Storage.saveActiveChatId(state.activeChatId);
    }

    renderAll();
    UI.toast("Đã xóa hội thoại.");
  }

  // --------------------------------------------------------------------------
  // 4. CRUD NHÂN VẬT (Tạo / Sửa / Xóa / Upload Avatar)
  // --------------------------------------------------------------------------

  function renderCharAvatarEditor() {
    const preview = $("#char-avatar-preview");
    UI.renderAvatarContent(preview, state.charDraft);

    $("#btn-char-avatar-clear").classList.toggle("hidden", !state.charDraft.avatarImage);

    // Emoji grid
    const emojiGrid = $("#char-emoji-grid");
    emojiGrid.innerHTML = "";
    for (const emoji of Config.AVATAR_EMOJIS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `emoji-choice ${!state.charDraft.avatarImage && state.charDraft.emoji === emoji ? "is-selected" : ""}`;
      btn.textContent = emoji;
      btn.addEventListener("click", () => {
        state.charDraft.emoji = emoji;
        state.charDraft.avatarImage = null;
        renderCharAvatarEditor();
      });
      emojiGrid.appendChild(btn);
    }

    // Color row
    const colorRow = $("#char-color-row");
    colorRow.innerHTML = "";
    for (const color of Config.AVATAR_COLORS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `color-swatch ${state.charDraft.color === color ? "is-selected" : ""}`;
      btn.style.backgroundColor = color;
      btn.setAttribute("aria-label", `Chọn màu ${color}`);
      btn.addEventListener("click", () => {
        state.charDraft.color = color;
        renderCharAvatarEditor();
      });
      colorRow.appendChild(btn);
    }
  }

  function openCharacterEditor(character) {
    const isEdit = Boolean(character);
    $("#sheet-character-title").textContent = isEdit ? "Chỉnh sửa nhân vật" : "Tạo nhân vật mới";
    $("#char-edit-id").value = isEdit ? character.id : "";
    $("#char-name-input").value = isEdit ? character.name : "";
    $("#char-desc-input").value = isEdit ? character.description || "" : "";
    $("#char-prompt-input").value = isEdit ? character.systemPrompt || "" : "";

    state.charDraft = {
      id: isEdit ? character.id : null,
      emoji: isEdit ? character.emoji || "✦" : "🤖",
      color: isEdit ? character.color || "#1a2e2b" : "#1a2e2b",
      avatarImage: isEdit ? character.avatarImage || null : null,
    };

    // Cho phép xóa nếu còn nhiều hơn 1 nhân vật
    $("#btn-char-delete").classList.toggle("hidden", !isEdit || state.characters.length <= 1);
    renderCharAvatarEditor();
    UI.openSheet("sheet-character");
  }

  async function handleSaveCharacter() {
    const name = $("#char-name-input").value.trim();
    const description = $("#char-desc-input").value.trim();
    const systemPrompt = $("#char-prompt-input").value.trim();
    const editId = $("#char-edit-id").value;

    if (!name) {
      UI.toast("Vui lòng nhập tên nhân vật.", "error");
      $("#char-name-input").focus();
      return;
    }

    const existing = editId ? state.characters.find((c) => c.id === editId) : null;
    const charObj = {
      id: editId || UI.uid("char"),
      name,
      description,
      systemPrompt,
      emoji: state.charDraft.emoji || "✦",
      color: state.charDraft.color || "#1a2e2b",
      avatarImage: state.charDraft.avatarImage || null,
      isDefault: existing ? Boolean(existing.isDefault) : false,
      createdAt: existing ? existing.createdAt || Date.now() : Date.now(),
    };

    await Storage.saveCharacter(charObj);

    if (existing) {
      const idx = state.characters.findIndex((c) => c.id === editId);
      if (idx >= 0) state.characters[idx] = charObj;
    } else {
      state.characters.push(charObj);
    }

    UI.closeSheet("sheet-character");
    renderAll();
    UI.toast(existing ? "Đã cập nhật nhân vật." : "Đã tạo nhân vật mới!", "success");
  }

  async function handleDeleteCharacter() {
    const editId = $("#char-edit-id").value;
    if (!editId || state.characters.length <= 1) return;

    const char = state.characters.find((c) => c.id === editId);
    const confirmed = await UI.showDialog({
      title: `Xóa "${char?.name || "nhân vật"}"?`,
      description: "Các đoạn chat cũ dùng nhân vật này sẽ chuyển hiển thị sang nhân vật mặc định.",
      confirmText: "Xóa",
      cancelText: "Hủy",
      danger: true,
    });
    if (!confirmed) return;

    await Storage.deleteCharacter(editId);
    state.characters = state.characters.filter((c) => c.id !== editId);
    UI.closeSheet("sheet-character");
    renderAll();
    UI.toast("Đã xóa nhân vật.");
  }

  // --------------------------------------------------------------------------
  // 4b. CRUD PERSONA / OC (Nhập theo mẫu hoặc Dán văn bản tự do)
  // --------------------------------------------------------------------------

  function setPersonaEditorMode(mode) {
    const isRaw = mode === "raw";
    state.personaMode = isRaw ? "raw" : "form";
    const btnForm = $("#persona-mode-form");
    const btnRaw = $("#persona-mode-raw");
    if (btnForm) {
      btnForm.classList.toggle("is-active", !isRaw);
      btnForm.setAttribute("aria-selected", String(!isRaw));
    }
    if (btnRaw) {
      btnRaw.classList.toggle("is-active", isRaw);
      btnRaw.setAttribute("aria-selected", String(isRaw));
    }
    const structured = $("#persona-fields-structured");
    const rawWrap = $("#persona-fields-raw");
    if (structured) structured.classList.toggle("hidden", isRaw);
    if (rawWrap) rawWrap.classList.toggle("hidden", !isRaw);
  }

  function openPersonaEditor(persona) {
    const isEdit = Boolean(persona);
    $("#sheet-persona-title").textContent = isEdit ? "Chỉnh sửa Persona / OC" : "Tạo Persona / OC mới";
    $("#persona-edit-id").value = isEdit ? persona.id : "";
    $("#persona-name-input").value = isEdit ? persona.name || "" : "";
    $("#persona-appearance-input").value = isEdit ? persona.appearance || "" : "";
    $("#persona-abilities-input").value = isEdit ? persona.abilities || "" : "";
    $("#persona-bio-input").value = isEdit ? persona.bio || "" : "";
    $("#persona-raw-input").value = isEdit ? persona.rawText || "" : "";

    setPersonaEditorMode(isEdit && persona.mode === "raw" ? "raw" : "form");

    const toggle = $("#toggle-persona-activate");
    const activeConv = getActiveChat();
    const shouldOn = !isEdit || getActivePersona(activeConv)?.id === persona.id;
    if (toggle) {
      toggle.classList.toggle("is-on", shouldOn);
      toggle.setAttribute("aria-checked", String(shouldOn));
    }

    $("#btn-persona-delete").classList.toggle("hidden", !isEdit);
    UI.openSheet("sheet-persona");
  }

  async function toggleActivePersona(personaId) {
    const conv = getActiveChat();
    const currentId = getActivePersona(conv)?.id || null;
    const nextId = currentId === personaId ? null : personaId;

    state.settings.activePersonaId = nextId;
    Storage.saveSettings(state.settings);
    if (conv) {
      conv.personaId = nextId;
      await persistConversation(conv);
    }

    renderChatStatsBar(conv);
    renderDrawerContent();
    if (nextId) {
      const p = getPersonaById(nextId);
      UI.toast(`Đã bật Persona: ${p?.name || "OC"}`, "success", 1800);
    } else {
      UI.toast("Đã tắt Persona cho đoạn chat này.", "info", 1800);
    }
  }

  async function handleSavePersona() {
    const editId = $("#persona-edit-id").value;
    const name = $("#persona-name-input").value.trim();
    const appearance = $("#persona-appearance-input").value.trim();
    const abilities = $("#persona-abilities-input").value.trim();
    const bio = $("#persona-bio-input").value.trim();
    const rawText = $("#persona-raw-input").value.trim();
    const activateNow = $("#toggle-persona-activate")?.classList.contains("is-on");

    if (!name && !rawText) {
      UI.toast("Hãy nhập tên Persona/OC hoặc dán đoạn mô tả.", "error");
      $("#persona-name-input").focus();
      return;
    }

    const existing = editId ? state.personas.find((p) => p.id === editId) : null;
    const personaObj = {
      id: editId || UI.uid("persona"),
      name: name || "Persona chưa đặt tên",
      mode: state.personaMode === "raw" ? "raw" : "form",
      appearance,
      abilities,
      bio,
      rawText,
      createdAt: existing ? existing.createdAt || Date.now() : Date.now(),
      updatedAt: Date.now(),
    };

    await Storage.savePersona(personaObj);

    if (existing) {
      const idx = state.personas.findIndex((p) => p.id === editId);
      if (idx >= 0) state.personas[idx] = personaObj;
    } else {
      state.personas.push(personaObj);
    }

    const conv = getActiveChat();
    if (activateNow) {
      state.settings.activePersonaId = personaObj.id;
      Storage.saveSettings(state.settings);
      if (conv) {
        conv.personaId = personaObj.id;
        await persistConversation(conv);
      }
    } else if (getActivePersona(conv)?.id === personaObj.id) {
      if (conv && conv.personaId === personaObj.id) {
        conv.personaId = null;
        await persistConversation(conv);
      }
      if (state.settings.activePersonaId === personaObj.id) {
        state.settings.activePersonaId = null;
        Storage.saveSettings(state.settings);
      }
    }

    UI.closeSheet("sheet-persona");
    renderAll();
    UI.toast(existing ? "Đã cập nhật Persona / OC." : "Đã tạo Persona / OC mới!", "success");
  }

  async function handleDeletePersona() {
    const editId = $("#persona-edit-id").value;
    if (!editId) return;
    const p = state.personas.find((x) => x.id === editId);
    const confirmed = await UI.showDialog({
      title: `Xóa Persona "${p?.name || "OC"}"?`,
      description: "Persona này sẽ bị xóa khỏi thiết bị và gỡ khỏi các đoạn chat đang dùng.",
      confirmText: "Xóa",
      cancelText: "Hủy",
      danger: true,
    });
    if (!confirmed) return;

    await Storage.deletePersona(editId);
    state.personas = state.personas.filter((x) => x.id !== editId);
    if (state.settings.activePersonaId === editId) {
      state.settings.activePersonaId = null;
      Storage.saveSettings(state.settings);
    }
    for (const c of state.conversations) {
      if (c.personaId === editId) {
        c.personaId = null;
        await Storage.saveConversation(c);
      }
    }

    UI.closeSheet("sheet-persona");
    renderAll();
    UI.toast("Đã xóa Persona / OC.");
  }

  // --------------------------------------------------------------------------
  // 5. GỬI TIN NHẮN, STREAMING, DỪNG TẠO, EDIT & REGENERATE
  // --------------------------------------------------------------------------

  function stopGenerating() {
    if (!state.isStreaming) return;
    if (state.abortController) {
      state.abortController.abort();
    }
  }

  async function handleSendMessage(customText = null) {
    if (state.isStreaming) return;

    const input = $("#composer-input");
    const text = (customText !== null ? customText : input.value).trim();
    if (!text) return;

    let conv = getActiveChat();
    if (!conv) {
      conv = createConversationObject(state.characters[0]?.id);
      state.activeChatId = conv.id;
      Storage.saveActiveChatId(conv.id);
    }

    if (customText === null) {
      input.value = "";
      autoResizeComposer();
    }

    const parentId = conv.currentLeafId || null;
    const isFirstMessage = Object.keys(conv.nodes || {}).length === 0;

    // Tạo node tin nhắn của người dùng
    const userNode = {
      id: UI.uid("msg"),
      parentId,
      role: "user",
      text,
      createdAt: Date.now(),
    };
    conv.nodes[userNode.id] = userNode;
    conv.currentLeafId = userNode.id;

    // Tự đặt tiêu đề ngắn gọn từ tin nhắn đầu tiên
    if (isFirstMessage || conv.title === "Đoạn chat mới") {
      conv.title = text.replace(/\s+/g, " ").slice(0, 42) + (text.length > 42 ? "…" : "");
    }

    await persistConversation(conv);
    await generateReplyForParent(conv, userNode.id);
  }

  /**
   * Tạo node AI trả lời dưới parentId (userNode.id) và bắt đầu streaming.
   * Dùng chung cho Send mới, Edit tạo nhánh mới, và Regenerate!
   */
  async function generateReplyForParent(conv, userParentId) {
    const model = getEffectiveModel(conv);
    const systemPrompt = getEffectiveSystemPrompt(conv);

    // Tạo node AI rỗng trước để hiển thị typing indicator
    const aiNode = {
      id: UI.uid("msg"),
      parentId: userParentId,
      role: "model",
      text: "",
      thought: "",
      model,
      finishReason: "",
      stopped: false,
      error: null,
      errorCode: null,
      createdAt: Date.now() + 1,
    };

    conv.nodes[aiNode.id] = aiNode;
    conv.currentLeafId = aiNode.id;
    await persistConversation(conv);

    // Lấy toàn bộ lịch sử nhánh hiện tại tính đến userParentId
    const historyMessages = getActivePath(conv).filter((n) => n.id !== aiNode.id && !n.error);

    // Bật trạng thái streaming
    state.isStreaming = true;
    state.streamingChatId = conv.id;
    state.streamingNodeId = aiNode.id;
    state.streamingStartedAt = Date.now();
    if (state.thinkingTimerId) clearInterval(state.thinkingTimerId);
    state.thinkingTimerId = setInterval(updateThinkingLabels, 1000);
    state.abortController = new AbortController();
    state.autoScroll = true;

    updateComposerButtons();
    renderHeader();
    renderChatStatsBar(conv);
    renderMessages();
    scrollToBottom(true);

    let usageMeta = null;
    let rateHeaders = null;
    let pendingPatch = false;
    const schedulePatch = () => {
      if (pendingPatch) return;
      pendingPatch = true;
      state.rafId = requestAnimationFrame(() => {
        pendingPatch = false;
        if (state.streamingNodeId === aiNode.id) {
          patchStreamingNode(aiNode);
        }
      });
    };

    try {
      const result = await API.streamGenerateContent({
        apiKey: state.apiKey,
        model,
        messages: historyMessages,
        systemPrompt,
        temperature: state.settings.temperature,
        topP: state.settings.topP,
        topK: state.settings.topK,
        maxOutputTokens: state.settings.maxOutputTokens,
        thinkingLevel: state.settings.thinkingLevel,
        signal: state.abortController.signal,
        onChunk: ({ fullText, fullThought, finishReason, usageMetadata }) => {
          aiNode.text = fullText;
          aiNode.thought = fullThought;
          if (finishReason) aiNode.finishReason = finishReason;
          if (usageMetadata) usageMeta = usageMetadata;
          schedulePatch();
        },
      });

      aiNode.text = result.text;
      aiNode.thought = result.thought;
      aiNode.finishReason = result.finishReason || aiNode.finishReason;
      if (result.usageMetadata) usageMeta = result.usageMetadata;
      if (result.rateLimitHeaders) rateHeaders = result.rateLimitHeaders;

      if (!aiNode.text.trim()) {
        aiNode.error = "AI không trả về nội dung văn bản nào. Bạn có thể bấm Thử lại.";
      }
    } catch (err) {
      if (err.usageMetadata) usageMeta = err.usageMetadata;
      if (err.rateLimitHeaders) rateHeaders = err.rateLimitHeaders;
      if (err.code === "ABORTED") {
        // Người dùng bấm nút "Dừng tạo"
        aiNode.stopped = true;
        if (err.partialText && !aiNode.text) aiNode.text = err.partialText;
        if (err.partialThought && !aiNode.thought) aiNode.thought = err.partialThought;
      } else {
        // Lỗi API hoặc mạng trong lúc tạo
        if (err.partialText && !aiNode.text) aiNode.text = err.partialText;
        if (err.partialThought && !aiNode.thought) aiNode.thought = err.partialThought;
        aiNode.error = err.message || "Có lỗi xảy ra khi gọi Gemini API.";
        aiNode.errorCode = err.code || "UNKNOWN";
      }
    } finally {
      aiNode.thinkingSeconds = getStreamingElapsedSeconds();
      if (usageMeta && usageMeta.totalTokenCount > 0) {
        aiNode.tokenCount = usageMeta.candidatesTokenCount || 0;
        conv.lastUsageTotalTokens = usageMeta.totalTokenCount;
        conv.lastUsageNodeCount = getActivePath(conv).length;
      }

      // Ghi nhận vào bộ đếm Quota (dùng totalTokenCount thật nếu có, nếu không thì ước lượng)
      const recordedTokens =
        usageMeta && usageMeta.totalTokenCount > 0
          ? usageMeta.totalTokenCount
          : API.estimateTokens(systemPrompt) +
            historyMessages.reduce((s, m) => s + API.estimateTokens(m.text || ""), 0) +
            API.estimateTokens(aiNode.text || "");
      Storage.recordQuotaUsage({
        totalTokens: recordedTokens,
        rateLimitHeaders: rateHeaders,
      });

      if (state.thinkingTimerId) {
        clearInterval(state.thinkingTimerId);
        state.thinkingTimerId = null;
      }
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      state.isStreaming = false;
      state.abortController = null;
      state.streamingChatId = null;
      state.streamingNodeId = null;
      state.streamingStartedAt = 0;

      await persistConversation(conv);
      updateComposerButtons();
      renderChatStatsBar(conv);
      renderMessages();
      renderDrawerContent();
      if (state.autoScroll) scrollToBottom(false);
      maybePromptSummary(conv);
    }
  }

  /** Chỉnh sửa tin nhắn người dùng -> tạo nhánh anh em mới & gọi AI trả lời */
  function openEditMessageSheet(msgId) {
    const conv = getActiveChat();
    const node = conv?.nodes?.[msgId];
    if (!node || node.role !== "user") return;
    if (state.isStreaming) {
      UI.toast("Hãy đợi hoặc dừng phản hồi hiện tại trước khi sửa.");
      return;
    }

    state.editingMessageId = msgId;
    const ta = $("#edit-msg-textarea");
    ta.value = node.text || "";
    UI.openSheet("sheet-edit-msg");
    setTimeout(() => ta.focus(), 140);
  }

  async function confirmEditMessage() {
    const conv = getActiveChat();
    const origNode = conv?.nodes?.[state.editingMessageId];
    const newText = $("#edit-msg-textarea").value.trim();

    if (!conv || !origNode || !newText) {
      UI.toast("Nội dung tin nhắn không được để trống.", "error");
      return;
    }

    UI.closeSheet("sheet-edit-msg");

    // Tạo sibling user node có cùng parentId -> bảo toàn 100% nhánh cũ
    const branchNode = {
      id: UI.uid("msg"),
      parentId: origNode.parentId || null,
      role: "user",
      text: newText,
      createdAt: Date.now(),
    };
    conv.nodes[branchNode.id] = branchNode;
    conv.currentLeafId = branchNode.id;
    await persistConversation(conv);

    await generateReplyForParent(conv, branchNode.id);
  }

  /** Tạo lại câu trả lời AI (tạo nhánh mới dưới cùng tin nhắn người dùng cha) */
  async function regenerateMessage(msgId) {
    if (state.isStreaming) return;
    const conv = getActiveChat();
    const node = conv?.nodes?.[msgId];
    if (!conv || !node || node.role !== "model" || !node.parentId) return;

    await generateReplyForParent(conv, node.parentId);
  }

  /** Chuyển giữa các nhánh anh em (< 1 / 2 >) */
  async function switchBranch(msgId, direction) {
    const conv = getActiveChat();
    if (!conv) return;
    const siblings = getSiblings(conv, msgId);
    const idx = siblings.findIndex((s) => s.id === msgId);
    const target = siblings[idx + direction];
    if (!target) return;

    conv.currentLeafId = findNewestLeaf(conv, target.id);
    await persistConversation(conv);
    renderChatStatsBar(conv);
    renderMessages();
  }

  /** Thu thập tất cả ID node thuộc cây con tính từ rootId */
  function collectSubtreeIds(conv, rootId) {
    const ids = new Set();
    if (!conv?.nodes?.[rootId]) return ids;
    const queue = [rootId];
    while (queue.length) {
      const curr = queue.shift();
      if (ids.has(curr)) continue;
      ids.add(curr);
      for (const n of Object.values(conv.nodes)) {
        if (n.parentId === curr && !ids.has(n.id)) {
          queue.push(n.id);
        }
      }
    }
    return ids;
  }

  /**
   * Xóa tin nhắn AI được chọn kèm tin nhắn user đi kèm (tin nhắn user ngay trước nó).
   * - Nếu là lượt cuối: xóa cả đoạn AI đó và tin nhắn cuối cùng của user, lùi về lượt trước.
   * - Nếu ở giữa hội thoại: xóa cặp (user + AI) đó và nối các tin nhắn sau lên node trước đó.
   */
  async function deleteMessageTurn(msgId) {
    if (state.isStreaming) {
      UI.toast("Hãy dừng phản hồi hiện tại trước khi xóa.");
      return;
    }

    const conv = getActiveChat();
    const aiNode = conv?.nodes?.[msgId];
    if (!conv || !aiNode || aiNode.role !== "model") return;

    const parentNode = aiNode.parentId ? conv.nodes[aiNode.parentId] : null;
    const targetUserNode = parentNode && parentNode.role === "user" ? parentNode : null;

    const confirmed = await UI.showDialog({
      title: "Xóa đoạn tin nhắn này?",
      description: targetUserNode
        ? "Đoạn tin nhắn của AI này và tin nhắn người dùng đi kèm sẽ bị xóa khỏi cuộc trò chuyện."
        : "Đoạn tin nhắn của AI này sẽ bị xóa khỏi cuộc trò chuyện.",
      confirmText: "Xóa",
      cancelText: "Hủy",
      danger: true,
    });
    if (!confirmed) return;

    const anchorParentId = targetUserNode
      ? targetUserNode.parentId || null
      : aiNode.parentId || null;

    // Nối các node con trực tiếp của aiNode (nếu có) lên anchorParentId trước khi xóa
    const aiChildren = Object.values(conv.nodes).filter((n) => n.parentId === aiNode.id);
    for (const child of aiChildren) {
      child.parentId = anchorParentId;
    }

    // Xóa targetUserNode + aiNode (+ các nhánh AI tạo lại dưới cùng targetUserNode nếu có)
    const idsToDelete = targetUserNode
      ? collectSubtreeIds(conv, targetUserNode.id)
      : new Set([aiNode.id]);

    for (const id of idsToDelete) {
      delete conv.nodes[id];
    }

    if (conv.currentLeafId && idsToDelete.has(conv.currentLeafId)) {
      conv.currentLeafId = anchorParentId;
    }

    // Đặt lại usage cache để thanh thống kê token tính lại chính xác
    conv.lastUsageTotalTokens = 0;
    conv.lastUsageNodeCount = 0;
    if (Object.keys(conv.nodes).length === 0) {
      conv.title = "Đoạn chat mới";
    }

    await persistConversation(conv);
    renderChatStatsBar(conv);
    renderMessages();
    renderDrawerContent();
    UI.toast(
      targetUserNode
        ? "Đã xóa đoạn AI và tin nhắn người dùng đi kèm."
        : "Đã xóa đoạn tin nhắn AI."
    );
  }

  // --------------------------------------------------------------------------
  // 5b. ĐỀ XUẤT TÓM TẮT HỘI THOẠI (400K-500K+ TOKENS) -> PHIÊN CHAT MỚI
  // --------------------------------------------------------------------------

  function openSummarizeSheet(knownTokens = 0) {
    const conv = getActiveChat();
    if (!conv) return;
    const tokens = knownTokens || computeChatStats(conv).tokens;
    const tokenLabel = $("#summary-modal-tokens");
    if (tokenLabel) {
      tokenLabel.textContent = `${formatCompactTokens(tokens)} (${tokens.toLocaleString("vi-VN")} tokens)`;
    }
    const alert = $("#summary-modal-alert");
    if (alert) alert.classList.add("hidden");
    UI.openSheet("sheet-summarize");
  }

  async function handleDismissSummary() {
    const conv = getActiveChat();
    if (conv) {
      const { tokens } = computeChatStats(conv);
      conv.summaryDismissedAt = tokens;
      await persistConversation(conv);
    }
    UI.closeSheet("sheet-summarize");
  }

  async function handleSummarizeAndNewChat() {
    if (state.isSummarizing || state.isStreaming) return;
    const conv = getActiveChat();
    if (!conv) return;

    const historyMessages = getActivePath(conv).filter((n) => !n.error && (n.text || "").trim());
    if (!historyMessages.length) {
      UI.toast("Cuộc trò chuyện chưa có nội dung để tóm tắt.", "error");
      return;
    }

    const btn = $("#btn-summary-confirm");
    const laterBtn = $("#btn-summary-later");
    const spinner = $("#summary-spinner");
    const label = $("#summary-confirm-label");
    const alert = $("#summary-modal-alert");
    const alertText = $("#summary-modal-alert-text");

    state.isSummarizing = true;
    btn.disabled = true;
    laterBtn.disabled = true;
    spinner.classList.remove("hidden");
    label.textContent = "Đang tóm tắt...";
    alert.classList.add("hidden");

    const summarizeInstruction =
      "Hãy tóm tắt đầy đủ, chính xác và có cấu trúc toàn bộ cuộc trò chuyện trên để chuyển sang một phiên trò chuyện mới mà không mất ngữ cảnh. " +
      "Giữ lại: (1) Bối cảnh & thế giới quan / chủ đề chính, (2) Thông tin các nhân vật & Persona/OC (tên, tính cách, ngoại hình, năng lực, quan hệ, trạng thái hiện tại), " +
      "(3) Diễn biến / quyết định quan trọng theo trình tự thời gian, (4) Các chi tiết chưa giải quyết & mạch tiếp nối gần nhất, (5) Giọng điệu / phong cách viết đang dùng. " +
      "Trả lời bằng ngôn ngữ của cuộc trò chuyện (mặc định tiếng Việt). Không bịa thêm chi tiết không có trong lịch sử.";

    try {
      const model = getEffectiveModel(conv);
      const result = await API.streamGenerateContent({
        apiKey: state.apiKey,
        model,
        messages: [...historyMessages, { role: "user", text: summarizeInstruction }],
        systemPrompt: getEffectiveSystemPrompt(conv),
        temperature: 0.4,
        topP: 0.9,
        topK: 40,
        maxOutputTokens: Math.min(16384, state.settings.maxOutputTokens || 16384),
        thinkingLevel: "LOW",
      });

      const summaryText = (result.text || "").trim();
      if (!summaryText) {
        throw new Error("AI không trả về bản tóm tắt nào.");
      }

      if (result.usageMetadata?.totalTokenCount || result.rateLimitHeaders) {
        Storage.recordQuotaUsage({
          totalTokens: result.usageMetadata?.totalTokenCount || API.estimateTokens(summaryText),
          rateLimitHeaders: result.rateLimitHeaders || null,
        });
      }

      // Tạo phiên trò chuyện mới giữ nguyên nhân vật, Persona/OC, model & system prompt
      const newConv = createConversationObject(conv.characterId);
      const baseTitle = (conv.title || "Hội thoại").replace(/^Tóm tắt:\s*/i, "");
      newConv.title = `Tóm tắt: ${baseTitle}`.slice(0, 60);
      newConv.personaId = conv.personaId || state.settings.activePersonaId || null;
      newConv.model = model;
      newConv.customSystemPrompt =
        typeof conv.customSystemPrompt === "string" ? conv.customSystemPrompt : null;

      const now = Date.now();
      const handoffUserNode = {
        id: UI.uid("msg"),
        parentId: null,
        role: "user",
        text: `[Tóm tắt bối cảnh từ phiên trò chuyện trước: "${conv.title || "Cuộc trò chuyện"}"]\n\n${summaryText}\n\nHãy ghi nhớ toàn bộ bối cảnh này và sẵn sàng tiếp tục cùng tôi.`,
        createdAt: now,
      };
      const handoffModelNode = {
        id: UI.uid("msg"),
        parentId: handoffUserNode.id,
        role: "model",
        text: "Tôi đã ghi nhớ đầy đủ bản tóm tắt bối cảnh từ cuộc trò chuyện trước. Chúng ta có thể tiếp tục ngay từ mạch diễn biến gần nhất!",
        thought: "",
        model,
        finishReason: "STOP",
        stopped: false,
        error: null,
        errorCode: null,
        createdAt: now + 1,
      };
      newConv.nodes[handoffUserNode.id] = handoffUserNode;
      newConv.nodes[handoffModelNode.id] = handoffModelNode;
      newConv.currentLeafId = handoffModelNode.id;

      await persistConversation(newConv);
      state.activeChatId = newConv.id;
      Storage.saveActiveChatId(newConv.id);

      UI.closeSheet("sheet-summarize");
      renderAll();
      scrollToBottom(false);
      UI.toast("Đã tóm tắt và chuyển sang đoạn chat mới!", "success", 3200);
    } catch (err) {
      alertText.textContent = err.message || "Không thể tóm tắt cuộc trò chuyện.";
      alert.classList.remove("hidden");
    } finally {
      state.isSummarizing = false;
      btn.disabled = false;
      laterBtn.disabled = false;
      spinner.classList.add("hidden");
      label.textContent = "Tóm tắt & Mở chat mới";
    }
  }

  // --------------------------------------------------------------------------
  // 6. CÀI ĐẶT AI & DANH SÁCH MODEL
  // --------------------------------------------------------------------------

  function populateModelSelect() {
    const select = $("#setting-model-select");
    const customInput = $("#setting-custom-model");
    const models = state.models.length ? state.models : Config.FALLBACK_MODELS;

    select.innerHTML = "";
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.displayName || m.id;
      select.appendChild(opt);
    }

    const customOpt = document.createElement("option");
    customOpt.value = "__custom__";
    customOpt.textContent = "Tự nhập mã model...";
    select.appendChild(customOpt);

    const hasCurrent = models.some((m) => m.id === state.settings.model);
    if (hasCurrent) {
      select.value = state.settings.model;
      customInput.classList.add("hidden");
    } else {
      select.value = "__custom__";
      customInput.value = state.settings.model;
      customInput.classList.remove("hidden");
    }

    $("#setting-model-count").textContent = `${models.length} model`;
  }

  /** Hiển thị thanh đo hạn mức Quota (TPM / RPM / RPD / 7 ngày) */
  function renderQuotaSection() {
    const q = Storage.getQuotaState();
    const now = Date.now();
    const minuteCutoff = now - 60000;
    const recent = (q.minuteEvents || []).filter((ev) => ev && Number(ev.ts) >= minuteCutoff);
    const tpmUsed = recent.reduce((sum, ev) => sum + (Number(ev.tokens) || 0), 0);
    const rpmUsed = recent.length;
    const rpdUsed = q.dailyRequests || 0;
    const weeklyUsed = q.weeklyTokens || 0;

    const badge = $("#quota-source-badge");
    if (badge) {
      if (q.autoDetected) {
        badge.textContent = `Tự động (${q.lastAutoSource || "API"})`;
        badge.classList.add("is-auto");
      } else {
        badge.textContent = "API không trả trần · Tự nhập";
        badge.classList.remove("is-auto");
      }
    }

    const countdownEl = $("#quota-reset-countdown");
    if (countdownEl) {
      const remainMs = Math.max(0, (q.cycleResetAt || now) - now);
      const days = Math.floor(remainMs / 86400000);
      const hours = Math.floor((remainMs % 86400000) / 3600000);
      const resetDateStr = new Date(q.cycleResetAt || now).toLocaleDateString("vi-VN");
      countdownEl.textContent = `Tự động đặt lại sau ${days} ngày ${hours} giờ (${resetDateStr}).`;
    }

    const setMeter = (textId, barId, used, limit, isCompact) => {
      const textEl = $(textId);
      const barEl = $(barId);
      const usedStr = isCompact ? formatCompactTokens(used) : used.toLocaleString("vi-VN");
      if (limit > 0) {
        const limitStr = isCompact ? formatCompactTokens(limit) : limit.toLocaleString("vi-VN");
        const pct = Math.min(100, Math.round((used / limit) * 100));
        if (textEl) textEl.textContent = `${usedStr} / ${limitStr} (${pct}%)`;
        if (barEl) {
          barEl.style.width = `${pct}%`;
          barEl.classList.toggle("is-warn", pct >= 70 && pct < 90);
          barEl.classList.toggle("is-danger", pct >= 90);
        }
      } else {
        if (textEl) textEl.textContent = `${usedStr} / Chưa đặt`;
        if (barEl) {
          barEl.style.width = "0%";
          barEl.classList.remove("is-warn", "is-danger");
        }
      }
    };

    setMeter("#quota-tpm-text", "#quota-tpm-bar", tpmUsed, q.limits.tpmLimit, true);
    setMeter("#quota-rpm-text", "#quota-rpm-bar", rpmUsed, q.limits.rpmLimit, false);
    setMeter("#quota-rpd-text", "#quota-rpd-bar", rpdUsed, q.limits.rpdLimit, false);
    setMeter("#quota-weekly-text", "#quota-weekly-bar", weeklyUsed, q.limits.weeklyTokenLimit, true);

    const setInput = (id, val) => {
      const el = $(id);
      if (el) el.value = val > 0 ? String(val) : "";
    };
    setInput("#quota-limit-tpm", q.limits.tpmLimit);
    setInput("#quota-limit-rpm", q.limits.rpmLimit);
    setInput("#quota-limit-rpd", q.limits.rpdLimit);
    setInput("#quota-limit-weekly", q.limits.weeklyTokenLimit);
  }

  async function handleResetQuota() {
    const ok = await UI.showDialog({
      title: "Đặt lại bộ đếm Quota?",
      description: "Bộ đếm đã dùng (TPM/RPM/RPD/7 ngày) sẽ về 0 và bắt đầu chu kỳ 7 ngày mới. Trần giới hạn vẫn được giữ nguyên.",
      confirmText: "Đặt lại",
      cancelText: "Hủy",
    });
    if (!ok) return;
    Storage.resetQuotaUsage();
    renderQuotaSection();
    UI.toast("Đã đặt lại bộ đếm Quota!", "success");
  }

  function openSettingsSheet() {
    closeDrawer();
    const conv = getActiveChat();
    const char = getCharacterById(conv?.characterId);

    // System prompt gốc của cuộc trò chuyện này (không lẫn phần Persona/OC tự động ghép)
    const chatPromptEl = $("#setting-chat-system-prompt");
    const hintEl = $("#setting-chat-prompt-hint");
    chatPromptEl.value = getBaseSystemPrompt(conv);
    const activePersona = getActivePersona(conv);
    const personaSuffix = activePersona ? ` (tự ghép thêm Persona "${activePersona.name}")` : "";
    hintEl.textContent =
      conv && typeof conv.customSystemPrompt === "string"
        ? `Đang dùng System Prompt tùy chỉnh riêng cho đoạn chat này${personaSuffix}.`
        : `Đang kế thừa từ nhân vật "${char ? char.name : "Mặc định"}"${personaSuffix}.`;

    // Model & tham số
    populateModelSelect();
    const temp = state.settings.temperature ?? Config.DEFAULT_SETTINGS.temperature;
    $("#setting-temperature").value = temp;
    $("#setting-temperature-val").textContent = Number(temp).toFixed(2);

    const thinkingLvl = String(
      state.settings.thinkingLevel || Config.DEFAULT_SETTINGS.thinkingLevel || "MEDIUM"
    ).toUpperCase();
    const thinkingSel = $("#setting-thinking-level");
    if (thinkingSel) thinkingSel.value = thinkingLvl;

    const topP = state.settings.topP ?? Config.DEFAULT_SETTINGS.topP;
    const topPEl = $("#setting-top-p");
    if (topPEl) {
      topPEl.value = topP;
      $("#setting-top-p-val").textContent = Number(topP).toFixed(2);
    }

    const topK = state.settings.topK ?? Config.DEFAULT_SETTINGS.topK;
    const topKEl = $("#setting-top-k");
    if (topKEl) {
      topKEl.value = topK;
      $("#setting-top-k-val").textContent = String(topK);
    }

    const maxTok = state.settings.maxOutputTokens ?? Config.DEFAULT_SETTINGS.maxOutputTokens;
    $("#setting-max-tokens").value = Math.min(65536, maxTok);
    $("#setting-max-tokens-num").value = maxTok;
    $("#setting-max-tokens-val").textContent = String(maxTok);

    $("#setting-default-prompt").value = state.settings.defaultSystemPrompt || "";

    const enterSwitch = $("#toggle-enter-send");
    enterSwitch.classList.toggle("is-on", Boolean(state.settings.enterToSend));
    enterSwitch.setAttribute("aria-checked", String(Boolean(state.settings.enterToSend)));

    renderQuotaSection();

    $("#settings-key-mask").textContent = UI.maskKey(state.apiKey);

    UI.openSheet("sheet-settings");
  }

  async function handleRefreshModels() {
    const btn = $("#btn-refresh-models");
    btn.disabled = true;
    UI.toast("Đang tải danh sách model...");
    try {
      const models = await API.verifyKeyAndFetchModels(state.apiKey);
      state.models = models;
      Storage.saveCachedModels(models);
      populateModelSelect();
      UI.toast(`Đã cập nhật ${models.length} model!`, "success");
    } catch (err) {
      UI.toast(err.message || "Không thể tải danh sách model.", "error", 3600);
    } finally {
      btn.disabled = false;
    }
  }

  async function handleSaveSettings() {
    const selectVal = $("#setting-model-select").value;
    const rawChosen =
      selectVal === "__custom__"
        ? $("#setting-custom-model").value.trim() || Config.DEFAULT_SETTINGS.model
        : selectVal;
    const chosenModel = rawChosen.replace(/^models\//, "").trim() || Config.DEFAULT_SETTINGS.model;

    const temp = Math.min(2, Math.max(0, parseFloat($("#setting-temperature").value) || Config.DEFAULT_SETTINGS.temperature));
    const thinkingLevel = String(
      $("#setting-thinking-level")?.value || Config.DEFAULT_SETTINGS.thinkingLevel || "MEDIUM"
    )
      .toUpperCase()
      .trim();
    const rawTopP = parseFloat($("#setting-top-p")?.value);
    const topP = Number.isFinite(rawTopP)
      ? Math.min(1, Math.max(0.05, rawTopP))
      : Config.DEFAULT_SETTINGS.topP;
    const rawTopK = parseInt($("#setting-top-k")?.value, 10);
    const topK = Number.isFinite(rawTopK)
      ? Math.min(500, Math.max(1, rawTopK))
      : Config.DEFAULT_SETTINGS.topK;
    const maxTok = Math.min(
      65536,
      Math.max(64, parseInt($("#setting-max-tokens-num").value, 10) || Config.DEFAULT_SETTINGS.maxOutputTokens)
    );
    const defaultPrompt = $("#setting-default-prompt").value.trim();
    const enterToSend = $("#toggle-enter-send").classList.contains("is-on");

    state.settings = {
      ...state.settings,
      model: chosenModel,
      thinkingLevel,
      temperature: temp,
      topP,
      topK,
      maxOutputTokens: maxTok,
      defaultSystemPrompt: defaultPrompt,
      enterToSend,
    };
    Storage.saveSettings(state.settings);

    // Lưu trần hạn mức Quota do người dùng tự nhập
    const qState = Storage.getQuotaState();
    const parseLimit = (sel) => Math.max(0, parseInt($(sel)?.value, 10) || 0);
    qState.limits.tpmLimit = parseLimit("#quota-limit-tpm");
    qState.limits.rpmLimit = parseLimit("#quota-limit-rpm");
    qState.limits.rpdLimit = parseLimit("#quota-limit-rpd");
    qState.limits.weeklyTokenLimit = parseLimit("#quota-limit-weekly");
    Storage.saveQuotaState(qState);

    // Cập nhật model & custom system prompt riêng cho cuộc trò chuyện đang mở
    const conv = getActiveChat();
    if (conv) {
      conv.model = chosenModel;
      const chatPromptVal = $("#setting-chat-system-prompt").value.trim();
      const charPrompt = (getCharacterById(conv.characterId)?.systemPrompt || "").trim();
      conv.customSystemPrompt = chatPromptVal === charPrompt ? null : chatPromptVal;
      await persistConversation(conv);
    }

    updateComposerHint();
    renderHeader();
    renderChatStatsBar(conv);
    UI.closeSheet("sheet-settings");
    UI.toast("Đã lưu cài đặt AI!", "success");
  }

  // --------------------------------------------------------------------------
  // 7. XUẤT / NHẬP DỮ LIỆU (JSON & MARKDOWN)
  // --------------------------------------------------------------------------

  function openDataSheet() {
    closeDrawer();
    const totalMsgs = state.conversations.reduce(
      (sum, c) => sum + Object.keys(c.nodes || {}).length,
      0
    );
    $("#data-stats").textContent = `Hiện có ${state.conversations.length} hội thoại (${totalMsgs} tin nhắn), ${state.personas.length} Persona/OC và ${state.characters.length} nhân vật lưu cục bộ trên máy.`;
    UI.openSheet("sheet-data");
  }

  function handleExportMarkdown() {
    const conv = getActiveChat();
    if (!conv) return;
    const msgs = getActivePath(conv);
    const char = getCharacterById(conv.characterId);
    const md = Storage.formatConversationToMarkdown(conv, msgs, char);
    const safeName = (conv.title || "chat").replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 40);
    UI.downloadFile(`${safeName}.md`, md, "text/markdown;charset=utf-8");
    UI.toast("Đã xuất file Markdown!", "success");
  }

  function handleExportJson() {
    const payload = Storage.buildBackupPayload(
      state.conversations,
      state.characters,
      state.settings,
      state.personas
    );
    const stamp = new Date().toISOString().slice(0, 10);
    UI.downloadFile(`gemini-chat-backup-${stamp}.json`, payload, "application/json;charset=utf-8");
    UI.toast("Đã xuất file sao lưu JSON!", "success");
  }

  async function handleImportJson(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const imported = Storage.parseBackupPayload(text, file.name, state.characters);

      // Gộp Persona / OC (từ bản sao lưu của app)
      let personaCount = 0;
      for (const p of imported.personas || []) {
        await Storage.savePersona(p);
        const idx = state.personas.findIndex((x) => x.id === p.id);
        if (idx >= 0) state.personas[idx] = p;
        else state.personas.push(p);
        personaCount++;
      }

      // Gộp nhân vật (Google AI Studio luôn tạo mới RP1, RP2, ... không đè lên char cũ)
      let charCount = 0;
      for (const ch of imported.characters) {
        await Storage.saveCharacter(ch);
        const idx = state.characters.findIndex((x) => x.id === ch.id);
        if (idx >= 0) state.characters[idx] = ch;
        else state.characters.push(ch);
        charCount++;
      }

      // Gộp hội thoại
      let chatCount = 0;
      for (const c of imported.conversations) {
        await Storage.saveConversation(c);
        const idx = state.conversations.findIndex((x) => x.id === c.id);
        if (idx >= 0) state.conversations[idx] = c;
        else state.conversations.push(c);
        chatCount++;
      }
      state.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

      // Áp dụng cài đặt an toàn từ file sao lưu / Google AI Studio nếu có (bỏ qua model đã khai tử)
      if (imported.settings) {
        const s = imported.settings;
        if (typeof s.temperature === "number" && Number.isFinite(s.temperature)) {
          state.settings.temperature = Math.min(2, Math.max(0, s.temperature));
        }
        if (typeof s.topP === "number" && Number.isFinite(s.topP) && s.topP > 0 && s.topP <= 1) {
          state.settings.topP = s.topP;
        }
        if (typeof s.topK === "number" && Number.isFinite(s.topK) && s.topK >= 1) {
          state.settings.topK = Math.min(500, Math.round(s.topK));
        }
        if (typeof s.maxOutputTokens === "number" && Number.isFinite(s.maxOutputTokens)) {
          state.settings.maxOutputTokens = Math.min(65536, Math.max(64, Math.round(s.maxOutputTokens)));
        }
        if (typeof s.thinkingLevel === "string") {
          const lvl = s.thinkingLevel.trim().toUpperCase();
          if (["MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"].includes(lvl)) {
            state.settings.thinkingLevel = lvl;
          }
        }
        if (typeof s.activePersonaId === "string" || s.activePersonaId === null) {
          if (s.activePersonaId === null || state.personas.some((p) => p.id === s.activePersonaId)) {
            state.settings.activePersonaId = s.activePersonaId;
          }
        }
        if (typeof s.defaultSystemPrompt === "string") {
          state.settings.defaultSystemPrompt = s.defaultSystemPrompt;
        }
        if (typeof s.enterToSend === "boolean") {
          state.settings.enterToSend = s.enterToSend;
        }
        if (typeof s.model === "string") {
          const importedModel = s.model.replace(/^models\//, "").trim();
          if (importedModel && !API.isDeprecatedModelId(importedModel)) {
            state.settings.model = importedModel;
          }
        }
        Storage.saveSettings(state.settings);
        updateComposerHint();
      }

      // Nếu nhập từ Google AI Studio thì mở thẳng đoạn chat vừa nhập
      if (imported.format === "google-ai-studio" && imported.conversations.length > 0) {
        const newConv = imported.conversations[0];
        if (state.isStreaming) stopGenerating();
        state.activeChatId = newConv.id;
        Storage.saveActiveChatId(newConv.id);
      }

      ensureValidSelectedModel();
      renderAll();
      if (imported.format === "google-ai-studio") {
        scrollToBottom(false);
        UI.closeSheet("sheet-data");
        const createdCharName = imported.characters[0]?.name || "RP";
        const msgCount = Object.keys(imported.conversations[0]?.nodes || {}).length;
        UI.toast(
          `Đã nhập vào nhân vật mới "${createdCharName}" (${msgCount} tin nhắn)!`,
          "success",
          3600
        );
        maybePromptSummary(getActiveChat());
      } else {
        UI.closeSheet("sheet-data");
        UI.toast(
          `Đã nhập ${chatCount} hội thoại, ${personaCount} persona và ${charCount} nhân vật!`,
          "success",
          3200
        );
      }
    } catch (err) {
      UI.toast(err.message || "Không thể nhập tệp JSON.", "error", 3600);
    }
  }

  async function handleClearAllChats() {
    const confirmed = await UI.showDialog({
      title: "Xóa toàn bộ lịch sử chat?",
      description:
        "Tất cả các cuộc trò chuyện trên thiết bị này sẽ bị xóa vĩnh viễn. Nhân vật và API Key vẫn được giữ lại.",
      confirmText: "Xóa hết",
      cancelText: "Hủy",
      danger: true,
    });
    if (!confirmed) return;

    stopGenerating();
    await Storage.clearAllConversations();
    state.conversations = [];
    const fresh = createConversationObject(state.characters[0]?.id);
    await persistConversation(fresh);
    state.activeChatId = fresh.id;
    Storage.saveActiveChatId(fresh.id);
    UI.closeSheet("sheet-data");
    renderAll();
    UI.toast("Đã xóa toàn bộ lịch sử trò chuyện.");
  }

  // --------------------------------------------------------------------------
  // 8. CỬ CHỈ VUỐT MỞ/ĐÓNG DRAWER TRÊN ĐIỆN THOẠI
  // --------------------------------------------------------------------------
  function setupSwipeGestures() {
    let startX = 0;
    let startY = 0;
    let tracking = false;

    document.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        const gateVisible = !$("#auth-gate").classList.contains("hidden");
        const sheetOpen = Boolean($(".sheet-overlay.is-open"));
        if (gateVisible || sheetOpen) return;

        const touch = e.touches[0];
        const drawerOpen = $("#sidebar-drawer").classList.contains("is-open");

        // Vuốt từ mép trái (<= 24px) để mở, hoặc đang mở thì vuốt trái để đóng
        if ((!drawerOpen && touch.clientX <= 24) || drawerOpen) {
          startX = touch.clientX;
          startY = touch.clientY;
          tracking = true;
        }
      },
      { passive: true }
    );

    document.addEventListener(
      "touchend",
      (e) => {
        if (!tracking) return;
        tracking = false;
        const touch = e.changedTouches[0];
        const dx = touch.clientX - startX;
        const dy = Math.abs(touch.clientY - startY);
        if (dy > 55) return; // Người dùng đang cuộn dọc

        const drawerOpen = $("#sidebar-drawer").classList.contains("is-open");
        if (!drawerOpen && dx > 65) openDrawer();
        else if (drawerOpen && dx < -65) closeDrawer();
      },
      { passive: true }
    );
  }

  // --------------------------------------------------------------------------
  // 9. GẮN TOÀN BỘ SỰ KIỆN GIAO DIỆN
  // --------------------------------------------------------------------------
  function bindEvents() {
    // --- Auth Gate ---
    $("#auth-form").addEventListener("submit", handleAuthSubmit);
    $("#auth-toggle-key").addEventListener("click", () => {
      const input = $("#auth-key-input");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      $("#auth-eye-open").classList.toggle("hidden", show);
      $("#auth-eye-off").classList.toggle("hidden", !show);
      $("#auth-toggle-key").setAttribute("aria-pressed", String(show));
    });

    // --- Header ---
    $("#btn-open-drawer").addEventListener("click", openDrawer);
    $("#btn-close-drawer").addEventListener("click", closeDrawer);
    $("#drawer-backdrop").addEventListener("click", closeDrawer);
    $("#btn-header-delete-chat")?.addEventListener("click", () => {
      if (state.activeChatId) deleteConversationById(state.activeChatId);
    });
    $("#btn-header-new-chat").addEventListener("click", openNewChatPicker);
    $("#btn-header-settings").addEventListener("click", openSettingsSheet);
    $("#btn-header-open-settings").addEventListener("click", openSettingsSheet);
    $("#btn-stats-summarize")?.addEventListener("click", () => openSummarizeSheet());

    // --- Drawer ---
    $("#btn-drawer-new-chat").addEventListener("click", openNewChatPicker);
    $("#tab-chats").addEventListener("click", () => {
      state.drawerTab = "chats";
      renderDrawerContent();
    });
    $("#tab-personas")?.addEventListener("click", () => {
      state.drawerTab = "personas";
      renderDrawerContent();
    });
    $("#tab-characters").addEventListener("click", () => {
      state.drawerTab = "characters";
      renderDrawerContent();
    });
    $("#drawer-search-input").addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderChatsList();
    });
    $("#drawer-chats-panel").addEventListener("click", (e) => {
      const actionBtn = e.target.closest("[data-chat-action]");
      if (actionBtn) {
        e.stopPropagation();
        const id = actionBtn.dataset.chatId;
        if (actionBtn.dataset.chatAction === "rename") renameConversation(id);
        if (actionBtn.dataset.chatAction === "delete") deleteConversationById(id);
        return;
      }
      const item = e.target.closest("[data-chat-id]");
      if (item) switchConversation(item.dataset.chatId);
    });

    $("#btn-open-data-sheet").addEventListener("click", openDataSheet);
    $("#btn-drawer-settings").addEventListener("click", openSettingsSheet);
    $("#btn-drawer-logout").addEventListener("click", handleLogout);

    // --- Composer ---
    const composerInput = $("#composer-input");
    composerInput.addEventListener("input", autoResizeComposer);
    composerInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && state.settings.enterToSend && !e.isComposing) {
        e.preventDefault();
        handleSendMessage();
      }
    });
    $("#btn-send-message").addEventListener("click", () => handleSendMessage());
    $("#btn-stop-generating").addEventListener("click", stopGenerating);

    // --- Cuộn & nút "Xuống cuối" ---
    const msgContainer = $("#messages-container");
    msgContainer.addEventListener(
      "scroll",
      () => {
        state.autoScroll = getDistanceFromBottom() < 120;
        updateScrollBottomBtn();
      },
      { passive: true }
    );
    $("#btn-scroll-bottom").addEventListener("click", () => scrollToBottom(true));

    // --- Click delegation bên trong danh sách tin nhắn ---
    msgContainer.addEventListener("click", async (e) => {
      // Quick prompt ở màn hình trống
      const quickBtn = e.target.closest("[data-quick-prompt]");
      if (quickBtn) {
        await handleSendMessage(quickBtn.dataset.quickPrompt);
        return;
      }

      // Copy code trong block code
      const codeCopyBtn = e.target.closest(".code-copy-btn");
      if (codeCopyBtn) {
        const block = codeCopyBtn.closest(".code-block");
        const codeEl = block?.querySelector("pre code");
        if (codeEl) {
          const ok = await UI.copyText(codeEl.textContent || "");
          if (ok) {
            const label = codeCopyBtn.querySelector("span");
            codeCopyBtn.classList.add("is-copied");
            if (label) label.textContent = "Đã copy!";
            setTimeout(() => {
              codeCopyBtn.classList.remove("is-copied");
              if (label) label.textContent = "Copy code";
            }, 1600);
          }
        }
        return;
      }

      // Đóng/mở khối Thinking
      const thoughtToggle = e.target.closest(".thought-toggle");
      if (thoughtToggle) {
        const block = thoughtToggle.closest(".thought-block");
        const isOpen = block.classList.toggle("is-open");
        thoughtToggle.setAttribute("aria-expanded", String(isOpen));
        return;
      }

      // Action buttons trên từng tin nhắn
      const actBtn = e.target.closest("[data-action]");
      if (!actBtn) return;
      const action = actBtn.dataset.action;
      const msgId = actBtn.dataset.msgId;

      if (action === "copy-msg") {
        const conv = getActiveChat();
        const node = conv?.nodes?.[msgId];
        if (node && (await UI.copyText(node.text || ""))) {
          const span = actBtn.querySelector("span");
          actBtn.classList.add("is-copied");
          if (span) span.textContent = "Đã copy";
          setTimeout(() => {
            actBtn.classList.remove("is-copied");
            if (span) span.textContent = "Copy";
          }, 1500);
        }
      } else if (action === "edit-msg") {
        openEditMessageSheet(msgId);
      } else if (action === "regenerate") {
        regenerateMessage(msgId);
      } else if (action === "delete-msg") {
        deleteMessageTurn(msgId);
      } else if (action === "branch-prev") {
        switchBranch(msgId, -1);
      } else if (action === "branch-next") {
        switchBranch(msgId, 1);
      } else if (action === "open-change-key") {
        $("#change-key-alert").classList.add("hidden");
        $("#change-key-input").value = "";
        UI.openSheet("sheet-change-key");
      }
    });

    // --- Đóng Bottom Sheets (click overlay hoặc nút đóng) ---
    $$("[data-close-sheet]").forEach((btn) => {
      btn.addEventListener("click", () => UI.closeSheet(btn.dataset.closeSheet));
    });
    $$(".sheet-overlay").forEach((overlay) => {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) overlay.classList.remove("is-open");
      });
    });

    // --- Picker & Character Editor ---
    $("#btn-picker-create-char").addEventListener("click", () => {
      UI.closeSheet("sheet-picker");
      openCharacterEditor(null);
    });
    $("#btn-char-save").addEventListener("click", handleSaveCharacter);
    $("#btn-char-delete").addEventListener("click", handleDeleteCharacter);
    $("#btn-char-avatar-clear").addEventListener("click", () => {
      state.charDraft.avatarImage = null;
      renderCharAvatarEditor();
    });
    $("#char-avatar-upload").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try {
        const dataUrl = await UI.compressAvatarImage(file, 160);
        state.charDraft.avatarImage = dataUrl;
        renderCharAvatarEditor();
      } catch (err) {
        UI.toast(err.message || "Không thể xử lý ảnh đại diện.", "error");
      }
    });

    // --- Edit message sheet ---
    $("#btn-confirm-edit-msg").addEventListener("click", confirmEditMessage);

    // --- Settings sheet ---
    $("#setting-model-select").addEventListener("change", (e) => {
      const isCustom = e.target.value === "__custom__";
      $("#setting-custom-model").classList.toggle("hidden", !isCustom);
      if (isCustom) $("#setting-custom-model").focus();
    });
    $("#btn-refresh-models").addEventListener("click", handleRefreshModels);
    $("#setting-temperature").addEventListener("input", (e) => {
      $("#setting-temperature-val").textContent = Number(e.target.value).toFixed(2);
    });
    const topPInput = $("#setting-top-p");
    if (topPInput) {
      topPInput.addEventListener("input", (e) => {
        $("#setting-top-p-val").textContent = Number(e.target.value).toFixed(2);
      });
    }
    const topKInput = $("#setting-top-k");
    if (topKInput) {
      topKInput.addEventListener("input", (e) => {
        $("#setting-top-k-val").textContent = e.target.value || "0";
      });
    }
    $("#setting-max-tokens").addEventListener("input", (e) => {
      $("#setting-max-tokens-num").value = e.target.value;
      $("#setting-max-tokens-val").textContent = e.target.value;
    });
    $("#setting-max-tokens-num").addEventListener("input", (e) => {
      const val = e.target.value;
      $("#setting-max-tokens-val").textContent = val || "0";
      if (Number(val) <= 65536) $("#setting-max-tokens").value = val;
    });
    $("#toggle-enter-send").addEventListener("click", (e) => {
      const btn = e.currentTarget;
      const isOn = btn.classList.toggle("is-on");
      btn.setAttribute("aria-checked", String(isOn));
    });
    $("#btn-reset-chat-prompt").addEventListener("click", () => {
      const conv = getActiveChat();
      const char = getCharacterById(conv?.characterId);
      $("#setting-chat-system-prompt").value = char?.systemPrompt || state.settings.defaultSystemPrompt || "";
      $("#setting-chat-prompt-hint").textContent = "Đã điền lại prompt gốc — bấm Lưu cài đặt để áp dụng.";
    });
    $("#btn-reset-quota")?.addEventListener("click", handleResetQuota);
    $("#btn-save-settings").addEventListener("click", handleSaveSettings);
    $("#btn-change-key").addEventListener("click", () => {
      UI.closeSheet("sheet-settings");
      $("#change-key-alert").classList.add("hidden");
      $("#change-key-input").value = "";
      UI.openSheet("sheet-change-key");
    });
    $("#btn-settings-logout").addEventListener("click", handleLogout);
    $("#btn-settings-reload")?.addEventListener("click", () => {
      window.location.reload();
    });

    // --- Persona / OC sheet ---
    $("#persona-mode-form")?.addEventListener("click", () => setPersonaEditorMode("form"));
    $("#persona-mode-raw")?.addEventListener("click", () => setPersonaEditorMode("raw"));
    $("#toggle-persona-activate")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      const isOn = btn.classList.toggle("is-on");
      btn.setAttribute("aria-checked", String(isOn));
    });
    $("#btn-persona-save")?.addEventListener("click", handleSavePersona);
    $("#btn-persona-delete")?.addEventListener("click", handleDeletePersona);

    // --- Summarize sheet (400k-500k+ tokens) ---
    $("#btn-summary-later")?.addEventListener("click", handleDismissSummary);
    $("#btn-summary-confirm")?.addEventListener("click", handleSummarizeAndNewChat);

    // --- Change Key sheet ---
    $("#change-key-toggle").addEventListener("click", () => {
      const inp = $("#change-key-input");
      inp.type = inp.type === "password" ? "text" : "password";
    });
    $("#btn-confirm-change-key").addEventListener("click", handleChangeKeySubmit);

    // --- Data Export/Import sheet ---
    $("#btn-export-chat-md").addEventListener("click", handleExportMarkdown);
    $("#btn-export-all-json").addEventListener("click", handleExportJson);
    $("#input-import-json").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (file) handleImportJson(file);
    });
    $("#btn-clear-all-chats").addEventListener("click", handleClearAllChats);

    // Phím Escape đóng nhanh sheet/drawer
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        UI.closeAllSheets();
        closeDrawer();
      }
    });
  }

  // --------------------------------------------------------------------------
  // 10. KHỞI ĐỘNG ỨNG DỤNG
  // --------------------------------------------------------------------------
  async function init() {
    setupMobileViewport();
    setupSwipeGestures();
    bindEvents();

    const versionTag = $("#app-version-tag");
    if (versionTag && Config.APP_VERSION) {
      versionTag.textContent = `v${Config.APP_VERSION}`;
    }

    // Tải cài đặt, model cache (lọc bỏ model cũ/khai tử/tạo ảnh), nhân vật và hội thoại từ bộ nhớ cục bộ
    state.settings = Storage.getSettings();
    const cachedModels = API.normalizeModelsList(Storage.getCachedModels());
    state.models = cachedModels.length ? cachedModels : [...Config.FALLBACK_MODELS];
    if (cachedModels.length) {
      Storage.saveCachedModels(cachedModels);
    }
    state.personas = await Storage.loadPersonas();
    state.characters = await Storage.loadCharacters();
    state.conversations = await Storage.loadConversations();
    Storage.getQuotaState(); // Tự kiểm tra chu kỳ reset 7 ngày ngay khi mở app

    // Kiểm tra API Key đã lưu trong localStorage
    const savedKey = Storage.getApiKey();
    if (!savedKey) {
      showAuthGate();
      return;
    }

    state.apiKey = savedKey;
    await enterMainApp();

    // Làm mới danh sách model & kiểm tra lại hiệu lực key ở nền (không chặn trải nghiệm F5)
    API.verifyKeyAndFetchModels(savedKey)
      .then((models) => {
        state.models = models;
        Storage.saveCachedModels(models);
        ensureValidSelectedModel();
        renderHeader();
      })
      .catch((err) => {
        if (err.code === "INVALID_KEY") {
          UI.toast("API Key đã lưu không còn hợp lệ. Vui lòng đăng nhập lại.", "error", 4500);
          Storage.clearApiKey();
          state.apiKey = "";
          showAuthGate(err.message);
        }
      });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
