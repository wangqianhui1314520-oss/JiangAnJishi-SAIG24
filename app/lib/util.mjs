// 江岸集事 · 通用工具
// 其中 toCsv 与 eventIcs 改写自 event-rsvp-template（MIT，Copyright (c) 2026 Light Cloud），
// 已按本项目「独立单文件 Node 服务」的需要改写为 ESM，详见根目录 THIRD_PARTY_NOTICES.md。

import { randomBytes } from 'node:crypto';

export const pad2 = (n) => String(n).padStart(2, '0');

export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** '2026-12-26' → { y, m, d, weekday }（按协调世界时正午计算，避免时区偏移） */
export function parseDate(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 4));
  return { y, m, d, weekday: WEEKDAYS[dt.getUTCDay()] };
}

export function dateLabel(dateStr) {
  const { m, d, weekday } = parseDate(dateStr);
  return `${m}月${d}日（${weekday}）`;
}

export function shortDate(dateStr) {
  const { m, d } = parseDate(dateStr);
  return `${pad2(m)}-${pad2(d)}`;
}

export function addDays(dateStr, days) {
  const { y, m, d } = parseDate(dateStr);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function timeToMin(t) {
  const [h, m] = String(t || '00:00').split(':').map(Number);
  return h * 60 + (m || 0);
}

export function minToTime(min) {
  const m = Math.max(0, Math.min(23 * 60 + 59, Math.round(min)));
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

/** 把「日期 + 北京时间 HH:MM」拼成带 +08:00 的 ISO 字符串 */
export function isoCN(dateStr, timeStr = '00:00', addMinutes = 0, addDayDelta = 0) {
  const total = timeToMin(timeStr) + addMinutes;
  const dayDelta = Math.floor(total / 1440);
  const mins = ((total % 1440) + 1440) % 1440;
  const base = addDays(dateStr, dayDelta + addDayDelta);
  return `${base}T${minToTime(mins)}:00+08:00`;
}

/** ISO → 「12月23日 14:05」（按 +08:00 取字面值） */
export function isoToCN(iso) {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${Number(m[2])}月${Number(m[3])}日 ${m[4]}:${m[5]}`;
}

export function nowCN(date = new Date()) {
  // 统一输出北京时间字面值，服务器时区不是 +08 也一致
  const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
  const s = shifted.toISOString();
  return `${s.slice(0, 19)}+08:00`;
}

export function maskPhone(p) {
  const s = String(p || '');
  if (s.length < 7) return s;
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
}

export function uid(prefix) {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

export function ticketCode() {
  return `JJ-${randomBytes(3).toString('hex').toUpperCase()}`;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function slugifyAscii(title, fallback) {
  const ascii = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return ascii || fallback;
}

// ───────────────────────── CSV（改写自 event-rsvp-template，MIT） ─────────────────────────
// 单元格以 = + - @ 或制表符/回车开头时加前导单引号，防止姓名被 Excel 当公式执行。
const csvCell = (value) => {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** 行转 CSV 文本：CRLF 行尾（RFC 4180），带 BOM，Excel 直接打开中文不乱码。 */
export function toCsv(rows) {
  return `\ufeff${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// ───────────────────────── ICS（改写自 event-rsvp-template，MIT） ─────────────────────────
const icsStamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsEscape = (s) => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
/** RFC 5545：超过 75 字节的长行要折行 */
const icsFold = (line) => (line.match(/.{1,74}/gu)?.join('\r\n ') ?? line);

/** 生成单次日程 .ics（北京时间直接写成本地时间 + TZID，手机日历可直接识别） */
export function eventIcs(ev, url, now = new Date()) {
  const start = isoCN(ev.date, ev.start_time);
  const end = isoCN(ev.date, ev.end_time);
  const local = (iso) => iso.slice(0, 19).replace(/[-:]/g, '');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//JiangAn JiShi//Event RSVP//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${ev.id}@jiangan-jishi.local`,
    `DTSTAMP:${icsStamp(now)}`,
    `DTSTART;TZID=Asia/Shanghai:${local(start)}`,
    `DTEND;TZID=Asia/Shanghai:${local(end)}`,
    `SUMMARY:${icsEscape(ev.title)}`,
    `LOCATION:${icsEscape([ev.venue, ev.address].filter(Boolean).join('，'))}`,
    `DESCRIPTION:${icsEscape([`主办：${ev.organizer || '江岸区墨以文化'}`, ev.subtitle, `报名页：${url}`].filter(Boolean).join('\n'))}`,
    `URL:${url}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(icsFold).join('\r\n')}\r\n`;
}