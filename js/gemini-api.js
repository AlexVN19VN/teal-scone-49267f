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
    if (status === 404 || lower.includes("model") && lower.includes("not found")) {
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
   * Lọc & sắp xếp danh sách model để ưu tiên các model Gemini mới/nhanh lên đầu dropdown
   */
  function normalizeModelsList(rawModels) {
    if (!Array.isArray(rawModels)) return [];

    const filtered = rawModels
      .filter((m) => {
        const methods = m.supportedGenerationMethods || [];
        return methods.includes("generateContent") && typeof m.name === "string";
      })
      .map((m) => ({
        id: m.name.replace(/^models\//, ""),
        displayName: m.displayName || m.name.replace(/^models\//, ""),
        description: m.description || "",
        inputTokenLimit: m.inputTokenLimit || 0,
        outputTokenLimit: m.outputTokenLimit || 8192,
      }))
      // Loại bỏ các biến thể chuyên dụng ít dùng khi chat text thuần (embedding, tts, imagen...)
      .filter((m) => {
        const id = m.id.toLowerCase();
        return !id.includes("embedding") && !id.includes("aqa") && !id.includes("tts") && !id.includes("imagen");
      });

    // Hàm chấm điểm ưu tiên sắp xếp
    const scoreModel = (id) => {
      const s = id.toLowerCase();
      let score = 0;
      if (s.includes("gemini-2.5-flash")) score += 100;
      else if (s.includes("gemini-2.5-pro")) score += 90;
      else if (s.includes("gemini-3")) score += 95;
      else if (s.includes("gemini-2.0-flash")) score += 80;
      else if (s.includes("gemini-2.0")) score += 70;
      else if (s.includes("gemini-1.5-pro")) score += 60;
      else if (s.includes("gemini-1.5-flash")) score += 55;
      else if (s.includes("gemini")) score += 40;

      // Ưu tiên bản ổn định hơn preview/exp/lite khi trùng nhóm
      if (s.includes("exp") || s.includes("preview")) score -= 8;
      if (s.includes("lite")) score -= 5;
      if (s.includes("thinking")) score -= 2;
      return score;
    };

    return filtered.sort((a, b) => scoreModel(b.id) - scoreModel(a.id) || a.id.localeCompare(b.id));
  }

  /**
   * 1) XÁC THỰC API KEY & LẤY DANH SÁCH MODEL
   * Gửi request nhẹ GET /v1beta/models?key=... (không tốn token sinh văn bản).
   * - Nếu hợp lệ: trả về mảng các model hỗ trợ generateContent.
   * - Nếu sai key / mạng lỗi / timeout: ném Error có thông báo tiếng Việt cụ thể.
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
      const url = `${GEMINI_API_BASE}/models?pageSize=100&key=${encodeURIComponent(cleanKey)}`;
      const response = await fetch(url, {
        method: "GET",
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw await parseErrorResponse(response);
      }

      const data = await response.json();
      const models = normalizeModelsList(data.models);

      if (!models.length) {
        throw createApiError(
          "API Key hợp lệ nhưng không tìm thấy model nào hỗ trợ tạo văn bản (generateContent).",
          "NO_MODELS"
        );
      }

      return models;
    } catch (err) {
      clearTimeout(timeoutId);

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
   * @param {string} params.model - VD: "gemini-2.5-flash"
   * @param {Array}  params.messages - Mảng { role: "user"|"model", text: string }
   * @param {string} params.systemPrompt - System instruction (tùy chọn)
   * @param {number} params.temperature - 0.0 -> 2.0
   * @param {number} params.maxOutputTokens
   * @param {AbortSignal} params.signal - Tín hiệu hủy từ nút "Dừng tạo"
   * @param {Function} params.onChunk - Callback ({ deltaText, deltaThought, finishReason })
   * @returns {Promise<{ text: string, thought: string, finishReason: string }>}
   */
  async function streamGenerateContent({
    apiKey,
    model,
    messages,
    systemPrompt,
    temperature = 0.7,
    maxOutputTokens = 4096,
    signal,
    onChunk,
  }) {
    const cleanKey = String(apiKey || "").trim();
    const cleanModel = String(model || "gemini-2.5-flash").replace(/^models\//, "").trim();

    if (!cleanKey) {
      throw createApiError("Chưa có API Key. Vui lòng đăng nhập lại.", "INVALID_KEY");
    }

    const contents = buildGeminiContents(messages);
    if (!contents.length) {
      throw createApiError("Không có nội dung tin nhắn hợp lệ để gửi.", "EMPTY_CONTENT");
    }

    // Dựng body chuẩn Google Gemini v1beta
    const payload = {
      contents,
      generationConfig: {
        temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.7,
        maxOutputTokens: Math.max(64, parseInt(maxOutputTokens, 10) || 4096),
      },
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

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");

    let buffer = "";
    let fullText = "";
    let fullThought = "";
    let lastFinishReason = "";
    let blockReason = "";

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
        // Các model có thinking mode (như Gemini 2.5) gắn cờ `part.thought === true`
        if (part.thought) {
          deltaThought += part.text;
        } else {
          deltaText += part.text;
        }
      }

      if (deltaText || deltaThought || candidate.finishReason) {
        fullText += deltaText;
        fullThought += deltaThought;
        if (typeof onChunk === "function") {
          onChunk({
            deltaText,
            deltaThought,
            fullText,
            fullThought,
            finishReason: lastFinishReason,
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
      if (err.code) throw err;
      if (err.name === "AbortError") {
        // Trả về nội dung đã nhận được trước khi bấm "Dừng tạo"
        const abortedErr = createApiError("Đã dừng tạo câu trả lời.", "ABORTED");
        abortedErr.partialText = fullText;
        abortedErr.partialThought = fullThought;
        throw abortedErr;
      }
      const netErr = createApiError(
        "Luồng phản hồi bị gián đoạn do lỗi mạng.",
        "STREAM_INTERRUPTED"
      );
      netErr.partialText = fullText;
      netErr.partialThought = fullThought;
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
    };
  }

  return {
    verifyKeyAndFetchModels,
    streamGenerateContent,
  };
})();
