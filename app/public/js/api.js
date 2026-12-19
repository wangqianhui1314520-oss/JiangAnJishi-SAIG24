// 江岸集事 · 前端公共函数

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  const token = localStorage.getItem('jj_admin_token') || '';
  if (token) headers['x-admin-token'] = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    if (res.status === 401) {
      const t = window.prompt('该管理端设置了口令，请输入：');
      if (t) {
        localStorage.setItem('jj_admin_token', t);
        return api(path, { method, body });
      }
    }
    throw new Error((data && data.error) || `请求失败（${res.status}）`);
  }
  return data;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function toast(msg, type = '') {
  let box = document.getElementById('toast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toast';
    document.body.appendChild(box);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

export const money = (n) => String(Math.round((Number(n) || 0) * 100) / 100);

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function dateLabel(dateStr) {
  const [y, m, d] = String(dateStr || '').split('-').map(Number);
  if (!y || !m || !d) return dateStr || '—';
  const dt = new Date(Date.UTC(y, m - 1, d, 4));
  return `${m}月${d}日（${WEEKDAYS[dt.getUTCDay()]}）`;
}

/** ISO（+08:00）→ 「12月23日 14:05」 */
export function cnTime(iso) {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${Number(m[2])}月${Number(m[3])}日 ${m[4]}:${m[5]}`;
}

/** ISO → datetime-local 输入框需要的值 */
export function toLocalInput(iso) {
  if (!iso) return '';
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]}T${m[2]}` : '';
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制到剪贴板', 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('已复制到剪贴板', 'ok');
  }
}

export function download(url) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function qs(name) {
  return new URLSearchParams(location.search).get(name) || '';
}

/** 把 QR 码画到 canvas 上（依赖 vendor/qrcode.js 的全局 qrcode） */
export function drawQr(canvas, text, { size = 220, margin = 2, dark = '#22262b', light = '#ffffff' } = {}) {
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const cell = size / (count + margin * 2);
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = dark;
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        const x = Math.round((c + margin) * cell);
        const y = Math.round((r + margin) * cell);
        const w = Math.round((c + margin + 1) * cell) - x;
        const h = Math.round((r + margin + 1) * cell) - y;
        ctx.fillRect(x, y, w, h);
      }
    }
  }
  return canvas;
}
