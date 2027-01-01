/**
 * ============================================================================
 * GEMINI-API.JS — Tầng giao tiếp trực tiếp với Google Gemini REST API
 * Bao gồm:
 *   1. Xác thực API Key & tải danh sách model hỗ trợ `generateContent`
 *   2. Gửi tin nhắn với Streaming thời gian thực (Server-Sent Events)
 *   3. Phân loại & dịch lỗi API rõ ràng sang tiếng Việt để dễ xử lý/tùy biến
 * ============================================================================
 */
window.GeminiAPI = (function () {
  "use strict";

  const { GEMINI_API_BASE, AUTH_TIMEOUT_MS } = window.AppConfig;

  /**
   * Chuẩn hóa thông báo lỗi từ Google Gemini API hoặc lỗi mạng/timeout.
   * Gắn kèm thuộc tính `code` để UI quyết định hành động (vd: đổi key khi INVALID_KEY).
   */
  function createApiError(message, code = "UNKNOWN", status = 0) {
    const err = new Error(message);
    err.code = code;
    err.status = status;
    return err;
  }

  async function parseErrorResponse(response) {
    let rawMsg = "";
    try {
      const data = await response.json();
      rawMsg = data?.error?.message || data?.message || "";
    } catch {
      try {
        rawMsg = await response.text();
      } catch {
        rawMsg = "";
      }
    }

    const lower = rawMsg.toLowerCase();
    const status = response.status;

    // Key sai, hết hạn, hoặc bị vô hiệu hóa
    if (
      status === 401 ||
      status === 403 ||
      lower.includes("api key not valid") ||
      lower.includes("api_key_invalid") ||
      lower.includes("expired") ||
      lower.includes("permission denied")
    ) {
      return createApiError(
        `API Key không hợp lệ, đã hết hạn hoặc không có quyền truy cập.${rawMsg ? ` (${rawMsg})` : ""}`,
        "INVALID_KEY",
        status
      );
    }

    // Vượt giới hạn quota / tốc độ gọi
    if (status === 429 || lower.includes("quota") || lower.includes("rate limit")) {
      return createApiError(
        "Đã chạm giới hạn lượt gọi (Quota / Rate limit). Vui lòng đợi một lúc rồi thử lại.",
        "RATE_LIMIT",
        status
      );
    }

    // Không tìm thấy model
    if (status === 404 || (lower.includes("model") && lower.includes("not found"))) {
      return createApiError(
        "Model đang chọn không tồn tại hoặc không còn hỗ trợ. Hãy mở Cài đặt và chọn model khác.",
        "MODEL_NOT_FOUND",
        status
      );
    }

    // Request không hợp lệ (thường gặp: sai key định dạng hoặc nội dung quá dài)
    if (status === 400) {
      return createApiError(
        rawMsg ? `Yêu cầu không hợp lệ: ${rawMsg}` : "Yêu cầu không hợp lệ. Vui lòng kiểm tra lại API Key hoặc cài đặt.",
        "BAD_REQUEST",
        status
      );
    }

    // Lỗi phía máy chủ Google
    if (status >= 500) {
      return createApiError(
        "Máy chủ Google Gemini đang quá tải hoặc gặp sự cố tạm thời. Vui lòng thử lại sau.",
        "SERVER_ERROR",
        status
      );
    }

    return createApiError(
      rawMsg || `Lỗi kết nối API (HTTP ${status}).`,
      "HTTP_ERROR",
      status
    );
  }

  /**
   * Kiểm tra model ID đã bị khai tử / ngừng hỗ trợ / tự động chuyển hướng cũ.
   */
  function isDeprecatedModelId(modelId) {
    const id = String(modelId || "").replace(/^models\//, "").toLowerCase().trim();
    if (!id) return true;

    // Các dòng cũ đã ngừng hoạt động hoặc deprecated
    if (
      id === "gemini-pro" ||
      id === "gemini-pro-vision" ||
      id === "gemini-4-argon" ||
      id.startsWith("gemini-4-argon-") ||
      id.startsWith("gemini-2.5-") ||
      id.startsWith("gemini-2.0-") ||
      id.startsWith("gemini-1.5-") ||
      id.startsWith("gemini-1.0-") ||
      id.startsWith("gemini-3-pro-preview") ||
      id === "gemini-3.5-flash" ||
      id.startsWith("gemini-3.5-flash-0") ||
      id === "gemini-3.7-flash" ||
      id.startsWith("gemini-3.7-flash-") ||
      id.startsWith("text-bison") ||
      id.startsWith("chat-bison") ||
      id.startsWith("learnlm-")
    ) {
      return true;
    }

    return false;
  }

  /**
   * Kiểm tra các model chuyên dụng không dùng để chat văn bản thuần
   * (tạo ảnh, video, nhạc, âm thanh/TTS, Live API, embedding, zero-output decision...)
   */
  function isNonTextModel(m) {
    const id = String(m?.id || m?.name || "").replace(/^models\//, "").toLowerCase();
    const desc = String(m?.description || "").toLowerCase();
    const display = String(m?.displayName || "").toLowerCase();

    if (m && typeof m.outputTokenLimit === "number" && m.outputTokenLimit === 0) {
      return true;
    }

    const blockedTokens = [
      "embedding",
      "embed-",
      "aqa",
      "tts",
      "imagen",
      "nano-banana",
      "image-generation",
      "-image",
      "image-preview",
      "veo",
      "lyria",
      "native-audio",
      "live-translate",
      "-live",
      "omni-",
      "decision",
      "robotics",
      "computer-use",
      "cyber",
      "codemender",
      "moderation",
    ];
    if (blockedTokens.some((tok) => id.includes(tok))) {
      return true;
    }

    // Lọc thêm qua tên hiển thị / mô tả nếu API gắn cờ tạo ảnh hoặc khai tử
    if (
      desc.includes("deprecated") ||
      desc.includes("shut down") ||
      desc.includes("shutdown") ||
      desc.includes("retired") ||
      desc.includes("text-to-speech") ||
      desc.includes("image generation") ||
      desc.includes("video generation") ||
      desc.includes("music generation") ||
      desc.includes("zero output tokens") ||
      display.includes("imagen") ||
      display.includes("nano banana") ||
      display.includes("tts")
    ) {
      return true;
    }

    return false;
  }

  /**
   * Lọc & sắp xếp danh sách model:
   * - Chỉ giữ model hỗ trợ tạo văn bản (generateContent) và còn hoạt động
   * - Loại bỏ model đã khai tử, tạo ảnh, audio/video/TTS, embedding, decision...
   * - Ưu tiên Helium và Hydrogen lên đầu
   */
  function normalizeModelsList(rawModels) {
    if (!Array.isArray(rawModels)) return [];

    const seen = new Set();
    const filtered = [];

    for (const m of rawModels) {
      if (!m) continue;
      // Nếu là raw response từ API thì bắt buộc có generateContent
      if (Array.isArray(m.supportedGenerationMethods) && !m.supportedGenerationMethods.includes("generateContent")) {
        continue;
      }

      const rawId = m.id || m.name;
      if (typeof rawId !== "string") continue;
      const id = rawId.replace(/^models\//, "").trim();
      if (!id || seen.has(id)) continue;

      const normalized = {
        id,
        displayName: m.displayName || id,
        description: m.description || "",
        inputTokenLimit: m.inputTokenLimit || 0,
        outputTokenLimit: typeof m.outputTokenLimit === "number" ? m.outputTokenLimit : 8192,
      };

      if (isDeprecatedModelId(normalized.id) || isNonTextModel(normalized)) {
        continue;
      }

      seen.add(id);
      filtered.push(normalized);
    }

    // Hàm chấm điểm ưu tiên sắp xếp (Helium > Hydrogen > các model mới còn lại)
    const scoreModel = (id) => {
      const s = id.toLowerCase();
      let score = 0;
      if (s === "gemini-helium") score += 220;
      else if (s.includes("helium")) score += 205;
      else if (s === "gemini-4-hydrogen") score += 200;
      else if (s.includes("hydrogen")) score += 185;
      else if (s === "gemini-4-neon") score += 170;
      else if (s.includes("neon")) score += 160;
      else if (s === "gemini-4-carbon") score += 155;
      else if (s.includes("carbon")) score += 145;
      else if (s.startsWith("gemini-4")) score += 140;
      else if (s === "gemini-3.8-flash") score += 130;
      else if (s.startsWith("gemini-3.6-flash")) score += 120;
      else if (s === "gemini-3.5-flash-lite") score += 115;
      else if (s.startsWith("gemini-3")) score += 100;
      else if (s.startsWith("gemini-")) score += 60;
      else score += 20;

      // Ưu tiên bản ổn định hơn preview/exp/dated snapshot khi trùng nhóm
      if (s.includes("exp") || s.includes("preview")) score -= 8;
      if (s.includes("latest")) score -= 4;
      if (s.includes("thinking")) score -= 2;
      if (/-\d{3,4}$/.test(s) || /-\d{2}-\d{2}/.test(s)) score -= 6;
      return score;
    };

    return filtered.sort((a, b) => scoreModel(b.id) - scoreModel(a.id) || a.id.localeCompare(b.id));
  }

  /**
   * Chọn model mặc định tốt nhất từ danh sách model khả dụng:
   * Ưu tiên gemini-helium -> gemini-4-hydrogen -> model đầu tiên trong danh sách.
   */
  function pickPreferredModel(models) {
    if (!Array.isArray(models) || !models.length) {
      return window.AppConfig.DEFAULT_SETTINGS.model;
    }
    const helium =
      models.find((m) => m.id === "gemini-helium") ||
      models.find((m) => m.id.toLowerCase().includes("helium"));
    if (helium) return helium.id;

    const hydrogen =
      models.find((m) => m.id === "gemini-4-hydrogen") ||
      models.find((m) => m.id.toLowerCase().includes("hydrogen"));
    if (hydrogen) return hydrogen.id;

    return models[0].id;
  }

  /**
   * 1) XÁC THỰC API KEY & LẤY DANH SÁCH MODEL
   * Gửi request nhẹ GET /v1beta/models?key=... (không tốn token sinh văn bản).
   * - Hỗ trợ phân trang `nextPageToken` để không bỏ sót model.
   * - Chỉ trả về các model hỗ trợ generateContent còn hoạt động, ưu tiên Helium & Hydrogen.
   */
  async function verifyKeyAndFetchModels(apiKey) {
    const cleanKey = String(apiKey || "").trim();
    if (!cleanKey) {
      throw createApiError("Vui lòng nhập Gemini API Key trước khi tiếp tục.", "EMPTY_KEY");
    }

    if (cleanKey.length < 15 || /\s/.test(cleanKey)) {
      throw createApiError("Định dạng API Key không hợp lệ (không được chứa khoảng trắng hoặc quá ngắn).", "INVALID_FORMAT");
    }

    // AbortController giúp hủy request nếu mạng treo quá lâu
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);

    try {
      const allRawModels = [];
      let pageToken = "";
      let pageCount = 0;

      while (pageCount < 5) {
        const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
        const url = `${GEMINI_API_BASE}/models?pageSize=100${tokenParam}&key=${encodeURIComponent(cleanKey)}`;
        const response = await fetch(url, {
          method: "GET",
          signal: controller.signal,
        });

        if (!response.ok) {
          throw await parseErrorResponse(response);
        }

        const data = await response.json();
        if (Array.isArray(data.models)) {
          allRawModels.push(...data.models);
        }

        pageToken = data.nextPageToken || "";
        pageCount += 1;
        if (!pageToken) break;
      }

      const models = normalizeModelsList(allRawModels);

      if (!models.length) {
        throw createApiError(
          "API Key hợp lệ nhưng không tìm thấy model tạo văn bản nào còn hoạt động.",
          "NO_MODELS"
        );
      }

      return models;
    } catch (err) {
      // Đã là lỗi API chuẩn hóa rồi thì ném lại nguyên vẹn
      if (err.code) throw err;

      if (err.name === "AbortError") {
        throw createApiError(
          "Kết nối tới Google Gemini quá thời gian chờ (15s). Vui lòng kiểm tra mạng và thử lại.",
          "TIMEOUT"
        );
      }

      throw createApiError(
        "Không thể kết nối mạng tới máy chủ Google Gemini. Vui lòng kiểm tra Internet hoặc trình chặn quảng cáo.",
        "NETWORK_ERROR"
      );
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Chuẩn hóa lịch sử tin nhắn gửi cho Gemini REST API.
   * Gemini yêu cầu role là "user" hoặc "model" và bắt đầu bằng "user".
   */
  function buildGeminiContents(messages) {
    const contents = [];
    for (const msg of messages) {
      const text = (msg.text || "").trim();
      if (!text) continue;
      if (msg.role !== "user" && msg.role !== "model") continue;

      // Bỏ qua tin nhắn model nếu đứng đầu tiên
      if (contents.length === 0 && msg.role !== "user") continue;

      const prev = contents[contents.length - 1];
      if (prev && prev.role === msg.role) {
        // Nếu 2 tin nhắn liên tiếp cùng vai trò -> gộp part để tránh lỗi 400 của API
        prev.parts.push({ text });
      } else {
        contents.push({
          role: msg.role,
          parts: [{ text }],
        });
      }
    }
    return contents;
  }

  /**
   * 2) GỌI STREAMING NỘI DUNG (SSE — chữ chạy dần theo thời gian thực)
   *
   * @param {Object} params
   * @param {string} params.apiKey
   * @param {string} params.model - VD: "gemini-helium"
   * @param {Array}  params.messages - Mảng { role: "user"|"model", text: string }
   * @param {string} params.systemPrompt - System instruction (tùy chọn)
   * @param {number} params.temperature - 0.0 -> 2.0
   * @param {number} params.maxOutputTokens
   * @param {AbortSignal} params.signal - Tín hiệu hủy từ nút "Dừng tạo"
   * @param {Function} params.onChunk - Callback ({ deltaText, deltaThought, finishReason })
   * @returns {Promise<{ text: string, thought: string, finishReason: string }>}
   */
  /**
   * Tạo cấu hình thinkingConfig an toàn cho các model Gemini 4 / Gemini 3.
   * Mặc định dùng MEDIUM (thay vì HIGH mặc định của Helium/Hydrogen/Neon) để giảm mạnh thời gian chờ.
   */
  function resolveThinkingConfig(modelId, requestedLevel) {
    const id = String(modelId || "").replace(/^models\//, "").toLowerCase().trim();
    const supportsThinkingLevel =
      id.includes("helium") || id.startsWith("gemini-4") || id.startsWith("gemini-3");
    if (!supportsThinkingLevel) return null;

    const validLevels = ["MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"];
    let level = String(
      requestedLevel || window.AppConfig.DEFAULT_SETTINGS.thinkingLevel || "MEDIUM"
    )
      .toUpperCase()
      .trim();

    if (!validLevels.includes(level)) level = "MEDIUM";

    // Các model không hỗ trợ MINIMAL -> tự động chuyển sang LOW để tránh lỗi HTTP 400
    const noMinimal =
      id.includes("hydrogen") ||
      id.includes("neon") ||
      id.includes("carbon") ||
      id.startsWith("gemini-3.8-flash") ||
      id.startsWith("gemini-3.1-pro");
    if (level === "MINIMAL" && noMinimal) {
      level = "LOW";
    }

    // Chỉ Helium, Hydrogen, Neon hỗ trợ XHIGH -> tự hạ về HIGH cho các model khác
    const supportsXhigh =
      id.includes("helium") || id.includes("hydrogen") || id.includes("neon");
    if (level === "XHIGH" && !supportsXhigh) {
      level = "HIGH";
    }

    return { thinkingLevel: level };
  }

  async function streamGenerateContent({
    apiKey,
    model,
    messages,
    systemPrompt,
    temperature = 1.0,
    topP = 0.95,
    topK = 64,
    maxOutputTokens = 65536,
    thinkingLevel,
    signal,
    onChunk,
  }) {
    const cleanKey = String(apiKey || "").trim();
    const cleanModel = String(model || window.AppConfig.DEFAULT_SETTINGS.model || "gemini-helium")
      .replace(/^models\//, "")
      .trim();

    if (!cleanKey) {
      throw createApiError("Chưa có API Key. Vui lòng đăng nhập lại.", "INVALID_KEY");
    }

    const contents = buildGeminiContents(messages);
    if (!contents.length) {
      throw createApiError("Không có nội dung tin nhắn hợp lệ để gửi.", "EMPTY_CONTENT");
    }

    // Dựng body chuẩn Google Gemini v1beta
    const generationConfig = {
      temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 1.0,
      maxOutputTokens: Math.min(1048576, Math.max(64, parseInt(maxOutputTokens, 10) || 65536)),
    };

    const numTopP = Number(topP);
    if (Number.isFinite(numTopP) && numTopP > 0 && numTopP <= 1) {
      generationConfig.topP = numTopP;
    }

    const intTopK = parseInt(topK, 10);
    if (Number.isFinite(intTopK) && intTopK >= 1) {
      generationConfig.topK = intTopK;
    }

    const thinkingConfig = resolveThinkingConfig(cleanModel, thinkingLevel);
    if (thinkingConfig) {
      generationConfig.thinkingConfig = thinkingConfig;
    }

    const payload = {
      contents,
      generationConfig,
    };

    const trimmedSystem = String(systemPrompt || "").trim();
    if (trimmedSystem) {
      payload.systemInstruction = {
        parts: [{ text: trimmedSystem }],
      };
    }

    // Tham số `alt=sse` yêu cầu API trả về luồng Server-Sent Events liên tục
    const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(cleanKey)}`;

    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      });
    } catch (err) {
      if (err.name === "AbortError") {
        throw createApiError("Đã dừng tạo câu trả lời.", "ABORTED");
      }
      throw createApiError(
        "Mất kết nối mạng khi gửi tin nhắn tới Gemini. Vui lòng kiểm tra Internet.",
        "NETWORK_ERROR"
      );
    }

    if (!response.ok) {
      throw await parseErrorResponse(response);
    }

    if (!response.body || !response.body.getReader) {
      throw createApiError("Trình duyệt không hỗ trợ đọc dữ liệu streaming.", "STREAM_UNSUPPORTED");
    }

    // Tự động đọc header rate-limit/quota nếu API hoặc proxy có trả về
    const readPositiveHeaderInt = (names) => {
      if (!response.headers || typeof response.headers.get !== "function") return 0;
      for (const name of names) {
        const val = response.headers.get(name);
        if (!val) continue;
        const n = parseInt(val, 10);
        if (Number.isFinite(n) && n > 0) return n;
      }
      return 0;
    };

    const rateLimitHeaders = {
      rpmLimit: readPositiveHeaderInt([
        "x-ratelimit-limit-requests",
        "x-rate-limit-limit-requests",
        "ratelimit-limit",
      ]),
      tpmLimit: readPositiveHeaderInt([
        "x-ratelimit-limit-tokens",
        "x-rate-limit-limit-tokens",
      ]),
      rpdLimit: readPositiveHeaderInt([
        "x-ratelimit-limit-requests-day",
        "x-ratelimit-limit-rpd",
      ]),
      rpmRemaining: readPositiveHeaderInt([
        "x-ratelimit-remaining-requests",
        "ratelimit-remaining",
      ]),
      tpmRemaining: readPositiveHeaderInt([
        "x-ratelimit-remaining-tokens",
      ]),
    };
    const hasAutoQuota = Boolean(
      rateLimitHeaders.rpmLimit || rateLimitHeaders.tpmLimit || rateLimitHeaders.rpdLimit
    );

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");

    let buffer = "";
    let fullText = "";
    let fullThought = "";
    let lastFinishReason = "";
    let blockReason = "";
    let lastUsage = null;

    // Hàm parse từng dòng `data: {...}` trong buffer SSE
    const processLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("data:")) return;

      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr || jsonStr === "[DONE]") return;

      let data;
      try {
        data = JSON.parse(jsonStr);
      } catch {
        // Trường hợp JSON chưa trọn vẹn sẽ được xử lý ở chunk tiếp theo
        return;
      }

      // Kiểm tra lỗi trả về ngay trong luồng SSE
      if (data.error) {
        throw createApiError(
          data.error.message || "Lỗi xảy ra trong lúc AI đang trả lời.",
          "STREAM_ERROR",
          data.error.code || 0
        );
      }

      if (data.promptFeedback?.blockReason) {
        blockReason = data.promptFeedback.blockReason;
      }

      if (data.usageMetadata && typeof data.usageMetadata === "object") {
        lastUsage = {
          promptTokenCount: Number(data.usageMetadata.promptTokenCount) || 0,
          candidatesTokenCount: Number(data.usageMetadata.candidatesTokenCount) || 0,
          thoughtsTokenCount: Number(data.usageMetadata.thoughtsTokenCount) || 0,
          totalTokenCount: Number(data.usageMetadata.totalTokenCount) || 0,
        };
      }

      const candidate = data.candidates?.[0];
      if (!candidate) return;

      if (candidate.finishReason) {
        lastFinishReason = candidate.finishReason;
      }

      const parts = candidate.content?.parts || [];
      let deltaText = "";
      let deltaThought = "";

      for (const part of parts) {
        if (!part || typeof part.text !== "string") continue;
        // Các model có thinking mode gắn cờ `part.thought === true`
        if (part.thought) {
          deltaThought += part.text;
        } else {
          deltaText += part.text;
        }
      }

      if (deltaText || deltaThought || candidate.finishReason || data.usageMetadata) {
        fullText += deltaText;
        fullThought += deltaThought;
        if (typeof onChunk === "function") {
          onChunk({
            deltaText,
            deltaThought,
            fullText,
            fullThought,
            finishReason: lastFinishReason,
            usageMetadata: lastUsage,
          });
        }
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        // `{ stream: true }` giữ đúng byte UTF-8 tiếng Việt khi bị cắt giữa 2 gói tin
        buffer += decoder.decode(value, { stream: true });

        // Tách theo dòng xuống hàng (hỗ trợ cả \r\n và \n)
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || ""; // Giữ lại phần cuối chưa hoàn chỉnh

        for (const line of lines) {
          processLine(line);
        }
      }

      // Xử lý nốt dữ liệu còn sót trong buffer sau khi stream kết thúc
      buffer += decoder.decode();
      if (buffer.trim()) {
        buffer.split(/\r?\n/).forEach(processLine);
      }
    } catch (err) {
      if (err.code) {
        if (fullText && !err.partialText) err.partialText = fullText;
        if (fullThought && !err.partialThought) err.partialThought = fullThought;
        if (lastUsage && !err.usageMetadata) err.usageMetadata = lastUsage;
        if (hasAutoQuota && !err.rateLimitHeaders) err.rateLimitHeaders = rateLimitHeaders;
        throw err;
      }
      if (err.name === "AbortError") {
        // Trả về nội dung đã nhận được trước khi bấm "Dừng tạo"
        const abortedErr = createApiError("Đã dừng tạo câu trả lời.", "ABORTED");
        abortedErr.partialText = fullText;
        abortedErr.partialThought = fullThought;
        abortedErr.usageMetadata = lastUsage;
        abortedErr.rateLimitHeaders = hasAutoQuota ? rateLimitHeaders : null;
        throw abortedErr;
      }
      const netErr = createApiError(
        "Luồng phản hồi bị gián đoạn do lỗi mạng.",
        "STREAM_INTERRUPTED"
      );
      netErr.partialText = fullText;
      netErr.partialThought = fullThought;
      netErr.usageMetadata = lastUsage;
      netErr.rateLimitHeaders = hasAutoQuota ? rateLimitHeaders : null;
      throw netErr;
    }

    // Trường hợp API chặn prompt ngay từ đầu không sinh ký tự nào
    if (!fullText && blockReason) {
      throw createApiError(
        `Yêu cầu bị từ chối bởi bộ lọc an toàn của Google (${blockReason}).`,
        "BLOCKED"
      );
    }

    return {
      text: fullText,
      thought: fullThought,
      finishReason: lastFinishReason,
      usageMetadata: lastUsage,
      rateLimitHeaders: hasAutoQuota ? rateLimitHeaders : null,
    };
  }

  /**
   * Ước lượng nhanh số token của văn bản tiếng Việt / tiếng Anh / code
   * khi chưa có usageMetadata trực tiếp từ API.
   */
  function estimateTokens(text) {
    const s = String(text || "");
    if (!s.trim()) return 0;
    const len = s.length;
    // Tiếng Việt có dấu/ký tự Unicode thường tốn nhiều token hơn ASCII thuần
    const nonAscii = (s.match(/[^\x00-\x7F]/g) || []).length;
    const ascii = len - nonAscii;
    return Math.ceil(ascii / 4 + nonAscii / 2.6);
  }

  return {
    verifyKeyAndFetchModels,
    streamGenerateContent,
    normalizeModelsList,
    isDeprecatedModelId,
    pickPreferredModel,
    resolveThinkingConfig,
    estimateTokens,
  };
})();
