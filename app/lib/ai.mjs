// 江岸集事 · AI 助手
// 通过 DeepSeek 的 OpenAI 兼容接口生成草稿；任何失败都回退到规则模板，保证现场可用。
// 隐私约束：只把活动信息发给模型，报名人姓名、手机号、备注永不进入请求体。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { dateLabel, nowCN, uid } from './util.mjs';
import { generatePlan, buildBudget, budgetTotal, budgetNote, TYPE_NAMES } from './plan.mjs';
import { generateCopy } from './copy.mjs';
import { extOf, isImage, imageMime, extractText } from './doc.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const ENABLED = process.env.AI_ENABLED !== '0';
const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 45000;

function readEnvFile(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

let cachedKey = '';
/** 密钥读取顺序：环境变量 → 项目 .env → 用户目录 .jiangan-jishi/ai.env */
export function apiKey() {
  if (cachedKey) return cachedKey;
  const local = readEnvFile(join(ROOT, '.env'));
  const home = readEnvFile(join(homedir(), '.jiangan-jishi', 'ai.env'));
  cachedKey = process.env.DEEPSEEK_API_KEY || local.DEEPSEEK_API_KEY || home.DEEPSEEK_API_KEY || '';
  return cachedKey;
}

export function aiStatus() {
  const configured = !!apiKey();
  return { enabled: ENABLED && configured, configured, model: MODEL, base_url: BASE, timeout_ms: TIMEOUT_MS };
}

// ───────────────────────── 调用 ─────────────────────────
function parseJson(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('返回内容不是 JSON');
  const raw = s.slice(a, b + 1);
  try {
    return JSON.parse(raw);
  } catch (e) {
    // 排查用：设置 AI_DEBUG_DIR 后把原始返回写到该目录
    const dir = process.env.AI_DEBUG_DIR;
    if (dir) {
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `ai-raw-${Date.now()}.txt`), `${e.message}\n---\n${s}`);
      } catch {
        /* 调试输出失败不影响主流程 */
      }
    }
    throw e;
  }
}

/** 修补常见的 JSON 毛病：控制字符、尾随逗号、字符串里没转义的引号 */
export function repairJson(input) {
  let s = String(input).replace(/[\u0000-\u001F]/g, ' ');
  s = s.replace(/,\s*([}\]])/g, '$1');
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (!inStr) {
      out += ch;
      if (ch === '"') inStr = true;
      continue;
    }
    if (esc) {
      out += ch;
      esc = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      esc = true;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      const next = s[j];
      if (next === undefined || ',}]:'.includes(next)) {
        out += ch;
        inStr = false;
      } else {
        out += '\\"';
      }
      continue;
    }
    out += ch;
  }
  return out;
}

async function callOnce({ system, user, maxTokens, temperature }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        response_format: { type: 'json_object' },
        max_tokens: maxTokens,
        temperature,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const err = new Error(`接口返回 ${res.status}${detail ? `：${detail.slice(0, 160)}` : ''}`);
      err.retryable = res.status === 429 || res.status >= 500;
      throw err;
    }
    const data = await res.json();
    return { content: data.choices?.[0]?.message?.content || '', usage: data.usage || {}, ms: Date.now() - started };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('AI 响应超时');
    if (e instanceof TypeError) {
      const err = new Error('网络不可达');
      err.retryable = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const FIX_SYSTEM = '你是 JSON 修复助手。用户给出一段不合法的 JSON，你只输出修复后的 JSON 对象，保持内容与字段不变，不要补充解释。';

/** 调模型并拿到 JSON：解析失败先本地修补，再让模型自己修一次，最后才报错 */
async function ask(system, user, { maxTokens = 2400, temperature = 0.6 } = {}) {
  if (!ENABLED) throw new Error('AI 已关闭');
  if (!apiKey()) throw new Error('未配置密钥');
  let r;
  try {
    r = await callOnce({ system, user, maxTokens, temperature });
  } catch (e) {
    if (!e.retryable) throw e;
    await new Promise((res) => setTimeout(res, 900));
    r = await callOnce({ system, user, maxTokens, temperature });
  }
  if (!r.content.trim()) {
    // 空返回重试一次
    await new Promise((res) => setTimeout(res, 600));
    r = await callOnce({ system, user, maxTokens, temperature });
  }
  try {
    return { data: parseJson(r.content), usage: r.usage, ms: r.ms };
  } catch {
    try {
      return { data: parseJson(repairJson(r.content)), usage: r.usage, ms: r.ms };
    } catch {
      const fixed = await callOnce({
        system: FIX_SYSTEM,
        user: `下面的内容不是合法 JSON，请只输出修复后的 JSON 对象：\n${r.content.slice(0, 12000)}`,
        maxTokens: Math.min(8000, maxTokens + 1000),
        temperature: 0,
      });
      return { data: parseJson(fixed.content), usage: { total_tokens: (r.usage.total_tokens || 0) + (fixed.usage.total_tokens || 0) }, ms: r.ms + fixed.ms };
    }
  }
}

// ───────────────────────── 输入白名单 ─────────────────────────
/** 只有这些活动字段可以进入提示词 */
export function safeEvent(ev) {
  return {
    主题: ev.title,
    副标题: ev.subtitle || '',
    类型: TYPE_NAMES[ev.activity_type] || '文化活动',
    日期: `${ev.date}（${dateLabel(ev.date)}）`,
    开始时间: ev.start_time,
    结束时间: ev.end_time,
    地点: ev.venue || '',
    详细地址: ev.address || '',
    名额: Number(ev.capacity) || 0,
    预算上限: Number(ev.budget_total) || 0,
    目标受众: ev.audience || '',
    主办方: ev.organizer || '',
    费用: ev.fee || '免费参加',
  };
}

const COMMON_RULES = `要求：
1. 只输出一个 JSON 对象，不要输出解释、前后缀或代码块标记。
2. 不编造任何历史事实、人物、机构或地点；地点、主办方、日期等只使用给定信息，不要改写。
3. 语言简洁、具体、可直接执行，不写空话套话。
4. 全部内容使用简体中文。`;

// ───────────────────────── 策划案 ─────────────────────────
const PLAN_SCHEMA = `{
  "summary": "一句话摘要",
  "background": "活动背景，80-150字",
  "goals": ["目标1", "目标2", "目标3"],
  "audience": "目标受众",
  "highlights": ["亮点1", "亮点2", "亮点3"],
  "timeline": [{"time": "14:00–14:20", "dur": 20, "item": "环节名", "detail": "做什么", "owner": "负责角色"}],
  "roles": [{"role": "统筹", "duty": "职责", "count": 1}],
  "materials": ["物料1", "物料2"],
  "risks": [{"risk": "风险", "plan": "应对办法"}],
  "promo": [{"phase": "预热", "when": "12月15日", "action": "动作"}],
  "kpi": [{"name": "指标", "target": "目标值"}],
  "checklist": [{"when": "12月15日", "task": "事项", "done": false}],
  "signup": {"method": "报名方式", "capacity": "20 人（满员即止）", "fee": "免费参加", "deadline": "报名截止"},
  "budget_items": [{"category": "类别", "item": "项目", "spec": "规格", "qty": 1, "unit": "套", "unit_price": 80, "note": "备注"}]
}`;

const PLAN_SYSTEM = `你是文化活动策划助手。请根据活动信息输出一份可执行的活动策划案。
${COMMON_RULES}
5. timeline 4–6 个环节，首尾时间必须落在给定的开始与结束时间之内，dur 为分钟数，主体环节时长最长；owner 只能取 roles 里列出的角色名。
6. roles 必须包含统筹、报名与签到、场地与物料、宣传、摄影记录、主讲 / 带队、现场执行，count 为人数。
7. budget_items 的单价为人民币元，数量与单价为数字；预算上限为 0 表示未设上限，按江岸区小型文化活动的常见水平合理估算单价；给了上限则合计尽量不超过预算上限。
8. promo 与 checklist 的日期写「X月X日」，围绕活动日期往前排。`;

function planUser(ev, instruction) {
  return `活动信息（JSON）：
${JSON.stringify(safeEvent(ev), null, 1)}
${instruction ? `\n用户补充要求：${instruction}\n` : ''}
请严格按下面的 JSON 结构输出（字段名保持一致）：
${PLAN_SCHEMA}`;
}

const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const arr = (v, min = 1) => Array.isArray(v) && v.length >= min;

/** 把模型的输出合并进模板策划案：字段合法才采用，否则保留模板内容 */
export function mergePlan(template, ai) {
  const out = structuredClone(template);
  for (const k of ['summary', 'background', 'audience']) {
    if (typeof ai[k] === 'string' && ai[k].trim()) out[k] = str(ai[k], k === 'background' ? 600 : 300);
  }
  for (const k of ['goals', 'highlights', 'materials']) {
    if (arr(ai[k])) out[k] = ai[k].map((x) => str(x, 120)).filter(Boolean);
  }
  if (arr(ai.timeline, 3)) {
    const rows = ai.timeline
      .map((t) => ({
        time: /^\d{2}:\d{2}\s*[–\-~至]\s*\d{2}:\d{2}$/.test(str(t?.time)) ? str(t.time).replace(/\s*[~\-至]\s*/, '–') : '',
        dur: Math.max(5, Math.round(Number(t?.dur) || 0)),
        item: str(t?.item, 40),
        detail: str(t?.detail, 160),
        owner: str(t?.owner, 30),
      }))
      .filter((t) => t.item);
    if (rows.length >= 3) out.timeline = rows;
  }
  if (arr(ai.roles, 3)) {
    const rows = ai.roles
      .map((r) => ({ role: str(r?.role, 30), duty: str(r?.duty, 160), count: Math.max(1, Math.round(Number(r?.count) || 1)) }))
      .filter((r) => r.role && r.duty);
    if (rows.length >= 3) out.roles = rows;
  }
  if (arr(ai.risks)) {
    const rows = ai.risks.map((r) => ({ risk: str(r?.risk, 40), plan: str(r?.plan, 200) })).filter((r) => r.risk && r.plan);
    if (rows.length) out.risks = rows;
  }
  if (arr(ai.promo)) {
    const rows = ai.promo.map((p) => ({ phase: str(p?.phase, 30), when: str(p?.when, 40), action: str(p?.action, 160) })).filter((p) => p.phase && p.action);
    if (rows.length) out.promo = rows;
  }
  if (arr(ai.kpi)) {
    const rows = ai.kpi.map((k) => ({ name: str(k?.name, 40), target: str(k?.target, 120) })).filter((k) => k.name && k.target);
    if (rows.length) out.kpi = rows;
  }
  if (arr(ai.checklist)) {
    const rows = ai.checklist.map((c) => ({ when: str(c?.when, 40), task: str(c?.task, 160), done: !!c?.done })).filter((c) => c.task);
    if (rows.length) out.checklist = rows;
  }
  if (ai.signup && typeof ai.signup === 'object') {
    for (const k of ['method', 'capacity', 'fee', 'deadline']) {
      if (typeof ai.signup[k] === 'string' && ai.signup[k].trim()) out.signup[k] = str(ai.signup[k], 120);
    }
  }
  out.signup.note = template.signup.note; // 用途说明是红线表述，固定不交给模型
  out.generated_at = nowCN();
  out.source = 'ai';
  return out;
}

export function normalizeBudget(aiItems, fallback) {
  if (!Array.isArray(aiItems) || aiItems.length < 2) return fallback;
  const rows = aiItems
    .map((b, i) => ({
      id: uid('bud'),
      category: str(b?.category, 40) || '其他',
      item: str(b?.item, 60),
      spec: str(b?.spec, 120),
      qty: Math.max(0, Number(b?.qty) || 0),
      unit: str(b?.unit, 10) || '项',
      unit_price: Math.max(0, Number(b?.unit_price) || 0),
      note: str(b?.note, 120),
      sort: i,
    }))
    .filter((b) => b.item);
  // 模型把单价都填成 0 时视为没给出有效预算，改用模板明细
  if (rows.length < 2 || !rows.some((b) => b.unit_price > 0)) return fallback;
  return rows;
}

/** 生成策划案草稿：成功返回 source='ai'，失败回退模板并说明原因 */
export async function aiPlan(ev, instruction = '') {
  const template = generatePlan(ev);
  const tb = buildBudget(ev, template.type_key);
  const fallback = { plan: template, budget: tb.items, budget_total: tb.total, source: 'template', note: '' };
  try {
    const r = await ask(PLAN_SYSTEM, planUser(ev, instruction), { maxTokens: 6000 });
    const plan = mergePlan(template, r.data || {});
    const budget = normalizeBudget(r.data?.budget_items, tb.items);
    plan.budget_note = budgetNote(ev, budgetTotal(budget));
    return { plan, budget, budget_total: budgetTotal(budget), source: 'ai', note: '', usage: r.usage, ms: r.ms };
  } catch (e) {
    return { ...fallback, note: `AI 暂不可用（${e.message}），已用规则模板生成` };
  }
}

// ───────────────────────── 宣传文案 ─────────────────────────
const COPY_SCHEMA = `{
  "wechat": {"titles": ["标题1", "标题2", "标题3"], "body": "公众号正文"},
  "moments": ["朋友圈文案1", "朋友圈文案2"],
  "xhs": {"title": "20字以内标题", "body": "小红书正文", "tags": ["标签1", "标签2"]},
  "group": ["社群文案1", "社群文案2"],
  "sms": ["短信1", "短信2"],
  "invite": "邀请函正文"
}`;

const COPY_SYSTEM = `你是文化活动的宣传文案助手。请根据活动信息输出各渠道宣传文案。
${COMMON_RULES}
5. 公众号正文包含导语、活动信息、报名方式与报名截止时间；朋友圈每条不超过 80 字；小红书标题不超过 20 字；短信每条不超过 70 字。
6. 报名链接只能使用给定链接，原样嵌入，不要改写或缩短。`;

function copyUser(ev, plan, link, instruction, current) {
  const info = safeEvent(ev);
  info.报名链接 = link;
  info.报名截止 = plan?.signup?.deadline || '';
  info.活动亮点 = plan?.highlights || [];
  return `活动信息（JSON）：
${JSON.stringify(info, null, 1)}
${current ? `\n当前文案（JSON）：\n${JSON.stringify(current)}\n` : ''}${instruction ? `\n用户修改要求：${instruction}\n` : ''}
请严格按下面的 JSON 结构输出（字段名保持一致）：
${COPY_SCHEMA}`;
}

/** 文案草稿：没有补充要求时按模板重写，有补充要求时在当前文案上修改 */
export async function aiCopy(ev, plan, link, instruction = '', current = null) {
  const template = generateCopy(ev, plan, link);
  try {
    const r = await ask(COPY_SYSTEM, copyUser(ev, plan, link, instruction, instruction ? current : null), { maxTokens: 4500 });
    const ai = r.data || {};
    const pick = (v, dflt, max = 2000) => (typeof v === 'string' && v.trim() ? str(v, max) : dflt);
    const list = (v, dflt, n, max = 400) => (arr(v, n) ? v.slice(0, n).map((x) => str(x, max)) : dflt);
    const copy = {
      generated_at: nowCN(),
      source: 'ai',
      wechat: {
        titles: list(ai.wechat?.titles, template.wechat.titles, 3, 80),
        body: pick(ai.wechat?.body, template.wechat.body),
      },
      moments: list(ai.moments, template.moments, 2, 200),
      xhs: {
        title: pick(ai.xhs?.title, template.xhs.title, 40),
        body: pick(ai.xhs?.body, template.xhs.body),
        tags: arr(ai.xhs?.tags) ? ai.xhs.tags.map((t) => str(t, 20)).filter(Boolean) : template.xhs.tags,
      },
      group: list(ai.group, template.group, 2, 300),
      sms: list(ai.sms, template.sms, 2, 200),
      invite: pick(ai.invite, template.invite),
    };
    return { copy, source: 'ai', note: '', usage: r.usage, ms: r.ms };
  } catch (e) {
    return { copy: { ...template, source: 'template' }, source: 'template', note: `AI 暂不可用（${e.message}），已用规则模板生成` };
  }
}

// ───────────────────────── 活动小结 ─────────────────────────
const WRAP_SYSTEM = `你是活动复盘助手。请根据活动数据和已有草稿，整理成一页活动小结。
${COMMON_RULES}
5. 只能使用给定的统计数字，不得编造或改动任何数值。
6. highlights 写 2–3 条，issues 写 1–3 条，next 写 1–3 条，每条一行，以「1. 」开头。`;

export async function aiWrap(ev, stats, current = {}) {
  const fallback = {
    summary: current.summary || '',
    highlights: current.highlights || '',
    issues: current.issues || '',
    next: current.next || '',
    feedback: current.feedback || '',
  };
  try {
    const info = safeEvent(ev);
    const r = await ask(
      WRAP_SYSTEM,
      `活动信息（JSON）：\n${JSON.stringify(info, null, 1)}\n\n统计数据（JSON）：\n${JSON.stringify(stats, null, 1)}\n\n已有草稿（JSON）：\n${JSON.stringify(fallback, null, 1)}\n\n请输出 JSON：{"summary": "一句话结论", "highlights": "活动亮点", "issues": "待改进", "next": "下一步", "feedback": "参与者反馈（没有就留空字符串）"}`,
      { maxTokens: 1600 },
    );
    const ai = r.data || {};
    const out = {};
    for (const k of Object.keys(fallback)) out[k] = typeof ai[k] === 'string' && ai[k].trim() ? str(ai[k], 2000) : fallback[k];
    return { wrap: out, source: 'ai', note: '', usage: r.usage, ms: r.ms };
  } catch (e) {
    return { wrap: fallback, source: 'template', note: `AI 暂不可用（${e.message}），保留了原有内容` };
  }
}

// ───────────────────────── 基本信息建议 ─────────────────────────
const FIELDS_SYSTEM = `你是活动策划助手。根据活动主题和已有信息，给出副标题与目标受众建议。
${COMMON_RULES}
5. 只输出 JSON：{"subtitle": "副标题，不超过 30 字", "audience": "目标受众，不超过 30 字"}。不要改动主题、地点、日期等已有信息。`;

export async function aiFields(ev, instruction = '') {
  const fallback = { subtitle: ev.subtitle || '', audience: ev.audience || '' };
  try {
    const r = await ask(FIELDS_SYSTEM, `活动信息（JSON）：\n${JSON.stringify(safeEvent(ev), null, 1)}${instruction ? `\n用户要求：${instruction}` : ''}`, { maxTokens: 400 });
    const ai = r.data || {};
    return {
      fields: {
        subtitle: typeof ai.subtitle === 'string' && ai.subtitle.trim() ? str(ai.subtitle, 60) : fallback.subtitle,
        audience: typeof ai.audience === 'string' && ai.audience.trim() ? str(ai.audience, 60) : fallback.audience,
      },
      source: 'ai',
      note: '',
      usage: r.usage,
      ms: r.ms,
    };
  } catch (e) {
    return { fields: fallback, source: 'template', note: `AI 暂不可用（${e.message}），保留了原有内容` };
  }
}

// ───────────────────────── 一句话解析 ─────────────────────────
const TYPE_KEYS = ['talk', 'workshop', 'walk', 'market', 'exhibit', 'show'];

function cleanFields(f) {
  const out = {};
  if (str(f.title, 60)) out.title = str(f.title, 60);
  if (str(f.subtitle, 120)) out.subtitle = str(f.subtitle, 120);
  if (TYPE_KEYS.includes(f.activity_type)) out.activity_type = f.activity_type;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(f.date || ''))) out.date = f.date;
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(f.start_time || ''))) out.start_time = f.start_time;
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(f.end_time || ''))) out.end_time = f.end_time;
  if (str(f.venue, 80)) out.venue = str(f.venue, 80);
  if (str(f.address, 120)) out.address = str(f.address, 120);
  const cap = parseInt(f.capacity, 10);
  if (cap >= 1 && cap <= 500) out.capacity = cap;
  const budget = Number(f.budget_total);
  if (budget > 0) out.budget_total = budget;
  if (str(f.audience, 80)) out.audience = str(f.audience, 80);
  if (str(f.fee, 40)) out.fee = str(f.fee, 40);
  if (str(f.organizer, 60)) out.organizer = str(f.organizer, 60);
  if (str(f.host, 60)) out.host = str(f.host, 60);
  if (str(f.contact, 80)) out.contact = str(f.contact, 80);
  return out;
}

/** 不联网的兜底解析：用正则从一句话里抠出日期、时间、人数、预算、地点 */
export function parseBriefLocal(text, today) {
  const firstLine = String(text || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '';
  const f = { title: str(firstLine.replace(/^[#\s]+/, ''), 24), activity_type: 'talk' };
  const md = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(text);
  if (md) {
    const y = Number(today.slice(0, 4));
    f.date = `${y}-${String(md[1]).padStart(2, '0')}-${String(md[2]).padStart(2, '0')}`;
  }
  const hour = /(上午|下午|晚上)?\s*(\d{1,2})\s*点/.exec(text);
  if (hour) {
    let h = Number(hour[2]);
    if (/下午|晚上/.test(hour[1] || '') && h < 12) h += 12;
    f.start_time = `${String(Math.min(h, 23)).padStart(2, '0')}:00`;
    f.end_time = `${String(Math.min(h + 2, 23)).padStart(2, '0')}:30`;
  }
  const cap = /(\d{1,3})\s*人/.exec(text);
  if (cap) f.capacity = Number(cap[1]);
  const budget = /(?:预算|经费)\s*(\d{2,6})\s*元?/.exec(text);
  if (budget) f.budget_total = Number(budget[1]);
  const venue = /(?:在|到|去)\s*([^，,。；;]{2,20}?)\s*(?:办|举行|举办|开展|做|组织)/.exec(text);
  if (venue) f.venue = venue[1];
  const lower = text.toLowerCase();
  if (/漫步|导览|走读|老街|巷/.test(lower)) f.activity_type = 'walk';
  else if (/工作坊|手作|手工|体验/.test(lower)) f.activity_type = 'workshop';
  else if (/市集|集市|摆摊/.test(lower)) f.activity_type = 'market';
  else if (/展览|看展/.test(lower)) f.activity_type = 'exhibit';
  else if (/演出|音乐会|放映/.test(lower)) f.activity_type = 'show';
  else if (/读书|分享|讲座|沙龙/.test(lower)) f.activity_type = 'talk';
  return cleanFields(f);
}

/** 一句话 → 活动字段。AI 不可用时用本地正则兜底 */
export async function parseBrief(text, today) {
  const system = `你是活动信息解析助手。把用户的一句话活动描述解析成结构化字段。
${COMMON_RULES}
5. 今天是 ${today}（${dateLabel(today)}）。相对日期（如"本周六""下个月初"）换算成具体日期，格式 YYYY-MM-DD。
6. 没有提到的字段不要编造：地点、地址、受众留空；时间默认 14:00–16:30；人数默认 30；预算默认 0；费用默认"免费参加"。
7. title 提炼用户原话，不超过 20 字；activity_type 只能是 ${TYPE_KEYS.join(' / ')} 之一。
8. 输出 JSON：{"title": "", "subtitle": "", "activity_type": "", "date": "", "start_time": "", "end_time": "", "venue": "", "address": "", "capacity": 0, "budget_total": 0, "audience": "", "fee": ""}`;
  try {
    const r = await ask(system, `用户描述：${text}`, { maxTokens: 600, temperature: 0.2 });
    const fields = cleanFields(r.data || {});
    if (!fields.title) fields.title = str(text, 24);
    return { fields, source: 'ai', note: '', usage: r.usage, ms: r.ms };
  } catch (e) {
    return { fields: parseBriefLocal(text, today), source: 'local', note: `AI 暂不可用（${e.message}），已用本地规则解析，请核对` };
  }
}

// ───────────────────────── 文件导入识别 ─────────────────────────
const IMPORT_SCHEMA = `{"title": "活动名称", "subtitle": "副标题或一句话介绍", "activity_type": "talk / workshop / walk / market / exhibit / show 之一", "date": "YYYY-MM-DD", "start_time": "HH:MM", "end_time": "HH:MM", "venue": "场地名称", "address": "详细地址", "capacity": 30, "budget_total": 0, "audience": "目标受众", "organizer": "主办方", "host": "主讲人或带队人", "contact": "联系方式", "fee": "费用说明"}`;

function importSystem(today) {
  return `你是活动信息提取助手。用户会给你一份活动通知、策划方案、报名表或海报（文字或图片），请把其中的活动信息提取成结构化字段。
${COMMON_RULES}
5. 今天是 ${today}（${dateLabel(today)}）。文档里的相对日期（如"下周六"）换算成具体日期，格式 YYYY-MM-DD。
6. 只提取文档里明确写出的信息，没写的字段留空字符串（数值字段留 0），不要编造地点、主办方、电话号码。
7. title 用文档里的活动名称，原样照抄，不超过 30 字；activity_type 从给定选项里选最接近的一个。
8. 文档写了活动时段（如 14:00–16:30）就分别填 start_time 与 end_time；只写开始时间则结束时间留空。
9. capacity 是名额或人数上限；budget_total 是预算金额（元，只要数字）；organizer 是主办或承办单位。
10. 输出 JSON，字段如下：${IMPORT_SCHEMA}`;
}

/**
 * 一键导入：文本 / Office 文档先提取文字，图片直接交给视觉模型；再由 AI 识别成活动字段。
 * AI 不可用时：文本类走本地正则，图片直接报错说明。
 */
export async function aiImport(filename, buf, today) {
  const ext = extOf(filename);
  let text = '';
  if (!isImage(filename)) {
    text = extractText(filename, buf);
    if (!text) throw new Error('文件里没有可识别的文字');
  }
  const askImport = () => {
    if (isImage(filename)) {
      const dataUrl = `data:${imageMime(filename)};base64,${buf.toString('base64')}`;
      return ask(importSystem(today), [
        { type: 'text', text: `请识别这张图片里的活动信息。文件名：${filename}` },
        { type: 'image_url', image_url: { url: dataUrl } },
      ], { maxTokens: 1200, temperature: 0.1 });
    }
    return ask(importSystem(today), `文件名：${filename}\n\n文档内容：\n${text}`, { maxTokens: 1200, temperature: 0.1 });
  };
  try {
    const r = await askImport();
    const fields = cleanFields(r.data || {});
    if (!fields.title) throw new Error('没识别出活动名称');
    return { fields, chars: text.length, kind: isImage(filename) ? 'image' : ext.replace('.', ''), source: 'ai', note: '', usage: r.usage, ms: r.ms };
  } catch (e) {
    if (isImage(filename)) throw new Error(`图片识别失败（${e.message}）`);
    if (!text) throw new Error(`识别失败（${e.message}）`);
    const fields = parseBriefLocal(text, today);
    return { fields, chars: text.length, kind: ext.replace('.', ''), source: 'local', note: `AI 暂不可用（${e.message}），已用本地规则识别，请核对` };
  }
}

// ───────────────────────── 草稿改动摘要（分块采纳用） ─────────────────────────
const PLAN_SECTIONS = [
  ['summary', '摘要'],
  ['background', '背景'],
  ['goals', '目标'],
  ['highlights', '亮点'],
  ['audience', '受众'],
  ['timeline', '流程'],
  ['roles', '分工'],
  ['materials', '物料'],
  ['risks', '风险'],
  ['promo', '宣传节奏'],
  ['kpi', '效果指标'],
  ['checklist', '执行清单'],
  ['signup', '报名方式'],
];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const countNote = (a, b, unit) => {
  const la = Array.isArray(a) ? a.length : 0;
  const lb = Array.isArray(b) ? b.length : 0;
  return la !== lb ? `${la}→${lb} ${unit}` : '内容有调整';
};
const yuan = (n) => String(Math.round((Number(n) || 0) * 100) / 100);

/** 对比当前策划案 / 预算与 AI 草稿，返回每个分区是否变化 */
export function diffPlan(currentPlan, currentBudget, draftPlan, draftBudget) {
  const changes = [];
  for (const [key, label] of PLAN_SECTIONS) {
    const changed = !same(currentPlan?.[key], draftPlan?.[key]);
    let note = '';
    if (changed) {
      if (key === 'timeline') note = countNote(currentPlan?.timeline, draftPlan?.timeline, '个环节');
      else if (['goals', 'highlights', 'materials', 'roles', 'risks', 'promo', 'kpi', 'checklist'].includes(key)) note = countNote(currentPlan?.[key], draftPlan?.[key], '条');
      else note = '已改写';
    }
    changes.push({ key, label, changed, note });
  }
  const sig = (b) => JSON.stringify((b || []).map((x) => [x.item, x.qty, x.unit, x.unit_price]));
  const budgetChanged = sig(currentBudget) !== sig(draftBudget);
  changes.push({
    key: 'budget',
    label: '预算明细',
    changed: budgetChanged,
    note: budgetChanged ? `${(currentBudget || []).length}→${(draftBudget || []).length} 项，合计 ${yuan(budgetTotal(currentBudget))}→${yuan(budgetTotal(draftBudget))} 元` : '',
  });
  return { changes, changed_count: changes.filter((c) => c.changed).length };
}

const COPY_SECTIONS = [
  ['wechat', '公众号'],
  ['moments', '朋友圈'],
  ['xhs', '小红书'],
  ['group', '社群'],
  ['sms', '短信'],
  ['invite', '邀请函'],
];

export function diffCopy(currentCopy, draftCopy) {
  const changes = [];
  for (const [key, label] of COPY_SECTIONS) {
    const changed = !same(currentCopy?.[key], draftCopy?.[key]);
    changes.push({ key, label, changed, note: changed ? '已改写' : '' });
  }
  return { changes, changed_count: changes.filter((c) => c.changed).length };
}

// ───────────────────────── AI 检查（文字层面的补充建议） ─────────────────────────
const CHECK_SYSTEM = `你是文化活动策划的审校助手。规则引擎已经检查了时间、预算、文案日期、物料数量、清单、提醒等硬性问题；你只负责文字层面的建议：流程安排是否贴合主题、亮点是否具体、风险预案是否可执行、文案口吻是否统一。
要求：
1. 只输出 JSON：{"suggestions":[{"section":"plan|copy|overview","problem":"问题，不超过40字","fix":"具体改法，不超过60字"}]}。
2. 最多 3 条，按重要性排序；不要重复规则引擎已经列出的问题。
3. 只使用给定信息，不编造事实；没有值得说的就给空数组。
4. 使用简体中文。`;

export async function aiCheck(ev, plan, rules, note = '') {
  const fallback = { suggestions: [], source: 'template', note: note || '' };
  try {
    const info = safeEvent(ev);
    const rulesText = rules.issues.slice(0, 12).map((i) => `[${i.level}] ${i.title}：${i.detail}`).join('\n') || '（无）';
    const planBrief = plan
      ? { 摘要: plan.summary, 亮点: plan.highlights, 流程: (plan.timeline || []).map((t) => `${t.time} ${t.item}`), 风险: plan.risks }
      : '（尚未生成策划案）';
    const r = await ask(CHECK_SYSTEM, `活动信息：\n${JSON.stringify(info, null, 1)}\n\n策划案要点：\n${JSON.stringify(planBrief, null, 1)}\n\n规则检查结果：\n${rulesText}`, { maxTokens: 900, temperature: 0.3 });
    const list = Array.isArray(r.data?.suggestions) ? r.data.suggestions : [];
    const suggestions = list
      .slice(0, 3)
      .map((s) => ({ section: ['plan', 'copy', 'overview'].includes(s?.section) ? s.section : 'plan', problem: str(s?.problem, 80), fix: str(s?.fix, 120) }))
      .filter((s) => s.problem && s.fix);
    return { suggestions, source: 'ai', note: '', usage: r.usage, ms: r.ms };
  } catch (e) {
    return { ...fallback, note: `AI 建议暂不可用（${e.message}）` };
  }
}

// ───────────────────────── 多轮流式对话（带只读工具） ─────────────────────────
const CHAT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'run_event_checks',
      description: '对当前活动执行规则体检，返回错误、提醒的数量和问题清单（不含任何个人信息）',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_event_stats',
      description: '获取当前活动的报名人数、名额、签到人数、提醒发送情况（不含任何个人信息）',
      parameters: { type: 'object', properties: {} },
    },
  },
];

function chatSystem(ev, ctx = {}) {
  const info = safeEvent(ev);
  const plan = ctx.plan || {};
  const stats = ctx.stats || {};
  const checks = ctx.checks || {};
  return `你是「江岸集事」的活动助手，正在协助用户打理一场文化活动。可以帮用户写主持词、回答现场问题、解释流程和应急安排。
活动信息（JSON）：
${JSON.stringify(info, null, 1)}
策划案要点：亮点 ${JSON.stringify(plan.highlights || [])}；流程 ${JSON.stringify((plan.timeline || []).map((t) => `${t.time} ${t.item}`))}；风险预案 ${JSON.stringify((plan.risks || []).slice(0, 6))}
统计：名额 ${stats.capacity ?? '-'}，报名 ${stats.reg_people ?? '-'} 人，已签到 ${stats.checked_people ?? '-'} 人，预算预估 ${stats.budget_sum ?? '-'} 元，提醒已发 ${stats.reminders_sent ?? '-'}/${stats.reminders_total ?? '-'}
规则体检：${checks.summary ? `错误 ${checks.summary.errors}、提醒 ${checks.summary.warns}` : '尚未检查'}
要求：
1. 回答简洁、具体、可直接用；主持词按环节分段给，控制在 400 字以内（用户要求更长时除外）。
2. 只使用给定活动信息和常识性建议，不编造地点、人物、机构或历史事实。
3. 不索取、不输出任何报名人的姓名、手机号等个人信息。
4. 需要活动数据或体检结果时，可以调用提供的工具。
5. 全部使用简体中文。`;
}

async function streamOnce(messages, tools, onDelta) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const body = { model: MODEL, messages, stream: true, temperature: 0.5, max_tokens: 1400 };
    if (tools) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`接口返回 ${res.status}${detail ? `：${detail.slice(0, 160)}` : ''}`);
    }
    let buf = '';
    let content = '';
    const toolCalls = [];
    for await (const chunk of res.body) {
      buf += Buffer.from(chunk).toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let j;
        try {
          j = JSON.parse(payload);
        } catch {
          continue;
        }
        const d = j.choices?.[0]?.delta;
        if (!d) continue;
        if (d.content) {
          content += d.content;
          if (onDelta) onDelta(d.content);
        }
        if (Array.isArray(d.tool_calls)) {
          for (const tc of d.tool_calls) {
            const i = tc.index || 0;
            if (!toolCalls[i]) toolCalls[i] = { id: '', type: 'function', function: { name: '', arguments: '' } };
            if (tc.id) toolCalls[i].id = tc.id;
            if (tc.function?.name) toolCalls[i].function.name += tc.function.name;
            if (tc.function?.arguments) toolCalls[i].function.arguments += tc.function.arguments;
          }
        }
      }
    }
    return { content, toolCalls: toolCalls.filter(Boolean) };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('AI 响应超时');
    if (e instanceof TypeError) throw new Error('网络不可达');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function execTool(name, ctx) {
  if (name === 'run_event_checks') {
    const c = ctx.checks || { summary: { errors: 0, warns: 0, infos: 0 }, issues: [] };
    return { summary: c.summary, issues: (c.issues || []).slice(0, 12).map((i) => ({ level: i.level, title: i.title, detail: i.detail })) };
  }
  if (name === 'get_event_stats') return ctx.stats || {};
  return { error: '未知工具' };
}

/**
 * 多轮流式对话。messages: [{role:'user'|'assistant', content}]；onDelta(text) 逐段回调；onTool(name, note) 工具调用提示。
 * 工具只有只读的两个（规则体检、活动统计），不会修改任何数据。
 */
export async function aiChatStream(ev, messages, onDelta, ctx = {}, onTool = null) {
  if (!ENABLED) throw new Error('AI 已关闭');
  if (!apiKey()) throw new Error('未配置密钥');
  const convo = [{ role: 'system', content: chatSystem(ev, ctx) }, ...messages];
  for (let round = 0; round < 4; round++) {
    const withTools = round < 3;
    const r = await streamOnce(convo, withTools ? CHAT_TOOLS : undefined, onDelta);
    if (withTools && r.toolCalls.length) {
      convo.push({ role: 'assistant', content: r.content || '', tool_calls: r.toolCalls });
      for (const tc of r.toolCalls) {
        let args = {};
        try {
          args = JSON.parse(tc.function.arguments || '{}');
        } catch {
          args = {};
        }
        const result = execTool(tc.function.name, ctx);
        convo.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) });
        if (onTool) onTool(tc.function.name, tc.function.name === 'run_event_checks' ? `已体检：${result.summary.errors} 个错误、${result.summary.warns} 个提醒` : '已读取活动统计');
      }
      continue;
    }
    break;
  }
}

// ───────────────────────── AI 生图（海报插画） ─────────────────────────
// 接口：https://llm.markyin.com/v1/images/generations（OpenAI 兼容），模型 qwen-image-3.0-pro。
// 密钥读取顺序：环境变量 IMAGE_API_KEY → 项目 .env → 用户目录 .jiangan-jishi/ai.env → 环境变量 SAIG_API_KEY。
const IMAGE_BASE = (process.env.IMAGE_BASE_URL || 'https://llm.markyin.com/v1').replace(/\/+$/, '');
const IMAGE_MODEL = process.env.IMAGE_MODEL || 'qwen-image-3.0-pro';
const IMAGE_TIMEOUT_MS = Number(process.env.IMAGE_TIMEOUT_MS) || 180000;

let cachedImageKey = '';
export function imageApiKey() {
  if (cachedImageKey) return cachedImageKey;
  const local = readEnvFile(join(ROOT, '.env'));
  const home = readEnvFile(join(homedir(), '.jiangan-jishi', 'ai.env'));
  cachedImageKey = process.env.IMAGE_API_KEY || local.IMAGE_API_KEY || home.IMAGE_API_KEY || process.env.SAIG_API_KEY || '';
  return cachedImageKey;
}

export function imageAiStatus() {
  const configured = !!imageApiKey();
  return { enabled: ENABLED && configured, configured, model: IMAGE_MODEL, base_url: IMAGE_BASE, timeout_ms: IMAGE_TIMEOUT_MS };
}

/** 由活动信息生成海报插画提示词（只要插画，不要文字，方便海报上叠加标题与二维码） */
export function posterImagePrompt(ev) {
  const plan = (() => {
    try {
      return typeof ev.plan_json === 'string' ? JSON.parse(ev.plan_json) : ev.plan || null;
    } catch {
      return null;
    }
  })() || {};
  const highlights = (plan.highlights || []).slice(0, 3).join('；');
  const typeName = TYPE_NAMES[ev.activity_type] || '文化活动';
  return [
    `武汉江岸历史街区风格的节日活动海报插画底图，活动主题：「${ev.title}」`,
    ev.subtitle ? `副标题：${ev.subtitle}` : '',
    `活动类型：${typeName}`,
    ev.venue ? `活动地点：${ev.venue}` : '',
    highlights ? `画面元素：${highlights}` : '',
    '风格：江岸老街人文手绘插画，暖色纸张质感，有节庆氛围，构图上部和下部留出空白以便叠加文字',
    '要求：只画插画与场景，画面中不要出现任何文字、字母、数字、水印、二维码或 logo',
  ].filter(Boolean).join('。');
}

/** 调用 qwen-image-3.0-pro 生成海报插画，返回图片二进制与元信息 */
export async function aiPosterImage(ev, opts = {}) {
  const key = imageApiKey();
  if (!key) throw new Error('未配置 AI 生图密钥（IMAGE_API_KEY）');
  const prompt = (opts.prompt || '').trim() || posterImagePrompt(ev);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(`${IMAGE_BASE}/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: IMAGE_MODEL, prompt, n: 1, stream: false, response_format: 'url' }),
      signal: controller.signal,
    });
    const raw = await res.text();
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(`图片接口返回非 JSON（HTTP ${res.status}）：${raw.slice(0, 100)}`);
    }
    if (!res.ok) throw new Error(data?.error?.message || data?.message || `图片接口 HTTP ${res.status}`);
    const item = (data.data || [])[0] || {};
    let buf = null;
    let mime = 'image/png';
    if (item.url) {
      const ir = await fetch(item.url, { signal: controller.signal });
      if (!ir.ok) throw new Error(`下载生成的图片失败（HTTP ${ir.status}）`);
      buf = Buffer.from(await ir.arrayBuffer());
      mime = ir.headers.get('content-type') || 'image/png';
    } else if (item.b64_json) {
      buf = Buffer.from(item.b64_json, 'base64');
    } else {
      throw new Error('图片接口未返回 url 或 b64_json');
    }
    return { buf, mime, prompt, model: IMAGE_MODEL, ms: Date.now() - started };
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error(`生图超时（>${Math.round(IMAGE_TIMEOUT_MS / 1000)} 秒）`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
