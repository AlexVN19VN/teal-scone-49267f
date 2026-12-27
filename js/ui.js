/**
 * ============================================================================
 * UI.JS — Các hàm tiện ích giao diện (Toast, Dialog, Bottom Sheet, Avatar, Time)
 * ============================================================================
 */
window.AppUI = (function () {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /** Escape ký tự HTML để chống XSS khi chèn text thuần */
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /** Tạo ID duy nhất ngắn gọn */
  function uid(prefix = "id") {
    if (typeof crypto !== "undefined" && crypto.randomUUID) {
      return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /** Ẩn bớt API key để hiển thị an toàn */
  function maskKey(key) {
    if (!key) return "";
    const trimmed = key.trim();
    if (trimmed.length <= 10) return "••••••••";
    return `${trimmed.slice(0, 5)}••••${trimmed.slice(-4)}`;
  }

  /** Định dạng giờ ngắn gọn cho tin nhắn */
  function formatTime(ts) {
    if (!ts) return "";
    try {
      return new Intl.DateTimeFormat("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(ts));
    } catch {
      return "";
    }
  }

  /** Phân nhóm ngày cho danh sách lịch sử hội thoại */
  function getDateGroupLabel(ts) {
    const now = new Date();
    const d = new Date(ts);
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startYesterday = startToday - 86400000;
    const startWeek = startToday - 6 * 86400000;

    if (d.getTime() >= startToday) return "Hôm nay";
    if (d.getTime() >= startYesterday) return "Hôm qua";
    if (d.getTime() >= startWeek) return "7 ngày qua";
    return "Cũ hơn";
  }

  /** Tạo HTML hiển thị avatar nhân vật (ảnh tải lên hoặc emoji + màu nền) */
  function renderAvatarContent(el, character) {
    const char = character || { emoji: "✦", color: "#1a2e2b", avatarImage: null };
    el.style.backgroundColor = char.color || "#1a2e2b";
    if (char.avatarImage) {
      el.innerHTML = `<img src="${escapeHtml(char.avatarImage)}" alt="" loading="lazy" />`;
    } else {
      el.textContent = char.emoji || "✦";
    }
  }

  /** Nén ảnh avatar tải lên xuống kích thước nhỏ (~160px) để lưu gọn trong IndexedDB */
  function compressAvatarImage(file, maxSize = 160) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith("image/")) {
        return reject(new Error("Vui lòng chọn một tệp hình ảnh hợp lệ."));
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Không thể đọc tệp ảnh."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Tệp ảnh bị lỗi hoặc không được hỗ trợ."));
        img.onload = () => {
          const canvas = document.createElement("canvas");
          const size = maxSize;
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");

          // Crop hình vuông từ trung tâm ảnh
          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

          const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
          resolve(dataUrl);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /** Copy văn bản vào clipboard (có fallback cho trình duyệt cũ / HTTP) */
  async function copyText(text) {
    const value = String(text ?? "");
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        // rơi xuống fallback bên dưới
      }
    }
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    try {
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      ta.remove();
      return false;
    }
  }

  /** Tải xuống một file văn bản (.json hoặc .md) */
  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** Toast thông báo nổi phía trên composer */
  function toast(message, type = "info", duration = 2600) {
    const container = $("#toast-container");
    if (!container) return;

    const el = document.createElement("div");
    el.className = `toast ${type === "success" ? "toast-success" : type === "error" ? "toast-error" : ""}`;
    el.textContent = message;
    container.appendChild(el);

    setTimeout(() => {
      el.classList.add("is-hiding");
      el.addEventListener("transitionend", () => el.remove(), { once: true });
      setTimeout(() => el.remove(), 300);
    }, duration);
  }

  /** Mở / đóng Bottom Sheet */
  function openSheet(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add("is-open");
  }

  function closeSheet(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove("is-open");
  }

  function closeAllSheets() {
    $$(".sheet-overlay.is-open").forEach((el) => el.classList.remove("is-open"));
  }

  /** Dialog xác nhận / nhập liệu dùng Promise */
  let dialogCleanup = null;

  function showDialog({
    title = "Xác nhận",
    description = "",
    confirmText = "Xác nhận",
    cancelText = "Hủy",
    danger = false,
    inputMode = false,
    inputValue = "",
    inputPlaceholder = "",
  }) {
    return new Promise((resolve) => {
      if (dialogCleanup) dialogCleanup(null);

      const overlay = $("#app-dialog");
      const titleEl = $("#dialog-title");
      const descEl = $("#dialog-desc");
      const inputEl = $("#dialog-input");
      const confirmBtn = $("#dialog-confirm");
      const cancelBtn = $("#dialog-cancel");

      titleEl.textContent = title;
      descEl.textContent = description;
      descEl.classList.toggle("hidden", !description);

      inputEl.classList.toggle("hidden", !inputMode);
      if (inputMode) {
        inputEl.value = inputValue;
        inputEl.placeholder = inputPlaceholder;
      }

      confirmBtn.textContent = confirmText;
      cancelBtn.textContent = cancelText;
      confirmBtn.className = `btn btn-sm ${danger ? "btn-danger" : "btn-primary"}`;

      overlay.classList.add("is-open");

      if (inputMode) {
        setTimeout(() => {
          inputEl.focus();
          inputEl.select();
        }, 80);
      }

      const finish = (result) => {
        overlay.classList.remove("is-open");
        confirmBtn.removeEventListener("click", onConfirm);
        cancelBtn.removeEventListener("click", onCancel);
        overlay.removeEventListener("click", onOverlayClick);
        inputEl.removeEventListener("keydown", onKeydown);
        dialogCleanup = null;
        resolve(result);
      };

      const onConfirm = () => finish(inputMode ? inputEl.value.trim() : true);
      const onCancel = () => finish(inputMode ? null : false);
      const onOverlayClick = (e) => {
        if (e.target === overlay) onCancel();
      };
      const onKeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onConfirm();
        } else if (e.key === "Escape") {
          onCancel();
        }
      };

      confirmBtn.addEventListener("click", onConfirm);
      cancelBtn.addEventListener("click", onCancel);
      overlay.addEventListener("click", onOverlayClick);
      inputEl.addEventListener("keydown", onKeydown);
      dialogCleanup = finish;
    });
  }

  return {
    $,
    $$,
    escapeHtml,
    uid,
    maskKey,
    formatTime,
    getDateGroupLabel,
    renderAvatarContent,
    compressAvatarImage,
    copyText,
    downloadFile,
    toast,
    openSheet,
    closeSheet,
    closeAllSheets,
    showDialog,
  };
})();
