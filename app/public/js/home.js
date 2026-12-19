// 江岸集事 · 工作台首页
import { api, esc, toast, dateLabel } from './api.js';

const $ = (sel) => document.querySelector(sel);
const list = $('#list');
let TODAY = '';
let DEMO = false;

// ── 新建活动：两个页签（AI 新建 = 导入文件 + 一句话描述并排在同一屏；手动填写） ──
function setQuickTab(name) {
  const ai = name === 'ai' || name === 'brief' || name === 'import';
  document.querySelectorAll('.quick-tab').forEach((t) => t.classList.toggle('on', t.dataset.qt === (ai ? 'ai' : 'manual')));
  const paneAi = $('#pane-ai');
  const paneManual = $('#pane-manual');
  if (paneAi) paneAi.hidden = !ai;
  if (paneManual) paneManual.hidden = ai;
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('.quick-tab');
  if (t) setQuickTab(t.dataset.qt);
});

function statusBadge(ev) {
  if (ev.purged) return '<span class="badge red">报名信息已清除</span>';
  if (ev.status === 'published') return '<span class="badge ok">已发布 · 开放报名</span>';
  return '<span class="badge warn">草稿</span>';
}

function nextHint(ev) {
  if (ev.purged) return '报名信息已清除，可查看小结';
  if (ev.status === 'draft') return '草稿 · 发布后开放报名';
  if (TODAY && ev.date < TODAY) return '活动已结束，去写小结 →';
  if (ev.reminders_scheduled > 0) return `<span class="next-hint">待发提醒 ${ev.reminders_scheduled} 条</span>`;
  return '可继续收报名';
}

function card(ev) {
  const when = `${dateLabel(ev.date)} ${ev.start_time}–${ev.end_time}`;
  const pct = ev.capacity ? Math.min(100, Math.round((ev.reg_people / ev.capacity) * 100)) : 0;
  const hot = pct >= 90 ? ' hot' : '';
  return `
    <div class="event-card event-row">
      <div class="grow">
        <p class="title">${esc(ev.title)} ${statusBadge(ev)}</p>
        <div class="meta">${esc(ev.type_name || '文化活动')} · ${esc(when)} · ${esc(ev.venue || '地点待定')}</div>
        <div class="ev-progress">
          <span>报名 ${ev.reg_people}/${ev.capacity} 人</span>
          <span class="bar${hot}"><i style="width:${pct}%"></i></span>
          <span>已签到 ${ev.checked_people}</span>
          <span>·</span>
          <span>${nextHint(ev)}</span>
        </div>
      </div>
      <div class="btn-row">
        <a class="btn primary sm" href="event.html?id=${encodeURIComponent(ev.id)}">管理</a>
        <a class="btn sm" href="/e/${encodeURIComponent(ev.slug)}" target="_blank">报名页</a>
        <button class="btn sm danger" data-del="${esc(ev.id)}" data-title="${esc(ev.title)}">删除</button>
      </div>
    </div>`;
}

async function load() {
  try {
    const events = await api('/api/events');
    $('#count').textContent = `${events.length} 场`;
    list.innerHTML = events.length ? events.map(card).join('') : '<div class="empty">还没有活动，在上面选一种方式创建</div>';
  } catch (e) {
    list.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

function renderAi(s) {
  DEMO = !!s.demo_mode;
  $('#aiBadge').textContent = s.enabled ? `AI 已连接 · ${s.model}` : 'AI 未启用 · 使用模板';
  $('#aiBadge').className = `badge ${s.enabled ? 'ok' : ''}`;
  $('#demoBtn').textContent = `演示模式：${DEMO ? '开' : '关'}`;
  $('#demoBtn').className = `btn sm ${DEMO ? 'primary' : ''}`;
}

async function aiStatus() {
  try {
    renderAi(await api('/api/ai/status'));
  } catch {
    $('#aiBadge').textContent = 'AI 状态未知';
  }
}

$('#demoBtn').addEventListener('click', async () => {
  try {
    const r = await api('/api/ai/mode', { method: 'POST', body: { demo: !DEMO } });
    renderAi({ ...(await api('/api/ai/status')), ...r, demo_mode: r.demo_mode });
    toast(DEMO ? '演示模式已开启：AI 不联网，载入上次草稿' : '已恢复实时 AI', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
});

// ── 一键导入，自动打理 ──
const fileInput = $('#fileInput');
const dropzone = $('#dropzone');
const stepsEl = $('#importSteps');
const importError = $('#importError');

function setStep(n, failed = false) {
  stepsEl.hidden = false;
  [...stepsEl.children].forEach((li, i) => {
    li.className = i < n ? 'done' : i === n ? (failed ? 'fail' : 'on') : '';
  });
}

function readAsBase64(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).replace(/^data:[^,]+,/, ''));
    fr.onerror = () => rej(new Error('读取文件失败'));
    fr.readAsDataURL(file);
  });
}

async function importFile(file) {
  if (!file) return;
  importError.hidden = true;
  $('#pickBtn').disabled = true;
  setStep(0);
  try {
    if (file.size > 8 * 1024 * 1024) throw new Error('文件超过 8 MB，请精简后再导入');
    const b64 = await readAsBase64(file);
    setStep(1);
    // 服务端一次完成：识别 → 建活动 → 策划案 → 文案（约 20–60 秒）
    const timer = setTimeout(() => setStep(2), 700);
    let r;
    try {
      r = await api('/api/import', { method: 'POST', body: { filename: file.name, data_base64: b64 } });
    } finally {
      clearTimeout(timer);
    }
    setStep(3);
    const how = r.recognize.source === 'ai' ? 'AI 识别' : '本地规则识别';
    toast(`已根据「${file.name}」${how}并自动生成策划案与文案`, 'ok');
    setTimeout(() => {
      location.href = `event.html?id=${encodeURIComponent(r.event.id)}&tab=overview&imported=1`;
    }, 500);
  } catch (e) {
    setStep(2, true);
    importError.textContent = e.message;
    importError.hidden = false;
    $('#pickBtn').disabled = false;
  }
}

$('#pickBtn').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const f = fileInput.files[0];
  fileInput.value = '';
  importFile(f);
});
['dragenter', 'dragover'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add('over');
  }),
);
['dragleave', 'drop'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove('over');
  }),
);
dropzone.addEventListener('drop', (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (f) importFile(f);
});

// ── 一句话描述 → 填表 ──
const FIELD_MAP = {
  title: '#f_title',
  subtitle: '#f_subtitle',
  activity_type: '#f_type',
  date: '#f_date',
  start_time: '#f_start',
  end_time: '#f_end',
  venue: '#f_venue',
  address: '#f_address',
  capacity: '#f_capacity',
  budget_total: '#f_budget',
  audience: '#f_audience',
  organizer: '#f_organizer',
  host: '#f_host',
  contact: '#f_contact',
  fee: '#f_fee',
};

function fill(f) {
  let n = 0;
  for (const [k, sel] of Object.entries(FIELD_MAP)) {
    if (f[k] === undefined || f[k] === null || f[k] === '') continue;
    const el = $(sel);
    if (!el) continue;
    el.value = f[k];
    if (sel !== '#f_type') {
      el.classList.remove('ai-flash');
      void el.offsetWidth;
      el.classList.add('ai-flash');
    }
    n++;
  }
  return n;
}

async function init() {
  try {
    const meta = await api('/api/meta');
    TODAY = meta.today || '';
    const sel = $('#f_type');
    meta.types.forEach((t) => sel.add(new Option(t.name, t.key)));
    const d = new Date(`${meta.today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 7);
    $('#f_date').value = d.toISOString().slice(0, 10);
  } catch (e) {
    toast(e.message, 'err');
  }
  await Promise.all([load(), aiStatus()]);
}

$('#briefBtn').addEventListener('click', async () => {
  const text = $('#brief').value.trim();
  if (!text) return toast('先用一句话描述活动', 'err');
  const btn = $('#briefBtn');
  btn.disabled = true;
  $('#briefNote').textContent = 'AI 正在解析…';
  try {
    const r = await api('/api/ai/parse-brief', { method: 'POST', body: { text } });
    setQuickTab('manual');
    const n = fill(r.fields);
    $('#briefNote').textContent = `${r.source === 'ai' ? 'AI 已解析' : '已用本地规则解析'}，填了 ${n} 项；请核对后点「创建并生成策划案」。`;
    toast(`${r.source === 'ai' ? 'AI 已解析' : '已用本地规则解析'}，填了 ${n} 项${r.note ? `（${r.note}）` : ''}`, 'ok');
    $('#f_title').focus();
  } catch (e) {
    $('#briefNote').textContent = e.message;
    toast(e.message, 'err');
  } finally {
    btn.disabled = false;
  }
});

$('#brief').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#briefBtn').click();
  }
});

$('#create').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    title: $('#f_title').value,
    activity_type: $('#f_type').value,
    subtitle: $('#f_subtitle').value,
    date: $('#f_date').value,
    start_time: $('#f_start').value,
    end_time: $('#f_end').value,
    venue: $('#f_venue').value,
    address: $('#f_address').value,
    capacity: Number($('#f_capacity').value) || 30,
    budget_total: Number($('#f_budget').value) || 0,
    audience: $('#f_audience').value,
    organizer: $('#f_organizer').value,
    contact: $('#f_contact').value,
    fee: $('#f_fee').value,
  };
  try {
    const ev = await api('/api/events', { method: 'POST', body });
    toast('已创建并生成策划案', 'ok');
    location.href = `event.html?id=${encodeURIComponent(ev.id)}`;
  } catch (err) {
    toast(err.message, 'err');
  }
});

list.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-del]');
  if (!btn) return;
  if (!window.confirm(`确定删除「${btn.dataset.title}」及其全部报名、提醒记录？此操作不可恢复。`)) return;
  try {
    await api(`/api/events/${btn.dataset.del}`, { method: 'DELETE' });
    toast('已删除', 'ok');
    load();
  } catch (err) {
    toast(err.message, 'err');
  }
});

// 支持 ?tab=manual 直达（?tab=brief / import / ai 都落在「AI 新建」页签）
const qt = new URLSearchParams(location.search).get('tab');
if (qt === 'manual') setQuickTab('manual');
else if (qt === 'brief' || qt === 'import' || qt === 'ai') setQuickTab('ai');
init();