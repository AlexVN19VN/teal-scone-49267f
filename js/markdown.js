/**
 * ============================================================================
 * MARKDOWN.JS — Render Markdown đầy đủ + Highlight code + nút Copy code
 * Dùng marked + DOMPurify + highlight.js từ CDN; có fallback nếu mất CDN.
 * ============================================================================
 */
window.AppMarkdown = (function () {
  "use strict";

  const { escapeHtml } = window.AppUI;

  /**
   * Tự động tô màu cú pháp bằng highlight.js nếu thư viện đã sẵn sàng.
   * Trả về { html, langLabel }
   */
  function highlightCode(rawCode, lang) {
    const cleanLang = (lang || "").trim().toLowerCase().replace(/[^a-z0-9_+-]/g, "");

    if (window.hljs) {
      try {
        if (cleanLang && window.hljs.getLanguage(cleanLang)) {
          return {
            html: window.hljs.highlight(rawCode, { language: cleanLang, ignoreIllegals: true }).value,
            langLabel: cleanLang,
          };
        }
        // Không ghi ngôn ngữ -> không auto-highlight khi chuỗi quá ngắn để tránh đoán sai
        if (rawCode.length > 16) {
          const auto = window.hljs.highlightAuto(rawCode);
          return {
            html: auto.value,
            langLabel: cleanLang || auto.language || "code",
          };
        }
      } catch {
        // Bỏ qua lỗi highlight, fallback về text escape
      }
    }

    return {
      html: escapeHtml(rawCode),
      langLabel: cleanLang || "text",
    };
  }

  /**
   * Đóng gói khối code thành giao diện có thanh tiêu đề ngôn ngữ + nút "Sao chép"
   */
  function buildCodeBlockHtml(rawCode, lang) {
    const { html, langLabel } = highlightCode(rawCode, lang);
    // Lưu code gốc qua thuộc tính data hoặc đọc từ textContent khi bấm copy
    return `
      <div class="code-block">
        <div class="code-header">
          <span class="code-lang">${escapeHtml(langLabel)}</span>
          <button type="button" class="code-copy-btn" aria-label="Sao chép đoạn code">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
            </svg>
            <span>Copy code</span>
          </button>
        </div>
        <pre><code class="hljs language-${escapeHtml(langLabel)}">${html}</code></pre>
      </div>
    `;
  }

  // Khởi tạo marked renderer nếu thư viện CDN đã load
  let markedConfigured = false;
  function ensureMarked() {
    if (markedConfigured || !window.marked) return Boolean(window.marked);

    const renderer = new window.marked.Renderer();

    // Override khối code fenced
    renderer.code = function (token) {
      const text = typeof token === "object" ? token.text : token;
      const lang = typeof token === "object" ? token.lang : arguments[1];
      return buildCodeBlockHtml(text || "", lang || "");
    };

    // Bọc bảng vào div cuộn ngang để không vỡ khung trên điện thoại
    const defaultTable = renderer.table.bind(renderer);
    renderer.table = function (token) {
      const tableHtml = defaultTable(token);
      return `<div class="table-wrap">${tableHtml}</div>`;
    };

    // Link mở tab mới an toàn
    const defaultLink = renderer.link.bind(renderer);
    renderer.link = function (token) {
      const rawHtml = defaultLink(token);
      return rawHtml.replace("<a ", '<a target="_blank" rel="noopener noreferrer" ');
    };

    window.marked.setOptions({
      gfm: true,
      breaks: true,
      renderer,
    });

    markedConfigured = true;
    return true;
  }

  /**
   * Bộ fallback tối giản khi trình duyệt không tải được marked.js từ CDN
   */
  function fallbackRender(text) {
    const parts = String(text || "").split(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g);
    let out = "";
    for (let i = 0; i < parts.length; i += 3) {
      const prose = parts[i] || "";
      if (prose) {
        let safe = escapeHtml(prose);
        safe = safe.replace(/`([^`\n]+)`/g, "<code>$1</code>");
        safe = safe.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
        safe = safe.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
        safe = safe.replace(/\n/g, "<br>");
        out += `<p>${safe}</p>`;
      }
      if (i + 2 < parts.length) {
        out += buildCodeBlockHtml(parts[i + 2], parts[i + 1]);
      }
    }
    return out;
  }

  /**
   * Hàm chính: chuyển Markdown -> HTML an toàn (chống XSS bằng DOMPurify)
   */
  function render(markdownText) {
    const text = String(markdownText ?? "");
    if (!text.trim()) return "";

    let html = "";
    if (ensureMarked()) {
      try {
        html = window.marked.parse(text);
      } catch (err) {
        console.warn("Lỗi parse Markdown, dùng fallback:", err);
        html = fallbackRender(text);
      }
    } else {
      html = fallbackRender(text);
    }

    // Lọc HTML qua DOMPurify để loại bỏ script/event handler độc hại từ output AI
    if (window.DOMPurify) {
      html = window.DOMPurify.sanitize(html, {
        ADD_ATTR: ["target", "rel", "aria-label"],
        ADD_TAGS: ["svg", "rect", "path"],
        FORBID_TAGS: ["style", "script", "iframe", "form", "input"],
      });
    }

    return html;
  }

  return { render };
})();
