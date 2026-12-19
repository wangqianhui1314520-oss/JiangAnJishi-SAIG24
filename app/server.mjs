// 江岸集事 · 服务端
// 零外部依赖：Node 22 内置 http + node:sqlite。
// 启动：node app/server.mjs   （可用 PORT / DB_PATH / BASE_URL / ADMIN_TOKEN 环境变量覆盖）

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDb, getEvent, getEventBySlug, listEvents, audit, updateEvent, parseJson } from './lib/db.mjs';
import { nowCN, isoToCN, addDays, maskPhone, uid, ticketCode, toCsv, eventIcs, slugifyAscii } from './lib/util.mjs';
import { generatePlan, buildBudget, budgetTotal, budgetNote, renderPlanMd, detectType, ACTIVITY_TYPES, TYPE_NAMES } from './lib/plan.mjs';
import { generateCopy, renderCopyTxt } from './lib/copy.mjs';
import { buildReminders, runDue, sendReminder, sendConfirm } from './lib/reminder.mjs';
import { wrapStats, renderWrapMd } from './lib/wrap.mjs';
import { aiStatus, aiPlan, aiCopy, aiWrap, aiFields, parseBrief, aiImport, diffPlan, diffCopy, aiCheck, aiChatStream, imageAiStatus, aiPosterImage } from './lib/ai.mjs';
import { runChecks, trimBudgetToCap } from './lib/check.mjs';
import { ACCEPT_EXTS, MAX_FILE_BYTES, extOf, isImage } from './lib/doc.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PUBLIC = join(ROOT, 'app', 'public');
const DB_PATH = process.env.DB_PATH || join(ROOT, 'app', 'data', 'jiangan.sqlite');
const AI_IMAGE_DIR = join(ROOT, 'app', 'data', 'ai');
const PORT = Number(process.env.PORT) || 3210;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const BASE_URL = (process.env.BASE_URL || '').replace(/\/+$/, '');
const TICK_MS = Number(process.env.TICK_MS) || 10000;
const CHANNELS = ['公众号', '朋友圈', '小红书', '社群', '朋友推荐', '现场', '其他'];

const db = openDb(DB_PATH);

// ───────────────────────── 工具 ─────────────────────────
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ''));
const yuan = (n) => String(Math.round((Number(n) || 0) * 100) / 100);
const clampInt = (v, min, max, dflt) => {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return dflt;
  return Math.max(min, Math.min(max, n));
};

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function send(res, code, body, type = 'text/plain; charset=utf-8', filename = '') {
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-store' };
  if (filename) {
    headers['Content-Disposition'] = `attachment; filename="export"; filename*=UTF-8''${encodeURIComponent(filename)}`;
  }
  res.writeHead(code, headers);
  res.end(body);
}

async function readBody(req, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error(size > 1024 * 1024 ? '文件超过 8 MB，请精简后再导入' : '请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

const baseUrl = (req) => BASE_URL || `http://${req.headers.host || `localhost:${PORT}`}`;
const eventLink = (req, ev) => `${baseUrl(req)}/e/${ev.slug}`;
const localLink = (ev) => `${BASE_URL || `http://localhost:${PORT}`}/e/${ev.slug}`;

function isAdmin(req, url) {
  if (!ADMIN_TOKEN) return true;
  return (req.headers['x-admin-token'] || url.searchParams.get('token')) === ADMIN_TOKEN;
}

function getBudget(evId) {
  return db.prepare('SELECT * FROM budget_items WHERE event_id = ? ORDER BY sort, id').all(evId);
}

function saveBudget(ev, items) {
  db.prepare('DELETE FROM budget_items WHERE event_id = ?').run(ev.id);
  const ins = db.prepare(
    'INSERT INTO budget_items (id, event_id, category, item, spec, qty, unit, unit_price, note, sort) VALUES (?,?,?,?,?,?,?,?,?,?)',
  );
  items.forEach((b, i) => {
    ins.run(
      b.id || uid('bud'),
      ev.id,
      str(b.category, 40),
      str(b.item, 60),
      str(b.spec, 120),
      Number(b.qty) || 0,
      str(b.unit, 10) || '项',
      Number(b.unit_price) || 0,
      str(b.note, 120),
      i,
    );
  });
  const total = budgetTotal(items);
  const plan = parseJson(ev.plan_json, null);
  if (plan) {
    plan.budget_note = budgetNote(ev, total);
    updateEvent(db, ev.id, { plan_json: JSON.stringify(plan) });
  }
  return total;
}

/** 生成策划案 + 预算 + 文案并落库 */
function regenerate(ev, req) {
  const plan = generatePlan(ev);
  const budget = buildBudget(ev, plan.type_key);
  plan.budget_note = budgetNote(ev, budget.total);
  const copy = generateCopy(ev, plan, eventLink(req, ev));
  updateEvent(db, ev.id, {
    activity_type: plan.type_key,
    plan_json: JSON.stringify(plan),
    copy_json: JSON.stringify(copy),
    updated_at: nowCN(),
  });
  const fresh = getEvent(db, ev.id);
  saveBudget(fresh, budget.items);
  audit(db, ev.id, '生成策划案', `${plan.type_name}，${plan.timeline.length} 个环节，预算预估 ${yuan(budget.total)} 元`);
  return getEvent(db, ev.id);
}

function fullEvent(ev, req) {
  const { plan_json, copy_json, wrap_json, ...rest } = ev;
  const budget = getBudget(ev.id);
  return {
    ...rest,
    type_name: TYPE_NAMES[ev.activity_type] || '',
    plan: parseJson(plan_json, null),
    copy: parseJson(copy_json, null),
    wrap: parseJson(wrap_json, {}),
    budget,
    budget_sum: budgetTotal(budget),
    reminders: db.prepare("SELECT * FROM reminders WHERE event_id = ? ORDER BY due_at = '', due_at").all(ev.id),
    stats: wrapStats(db, ev),
    public_url: eventLink(req, ev),
    ai_poster: (() => {
      const f = join(AI_IMAGE_DIR, `${ev.id}.png`);
      try {
        return existsSync(f) ? `/api/events/${ev.id}/ai/poster?v=${statSync(f).mtimeMs}` : null;
      } catch {
        return null;
      }
    })(),
  };
}

function publicEvent(ev) {
  const plan = parseJson(ev.plan_json, null);
  const used = db
    .prepare("SELECT COALESCE(SUM(people),0) AS n FROM registrations WHERE event_id = ? AND status != 'cancelled'")
    .get(ev.id).n;
  const cap = Number(ev.capacity) || 0;
  return {
    slug: ev.slug,
    title: ev.title,
    subtitle: ev.subtitle,
    type_name: TYPE_NAMES[ev.activity_type] || '文化活动',
    date: ev.date,
    start_time: ev.start_time,
    end_time: ev.end_time,
    venue: ev.venue,
    address: ev.address,
    fee: ev.fee,
    organizer: ev.organizer,
    contact: ev.contact,
    capacity: cap,
    registered: used,
    remaining: Math.max(0, cap - used),
    full: used >= cap,
    ended: ev.date < nowCN().slice(0, 10),
    open: ev.status === 'published' && !ev.purged_at && ev.date >= nowCN().slice(0, 10),
    purged: !!ev.purged_at,
    highlights: plan?.highlights || [],
    signup_note: plan?.signup?.note || '报名信息仅用于本次活动',
    deadline: plan?.signup?.deadline || '',
  };
}

function normalizeSim(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return `${s}:00+08:00`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(s)) return s;
  return null;
}

// ───────────────────────── 路由 ─────────────────────────
const routes = [];
const on = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:([a-zA-Z_]+)/g, (_, k) => (keys.push(k), '([^/]+)'))}$`);
  routes.push({ method, re, keys, handler });
};

on('GET', '/api/health', (req, res) => json(res, 200, { ok: true, now: nowCN(), db: DB_PATH }));
on('GET', '/api/meta', (req, res) =>
  json(res, 200, { types: ACTIVITY_TYPES, channels: CHANNELS, today: nowCN().slice(0, 10), admin_token_required: !!ADMIN_TOKEN }),
);

// ── AI 助手：只返回草稿，用户采纳后才写入；失败自动回退模板 ──
const aiCalls = new Map();
const AI_CALL_LIMIT = Number(process.env.AI_CALL_LIMIT) || 40;
function aiGuard(res, eventId) {
  const n = (aiCalls.get(eventId) || 0) + 1;
  aiCalls.set(eventId, n);
  if (n > AI_CALL_LIMIT) {
    json(res, 429, { error: `本场活动的 AI 调用已达上限（${AI_CALL_LIMIT} 次），请改用模板生成` });
    return false;
  }
  return true;
}
function aiAudit(eventId, action, r) {
  const how = r.from_cache ? '演示模式读取缓存' : r.source === 'ai' ? '模型生成' : r.source === 'local' ? '本地规则解析' : '回退模板';
  const parts = [how];
  if (r.note) parts.push(r.note);
  if (r.ms) parts.push(`耗时 ${(r.ms / 1000).toFixed(1)} 秒`);
  if (r.usage?.total_tokens) parts.push(`${r.usage.total_tokens} tokens`);
  audit(db, eventId, action, parts.join('，'));
}

// ── 演示模式（不联网，读上次草稿）与草稿快照 ──
// 文件名跟随数据库路径，自测实例与正式实例互不影响
const SNAP_FILE = `${DB_PATH}.ai-cache.json`;
const MODE_FILE = `${DB_PATH}.ai-settings.json`;
function readJsonFile(file, dflt) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return dflt;
  }
}
function writeJsonFile(file, obj) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(obj));
  } catch {
    /* 快照写失败不影响主流程 */
  }
}
let demoMode = !!readJsonFile(MODE_FILE, { demo: false }).demo;
function getSnaps(eventId) {
  return readJsonFile(SNAP_FILE, {})[eventId] || {};
}
function saveSnap(eventId, kind, instruction, data) {
  const all = readJsonFile(SNAP_FILE, {});
  all[eventId] = all[eventId] || {};
  all[eventId][kind] = { at: nowCN(), instruction: instruction || '', data };
  writeJsonFile(SNAP_FILE, all);
}

function templatePlan(ev) {
  const plan = generatePlan(ev);
  const b = buildBudget(ev, plan.type_key);
  plan.budget_note = budgetNote(ev, b.total);
  return { plan, budget: b.items, budget_total: b.total, source: 'template', note: '', usage: null, ms: 0 };
}
function templateCopy(ev, req, plan) {
  const p = plan || parseJson(ev.plan_json, null) || generatePlan(ev);
  return { copy: generateCopy(ev, p, eventLink(req, ev)), source: 'template', note: '', usage: null, ms: 0 };
}
function templateWrap(ev) {
  return { wrap: parseJson(ev.wrap_json, null) || { summary: '', highlights: [], issues: [], next: [], feedback: '' }, source: 'template', note: '', usage: null, ms: 0 };
}
function templateFields(ev) {
  return {
    fields: { subtitle: ev.subtitle || '', audience: ev.audience || '', organizer: ev.organizer || '', host: ev.host || '', contact: ev.contact || '', fee: ev.fee || '' },
    source: 'template',
    note: '',
    usage: null,
    ms: 0,
  };
}

/** 演示模式下：优先读快照，没有快照就用模板，不发任何网络请求 */
async function aiWithDemo(kind, ev, instruction, runner, fallback) {
  if (demoMode) {
    const snap = getSnaps(ev.id)[kind];
    if (snap?.data) return { ...snap.data, from_cache: true, note: `演示模式：已载入 ${snap.at} 生成的草稿${snap.instruction ? `（当时要求：${snap.instruction}）` : ''}` };
    return { ...fallback(), from_cache: true, note: '演示模式：本场还没有缓存草稿，已改用模板' };
  }
  const r = await runner();
  if (r.source === 'ai') saveSnap(ev.id, kind, instruction, r);
  return r;
}

on('GET', '/api/ai/status', (req, res) => json(res, 200, { ...aiStatus(), demo_mode: demoMode }));
on('GET', '/api/ai/image/status', (req, res) => json(res, 200, { ...imageAiStatus(), demo_mode: demoMode }));

// ── AI 生图：海报插画（qwen-image-3.0-pro，OpenAI 兼容 images/generations） ──
on('POST', '/api/events/:id/ai/poster', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  if (!imageAiStatus().enabled) return json(res, 400, { error: '未配置 AI 生图密钥（IMAGE_API_KEY），请在 .env 或 ai.env 中填写' });
  if (!aiGuard(res, ev.id)) return;
  try {
    const r = await aiPosterImage(ev);
    mkdirSync(AI_IMAGE_DIR, { recursive: true });
    writeFileSync(join(AI_IMAGE_DIR, `${ev.id}.png`), r.buf);
    writeFileSync(join(AI_IMAGE_DIR, `${ev.id}.json`), JSON.stringify({ prompt: r.prompt, model: r.model, ms: r.ms, at: nowCN(), bytes: r.buf.length }));
    audit(db, ev.id, 'AI 生成海报插画', `${r.model}，耗时 ${(r.ms / 1000).toFixed(1)} 秒；提示词：${r.prompt.slice(0, 80)}…`);
    return json(res, 200, { ok: true, url: `/api/events/${ev.id}/ai/poster?v=${Date.now()}`, prompt: r.prompt, model: r.model, ms: r.ms, bytes: r.buf.length });
  } catch (e) {
    return json(res, 502, { error: `AI 生图失败：${e.message || e}` });
  }
});

on('GET', '/api/events/:id/ai/poster', (req, res, p) => {
  const f = join(AI_IMAGE_DIR, `${p.id}.png`);
  if (!existsSync(f)) return json(res, 404, { error: '还没有 AI 海报插画' });
  res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
  return res.end(readFileSync(f));
});

on('POST', '/api/ai/mode', async (req, res) => {
  const b = await readBody(req);
  demoMode = !!b.demo;
  writeJsonFile(MODE_FILE, { demo: demoMode });
  audit(db, '', '切换演示模式', demoMode ? '开启：AI 不联网，读取上次草稿或模板' : '关闭：恢复实时 AI');
  return json(res, 200, { demo_mode: demoMode });
});

on('GET', '/api/events/:id/ai/snaps', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const snaps = getSnaps(ev.id);
  const out = {};
  for (const [k, v] of Object.entries(snaps)) out[k] = { at: v.at, instruction: v.instruction, data: v.data };
  return json(res, 200, { snaps: out, demo_mode: demoMode });
});

on('POST', '/api/ai/parse-brief', async (req, res) => {
  const b = await readBody(req);
  const text = str(b.text, 300);
  if (!text) return json(res, 400, { error: '请先输入一句话描述' });
  const r = await parseBrief(text, nowCN().slice(0, 10));
  aiAudit('', 'AI 一句话解析', r);
  return json(res, 200, r);
});

on('POST', '/api/events/:id/ai/plan', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  if (!aiGuard(res, ev.id)) return;
  const b = await readBody(req);
  const instruction = str(b.instruction, 200);
  const r = await aiWithDemo('plan', ev, instruction, () => aiPlan(ev, instruction), () => templatePlan(ev));
  aiAudit(ev.id, 'AI 策划案草稿', r);
  const curPlan = parseJson(ev.plan_json, null);
  const curBudget = getBudget(ev.id);
  const diff = diffPlan(curPlan, curBudget, r.plan, r.budget);
  return json(res, 200, { ...r, diff });
});

on('POST', '/api/events/:id/ai/copy', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  if (!aiGuard(res, ev.id)) return;
  const b = await readBody(req);
  const instruction = str(b.instruction, 200);
  const plan = parseJson(ev.plan_json, null) || generatePlan(ev);
  const r = await aiWithDemo('copy', ev, instruction, () => aiCopy(ev, plan, eventLink(req, ev), instruction, instruction ? parseJson(ev.copy_json, null) : null), () => templateCopy(ev, req, plan));
  aiAudit(ev.id, 'AI 文案草稿', r);
  const diff = diffCopy(parseJson(ev.copy_json, null), r.copy);
  return json(res, 200, { ...r, diff });
});

on('POST', '/api/events/:id/ai/wrap', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  if (!aiGuard(res, ev.id)) return;
  const r = await aiWithDemo('wrap', ev, '', () => aiWrap(ev, wrapStats(db, ev), parseJson(ev.wrap_json, {})), () => templateWrap(ev));
  aiAudit(ev.id, 'AI 小结草稿', r);
  return json(res, 200, r);
});

on('POST', '/api/events/:id/ai/fields', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  if (!aiGuard(res, ev.id)) return;
  const b = await readBody(req);
  const instruction = str(b.instruction, 200);
  const r = await aiWithDemo('fields', ev, instruction, () => aiFields(ev, instruction), () => templateFields(ev));
  aiAudit(ev.id, 'AI 基本信息建议', r);
  return json(res, 200, r);
});

// ── 活动体检（规则检查 + 可选 AI 建议）与一键修复 ──
function checkEvent(ev) {
  return runChecks({
    ev,
    plan: parseJson(ev.plan_json, null),
    budget: getBudget(ev.id),
    copy: parseJson(ev.copy_json, null),
    reminders: db.prepare('SELECT * FROM reminders WHERE event_id = ? ORDER BY due_at').all(ev.id),
    today: nowCN().slice(0, 10),
    now: nowCN(),
  });
}

on('POST', '/api/events/:id/check', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const b = await readBody(req);
  const rules = checkEvent(ev);
  let aiPart = { suggestions: [], source: 'template', note: '' };
  const st = aiStatus();
  if (b.ai !== false && st.enabled && !demoMode) {
    if (!aiGuard(res, ev.id)) return;
    aiPart = await aiCheck(ev, parseJson(ev.plan_json, null), rules);
    aiAudit(ev.id, '活动体检 · AI 建议', { ...aiPart, source: aiPart.source === 'ai' ? 'ai' : 'template' });
  } else if (demoMode && b.ai !== false) {
    aiPart.note = '演示模式：仅运行本地规则检查';
  }
  return json(res, 200, { issues: rules.issues, summary: rules.summary, checked_at: rules.checked_at, ...aiPart });
});

on('POST', '/api/events/:id/check/fix', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const b = await readBody(req);
  if (b.type === 'trim_budget') {
    const cap = Number(ev.budget_total) || 0;
    const items = getBudget(ev.id);
    const total = budgetTotal(items);
    if (!(cap > 0) || total <= cap) return json(res, 400, { error: '预算没有超出上限，无需调整' });
    const trimmed = trimBudgetToCap(items, cap);
    const newTotal = budgetTotal(trimmed);
    const fresh = getEvent(db, ev.id);
    saveBudget(fresh, trimmed);
    audit(db, ev.id, '一键压预算', `按比例缩小单价，预算 ${yuan(total)} → ${yuan(newTotal)} 元（上限 ${yuan(cap)} 元）`);
    return json(res, 200, fullEvent(getEvent(db, ev.id), req));
  }
  return json(res, 400, { error: '不支持的修复类型' });
});

// ── 流式 AI 对话（SSE，带两个只读工具） ──
on('POST', '/api/events/:id/ai/chat', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const b = await readBody(req, 64 * 1024);
  if (demoMode) return json(res, 400, { error: '演示模式下已关闭实时对话；到工作台关闭演示模式后再试' });
  const st = aiStatus();
  if (!st.enabled) return json(res, 400, { error: 'AI 未启用，暂时无法对话' });
  if (!aiGuard(res, ev.id)) return;
  const messages = (Array.isArray(b.messages) ? b.messages : [])
    .slice(-12)
    .map((m) => ({ role: m?.role === 'assistant' ? 'assistant' : 'user', content: str(m?.content, 4000) }))
    .filter((m) => m.content);
  if (!messages.length) return json(res, 400, { error: '请先说点什么' });

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (obj) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`);
  };
  try {
    const s = wrapStats(db, ev);
    const ctx = {
      plan: parseJson(ev.plan_json, {}) || {},
      checks: checkEvent(ev),
      stats: {
        status: ev.status,
        capacity: ev.capacity,
        reg_people: s.reg_people,
        checked_people: s.checked_people,
        budget_sum: budgetTotal(getBudget(ev.id)),
        budget_cap: ev.budget_total,
        reminders_sent: s.reminders_sent,
        reminders_total: s.reminders_total,
      },
    };
    await aiChatStream(ev, messages, (delta) => send({ delta }), ctx, (name, note) => send({ tool: note }));
    audit(db, ev.id, 'AI 对话', `流式回复，${messages.length} 条上下文`);
    send({ done: true });
  } catch (e) {
    send({ error: e.message || 'AI 回复失败' });
  }
  res.end();
});

// ── 管理端：活动 ──
on('GET', '/api/events', (req, res) => {
  const list = listEvents(db).map((ev) => {
    const s = wrapStats(db, ev);
    return {
      id: ev.id,
      slug: ev.slug,
      title: ev.title,
      date: ev.date,
      start_time: ev.start_time,
      end_time: ev.end_time,
      venue: ev.venue,
      capacity: ev.capacity,
      status: ev.status,
      type_name: TYPE_NAMES[ev.activity_type] || '',
      reg_people: s.reg_people,
      checked_people: s.checked_people,
      reminders_scheduled: s.reminders_scheduled,
      purged: s.purged,
      updated_at: ev.updated_at,
    };
  });
  return json(res, 200, list);
});

/** 新建活动记录（不生成策划案） */
function insertEvent(b) {
  const title = str(b.title, 60);
  const id = uid('ev');
  const now = nowCN();
  const today = now.slice(0, 10);
  const ev = {
    id,
    slug: `${slugifyAscii(title, 'event')}-${id.slice(-6)}`,
    title,
    subtitle: str(b.subtitle, 120),
    activity_type: detectType(title, b.activity_type),
    date: isDate(b.date) ? b.date : addDays(today, 7),
    start_time: isTime(b.start_time) ? b.start_time : '14:00',
    end_time: isTime(b.end_time) ? b.end_time : '16:30',
    venue: str(b.venue, 80),
    address: str(b.address, 120),
    capacity: clampInt(b.capacity, 1, 500, 30),
    budget_total: Number(b.budget_total) || 0,
    audience: str(b.audience, 80),
    organizer: str(b.organizer, 60) || '江岸区墨以文化',
    host: str(b.host, 60),
    contact: str(b.contact, 80),
    fee: str(b.fee, 40) || '免费参加',
    status: 'draft',
    created_at: now,
    updated_at: now,
  };
  const cols = Object.keys(ev);
  db.prepare(`INSERT INTO events (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => ev[c]));
  audit(db, id, '创建活动', `「${title}」`);
  return getEvent(db, id);
}

// ───────────────────────── 一键导入：AI 识别 → 建活动 → 自动生成策划案、预算、文案 ─────────────────────────
on('POST', '/api/import', async (req, res) => {
  let b;
  try {
    b = await readBody(req, 14 * 1024 * 1024);
  } catch (e) {
    return json(res, 400, { error: e.message });
  }
  const filename = str(b.filename, 120) || '导入文件';
  const b64 = String(b.data_base64 || '').replace(/^data:[^,]+,/, '');
  if (!b64) return json(res, 400, { error: '没有收到文件' });
  const ext = extOf(filename);
  if (!ACCEPT_EXTS.includes(ext)) {
    return json(res, 400, { error: `暂不支持 ${ext || '该'} 格式，请用 txt / md / docx / xlsx / csv / json / html 或图片（jpg / png / webp / gif）` });
  }
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) return json(res, 400, { error: '文件是空的' });
  if (buf.length > MAX_FILE_BYTES) return json(res, 400, { error: '文件超过 8 MB，请精简后再导入' });
  if (isImage(filename) && !apiEnabledForImport()) return json(res, 400, { error: '图片需要 AI 识别，当前 AI 未启用；请改用文字文档或手动填写' });

  let rec;
  try {
    rec = await aiImport(filename, buf, nowCN().slice(0, 10));
  } catch (e) {
    return json(res, 400, { error: e.message });
  }
  const fields = rec.fields;
  if (!fields.title) fields.title = str(filename.replace(/\.[^.]+$/, ''), 30) || '导入的活动';

  // 1）建活动
  let ev = insertEvent(fields);
  audit(db, ev.id, '导入文件', `「${filename}」识别为「${ev.title}」，${rec.source === 'ai' ? 'AI 识别' : '本地规则识别'}${rec.ms ? `，耗时 ${(rec.ms / 1000).toFixed(1)} 秒` : ''}${rec.note ? `，${rec.note}` : ''}`);

  // 2）自动打理：策划案 + 预算（演示模式下不联网，用模板）
  const p = demoMode ? templatePlan(ev) : await aiPlan(ev);
  p.plan.budget_note = budgetNote(ev, p.budget_total);
  updateEvent(db, ev.id, { activity_type: p.plan.type_key || ev.activity_type, plan_json: JSON.stringify(p.plan), updated_at: nowCN() });
  saveBudget(getEvent(db, ev.id), p.budget);
  if (p.source === 'ai') saveSnap(ev.id, 'plan', '', p);
  aiAudit(ev.id, 'AI 策划案草稿', p);
  ev = getEvent(db, ev.id);

  // 3）自动打理：宣传文案
  const c = demoMode ? templateCopy(ev, req, p.plan) : await aiCopy(ev, p.plan, eventLink(req, ev));
  updateEvent(db, ev.id, { copy_json: JSON.stringify(c.copy), updated_at: nowCN() });
  if (c.source === 'ai') saveSnap(ev.id, 'copy', '', c);
  aiAudit(ev.id, 'AI 文案草稿', c);

  ev = getEvent(db, ev.id);
  return json(res, 200, {
    ok: true,
    event: fullEvent(ev, req),
    recognize: { filename, kind: rec.kind, chars: rec.chars || 0, source: rec.source, note: rec.note || '', ms: rec.ms || 0, usage: rec.usage || {} },
    plan_source: p.source,
    copy_source: c.source,
  });
});

/** AI 是否可用（导入图片前检查，复用 aiStatus 的判断） */
function apiEnabledForImport() {
  const s = aiStatus();
  return s.enabled && !demoMode;
}

on('POST', '/api/events', async (req, res) => {
  const b = await readBody(req);
  if (!str(b.title, 60)) return json(res, 400, { error: '请填写活动主题' });
  const fresh = b.generate === false ? insertEvent(b) : regenerate(insertEvent(b), req);
  return json(res, 201, fullEvent(fresh, req));
});

on('GET', '/api/events/:id', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  return json(res, 200, fullEvent(ev, req));
});

on('PATCH', '/api/events/:id', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const b = await readBody(req);
  const patch = {};
  if (b.title !== undefined) {
    const t = str(b.title, 60);
    if (!t) return json(res, 400, { error: '活动主题不能为空' });
    patch.title = t;
  }
  for (const k of ['subtitle', 'venue', 'address', 'audience', 'organizer', 'host', 'contact', 'fee']) {
    if (b[k] !== undefined) patch[k] = str(b[k], k === 'subtitle' || k === 'address' ? 120 : 80);
  }
  if (b.date !== undefined && isDate(b.date)) patch.date = b.date;
  if (b.start_time !== undefined && isTime(b.start_time)) patch.start_time = b.start_time;
  if (b.end_time !== undefined && isTime(b.end_time)) patch.end_time = b.end_time;
  if (b.capacity !== undefined) patch.capacity = clampInt(b.capacity, 1, 500, ev.capacity);
  if (b.budget_total !== undefined) patch.budget_total = Number(b.budget_total) || 0;
  if (b.activity_type !== undefined && TYPE_NAMES[b.activity_type]) patch.activity_type = b.activity_type;
  patch.updated_at = nowCN();
  updateEvent(db, ev.id, patch);
  const fresh = getEvent(db, ev.id);
  if (fresh.status === 'published') buildReminders(db, fresh);
  const total = saveBudget(fresh, getBudget(fresh.id));
  audit(db, ev.id, '修改活动信息', `预算预估 ${yuan(total)} 元`);
  return json(res, 200, fullEvent(getEvent(db, ev.id), req));
});

on('DELETE', '/api/events/:id', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  for (const t of ['budget_items', 'registrations', 'reminders', 'outbox', 'audit']) {
    db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).run(ev.id);
  }
  db.prepare('DELETE FROM events WHERE id = ?').run(ev.id);
  return json(res, 200, { ok: true });
});

// ── 管理端：生成与编辑 ──
on('POST', '/api/events/:id/generate/plan', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  return json(res, 200, fullEvent(regenerate(ev, req), req));
});

on('POST', '/api/events/:id/generate/copy', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const plan = parseJson(ev.plan_json, null) || generatePlan(ev);
  const copy = generateCopy(ev, plan, eventLink(req, ev));
  updateEvent(db, ev.id, { copy_json: JSON.stringify(copy), updated_at: nowCN() });
  audit(db, ev.id, '生成宣传文案', '公众号 / 朋友圈 / 小红书 / 社群 / 短信 / 邀请函');
  return json(res, 200, fullEvent(getEvent(db, ev.id), req));
});

on('PUT', '/api/events/:id/plan', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const b = await readBody(req);
  if (!b.plan || typeof b.plan !== 'object') return json(res, 400, { error: '缺少策划案内容' });
  if (Array.isArray(b.sections)) {
    // 分块采纳：只覆盖勾选的分区；'budget' 同时采纳预算明细
    const cur = parseJson(ev.plan_json, {}) || {};
    for (const k of b.sections) {
      if (k === 'budget') continue;
      if (k in b.plan) cur[k] = b.plan[k];
    }
    updateEvent(db, ev.id, { plan_json: JSON.stringify(cur), updated_at: nowCN() });
    const fresh = getEvent(db, ev.id);
    if (b.sections.includes('budget') && Array.isArray(b.budget)) saveBudget(fresh, b.budget);
    const labels = Array.isArray(b.labels) && b.labels.length ? b.labels.join('、') : `${b.sections.length} 项`;
    const total = budgetTotal(getBudget(ev.id));
    audit(db, ev.id, '采纳 AI 策划案草稿', `分块采纳：${labels}，预算合计 ${yuan(total)} 元`);
    return json(res, 200, fullEvent(getEvent(db, ev.id), req));
  }
  updateEvent(db, ev.id, { plan_json: JSON.stringify(b.plan), updated_at: nowCN() });
  audit(db, ev.id, '保存策划案', '人工编辑');
  return json(res, 200, fullEvent(getEvent(db, ev.id), req));
});

on('PUT', '/api/events/:id/copy', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const b = await readBody(req);
  if (!b.copy || typeof b.copy !== 'object') return json(res, 400, { error: '缺少文案内容' });
  if (Array.isArray(b.sections)) {
    // 分块采纳：只覆盖勾选的渠道
    const cur = parseJson(ev.copy_json, {}) || {};
    for (const k of b.sections) if (k in b.copy) cur[k] = b.copy[k];
    updateEvent(db, ev.id, { copy_json: JSON.stringify(cur), updated_at: nowCN() });
    const labels = Array.isArray(b.labels) && b.labels.length ? b.labels.join('、') : `${b.sections.length} 个渠道`;
    audit(db, ev.id, '采纳 AI 文案草稿', `分块采纳：${labels}`);
    return json(res, 200, fullEvent(getEvent(db, ev.id), req));
  }
  updateEvent(db, ev.id, { copy_json: JSON.stringify(b.copy), updated_at: nowCN() });
  audit(db, ev.id, '保存宣传文案', '人工编辑');
  return json(res, 200, fullEvent(getEvent(db, ev.id), req));
});

on('PUT', '/api/events/:id/budget', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const b = await readBody(req);
  if (!Array.isArray(b.items)) return json(res, 400, { error: '缺少预算明细' });
  const total = saveBudget(ev, b.items);
  audit(db, ev.id, '保存预算', `共 ${b.items.length} 项，合计 ${yuan(total)} 元`);
  return json(res, 200, fullEvent(getEvent(db, ev.id), req));
});

// ── 管理端：发布与提醒 ──
on('POST', '/api/events/:id/publish', (req, res, p) => {
  let ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  if (!ev.plan_json) ev = regenerate(ev, req);
  if (!ev.slug) updateEvent(db, ev.id, { slug: `${slugifyAscii(ev.title, 'event')}-${ev.id.slice(-6)}` });
  const now = nowCN();
  updateEvent(db, ev.id, { status: 'published', published_at: now, updated_at: now });
  ev = getEvent(db, ev.id);
  buildReminders(db, ev);
  audit(db, ev.id, '发布活动', '开放报名并生成自动提醒');
  return json(res, 200, fullEvent(getEvent(db, ev.id), req));
});

on('POST', '/api/events/:id/reminders/build', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  buildReminders(db, ev);
  audit(db, ev.id, '生成提醒规则', '按活动日期重算未发送提醒');
  return json(res, 200, fullEvent(getEvent(db, ev.id), req));
});

on('POST', '/api/events/:id/reminders/run', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const now = ev.sim_now || nowCN();
  const r = runDue(db, ev, now, eventLink(req, ev));
  if (r.due) audit(db, ev.id, '自动提醒', `到点发送 ${r.due} 条提醒，覆盖 ${r.sent} 人次`, now);
  return json(res, 200, { ...r, now, event: fullEvent(getEvent(db, ev.id), req) });
});

on('POST', '/api/events/:id/reminders/:rid/send', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const rem = db.prepare('SELECT * FROM reminders WHERE id = ? AND event_id = ?').get(p.rid, ev.id);
  if (!rem) return json(res, 404, { error: '提醒不存在' });
  const now = ev.sim_now || nowCN();
  const sent = sendReminder(db, ev, rem, now, eventLink(req, ev));
  audit(db, ev.id, '手动发送提醒', `${rem.label}，覆盖 ${sent} 人次`, now);
  return json(res, 200, { sent, event: fullEvent(getEvent(db, ev.id), req) });
});

on('POST', '/api/events/:id/sim', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const b = await readBody(req);
  const sim = normalizeSim(b.sim_now);
  if (sim === null) return json(res, 400, { error: '时间格式应为 2026-12-25T19:30' });
  updateEvent(db, ev.id, { sim_now: sim, updated_at: nowCN() });
  const fresh = getEvent(db, ev.id);
  const now = fresh.sim_now || nowCN();
  const r = runDue(db, fresh, now, eventLink(req, fresh));
  audit(db, fresh.id, sim ? '模拟时间' : '恢复真实时间', sim ? `模拟到 ${isoToCN(sim)}，触发 ${r.due} 条提醒` : '按系统时间执行', now);
  return json(res, 200, { ...r, now, event: fullEvent(getEvent(db, fresh.id), req) });
});

// ── 管理端：报名、发件箱、审计 ──
on('GET', '/api/events/:id/registrations', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const rows = db
    .prepare('SELECT * FROM registrations WHERE event_id = ? ORDER BY created_at DESC')
    .all(ev.id)
    .map((r) => ({ ...r, phone: maskPhone(r.phone), phone_raw: undefined }));
  return json(res, 200, rows);
});

on('GET', '/api/events/:id/registrations.csv', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const rows = [['票号', '姓名', '手机号', '人数', '渠道', '状态', '报名时间', '签到时间', '备注']];
  db.prepare('SELECT * FROM registrations WHERE event_id = ? ORDER BY created_at').all(ev.id).forEach((r) => {
    rows.push([
      r.ticket,
      r.name,
      maskPhone(r.phone),
      r.people,
      r.channel,
      r.status === 'cancelled' ? '已取消' : '已报名',
      isoToCN(r.created_at),
      r.checked_in_at ? isoToCN(r.checked_in_at) : '',
      r.note,
    ]);
  });
  audit(db, ev.id, '导出报名表', `导出 ${rows.length - 1} 条，手机号按掩码导出`);
  return send(res, 200, toCsv(rows), 'text/csv; charset=utf-8', `报名表_${ev.slug}.csv`);
});

on('GET', '/api/events/:id/outbox', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  return json(res, 200, db.prepare('SELECT * FROM outbox WHERE event_id = ? ORDER BY created_at DESC LIMIT 300').all(ev.id));
});

on('GET', '/api/events/:id/audit', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  return json(res, 200, db.prepare('SELECT * FROM audit WHERE event_id = ? ORDER BY created_at DESC LIMIT 100').all(ev.id));
});

// ── 管理端：小结与清除 ──
on('PUT', '/api/events/:id/wrap', async (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const b = await readBody(req);
  const wrap = {
    summary: str(b.summary, 300),
    highlights: str(b.highlights, 2000),
    issues: str(b.issues, 2000),
    next: str(b.next, 2000),
    feedback: str(b.feedback, 2000),
    updated_at: nowCN(),
  };
  updateEvent(db, ev.id, { wrap_json: JSON.stringify(wrap), updated_at: nowCN() });
  audit(db, ev.id, '保存活动小结', '人工填写');
  return json(res, 200, fullEvent(getEvent(db, ev.id), req));
});

on('POST', '/api/events/:id/purge', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  if (ev.purged_at) return json(res, 400, { error: '报名信息已清除' });
  const n = db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE event_id = ?').get(ev.id).n;
  const now = nowCN();
  db.prepare("UPDATE registrations SET name = '（已清除）', phone = '', note = '' WHERE event_id = ?").run(ev.id);
  updateEvent(db, ev.id, { purged_at: now, updated_at: now });
  audit(db, ev.id, '清除报名信息', `清除 ${n} 条报名的姓名、手机号与备注，仅保留票号与统计`);
  return json(res, 200, fullEvent(getEvent(db, ev.id), req));
});

// ── 管理端：导出 ──
on('GET', '/api/events/:id/plan.md', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const plan = parseJson(ev.plan_json, null);
  if (!plan) return json(res, 400, { error: '尚未生成策划案' });
  return send(res, 200, renderPlanMd(ev, plan, getBudget(ev.id)), 'text/markdown; charset=utf-8', `策划案_${ev.slug}.md`);
});

on('GET', '/api/events/:id/copy.txt', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  const copy = parseJson(ev.copy_json, null);
  if (!copy) return json(res, 400, { error: '尚未生成文案' });
  return send(res, 200, renderCopyTxt(ev, copy), 'text/plain; charset=utf-8', `宣传文案_${ev.slug}.txt`);
});

on('GET', '/api/events/:id/wrap.md', (req, res, p) => {
  const ev = getEvent(db, p.id);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  return send(res, 200, renderWrapMd(ev, parseJson(ev.wrap_json, {}), wrapStats(db, ev)), 'text/markdown; charset=utf-8', `活动小结_${ev.slug}.md`);
});

// ── 签到核销 ──
const findByTicket = (ticket) => db.prepare('SELECT * FROM registrations WHERE ticket = ?').get(String(ticket || '').trim().toUpperCase());
const regPublic = (r) => ({ ticket: r.ticket, name: r.name, phone: maskPhone(r.phone), people: r.people, channel: r.channel, status: r.status, checked_in_at: r.checked_in_at });

on('GET', '/api/checkin', (req, res, params, url) => {
  const r = findByTicket(url.searchParams.get('ticket'));
  if (!r) return json(res, 404, { error: '票号不存在' });
  const ev = getEvent(db, r.event_id);
  return json(res, 200, { ...regPublic(r), event: { id: ev.id, title: ev.title, date: ev.date, start_time: ev.start_time, venue: ev.venue } });
});

on('POST', '/api/checkin', async (req, res) => {
  const b = await readBody(req);
  const r = findByTicket(b.ticket);
  if (!r) return json(res, 404, { error: '票号不存在' });
  if (r.status === 'cancelled') return json(res, 400, { error: '该报名已取消' });
  const ev = getEvent(db, r.event_id);
  if (r.checked_in_at) return json(res, 200, { ok: true, already: true, ...regPublic(r), event: { title: ev.title } });
  const now = nowCN();
  db.prepare('UPDATE registrations SET checked_in_at = ? WHERE id = ?').run(now, r.id);
  audit(db, ev.id, '签到核销', `票号 ${r.ticket}，${r.people} 人`);
  return json(res, 200, { ok: true, ...regPublic({ ...r, checked_in_at: now }), event: { title: ev.title } });
});

// ── 公开报名 ──
on('GET', '/api/public/:slug', (req, res, p) => {
  const ev = getEventBySlug(db, p.slug);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  return json(res, 200, publicEvent(ev));
});

on('POST', '/api/public/:slug/register', async (req, res, p) => {
  const ev = getEventBySlug(db, p.slug);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  if (ev.status !== 'published') return json(res, 400, { error: '该活动尚未开放报名' });
  if (ev.purged_at) return json(res, 400, { error: '活动已结束，报名信息已按约定清除' });
  if (ev.date < nowCN().slice(0, 10)) return json(res, 400, { error: '活动已结束，报名已截止' });
  const b = await readBody(req);
  const name = str(b.name, 20);
  const phone = String(b.phone || '').replace(/[\s-]/g, '');
  const people = clampInt(b.people, 1, 5, 1);
  const channel = CHANNELS.includes(b.channel) ? b.channel : '其他';
  const note = str(b.note, 200);
  if (!name) return json(res, 400, { error: '请填写姓名' });
  if (!/^1[3-9]\d{9}$/.test(phone)) return json(res, 400, { error: '请填写有效的 11 位手机号' });
  if (b.consent !== true && b.consent !== 'true' && b.consent !== 1) {
    return json(res, 400, { error: '请先勾选同意「报名信息仅用于本次活动」' });
  }
  const dup = db
    .prepare("SELECT * FROM registrations WHERE event_id = ? AND phone = ? AND status != 'cancelled'")
    .get(ev.id, phone);
  if (dup) {
    return json(res, 200, { ok: true, duplicate: true, ticket: dup.ticket, name: dup.name, people: dup.people });
  }
  const used = db
    .prepare("SELECT COALESCE(SUM(people),0) AS n FROM registrations WHERE event_id = ? AND status != 'cancelled'")
    .get(ev.id).n;
  const cap = Number(ev.capacity) || 0;
  if (used + people > cap) return json(res, 400, { error: `名额不足，剩余 ${Math.max(0, cap - used)} 人` });
  const now = nowCN();
  const reg = {
    id: uid('reg'),
    event_id: ev.id,
    name,
    phone,
    people,
    channel,
    note,
    consent: 1,
    consent_at: now,
    ticket: ticketCode(),
    status: 'confirmed',
    created_at: now,
    checked_in_at: '',
  };
  const cols = Object.keys(reg);
  db.prepare(`INSERT INTO registrations (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => reg[c]));
  sendConfirm(db, ev, reg, now, eventLink(req, ev));
  audit(db, ev.id, '报名', `${maskPhone(phone)} 报名 ${people} 人，票号 ${reg.ticket}`, now);
  return json(res, 200, { ok: true, ticket: reg.ticket, name, people });
});

on('POST', '/api/public/:slug/cancel', async (req, res, p) => {
  const ev = getEventBySlug(db, p.slug);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  if (ev.purged_at) return json(res, 400, { error: '报名信息已清除，无法在线取消' });
  const b = await readBody(req);
  const ticket = String(b.ticket || '').trim().toUpperCase();
  const phone = String(b.phone || '').replace(/[\s-]/g, '');
  const r = db.prepare('SELECT * FROM registrations WHERE event_id = ? AND ticket = ?').get(ev.id, ticket);
  if (!r || r.phone !== phone) return json(res, 404, { error: '票号与手机号不匹配' });
  if (r.status === 'cancelled') return json(res, 200, { ok: true, already: true });
  db.prepare("UPDATE registrations SET status = 'cancelled' WHERE id = ?").run(r.id);
  audit(db, ev.id, '取消报名', `票号 ${r.ticket}，释放 ${r.people} 个名额`);
  return json(res, 200, { ok: true });
});

on('GET', '/api/public/:slug/ics', (req, res, p) => {
  const ev = getEventBySlug(db, p.slug);
  if (!ev) return json(res, 404, { error: '活动不存在' });
  return send(res, 200, eventIcs(ev, eventLink(req, ev)), 'text/calendar; charset=utf-8', `${ev.slug}.ics`);
});

// ───────────────────────── 静态文件 ─────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

async function serveStatic(req, res, pathname) {
  let p = decodeURIComponent(pathname);
  if (p === '/') p = '/index.html';
  if (p === '/checkin' || p === '/checkin/') p = '/checkin.html';
  if (/^\/e\/[^/]+\/?$/.test(p)) p = '/rsvp.html';
  const file = normalize(join(PUBLIC, p));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + sep)) return json(res, 403, { error: 'forbidden' });
  try {
    const buf = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch {
    json(res, 404, { error: 'not found' });
  }
}

// ───────────────────────── 服务 ─────────────────────────
const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        if (!url.pathname.startsWith('/api/public/') && !isAdmin(req, url)) {
          return json(res, 401, { error: '需要管理口令' });
        }
        return await r.handler(req, res, params, url);
      }
      return json(res, 404, { error: '接口不存在' });
    }
    await serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error('[error]', e);
    if (!res.headersSent) json(res, 500, { error: e.message || '服务器错误' });
  }
});

// 自动提醒：每 10 秒检查一次到期提醒（设置了模拟时间的活动按模拟时间执行）
setInterval(() => {
  try {
    const now = nowCN();
    const list = db.prepare("SELECT * FROM events WHERE status = 'published' AND purged_at = ''").all();
    for (const ev of list) {
      const cur = ev.sim_now || now;
      const r = runDue(db, ev, cur, localLink(ev));
      if (r.due) audit(db, ev.id, '自动提醒', `到点发送 ${r.due} 条提醒，覆盖 ${r.sent} 人次`, cur);
    }
  } catch (e) {
    console.error('[tick]', e.message);
  }
}, TICK_MS).unref?.();

server.listen(PORT, () => {
  console.log(`江岸集事已启动：${BASE_URL || `http://localhost:${PORT}`}`);
  console.log(`数据库：${DB_PATH}`);
});
