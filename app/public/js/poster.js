// 江岸集事 · 海报绘制（Canvas，无外部依赖）
// 输出 1080×1920（9:16）或 1080×1440（3:4），可直接下载 PNG 使用。

import { drawQr, dateLabel } from './api.js';

export const THEMES = [
  { key: 'vermilion', name: '朱砂', bg: '#b5412f', bg2: '#8f2f22', ink: '#fff6e9', accent: '#f2c46d', paper: '#fff8ee' },
  { key: 'jade', name: '青瓷', bg: '#2f6b5b', bg2: '#1f4a3f', ink: '#f3f7f1', accent: '#e8c66a', paper: '#f6faf5' },
  { key: 'indigo', name: '靛蓝', bg: '#27406b', bg2: '#182a4a', ink: '#f2f5fb', accent: '#f0b76a', paper: '#f6f8fc' },
  { key: 'ink', name: '墨白', bg: '#f4efe6', bg2: '#e6dfd2', ink: '#22262b', accent: '#b5412f', paper: '#ffffff' },
];

export const SIZES = { '9:16': [1080, 1920], '3:4': [1080, 1440] };

const SANS = "'Microsoft YaHei','PingFang SC','Noto Sans CJK SC',sans-serif";
const SERIF = "'Songti SC','STSong','SimSun','Noto Serif CJK SC',serif";
const NO_LINE_START = '，。、；：）」』！？》〉%';

function rgba(hex, a) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) return ctx.roundRect(x, y, w, h, r);
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(ctx, text, maxWidth) {
  const lines = [];
  for (const para of String(text || '').split('\n')) {
    let line = '';
    for (const ch of para) {
      const test = line + ch;
      if (line && ctx.measureText(test).width > maxWidth) {
        if (NO_LINE_START.includes(ch)) {
          line = test;
          continue;
        }
        lines.push(line);
        line = ch;
      } else {
        line = test;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** 避免末行只剩一两个字：收窄行宽重新折行，直到末行够宽或行数变化 */
function wrapBalanced(ctx, text, maxWidth) {
  let lines = wrapText(ctx, text, maxWidth);
  if (lines.length < 2) return lines;
  for (const k of [0.94, 0.88, 0.82, 0.76, 0.7]) {
    if (ctx.measureText(lines[lines.length - 1]).width > maxWidth * 0.25) break;
    const alt = wrapText(ctx, text, maxWidth * k);
    if (alt.length !== lines.length) break;
    lines = alt;
  }
  return lines;
}

/** 自动缩放字号，直到文本能放进 maxLines 行 */
function fitText(ctx, text, { maxWidth, maxLines, size, minSize, weight, family, lineHeight = 1.25, scale = 1 }) {
  let fontSize = Math.round(size * scale);
  const min = Math.max(18, Math.round(minSize * scale));
  let lines = [];
  while (fontSize >= min) {
    ctx.font = `${weight} ${fontSize}px ${family}`;
    lines = wrapBalanced(ctx, text, maxWidth);
    if (lines.length <= maxLines) return { fontSize, lines, lineHeight: fontSize * lineHeight };
    fontSize -= 4;
  }
  ctx.font = `${weight} ${fontSize}px ${family}`;
  lines = wrapBalanced(ctx, text, maxWidth).slice(0, maxLines);
  const last = lines.length - 1;
  while (last >= 0 && ctx.measureText(`${lines[last]}…`).width > maxWidth && lines[last].length > 1) {
    lines[last] = lines[last].slice(0, -1);
  }
  if (last >= 0) lines[last] += '…';
  return { fontSize, lines, lineHeight: fontSize * lineHeight };
}

export function drawPoster(canvas, ev, { theme = 'vermilion', size = '9:16', link = '', aiBg = null } = {}) {
  const [W, H] = SIZES[size] || SIZES['9:16'];
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const t = THEMES.find((x) => x.key === theme) || THEMES[0];
  const pad = 84;
  const inner = W - pad * 2;
  const boxH = 330;
  const boxY = H - 120 - boxH;
  const maxY = boxY - 40;
  const plan = ev.plan || {};
  const highlights = (plan.highlights || []).slice(0, 3);
  const url = link || `${location.origin}/e/${ev.slug}`;

  // 背景
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, t.bg);
  g.addColorStop(1, t.bg2);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // AI 生成的插画底图（可选）：铺满画布，再压一层主题色渐变保证文字可读
  if (aiBg && aiBg.naturalWidth) {
    const iw = aiBg.naturalWidth;
    const ih = aiBg.naturalHeight;
    const sc = Math.max(W / iw, H / ih);
    const dw = iw * sc;
    const dh = ih * sc;
    ctx.drawImage(aiBg, (W - dw) / 2, (H - dh) / 2, dw, dh);
    const g2 = ctx.createLinearGradient(0, 0, 0, H);
    g2.addColorStop(0, rgba(t.bg, 0.82));
    g2.addColorStop(0.55, rgba(t.bg2, 0.68));
    g2.addColorStop(1, rgba(t.bg2, 0.92));
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);
  }

  // 装饰圆
  ctx.save();
  ctx.globalAlpha = 0.08;
  ctx.fillStyle = t.ink;
  ctx.beginPath();
  ctx.arc(W - 120, 180, 420, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(120, H - 420, 300, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 双线边框
  ctx.strokeStyle = t.accent;
  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 3;
  ctx.strokeRect(40, 40, W - 80, H - 80);
  ctx.globalAlpha = 0.5;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(54, 54, W - 108, H - 108);
  ctx.globalAlpha = 1;

  // 印章
  const seal = 132;
  const sx = W - pad - seal;
  const sy = 120;
  ctx.fillStyle = t.accent;
  roundRect(ctx, sx, sy, seal, seal, 16);
  ctx.fill();
  ctx.fillStyle = t.paper;
  ctx.font = `700 46px ${SERIF}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('江岸', sx + seal / 2, sy + 14);
  ctx.fillText('集事', sx + seal / 2, sy + 68);
  ctx.textAlign = 'left';

  // 用了 AI 插画底图时，在印章下方标注「AI 生成插画」
  if (aiBg && aiBg.naturalWidth) {
    ctx.font = `600 24px ${SANS}`;
    const label = 'AI 生成插画';
    const bw = ctx.measureText(label).width + 28;
    ctx.fillStyle = t.accent;
    roundRect(ctx, W - pad - bw, 268, bw, 40, 20);
    ctx.fill();
    ctx.fillStyle = t.bg;
    ctx.fillText(label, W - pad - bw + 14, 277);
  }

  const drawBody = (s) => {
    let y = 150;
    ctx.fillStyle = t.ink;
    ctx.font = `500 ${Math.round(34 * s)}px ${SANS}`;
    ctx.globalAlpha = 0.85;
    ctx.fillText(ev.organizer || '主办方', pad, y);
    ctx.globalAlpha = 1;

    y = 300;
    const tagText = ev.type_name || '文化活动';
    ctx.font = `600 ${Math.round(30 * s)}px ${SANS}`;
    const tagW = ctx.measureText(tagText).width + 44;
    ctx.fillStyle = t.accent;
    roundRect(ctx, pad, y, tagW, Math.round(54 * s), Math.round(27 * s));
    ctx.fill();
    ctx.fillStyle = t.bg;
    ctx.fillText(tagText, pad + 22, y + Math.round(10 * s));
    y += Math.round(96 * s);

    // 标题含「·」「｜」分隔且两段都不长时，按分隔处换行，读起来更清楚
    const parts = String(ev.title).split(/\s*[·｜|]\s*/).filter(Boolean);
    const titleText = parts.length === 2 && Math.max(...parts.map((p) => p.length)) <= 10 ? parts.join('\n') : ev.title;
    const title = fitText(ctx, titleText, { maxWidth: inner, maxLines: 3, size: 128, minSize: 64, weight: 700, family: SERIF, lineHeight: 1.2, scale: s });
    ctx.fillStyle = t.ink;
    title.lines.forEach((line) => {
      ctx.fillText(line, pad, y);
      y += title.lineHeight;
    });
    y += Math.round(20 * s);

    if (ev.subtitle) {
      const sub = fitText(ctx, ev.subtitle, { maxWidth: inner, maxLines: 2, size: 44, minSize: 32, weight: 400, family: SANS, lineHeight: 1.5, scale: s });
      ctx.globalAlpha = 0.9;
      sub.lines.forEach((line) => {
        ctx.fillText(line, pad, y);
        y += sub.lineHeight;
      });
      ctx.globalAlpha = 1;
    }
    y += Math.round(30 * s);

    // 分隔线
    ctx.strokeStyle = t.accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(pad + 160, y);
    ctx.stroke();
    ctx.fillStyle = t.accent;
    ctx.beginPath();
    ctx.moveTo(pad + 178, y - 9);
    ctx.lineTo(pad + 187, y);
    ctx.lineTo(pad + 178, y + 9);
    ctx.lineTo(pad + 169, y);
    ctx.closePath();
    ctx.fill();
    y += Math.round(50 * s);

    const info = [
      ['时间', `${dateLabel(ev.date)} ${ev.start_time}–${ev.end_time}`],
      ['地点', ev.venue || '待定'],
      ['名额', `限 ${ev.capacity} 人 · ${ev.fee || '免费参加'}`],
    ];
    const labelW = Math.round(130 * s);
    for (const [k, v] of info) {
      ctx.font = `600 ${Math.round(34 * s)}px ${SANS}`;
      ctx.fillStyle = t.accent;
      ctx.fillText(k, pad, y);
      const val = fitText(ctx, v, { maxWidth: inner - labelW, maxLines: 2, size: 42, minSize: 34, weight: 500, family: SANS, lineHeight: 1.4, scale: s });
      ctx.fillStyle = t.ink;
      val.lines.forEach((line, i) => ctx.fillText(line, pad + labelW, y + i * val.lineHeight));
      y += Math.max(Math.round(70 * s), val.lines.length * val.lineHeight + Math.round(22 * s));
    }
    y += Math.round(20 * s);

    for (const h of highlights) {
      ctx.fillStyle = t.accent;
      ctx.beginPath();
      ctx.arc(pad + 10, y + Math.round(24 * s), 8, 0, Math.PI * 2);
      ctx.fill();
      const hl = fitText(ctx, h, { maxWidth: inner - 50, maxLines: 2, size: 38, minSize: 30, weight: 400, family: SANS, lineHeight: 1.45, scale: s });
      ctx.fillStyle = t.ink;
      hl.lines.forEach((line, i) => ctx.fillText(line, pad + 44, y + i * hl.lineHeight));
      y += hl.lines.length * hl.lineHeight + Math.round(18 * s);
    }
    return y;
  };

  // 内容放不下时整体缩小重排
  for (const s of [1, 0.94, 0.88, 0.82, 0.76, 0.7]) {
    const y = drawBody(s);
    if (y <= maxY) break;
  }

  // 报名区
  const boxX = pad;
  const boxW = inner;
  ctx.fillStyle = t.paper;
  roundRect(ctx, boxX, boxY, boxW, boxH, 24);
  ctx.fill();
  const qrSize = 240;
  const qrCanvas = document.createElement('canvas');
  drawQr(qrCanvas, url, { size: qrSize, margin: 2, dark: '#22262b', light: '#ffffff' });
  ctx.drawImage(qrCanvas, boxX + 36, boxY + (boxH - qrSize) / 2);
  const tx = boxX + 36 + qrSize + 40;
  const textW = boxX + boxW - 36 - tx;
  ctx.fillStyle = '#22262b';
  ctx.font = `700 50px ${SERIF}`;
  ctx.fillText('扫码报名', tx, boxY + 46);
  ctx.font = `400 30px ${SANS}`;
  ctx.fillStyle = '#4a4f57';
  const dl = plan.signup?.deadline ? `截止：${plan.signup.deadline}` : '名额有限，满员即止';
  wrapBalanced(ctx, dl, textW).slice(0, 2).forEach((line, i) => ctx.fillText(line, tx, boxY + 126 + i * 42));
  ctx.font = `400 26px ${SANS}`;
  ctx.fillStyle = '#6b6f76';
  ctx.fillText('报名信息仅用于本次活动', tx, boxY + boxH - 64);

  // 页脚
  ctx.fillStyle = t.ink;
  ctx.globalAlpha = 0.75;
  ctx.font = `400 26px ${SANS}`;
  ctx.fillText([ev.organizer, ev.contact].filter(Boolean).join(' · ') || '江岸集事', pad, H - 96);
  ctx.globalAlpha = 1;
  return canvas;
}
