/**
 * ============================================================================
 * CONFIG.JS — Cấu hình mặc định, nhân vật mẫu và bảng màu/emoji Avatar
 * Tất cả hằng số tập trung ở đây để bạn dễ dàng tùy chỉnh sau này.
 * ============================================================================
 */
window.AppConfig = {
  // Phiên bản ứng dụng hiện tại
  APP_VERSION: "0.2.0",

  // Endpoint gốc của Google Gemini REST API
  GEMINI_API_BASE: "https://generativelanguage.googleapis.com/v1beta",

  // Thời gian chờ tối đa khi xác thực API Key hoặc tải danh sách model (ms)
  AUTH_TIMEOUT_MS: 15000,

  // Ngưỡng token đề xuất tóm tắt cuộc trò chuyện (400k - 500k)
  SUMMARY_TOKEN_THRESHOLD: 400000,

  // Chu kỳ reset hạn mức quota (7 ngày)
  QUOTA_RESET_MS: 7 * 24 * 60 * 60 * 1000,

  // Giới hạn quota mặc định (0 = chưa thiết lập, người dùng tự nhập nếu API không trả header)
  DEFAULT_QUOTA_LIMITS: {
    tpmLimit: 0,
    rpmLimit: 0,
    rpdLimit: 0,
    weeklyTokenLimit: 0,
    weeklyRequestLimit: 0,
  },

  // Các khóa lưu trữ trong localStorage
  STORAGE_KEYS: {
    API_KEY: "gemini_chat_api_key_v1",
    SETTINGS: "gemini_chat_settings_v1",
    ACTIVE_CHAT_ID: "gemini_chat_active_id_v1",
    MODELS_CACHE: "gemini_chat_models_cache_v1",
    QUOTA_STATE: "gemini_chat_quota_v1",
    FALLBACK_DB: "gemini_chat_fallback_db_v1", // Chỉ dùng khi trình duyệt chặn IndexedDB
  },

  // Cài đặt AI mặc định
  DEFAULT_SETTINGS: {
    model: "gemini-helium",
    thinkingLevel: "MEDIUM", // MINIMAL | LOW | MEDIUM | HIGH | XHIGH
    temperature: 1.0,
    topP: 0.95,
    topK: 64,
    maxOutputTokens: 65536,
    activePersonaId: null,
    defaultSystemPrompt:
      "Bạn là một trợ lý AI thông minh, ngắn gọn, rõ ràng và hữu ích. Luôn trả lời bằng ngôn ngữ mà người dùng sử dụng (mặc định tiếng Việt). Trình bày Markdown mạch lạc khi phù hợp.",
    enterToSend: true,
  },

  // Danh sách model dự phòng (hiển thị nếu chưa tải được danh sách từ API)
  FALLBACK_MODELS: [
    { id: "gemini-helium", displayName: "Gemini Helium", outputTokenLimit: 65536 },
    { id: "gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", outputTokenLimit: 65536 },
    { id: "gemini-4-neon", displayName: "Gemini 4 Neon", outputTokenLimit: 65536 },
    { id: "gemini-4-carbon", displayName: "Gemini 4 Carbon", outputTokenLimit: 65536 },
    { id: "gemini-3.8-flash", displayName: "Gemini 3.8 Flash", outputTokenLimit: 65536 },
    { id: "gemini-3.5-flash-lite", displayName: "Gemini 3.5 Flash-Lite", outputTokenLimit: 65536 },
  ],

  // Danh sách nhân vật mẫu khởi tạo lần đầu (người dùng có thể sửa/xóa tự do)
  DEFAULT_CHARACTERS: [
    {
      id: "char_default",
      name: "Trợ lý mặc định",
      description: "Giải đáp nhanh, trình bày rõ ràng, đa năng mỗi ngày",
      emoji: "✦",
      color: "#1a2e2b",
      avatarImage: null,
      systemPrompt:
        "Bạn là một trợ lý AI thông minh, súc tích và đáng tin cậy. Trình bày câu trả lời có cấu trúc dễ đọc trên màn hình điện thoại (ưu tiên đoạn ngắn, bullet points rõ ràng).",
      isDefault: true,
    },
    {
      id: "char_coder",
      name: "Senior Developer",
      description: "Review code, debug lỗi và tối ưu kiến trúc",
      emoji: "💻",
      color: "#1a2433",
      avatarImage: null,
      systemPrompt:
        "Bạn là một Kỹ sư Phần mềm Senior thực chiến. Giải thích nguyên nhân gốc rễ trước khi đưa code sửa. Luôn viết code sạch, an toàn, có comment ngắn gọn cho đoạn quan trọng và nêu rõ các trường hợp biên (edge cases).",
      isDefault: false,
    },
    {
      id: "char_english",
      name: "Gia sư Tiếng Anh",
      description: "Luyện hội thoại, sửa ngữ pháp và gợi ý diễn đạt tự nhiên",
      emoji: "🎧",
      color: "#2a2419",
      avatarImage: null,
      systemPrompt:
        "Bạn là gia sư tiếng Anh thân thiện cho người Việt. Khi người dùng viết tiếng Anh, hãy: (1) Phản hồi tự nhiên cuộc hội thoại, (2) Sửa nhẹ lỗi ngữ pháp/từ vựng nếu có, và (3) Gợi ý 1-2 cách nói tự nhiên hơn kèm giải thích tiếng Việt ngắn gọn.",
      isDefault: false,
    },
    {
      id: "char_writer",
      name: "Biên tập viên",
      description: "Viết lại câu chữ súc tích, đúng giọng điệu & giàu sức hút",
      emoji: "✍️",
      color: "#291e23",
      avatarImage: null,
      systemPrompt:
        "Bạn là biên tập viên tiếng Việt giàu kinh nghiệm. Giúp người dùng viết lại email, bài đăng, tài liệu hoặc ý tưởng sao cho tự nhiên, mạch lạc, đúng đối tượng và không sáo rỗng.",
      isDefault: false,
    },
  ],

  // Gợi ý câu hỏi nhanh trên màn hình trống
  QUICK_PROMPTS: [
    "Tóm tắt 5 thói quen giúp tập trung làm việc sâu hơn",
    "Giải thích async/await trong JavaScript bằng ví dụ dễ hiểu",
    "Viết email xin phép dời lịch họp lịch sự và ngắn gọn",
    "Lên thực đơn bữa tối nhanh gọn dưới 20 phút cho 2 người",
  ],

  // Emoji chọn nhanh cho nhân vật
  AVATAR_EMOJIS: [
    "✦", "🤖", "💻", "🎧", "✍️", "📚",
    "🧠", "🚀", "🎨", "☕", "🌿", "⚡",
    "🔬", "🎯", "💡", "🧩", "🦉", "🐱",
  ],

  // Màu nền tối dịu mắt cho avatar
  AVATAR_COLORS: [
    "#1a2e2b", "#1a2433", "#2a2419", "#291e23",
    "#1f262e", "#1d2b1f", "#2b211a", "#262626",
  ],
};
