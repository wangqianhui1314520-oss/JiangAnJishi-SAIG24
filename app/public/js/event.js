// 江岸集事 · 单场活动管理页（1.1 版：左侧步骤栏 + 吸底操作条 + AI 抽屉三页签）
import { api, esc, toast, money, dateLabel, cnTime, toLocalInput, copyText, download, qs, drawQr } from './api.js';
import { drawPoster, THEMES, SIZES } from './poster.js';

const $ = (sel) => document.querySelector(sel);
const id = qs('id');
let ev = null;
let tab = qs('tab') || 'overview';
let meta = { types: [] };
let dirty = false;
const posterOpts = { theme: localStorage.getItem('jj_poster_theme') || 'vermilion', size: '9:16', aiBg: localStorage.getItem('jj_poster_ai_bg') === '1' };

// 五步向导：每一步包含一个或两个页面
const STEPS = [
  { key: 'basic', name: '基本信息', pages: ['overview'] },
  { key: 'plan', name: '策划案', pages: ['plan'] },
  { key: 'promo', name: '文案与海报', pages: ['copy', 'poster'] },
  { key: 'signup', name: '发布与报名', pages: ['reg'] },
  { key: 'follow', name: '提醒与小结', pages: ['remind', 'wrap'] },
];
const PAGE_NAMES = { overview: '基本信息', plan: '策划案', copy: '宣传文案', poster: '活动海报', reg: '报名管理', remind: '自动提醒', wrap: '活动小结' };
const PAGE_GUIDE = {
  overview: '填主题、时间、地点和名额，保存后进入下一步。',
  plan: '让 AI 起草或直接改。点文字即可修改，改完保存。',
  copy: '各渠道文案可直接改，点「复制」就能用。',
  poster: '选配色和尺寸，下载 PNG。二维码指向报名页。也可用 AI 生图做海报底图。',
  reg: '发布后报名页开放。手机号在页面与导出中均为掩码。',
  remind: '到点自动发送。「时间模拟」可现场演示。',
  wrap: '填写亮点与待改进，导出小结，按约定清除报名信息。',
};
const PAGE_PREV = { plan: 'overview', copy: 'plan', poster: 'copy', reg: 'poster', remind: 'reg', wrap: 'remind' };
const PAGE_NEXT = { overview: ['plan', '下一步：策划案'], plan: ['copy', '下一步：文案与海报'], copy: ['poster', '下一步：活动海报'], poster: ['reg', '下一步：发布与报名'], reg: ['remind', '下一步：自动提醒'], remind: ['wrap', '下一步：活动小结'] };
const PAGE_SAVE = { overview: true, plan: true, copy: true };
const stepOf = (page) => STEPS.find((s) => s.pages.includes(page))?.key || 'basic';

// AI 助手：每个页面能做什么
const AI_PRESETS = {
  overview: { kind: 'fields', presets: ['帮我想一句副标题', '推荐目标受众'] },
  plan: { kind: 'plan', presets: ['重新生成更紧凑的流程', '把预算压到预算上限以内', '增加一个互动环节'] },
  copy: { kind: 'copy', presets: ['语气更年轻一点', '更正式一点', '缩短一半'] },
  poster: { kind: null, note: '海报页可用 AI 生图（qwen-image-3.0-pro）生成海报底图；也可直接选配色和尺寸下载。' },
  reg: { kind: null, note: '报名数据涉及个人信息，AI 不参与。' },
  remind: { kind: null, note: '提醒按规则自动发送，不需要 AI。' },
  wrap: { kind: 'wrap', presets: ['根据数据生成小结', '润色亮点和待改进'] },
};
const CHAT_PRESETS = ['帮我写一份活动主持词', '活动当天下雨怎么办？', '用 3 句话介绍这场活动', '帮我看看现在有什么风险'];
const AI = {
  open: false,
  tab: 'draft',
  busy: false,
  draft: null,
  error: '',
  status: null,
  snaps: null,
  check: null,
  checkBusy: false,
  checkAi: true,
  chat: { messages: [], streaming: false },
};

function stepDone(key) {
  switch (key) {
    case 'basic':
      return !!(ev.title && ev.date && ev.venue);
    case 'plan':
      return !!ev.plan;
    case 'promo':
      return !!ev.copy;
    case 'signup':
      return ev.status === 'published';
    case 'follow':
      return !!(ev.wrap && (ev.wrap.summary || ev.wrap.highlights)) || (ev.stats.reminders_total > 0 && ev.stats.reminders_scheduled === 0);
    default:
      return false;
  }
}

const statusBadge = () => {
  if (ev.purged_at) return '<span class="badge red">报名信息已清除</span>';
  if (ev.status === 'published') return '<span class="badge ok">已发布 · 开放报名</span>';
  return '<span class="badge warn">草稿</span>';
};

// ───────────────────────── 渲染 ─────────────────────────
function render() {
  $('#title').textContent = ev.title;
  $('#sub').textContent = `${ev.type_name || '文化活动'} · ${dateLabel(ev.date)} ${ev.start_time}–${ev.end_time} · ${ev.venue || '地点待定'}`;
  $('#status').innerHTML = statusBadge();
  $('#publishBtn').style.display = ev.status === 'published' ? 'none' : '';
  $('#rsvpLink').href = ev.public_url;
  $('#steps').innerHTML = STEPS.map((s, i) => {
    const done = stepDone(s.key);
    const on = stepOf(tab) === s.key;
    return `<li class="step ${on ? 'on' : ''} ${done ? 'done' : ''}" data-tab="${s.pages[0]}"><span class="n">${done && !on ? '✓' : i + 1}</span><span class="t">${s.name}</span></li>`;
  }).join('');
  const renderers = { overview: renderOverview, plan: renderPlan, copy: renderCopy, poster: renderPoster, reg: renderReg, remind: renderRemind, wrap: renderWrap };
  $('#panel').innerHTML = pageHead() + renderers[tab]() + stickybar();
  const url = new URL(location.href);
  url.searchParams.set('tab', tab);
  history.replaceState(null, '', url);
  dirty = false;
  afterRender();
  renderAi();
}

function pageHead() {
  const step = STEPS.find((s) => s.key === stepOf(tab));
  const idx = STEPS.indexOf(step) + 1;
  const seg =
    step.pages.length > 1
      ? `<span class="seg">${step.pages.map((p) => `<button class="${p === tab ? 'on' : ''}" data-tab="${p}">${PAGE_NAMES[p]}</button>`).join('')}</span>`
      : '';
  const aiBtn = `<button class="btn sm no-print" data-act="ai-open">AI 助手</button>`;
  return `<div class="page-head">
    <div class="row"><h2>${'①②③④⑤'[idx - 1]} ${PAGE_NAMES[tab]}</h2><span class="grow"></span>${seg}${aiBtn}</div>
    <p class="guide">${PAGE_GUIDE[tab]}</p>
  </div>`;
}

function stickybar() {
  const prev = PAGE_PREV[tab];
  let right;
  if (tab === 'reg' && ev.status !== 'published') right = '<button class="btn primary" data-act="publish">发布活动，开放报名</button>';
  else if (tab === 'wrap') right = '<a class="btn primary" href="/">返回工作台</a>';
  else if (PAGE_NEXT[tab]) right = `<button class="btn primary" data-act="next">${PAGE_NEXT[tab][1]}</button>`;
  else right = '';
  return `<div class="stickybar no-print">
    ${prev ? `<button class="btn" data-act="prev">上一步</button>` : '<span class="btn" style="visibility:hidden">上一步</span>'}
    <span class="save-state on" id="saveState">已保存</span>
    <span class="grow"></span>
    ${PAGE_SAVE[tab] ? '<button class="btn" data-act="save-current">保存</button>' : ''}
    ${right}
  </div>`;
}

function setDirty(v) {
  dirty = v;
  const el = $('#saveState');
  if (el) {
    el.textContent = v ? '● 有未保存改动' : '已保存';
    el.classList.toggle('on', !v);
  }
}

// ───────────────────────── AI 助手（三页签） ─────────────────────────
function renderAi() {
  const cfg = AI_PRESETS[tab];
  $('#aiDrawer').classList.toggle('open', AI.open);
  const st = AI.status;
  $('#aiModel').textContent = st ? (st.demo_mode ? '演示模式 · 不联网' : st.enabled ? `已连接 · ${st.model}` : '未启用 · 使用模板') : '检测中…';
  $('#aiModel').className = `badge ${st?.enabled && !st.demo_mode ? 'ok' : ''}`;
  $('#aiDot').classList.toggle('on', !!st?.enabled);
  document.querySelectorAll('.ai-tab').forEach((el) => el.classList.toggle('on', el.dataset.aiTab === AI.tab));

  if (AI.tab === 'draft') {
    let body;
    if (AI.busy) body = '<div class="skeleton" style="height:72px"></div><div class="skeleton" style="height:160px;margin-top:10px"></div><div class="small muted" style="margin-top:8px">AI 正在起草，约 5–20 秒；也可以继续看页面，不耽误。</div>';
    else if (AI.error) body = `<div class="notice red">${esc(AI.error)}</div>`;
    else if (AI.draft) body = renderDraft();
    else if (cfg.note) body = `<div class="notice">${cfg.note}</div>`;
    else body = '<div class="muted small">点上面的指令，或写下你的要求。AI 只出草稿，勾选要采纳的部分才会写入。</div>';
    const snap = cfg.kind && AI.snaps?.[cfg.kind];
    if (snap && !AI.busy && !AI.draft) {
      body += `<div class="notice" style="margin-top:10px">上次生成：${esc(cnTime(snap.at))}${snap.instruction ? `（${esc(snap.instruction)}）` : ''} <button class="btn sm" style="margin-left:6px" data-act="ai-load-snap" data-kind="${cfg.kind}">载入上次草稿</button></div>`;
    }
    $('#aiBody').innerHTML = body;
    if (cfg.kind) {
      $('#aiFoot').innerHTML = `<div class="ai-presets" id="aiPresets">${cfg.presets.map((p) => `<button class="preset" data-act="ai-preset" data-text="${esc(p)}">${esc(p)}</button>`).join('')}</div>
        <div class="row" style="margin-top:8px"><textarea id="aiText" rows="2" placeholder="写下你的要求，例如：流程更紧凑一点；Ctrl+Enter 发送" class="grow"></textarea><button class="btn primary" id="aiSend" data-act="ai-run" ${AI.busy ? 'disabled' : ''}>生成</button></div>`;
    } else {
      $('#aiFoot').innerHTML = `<div class="small muted" style="padding:4px 2px">${esc(cfg.note || '')}</div>`;
    }
    return;
  }

  if (AI.tab === 'check') {
    let body;
    if (AI.checkBusy) body = '<div class="skeleton" style="height:64px"></div><div class="skeleton" style="height:64px;margin-top:8px"></div><div class="small muted" style="margin-top:8px">正在体检…</div>';
    else if (AI.check) body = renderCheck();
    else body = `<div class="muted small">一键体检：检查流程时间是否重叠或越界、预算是否超支、物料数量是否够、文案日期是否一致、清单是否过期、提醒是否漏发，并给 1–3 条文字层面的 AI 建议。<br /><br />检查只用活动数据，不读取任何报名人信息。</div>`;
    $('#aiBody').innerHTML = body;
    $('#aiFoot').innerHTML = `<div class="row"><button class="btn primary" data-act="check-run" ${AI.checkBusy ? 'disabled' : ''}>${AI.check ? '重新体检' : '运行体检'}</button><label class="small muted inline" style="margin:0"><input type="checkbox" id="checkAi" ${AI.checkAi ? 'checked' : ''} /> 加 AI 建议</label></div>`;
    return;
  }

  // chat
  $('#aiBody').innerHTML = renderChat();
  $('#aiFoot').innerHTML = `<div class="ai-presets">${CHAT_PRESETS.map((p) => `<button class="preset" data-act="chat-preset" data-text="${esc(p)}">${esc(p)}</button>`).join('')}</div>
    <div class="row" style="margin-top:8px"><textarea id="chatText" rows="2" placeholder="问问这场活动的事，例如：帮我写主持词 / 下雨怎么办；Enter 发送" class="grow" ${AI.chat.streaming ? 'disabled' : ''}></textarea><button class="btn primary" id="chatSend" data-act="chat-send" ${AI.chat.streaming ? 'disabled' : ''}>${AI.chat.streaming ? '回复中…' : '发送'}</button></div>`;
  scrollChat();
}

function changeLabel(c, extra = '') {
  return `<span class="diff-tag ${c.changed ? '' : 'same'}">${c.changed ? '有改动' : '无变化'}</span>${c.changed && c.note ? `<span class="small muted">${esc(c.note)}${extra}</span>` : ''}`;
}

function adoptList(diff) {
  if (!diff?.changes?.length) return '';
  const changed = diff.changes.filter((c) => c.changed);
  const same = diff.changes.filter((c) => !c.changed);
  const rows = changed
    .map((c) => `<label><input type="checkbox" data-adopt="${esc(c.key)}" checked /> <b>${esc(c.label)}</b> ${changeLabel(c)}</label>`)
    .join('');
  const sameRow = same.length ? `<div class="diffbar" style="margin:4px 0 0">${same.map((c) => `<span class="diff-tag same">${esc(c.label)} 无变化</span>`).join('')}</div>` : '';
  return `<div class="adopt-list" id="adoptList">${rows || '<span class="small muted">内容和当前一致，没有需要覆盖的地方</span>'}${sameRow}</div>`;
}

function renderDraft() {
  const d = AI.draft;
  const r = d.data;
  const badge = r.from_cache
    ? '<span class="badge warn">演示模式 · 缓存草稿</span>'
    : r.source === 'ai'
      ? '<span class="badge ok">AI 草稿</span>'
      : r.source === 'local'
        ? '<span class="badge warn">本地规则草稿</span>'
        : '<span class="badge warn">模板草稿</span>';
  const metaLine = [r.ms ? `${(r.ms / 1000).toFixed(1)} 秒` : '', r.usage?.total_tokens ? `${r.usage.total_tokens} tokens` : ''].filter(Boolean).join(' · ');
  const changedN = r.diff?.changed_count ?? 0;
  const head = `<div class="row" style="margin-bottom:8px">${badge}<span class="small muted">${esc(d.instruction || '按活动信息起草')}${metaLine ? ` · ${metaLine}` : ''}</span></div>${r.note ? `<div class="notice">${esc(r.note)}</div>` : ''}`;
  const hasDiff = !!r.diff?.changes?.length;
  const diffBlock = hasDiff
    ? `<div class="small muted" style="margin-top:10px">改动摘要：${changedN ? `有 ${changedN} 项变化，勾选要覆盖到当前内容的分块` : '和当前内容一致'}</div>${adoptList(r.diff)}`
    : '';
  const acceptLabel = hasDiff ? `采纳所选（${changedN || 0} 项）` : '采纳并覆盖';
  const btns =
    `<div class="btn-row" style="margin-top:10px"><button class="btn primary" data-act="ai-accept" ${hasDiff && !changedN ? 'disabled' : ''}>${acceptLabel}</button>${hasDiff && changedN ? '<button class="btn ghost" data-act="ai-accept-all">全部采纳</button>' : ''}<button class="btn" data-act="ai-again">再来一版</button><button class="btn ghost" data-act="ai-discard">放弃</button></div>`;
  const pre = (label, text) => `<div class="small muted">${label}</div><div class="pre">${esc(text || '（空）')}</div>`;
  if (d.kind === 'plan') {
    const p = r.plan;
    return `<div class="draft">${head}${diffBlock}
      <p style="margin:8px 0"><b>摘要：</b>${esc(p.summary)}</p>
      <table><thead><tr><th>时间</th><th>环节</th><th>负责</th></tr></thead><tbody>${p.timeline.map((t) => `<tr><td>${esc(t.time)}</td><td>${esc(t.item)}</td><td>${esc(t.owner)}</td></tr>`).join('')}</tbody></table>
      <p class="small muted" style="margin:8px 0 4px">分工 ${p.roles.length} 个角色 · 物料 ${p.materials.length} 项 · 风险 ${p.risks.length} 条 · 执行清单 ${p.checklist.length} 项</p>
      <p style="margin:4px 0"><b>预算：</b>${r.budget.length} 项，合计 ${money(r.budget_total)} 元</p>
      <p class="small muted" style="margin:4px 0">${esc(p.budget_note || '')}</p>${btns}</div>`;
  }
  if (d.kind === 'copy') {
    const c = r.copy;
    return `<div class="draft">${head}${diffBlock}${pre('公众号标题', c.wechat.titles.join('\n'))}${pre('公众号正文', c.wechat.body)}${pre('朋友圈', c.moments.join('\n\n'))}${pre('小红书', `${c.xhs.title}\n${c.xhs.body}\n${c.xhs.tags.map((t) => `#${t}`).join(' ')}`)}${pre('社群 / 短信', [...c.group, ...c.sms].join('\n'))}${pre('邀请函', c.invite)}${btns}</div>`;
  }
  if (d.kind === 'wrap') {
    const w = r.wrap;
    return `<div class="draft">${head}${w.summary ? `<p><b>结论：</b>${esc(w.summary)}</p>` : ''}${pre('亮点', w.highlights)}${pre('待改进', w.issues)}${pre('下一步', w.next)}${btns}</div>`;
  }
  return `<div class="draft">${head}<p><b>副标题：</b>${esc(r.fields.subtitle || '（空）')}</p><p><b>目标受众：</b>${esc(r.fields.audience || '（空）')}</p>${btns}</div>`;
}

function renderCheck() {
  const c = AI.check;
  const s = c.summary || { errors: 0, warns: 0, infos: 0 };
  const chip = (n, label, cls) => `<span class="badge ${n ? cls : ''}">${label} ${n}</span>`;
  const issues = (c.issues || [])
    .map((i) => {
      let fixBtn = '';
      if (i.fix?.type === 'trim_budget') fixBtn = `<button class="btn sm primary" data-act="fix-budget">${esc(i.fix.label)}</button>`;
      else if (i.fix?.type === 'goto') fixBtn = `<button class="btn sm" data-tab="${esc(i.fix.tab)}">${esc(i.fix.label)}</button>`;
      return `<div class="issue ${i.level}"><div class="t">${esc(i.title)}</div><div class="d">${esc(i.detail)}</div>${fixBtn ? `<div class="row">${fixBtn}</div>` : ''}</div>`;
    })
    .join('');
  const sug = (c.suggestions || [])
    .map(
      (sg) =>
        `<div class="issue info"><div class="t">AI 建议 · ${esc({ plan: '策划案', copy: '文案', overview: '基本信息' }[sg.section] || '策划案')}</div><div class="d"><b>问题：</b>${esc(sg.problem)}<br /><b>改法：</b>${esc(sg.fix)}</div></div>`,
    )
    .join('');
  return `<div class="diffbar">${chip(s.errors, '错误', 'red')}${chip(s.warns, '待优化', 'warn')}${chip(s.infos, '提示', 'warn')}<span class="small muted" style="align-self:center">${esc(cnTime(c.checked_at))}</span></div>
    ${issues || (sug ? '' : '<div class="notice ok">未发现明显问题，可以放心发布。</div>')}
    ${sug ? `<div class="small muted" style="margin:10px 0 6px">AI 补充建议${c.note ? ` · ${esc(c.note)}` : ''}</div>${sug}` : c.note ? `<div class="small muted">${esc(c.note)}</div>` : ''}
    <div class="small muted" style="margin-top:4px">检查只读取活动数据，不含报名人信息。</div>`;
}

function renderChat() {
  const msgs = AI.chat.messages;
  if (!msgs.length && !AI.chat.streaming) {
    return `<div class="muted small">可以让我：<br />· 写主持词（按流程分段）<br />· 回答现场问题（下雨、人少、超时怎么办）<br />· 用几句话介绍活动、解释流程<br /><br />我只读取活动信息与统计数字，看不到也改不了报名人信息；需要体检或统计时会调用只读工具。</div>`;
  }
  const last = msgs.length - 1;
  return `<div class="chat-box" id="chatBox">${msgs
    .map((m, i) => {
      if (m.role === 'user') return `<div class="msg user">${esc(m.content)}</div>`;
      const streaming = AI.chat.streaming && i === last;
      const tool = m.tool ? `<div class="tool-note">🔎 ${esc(m.tool)}</div>` : '';
      const err = m.error ? `<div class="small" style="color:var(--red);margin-top:6px">${esc(m.error)}</div>` : '';
      return `${tool}<div class="msg ai ${streaming ? 'streaming' : ''}" data-msg="${i}">${esc(m.content)}${err}</div>`;
    })
    .join('')}</div>`;
}

function scrollChat() {
  const box = $('#chatBox');
  if (box) box.scrollIntoView({ block: 'end' });
  const body = $('#aiBody');
  if (body) body.scrollTop = body.scrollHeight;
}

function patchStreaming() {
  const msgs = AI.chat.messages;
  const i = msgs.length - 1;
  const m = msgs[i];
  const el = document.querySelector(`#chatBox .msg.ai[data-msg="${i}"]`);
  if (!el) return;
  el.textContent = m.content;
  const note = el.previousElementSibling;
  if (m.tool && note && note.classList.contains('tool-note')) note.textContent = `🔎 ${m.tool}`;
  else if (m.tool && (!note || !note.classList.contains('tool-note'))) {
    el.insertAdjacentHTML('beforebegin', `<div class="tool-note">🔎 ${esc(m.tool)}</div>`);
  }
  const body = $('#aiBody');
  if (body && body.scrollTop + body.clientHeight >= body.scrollHeight - 120) body.scrollTop = body.scrollHeight;
}

async function loadSnaps() {
  try {
    const r = await api(`/api/events/${id}/ai/snaps`);
    AI.snaps = r.snaps || {};
    if (AI.status) AI.status.demo_mode = r.demo_mode;
    renderAi();
  } catch {
    AI.snaps = {};
  }
}

async function aiRun(instruction) {
  const cfg = AI_PRESETS[tab];
  if (!cfg.kind) return;
  AI.tab = 'draft';
  AI.open = true;
  AI.busy = true;
  AI.draft = null;
  AI.error = '';
  renderAi();
  try {
    const r = await api(`/api/events/${id}/ai/${cfg.kind}`, { method: 'POST', body: { instruction } });
    AI.draft = { kind: cfg.kind, data: r, instruction };
  } catch (e) {
    AI.error = e.message;
  }
  AI.busy = false;
  renderAi();
  loadSnaps();
}

function clearDraft() {
  AI.draft = null;
  AI.busy = false;
  AI.error = '';
}

function selectedSections() {
  return [...document.querySelectorAll('#adoptList input[data-adopt]:checked')].map((el) => el.dataset.adopt);
}

async function aiAccept(all = false) {
  const d = AI.draft;
  if (!d) return;
  const r = d.data;
  const diff = r.diff?.changes || [];
  let sections = null;
  let labels = [];
  if (diff.length && d.kind !== 'wrap' && d.kind !== 'fields') {
    if (all) {
      sections = diff.map((c) => c.key);
      labels = diff.map((c) => c.label);
    } else {
      const picked = selectedSections();
      if (!picked.length) return toast('至少勾选一项要采纳的改动', 'err');
      sections = picked;
      labels = diff.filter((c) => picked.includes(c.key)).map((c) => c.label);
    }
    if (d.kind === 'plan') sections = sections.filter((k) => k !== 'budget' || true);
  }
  try {
    if (d.kind === 'plan') {
      if (sections) {
        await api(`/api/events/${id}/plan`, { method: 'PUT', body: { plan: r.plan, budget: r.budget, sections, labels } });
      } else {
        await api(`/api/events/${id}/plan`, { method: 'PUT', body: { plan: r.plan } });
        await api(`/api/events/${id}/budget`, { method: 'PUT', body: { items: r.budget } });
      }
    } else if (d.kind === 'copy') {
      const channels = ['wechat', 'moments', 'xhs', 'group', 'sms', 'invite'];
      if (sections) {
        await api(`/api/events/${id}/copy`, { method: 'PUT', body: { copy: r.copy, sections: sections.filter((k) => channels.includes(k)), labels } });
      } else {
        await api(`/api/events/${id}/copy`, { method: 'PUT', body: { copy: r.copy } });
      }
    } else if (d.kind === 'wrap') {
      await api(`/api/events/${id}/wrap`, { method: 'PUT', body: r.wrap });
    } else {
      await api(`/api/events/${id}`, { method: 'PATCH', body: r.fields });
    }
    const n = labels.length;
    AI.draft = null;
    await load();
    toast(n && n < (r.diff?.changes?.length || 0) ? `已采纳 ${n} 项改动，其余保持原样` : '已采纳并写入当前活动', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function checkRun({ ai = undefined } = {}) {
  AI.tab = 'check';
  AI.open = true;
  AI.checkBusy = true;
  renderAi();
  try {
    const useAi = ai === undefined ? AI.checkAi : ai;
    const r = await api(`/api/events/${id}/check`, { method: 'POST', body: { ai: useAi } });
    AI.check = r;
  } catch (e) {
    AI.check = { summary: { errors: 0, warns: 0, infos: 0 }, issues: [], suggestions: [], note: `体检失败：${e.message}` };
  }
  AI.checkBusy = false;
  renderAi();
}

async function chatSend(text) {
  const ch = AI.chat;
  if (ch.streaming) return;
  const content = String(text ?? $('#chatText')?.value ?? '').trim();
  if (!content) return;
  const history = ch.messages.map((m) => ({ role: m.role, content: m.content }));
  ch.messages.push({ role: 'user', content });
  ch.messages.push({ role: 'assistant', content: '', tool: '', error: '' });
  ch.streaming = true;
  AI.tab = 'chat';
  AI.open = true;
  renderAi();
  const msg = ch.messages[ch.messages.length - 1];
  let ok = false;
  try {
    const resp = await fetch(`/api/events/${id}/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: history.concat({ role: 'user', content }) }),
    });
    if (!resp.ok) {
      const j = await resp.json().catch(() => ({}));
      throw new Error(j.error || `请求失败（${resp.status}）`);
    }
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let j;
          try {
            j = JSON.parse(line.slice(5).trim());
          } catch {
            continue;
          }
          if (j.delta) msg.content += j.delta;
          else if (j.tool) msg.tool = msg.tool ? `${msg.tool}；${j.tool}` : j.tool;
          else if (j.error) msg.error = j.error;
          patchStreaming();
        }
      }
    }
    if (!msg.content && !msg.error) msg.error = 'AI 没有返回内容，请再试一次';
    ok = !msg.error;
  } catch (e) {
    msg.error = e.message || 'AI 回复失败';
  }
  ch.streaming = false;
  renderAi();
  if (ok) scrollChat();
}

// ───────────────────────── 页面渲染 ─────────────────────────
function afterRender() {
  if (tab === 'overview') drawQr($('#qrOverview'), ev.public_url, { size: 132 });
  if (tab === 'poster') redrawPoster();
  if (tab === 'reg') loadRegs();
  if (tab === 'remind') loadOutbox();
  if (tab === 'wrap') loadAudit();
}

function field(fid, label, value, type = 'text', extra = '') {
  return `<div class="field"><label for="${fid}">${label}</label><input id="${fid}" type="${type}" value="${esc(value ?? '')}" ${extra} /></div>`;
}

function renderOverview() {
  const s = ev.stats;
  const typeOpts = meta.types.map((t) => `<option value="${t.key}" ${t.key === ev.activity_type ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  return `
  <div class="kpis">
    <div class="kpi"><div class="v">${s.reg_people}<span class="small muted"> / ${s.capacity}</span></div><div class="k">报名人数 / 名额</div></div>
    <div class="kpi"><div class="v">${s.checked_people}</div><div class="k">已签到</div></div>
    <div class="kpi"><div class="v">${s.reminders_scheduled}</div><div class="k">待发提醒</div></div>
    <div class="kpi"><div class="v">${money(ev.budget_sum)}</div><div class="k">预算预估（元）</div></div>
  </div>

  <div class="card">
    <div class="row" style="align-items:flex-start;flex-wrap:nowrap">
      <canvas id="qrOverview" width="132" height="132" style="border:1px solid var(--line);border-radius:8px;flex:none"></canvas>
      <div class="grow stack">
        <h2 style="margin:0">报名入口</h2>
        <div class="row">
          <input type="text" readonly id="pubUrl" value="${esc(ev.public_url)}" class="grow" />
          <button class="btn" data-act="copy-url">复制链接</button>
          <a class="btn" href="${esc(ev.public_url)}" target="_blank" rel="noopener">打开</a>
        </div>
        <ul class="facts">
          <li>二维码与海报上是同一个地址</li>
          <li>手机扫码：用 <code>BASE_URL=http://局域网IP:3210</code> 启动</li>
          <li>报名信息仅用于本活动，页面与导出均为掩码手机号</li>
        </ul>
      </div>
    </div>
  </div>

  <div class="card">
    <h2>基本信息</h2>
    <div class="grid">
      ${field('b_title', '活动主题', ev.title)}
      <div class="field"><label for="b_type">活动类型</label><select id="b_type">${typeOpts}</select></div>
      ${field('b_subtitle', '副标题', ev.subtitle)}
      ${field('b_date', '日期', ev.date, 'date')}
      ${field('b_start', '开始时间', ev.start_time, 'time')}
      ${field('b_end', '结束时间', ev.end_time, 'time')}
      ${field('b_venue', '地点', ev.venue)}
      ${field('b_address', '详细地址', ev.address)}
      ${field('b_capacity', '名额（人）', ev.capacity, 'number', 'min="1" max="500"')}
      ${field('b_budget', '预算上限（元）', ev.budget_total, 'number', 'min="0"')}
      ${field('b_audience', '目标受众', ev.audience)}
      ${field('b_organizer', '主办方', ev.organizer)}
      ${field('b_host', '主讲 / 带队', ev.host)}
      ${field('b_contact', '联系方式', ev.contact)}
      ${field('b_fee', '费用说明', ev.fee)}
    </div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn ghost sm" data-act="regen-plan">按最新信息重新生成策划案与文案</button>
    </div>
  </div>`;
}

// ── 策划案 ──
function budgetRow(b) {
  const inp = (f, v, type = 'text', extra = '') => `<input data-bf="${f}" type="${type}" value="${esc(v ?? '')}" ${extra} />`;
  const sub = (Number(b.qty) || 0) * (Number(b.unit_price) || 0);
  return `<tr>
    <td style="min-width:110px">${inp('category', b.category)}</td>
    <td style="min-width:130px">${inp('item', b.item)}</td>
    <td style="min-width:150px">${inp('spec', b.spec)}</td>
    <td class="num" style="width:96px">${inp('qty', b.qty, 'number', 'step="0.01"')}</td>
    <td style="width:72px">${inp('unit', b.unit)}</td>
    <td class="num" style="width:104px">${inp('unit_price', b.unit_price, 'number', 'step="0.01"')}</td>
    <td class="num" data-sub>${money(sub)}</td>
    <td style="min-width:150px">${inp('note', b.note)}</td>
    <td><button class="btn sm danger" data-act="del-budget-row" title="删除">×</button></td>
  </tr>`;
}

/** 可编辑列表：点文字改，× 删除，底部添加 */
function editList(id, items = [], ordered = false) {
  const tag = ordered ? 'ol' : 'ul';
  const lis = items.map((x) => `<li><span contenteditable="true">${esc(x)}</span><button class="x" data-act="del-li" title="删除">×</button></li>`).join('');
  return `<${tag} class="elist" id="${id}">${lis}</${tag}><button class="btn sm ghost" data-act="add-li" data-target="${id}">＋ 添加一条</button>`;
}

function renderPlan() {
  const p = ev.plan;
  if (!p) {
    return `<div class="card"><div class="empty">尚未生成策划案　<button class="btn primary" data-act="regen-plan">立即生成</button></div></div>`;
  }
  const ce = (v) => `<td contenteditable="true">${esc(v)}</td>`;
  const signup = p.signup || {};
  return `
  <div class="card">
    <div class="row">
      <h2 style="margin:0">策划案 · ${esc(p.type_name)}</h2>
      <span class="grow"></span>
      <button class="btn sm" data-act="export-plan">导出 Markdown</button>
      <button class="btn sm" data-act="print">打印 / 存 PDF</button>
    </div>
    <div class="grid2" style="margin-top:14px">
      <div class="field"><label for="p_summary">一句话摘要</label><textarea id="p_summary" rows="3">${esc(p.summary)}</textarea></div>
      <div class="field"><label for="p_background">活动背景</label><textarea id="p_background" rows="3">${esc(p.background)}</textarea></div>
    </div>
    <div class="grid2">
      <div class="field"><label>活动目标</label>${editList('p_goals', p.goals, true)}</div>
      <div class="field"><label>活动亮点</label>${editList('p_highlights', p.highlights)}</div>
    </div>
    <div class="field" style="margin-bottom:0"><label for="p_audience">目标受众</label><input type="text" id="p_audience" value="${esc(p.audience)}" /></div>
  </div>

  <div class="card">
    <h2>一、活动流程</h2>
    <div class="table-scroll"><table id="p_timeline">
      <thead><tr><th style="width:140px">时间</th><th style="width:80px">时长(分钟)</th><th style="width:130px">环节</th><th>内容</th><th style="width:120px">负责</th></tr></thead>
      <tbody>${p.timeline.map((t) => `<tr>${ce(t.time)}${ce(t.dur)}${ce(t.item)}${ce(t.detail)}${ce(t.owner)}</tr>`).join('')}</tbody>
    </table></div>
  </div>

  <div class="card">
    <h2>二、人员分工</h2>
    <div class="table-scroll"><table id="p_roles">
      <thead><tr><th style="width:140px">角色</th><th>职责</th><th style="width:90px">人数</th></tr></thead>
      <tbody>${p.roles.map((r) => `<tr>${ce(r.role)}${ce(r.duty)}${ce(r.count)}</tr>`).join('')}</tbody>
    </table></div>
  </div>

  <div class="card">
    <div class="row">
      <h2 style="margin:0">三、预算明细</h2>
      <span class="grow"></span>
      <button class="btn sm" data-act="add-budget-row">＋ 新增一行</button>
    </div>
    <div class="table-scroll" style="margin-top:12px"><table id="budgetTable">
      <thead><tr><th>类别</th><th>项目</th><th>规格</th><th class="num">数量</th><th>单位</th><th class="num">单价</th><th class="num">小计</th><th>备注</th><th></th></tr></thead>
      <tbody>${ev.budget.map(budgetRow).join('')}</tbody>
      <tfoot><tr class="tfoot"><td colspan="6">合计（元）</td><td class="num" id="budgetTotal">${money(ev.budget_sum)}</td><td colspan="2"></td></tr></tfoot>
    </table></div>
    <div class="notice" id="budgetNote" style="margin-top:12px">${esc(p.budget_note || '')}</div>
  </div>

  <div class="card">
    <div class="grid2">
      <div>
        <h2>四、物料清单</h2>
        ${editList('p_materials', p.materials)}
      </div>
      <div>
        <h2>五、风险预案</h2>
        <div class="table-scroll"><table id="p_risks">
          <thead><tr><th style="width:120px">风险</th><th>应对办法</th><th style="width:40px"></th></tr></thead>
          <tbody>${p.risks.map((r) => `<tr>${ce(r.risk)}${ce(r.plan)}<td><button class="btn sm danger" data-act="del-risk" title="删除">×</button></td></tr>`).join('')}</tbody>
        </table></div>
        <button class="btn sm ghost" data-act="add-risk" style="margin-top:8px">＋ 新增一条</button>
      </div>
    </div>
  </div>

  <div class="card">
    <h2>六、宣传节奏</h2>
    <div class="table-scroll"><table id="p_promo">
      <thead><tr><th style="width:130px">阶段</th><th style="width:150px">日期</th><th>动作</th></tr></thead>
      <tbody>${p.promo.map((x) => `<tr>${ce(x.phase)}${ce(x.when)}${ce(x.action)}</tr>`).join('')}</tbody>
    </table></div>
  </div>

  <div class="card">
    <h2>七、报名方式</h2>
    <div class="grid">
      ${field('p_s_method', '方式', signup.method)}
      ${field('p_s_capacity', '名额', signup.capacity)}
      ${field('p_s_fee', '费用', signup.fee)}
      ${field('p_s_deadline', '截止', signup.deadline)}
      ${field('p_s_note', '说明', signup.note)}
    </div>
  </div>

  <div class="card">
    <h2>八、执行清单</h2>
    <div class="table-scroll"><table id="p_checklist">
      <thead><tr><th style="width:60px">完成</th><th style="width:150px">时间</th><th>事项</th></tr></thead>
      <tbody>${p.checklist.map((c) => `<tr><td><input type="checkbox" ${c.done ? 'checked' : ''} /></td>${ce(c.when)}${ce(c.task)}</tr>`).join('')}</tbody>
    </table></div>
  </div>

  <div class="card">
    <h2>九、效果指标</h2>
    <div class="table-scroll"><table id="p_kpi">
      <thead><tr><th style="width:180px">指标</th><th>目标</th></tr></thead>
      <tbody>${p.kpi.map((k) => `<tr>${ce(k.name)}${ce(k.target)}</tr>`).join('')}</tbody>
    </table></div>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn ghost sm" data-act="regen-plan">用模板重新生成（覆盖当前内容）</button>
    </div>
  </div>`;
}

// ── 宣传文案 ──
function renderCopy() {
  const c = ev.copy;
  if (!c) {
    return `<div class="card"><div class="empty">尚未生成文案　<button class="btn primary" data-act="regen-copy">立即生成</button></div></div>`;
  }
  const ta = (cid, label, value, rows = 3, withCopy = true) => `
    <div class="field">
      <div class="row"><label for="${cid}" style="margin:0">${label}</label><span class="grow"></span>${withCopy ? `<button class="btn sm" data-act="copy-field" data-id="${cid}">复制</button>` : ''}</div>
      <textarea id="${cid}" rows="${rows}" style="margin-top:4px">${esc(value)}</textarea>
    </div>`;
  return `
  <div class="card">
    <div class="row">
      <h2 style="margin:0">宣传文案</h2>
      <span class="grow"></span>
      <button class="btn sm" data-act="export-copy">导出 TXT</button>
      <button class="btn sm" data-act="regen-copy">用模板重新生成</button>
    </div>
    <p class="small muted" style="margin:8px 0 14px">点「复制」即用；改完点底部「保存」。</p>
    <h3>公众号</h3>
    ${c.wechat.titles.map((t, i) => ta(`c_t${i + 1}`, `标题 ${i + 1}`, t, 1)).join('')}
    ${ta('c_wechat', '正文', c.wechat.body, 14)}
    <h3>朋友圈</h3>
    ${c.moments.map((m, i) => ta(`c_m${i + 1}`, `文案 ${i + 1}`, m, 3)).join('')}
    <h3>小红书</h3>
    ${ta('c_x_title', '标题（20 字以内）', c.xhs.title, 1)}
    ${ta('c_x_body', '正文', c.xhs.body, 10)}
    ${ta('c_x_tags', '标签（空格分隔）', (c.xhs.tags || []).join(' '), 1)}
    <h3>社群</h3>
    ${c.group.map((g, i) => ta(`c_g${i + 1}`, `文案 ${i + 1}`, g, 2)).join('')}
    <h3>短信</h3>
    ${c.sms.map((s, i) => ta(`c_s${i + 1}`, `文案 ${i + 1}`, s, 2)).join('')}
    <h3>邀请函</h3>
    ${ta('c_invite', '正文', c.invite, 8)}
  </div>`;
}

// ── 海报 ──
function renderPoster() {
  return `
  <div class="card">
    <h2>活动海报</h2>
    <div class="poster-layout">
      <div class="poster-side stack">
        <div>
          <label>配色</label>
          ${THEMES.map(
            (t) => `<label class="inline" style="margin-right:12px"><input type="radio" name="ptheme" value="${t.key}" ${t.key === posterOpts.theme ? 'checked' : ''} /> <span class="swatch" style="background:${t.bg}"></span>${t.name}</label>`,
          ).join('')}
        </div>
        <div>
          <label for="psize">尺寸</label>
          <select id="psize">${Object.keys(SIZES)
            .map((k) => `<option value="${k}" ${k === posterOpts.size ? 'selected' : ''}>${k}（${SIZES[k][0]}×${SIZES[k][1]}）</option>`)
            .join('')}</select>
        </div>
        <div>
          <label>报名二维码指向</label>
          <input type="text" readonly value="${esc(ev.public_url)}" />
        </div>
        <div>
          <label>AI 海报插画（qwen-image-3.0-pro）</label>
          <div class="btn-row">
            <button class="btn" data-act="poster-ai">${ev.ai_poster ? '重新生成 AI 插画' : '生成 AI 海报插画'}</button>
            ${ev.ai_poster ? `<label class="inline"><input type="checkbox" id="paiBg" ${posterOpts.aiBg ? 'checked' : ''} /> 用作海报底图</label>` : ''}
          </div>
          ${ev.ai_poster ? `<img src="${esc(ev.ai_poster)}" alt="AI 海报插画" style="max-width:200px;border-radius:8px;border:1px solid var(--line);margin-top:8px" />` : ''}
          <div class="notice" style="margin-top:8px">${ev.ai_poster ? 'AI 生成内容已标注「AI 生成插画」（印在海报右上角印章下方）。' : '可选：调用 qwen-image-3.0-pro 生成一张江岸插画作海报底图（约 1 分钟）；不生成也能照常下载海报。'}</div>
        </div>
        <div class="btn-row"><button class="btn primary" data-act="poster-download">下载 PNG</button></div>
        <div class="notice">海报内容取自活动信息与策划案亮点。改完标题、时间、地点后回到本页即可重新出图。</div>
      </div>
      <div class="grow"><canvas id="poster" class="poster-canvas" style="max-width:420px"></canvas></div>
    </div>
  </div>`;
}

let posterAiImg = null;
let posterAiImgUrl = '';
function redrawPoster() {
  const canvas = $('#poster');
  if (!canvas) return;
  const base = { ...posterOpts, link: ev.public_url };
  if (!posterOpts.aiBg || !ev.ai_poster) {
    drawPoster(canvas, ev, base);
    return;
  }
  if (posterAiImg && posterAiImgUrl === ev.ai_poster) {
    drawPoster(canvas, ev, { ...base, aiBg: posterAiImg });
    return;
  }
  drawPoster(canvas, ev, base);
  const img = new Image();
  img.onload = () => {
    posterAiImg = img;
    posterAiImgUrl = ev.ai_poster;
    const c = $('#poster');
    if (c) drawPoster(c, ev, { ...posterOpts, link: ev.public_url, aiBg: img });
  };
  img.src = ev.ai_poster;
}

// ── 报名 ──
function renderReg() {
  const s = ev.stats;
  return `
  <div class="card">
    <div class="row">
      <h2 style="margin:0">报名管理</h2>
      <span class="grow"></span>
      <button class="btn sm" data-act="refresh-reg">刷新</button>
      <button class="btn sm" data-act="export-csv">导出报名表 CSV</button>
      <a class="btn sm" href="${esc(ev.public_url)}" target="_blank" rel="noopener">打开报名页</a>
    </div>
    <div class="kpis" style="margin-top:14px">
      <div class="kpi"><div class="v">${s.reg_people}<span class="small muted"> / ${s.capacity}</span></div><div class="k">报名人数 / 名额</div></div>
      <div class="kpi"><div class="v">${s.reg_count}</div><div class="k">报名笔数</div></div>
      <div class="kpi"><div class="v">${s.checked_people}</div><div class="k">已签到</div></div>
      <div class="kpi"><div class="v">${Math.max(0, s.capacity - s.reg_people)}</div><div class="k">剩余名额</div></div>
      <div class="kpi"><div class="v">${s.cancelled}</div><div class="k">已取消</div></div>
    </div>
    <div class="notice" style="margin-top:14px">手机号在页面与导出中均为掩码，仅用于本活动的签到与提醒。${ev.purged_at ? '报名信息已清除。' : '活动结束后到「小结」页清除。'}</div>
    <div id="regList" style="margin-top:6px"><div class="empty">加载中…</div></div>
  </div>`;
}

async function loadRegs() {
  const box = $('#regList');
  if (!box) return;
  try {
    const rows = await api(`/api/events/${id}/registrations`);
    if (!rows.length) {
      box.innerHTML = '<div class="empty">还没有报名</div>';
      return;
    }
    box.innerHTML = `<div class="table-scroll"><table>
      <thead><tr><th>票号</th><th>姓名</th><th>手机号</th><th class="num">人数</th><th>渠道</th><th>状态</th><th>报名时间</th><th>签到时间</th><th>备注</th></tr></thead>
      <tbody>${rows
        .map(
          (r) => `<tr>
          <td><code>${esc(r.ticket)}</code></td>
          <td>${esc(r.name)}</td>
          <td>${esc(r.phone)}</td>
          <td class="num">${r.people}</td>
          <td>${esc(r.channel)}</td>
          <td>${r.status === 'cancelled' ? '<span class="badge red">已取消</span>' : '<span class="badge ok">已报名</span>'}</td>
          <td>${esc(cnTime(r.created_at))}</td>
          <td>${r.checked_in_at ? esc(cnTime(r.checked_in_at)) : '—'}</td>
          <td>${esc(r.note || '')}</td>
        </tr>`,
        )
        .join('')}</tbody></table></div>`;
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

// ── 提醒 ──
function renderRemind() {
  const sim = ev.sim_now;
  return `
  <div class="card">
    <div class="row">
      <h2 style="margin:0">自动提醒</h2>
      <span class="grow"></span>
      <button class="btn sm" data-act="run-reminders">立即检查到期提醒</button>
    </div>
    <div class="notice" style="margin-top:12px">发布后按规则生成提醒，服务每 10 秒检查一次，到点自动发送（本地模拟短信，写入发件箱）。</div>
    <div class="table-scroll"><table>
      <thead><tr><th>规则</th><th>发送时间</th><th>状态</th><th class="num">覆盖人次</th><th>正文样例</th><th></th></tr></thead>
      <tbody>${ev.reminders
        .map(
          (r) => `<tr>
          <td>${esc(r.label)}</td>
          <td>${r.due_at ? esc(cnTime(r.due_at)) : '报名即时'}</td>
          <td>${r.status === 'sent' ? `<span class="badge ok">已发送 ${esc(cnTime(r.sent_at))}</span>` : '<span class="badge warn">待发送</span>'}</td>
          <td class="num">${r.sent_count}</td>
          <td class="small muted clamp" title="${esc(r.body)}">${esc(r.body)}</td>
          <td>${r.status === 'sent' ? '' : `<button class="btn sm" data-act="send-reminder" data-id="${esc(r.id)}">立即发送</button>`}</td>
        </tr>`,
        )
        .join('')}</tbody>
    </table></div>
  </div>

  <div class="card">
    <h2>时间模拟</h2>
    <p class="small muted" style="margin-top:0">当前按 ${sim ? `<b>模拟时间 ${esc(cnTime(sim))}</b>` : '<b>系统真实时间</b>'} 执行。拨到活动前，到点提醒会自动发出。</p>
    <div class="row">
      <input type="datetime-local" id="simInput" value="${esc(toLocalInput(sim))}" style="max-width:240px" />
      <button class="btn primary" data-act="sim-set">设为模拟时间</button>
      <button class="btn" data-act="sim-next">推进到下一条提醒</button>
      <button class="btn" data-act="sim-clear">恢复真实时间</button>
    </div>
  </div>

  <div class="card">
    <h2>发件箱 <span class="badge">${ev.stats.outbox_count} 条</span></h2>
    <div id="outbox"><div class="empty">加载中…</div></div>
  </div>`;
}

async function loadOutbox() {
  const box = $('#outbox');
  if (!box) return;
  try {
    const rows = await api(`/api/events/${id}/outbox`);
    if (!rows.length) {
      box.innerHTML = '<div class="empty">还没有发送记录</div>';
      return;
    }
    box.innerHTML = `<div class="table-scroll"><table>
      <thead><tr><th style="width:130px">时间</th><th style="width:150px">规则</th><th style="width:90px">姓名</th><th style="width:120px">手机号</th><th>正文</th></tr></thead>
      <tbody>${rows
        .map(
          (r) => `<tr>
          <td>${esc(cnTime(r.created_at))}</td>
          <td>${esc(r.rule === 'confirm' ? '报名成功确认' : r.rule)}</td>
          <td>${esc(r.to_name)}</td>
          <td>${esc(r.to_phone_mask)}</td>
          <td class="small clamp" title="${esc(r.body)}">${esc(r.body)}</td>
        </tr>`,
        )
        .join('')}</tbody></table></div>`;
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

// ── 小结 ──
function renderWrap() {
  const s = ev.stats;
  const w = ev.wrap || {};
  return `
  <div class="card">
    <div class="row">
      <h2 style="margin:0">活动小结</h2>
      <span class="grow"></span>
      <button class="btn sm" data-act="export-wrap">导出 Markdown</button>
      <button class="btn sm" data-act="print">打印 / 存 PDF</button>
    </div>
    <div class="kpis" style="margin-top:14px">
      <div class="kpi"><div class="v">${s.reg_people}</div><div class="k">报名人数</div></div>
      <div class="kpi"><div class="v">${s.checked_people}</div><div class="k">实际到场</div></div>
      <div class="kpi"><div class="v">${s.checkin_rate}%</div><div class="k">到场率</div></div>
      <div class="kpi"><div class="v">${s.fill_rate}%</div><div class="k">名额报满率</div></div>
      <div class="kpi"><div class="v">${money(s.budget_sum)}</div><div class="k">预算预估（元）</div></div>
      <div class="kpi"><div class="v">${s.reminders_sent}/${s.reminders_total}</div><div class="k">提醒已发送</div></div>
    </div>
    <h3>报名渠道</h3>
    <div>${s.channels.length ? s.channels.map((c) => `<span class="chip">${esc(c.name)} ${c.n} 人</span>`).join('') : '<span class="muted">暂无数据</span>'}</div>
    <div class="field" style="margin-top:14px"><label for="w_summary">一句话结论 <span class="muted">（留空则按数据自动生成）</span></label><textarea id="w_summary" rows="2">${esc(w.summary || '')}</textarea></div>
    <div class="grid2">
      <div class="field"><label for="w_highlights">活动亮点</label><textarea id="w_highlights" rows="5" placeholder="哪些环节效果好">${esc(w.highlights || '')}</textarea></div>
      <div class="field"><label for="w_issues">待改进</label><textarea id="w_issues" rows="5" placeholder="流程、物料、宣传、提醒的问题">${esc(w.issues || '')}</textarea></div>
    </div>
    <div class="grid2">
      <div class="field" style="margin-bottom:0"><label for="w_next">下一步</label><textarea id="w_next" rows="3" placeholder="下一场的调整方向">${esc(w.next || '')}</textarea></div>
      <div class="field" style="margin-bottom:0"><label for="w_feedback">参与者反馈</label><textarea id="w_feedback" rows="3" placeholder="问卷或现场留言的要点">${esc(w.feedback || '')}</textarea></div>
    </div>
  </div>

  <div class="card">
    <div class="row">
      <h2 style="margin:0">报名信息清理</h2>
      <span class="grow"></span>
      ${
        ev.purged_at
          ? `<span class="badge ok">已于 ${esc(cnTime(ev.purged_at))} 清除</span>`
          : `<button class="btn danger" data-act="purge">清除报名信息</button>`
      }
    </div>
    <p class="small muted" style="margin:8px 0 0">清除后姓名、手机号、备注被抹去，只留票号、人数与签到时间用于统计。</p>
  </div>

  <div class="card">
    <h2>操作记录</h2>
    <div id="audit"><div class="empty">加载中…</div></div>
  </div>`;
}

async function loadAudit() {
  const box = $('#audit');
  if (!box) return;
  try {
    const rows = await api(`/api/events/${id}/audit`);
    const fold = rows.length > 8;
    box.innerHTML = rows.length
      ? `<div class="table-scroll"><table class="${fold ? 'folded' : ''}"><thead><tr><th style="width:140px">时间</th><th style="width:140px">动作</th><th>说明</th></tr></thead><tbody>${rows
          .map((r, i) => `<tr class="${i >= 8 ? 'more' : ''}"><td>${esc(cnTime(r.created_at))}</td><td>${esc(r.action)}</td><td class="small">${esc(r.detail)}</td></tr>`)
          .join('')}</tbody></table></div>${fold ? `<button class="btn sm ghost" data-act="audit-toggle" style="margin-top:8px">展开全部 ${rows.length} 条</button>` : ''}`
      : '<div class="empty">暂无记录</div>';
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

// ───────────────────────── 收集表单 ─────────────────────────
const val = (sel) => $(sel)?.value ?? '';
const cellText = (tr, i) => tr.children[i]?.textContent.trim() ?? '';

function collectPlan() {
  const p = JSON.parse(JSON.stringify(ev.plan));
  const lines = (sel) => [...document.querySelectorAll(`${sel} li span[contenteditable]`)].map((s) => s.textContent.trim()).filter(Boolean);
  const rows = (sel) => [...document.querySelectorAll(`${sel} tbody tr`)];
  p.summary = val('#p_summary');
  p.background = val('#p_background');
  p.audience = val('#p_audience');
  p.goals = lines('#p_goals');
  p.highlights = lines('#p_highlights');
  p.materials = lines('#p_materials');
  p.risks = rows('#p_risks')
    .map((tr) => ({ risk: cellText(tr, 0), plan: cellText(tr, 1) }))
    .filter((r) => r.risk || r.plan);
  p.timeline = rows('#p_timeline').map((tr) => ({ time: cellText(tr, 0), dur: Number(cellText(tr, 1)) || 0, item: cellText(tr, 2), detail: cellText(tr, 3), owner: cellText(tr, 4) }));
  p.roles = rows('#p_roles').map((tr) => ({ role: cellText(tr, 0), duty: cellText(tr, 1), count: Number(cellText(tr, 2)) || 1 }));
  p.promo = rows('#p_promo').map((tr) => ({ phase: cellText(tr, 0), when: cellText(tr, 1), action: cellText(tr, 2) }));
  p.checklist = rows('#p_checklist').map((tr) => ({ done: tr.querySelector('input[type=checkbox]').checked, when: cellText(tr, 1), task: cellText(tr, 2) }));
  p.kpi = rows('#p_kpi').map((tr) => ({ name: cellText(tr, 0), target: cellText(tr, 1) }));
  p.signup = { method: val('#p_s_method'), capacity: val('#p_s_capacity'), fee: val('#p_s_fee'), deadline: val('#p_s_deadline'), note: val('#p_s_note') };
  return p;
}

function collectBudget() {
  return [...document.querySelectorAll('#budgetTable tbody tr')].map((tr, i) => {
    const g = (f) => tr.querySelector(`[data-bf="${f}"]`).value;
    return { category: g('category'), item: g('item'), spec: g('spec'), qty: Number(g('qty')) || 0, unit: g('unit'), unit_price: Number(g('unit_price')) || 0, note: g('note'), sort: i };
  });
}

function collectCopy() {
  const v = (cid) => val(`#${cid}`);
  return {
    generated_at: ev.copy.generated_at,
    wechat: { titles: [v('c_t1'), v('c_t2'), v('c_t3')], body: v('c_wechat') },
    moments: [v('c_m1'), v('c_m2')],
    xhs: { title: v('c_x_title'), body: v('c_x_body'), tags: v('c_x_tags').split(/\s+/).filter(Boolean).map((t) => t.replace(/^#/, '')) },
    group: [v('c_g1'), v('c_g2')],
    sms: [v('c_s1'), v('c_s2')],
    invite: val('#c_invite'),
  };
}

function collectWrap() {
  return { summary: val('#w_summary'), highlights: val('#w_highlights'), issues: val('#w_issues'), next: val('#w_next'), feedback: val('#w_feedback') };
}

// ───────────────────────── 保存与交互 ─────────────────────────
async function load() {
  ev = await api(`/api/events/${id}`);
  render();
}

async function run(fn, okMsg) {
  try {
    await fn();
    if (okMsg) toast(okMsg, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

/** 保存当前页（不 toast，失败抛错） */
async function saveCurrent() {
  if (tab === 'overview') {
    ev = await api(`/api/events/${id}`, {
      method: 'PATCH',
      body: {
        title: val('#b_title'),
        activity_type: val('#b_type'),
        subtitle: val('#b_subtitle'),
        date: val('#b_date'),
        start_time: val('#b_start'),
        end_time: val('#b_end'),
        venue: val('#b_venue'),
        address: val('#b_address'),
        capacity: Number(val('#b_capacity')),
        budget_total: Number(val('#b_budget')),
        audience: val('#b_audience'),
        organizer: val('#b_organizer'),
        host: val('#b_host'),
        contact: val('#b_contact'),
        fee: val('#b_fee'),
      },
    });
  } else if (tab === 'plan') {
    ev = await api(`/api/events/${id}/plan`, { method: 'PUT', body: { plan: collectPlan() } });
    ev = await api(`/api/events/${id}/budget`, { method: 'PUT', body: { items: collectBudget() } });
  } else if (tab === 'copy') {
    ev = await api(`/api/events/${id}/copy`, { method: 'PUT', body: { copy: collectCopy() } });
  } else if (tab === 'wrap') {
    ev = await api(`/api/events/${id}/wrap`, { method: 'PUT', body: collectWrap() });
  }
  dirty = false;
  render();
}

async function saveCurrentAction() {
  if (!PAGE_SAVE[tab] && tab !== 'wrap') return;
  try {
    await saveCurrent();
    toast('已保存', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

const actions = {
  publish: () =>
    run(async () => {
      if (!window.confirm('发布后将开放报名并自动生成提醒规则，确定发布？')) return;
      ev = await api(`/api/events/${id}/publish`, { method: 'POST' });
      render();
    }, '已发布，报名页已开放'),
  'copy-url': () => copyText(ev.public_url),
  'save-current': () => saveCurrentAction(),
  'save-basic': () => saveCurrentAction(),
  'save-plan': () => saveCurrentAction(),
  'save-budget': () => saveCurrentAction(),
  'save-copy': () => saveCurrentAction(),
  'save-wrap': () => saveCurrentAction(),
  'regen-plan': () =>
    run(async () => {
      if (ev.plan && !window.confirm('用模板重新生成会覆盖当前策划案、预算与文案，确定继续？')) return;
      ev = await api(`/api/events/${id}/generate/plan`, { method: 'POST' });
      render();
    }, '已重新生成策划案与文案'),
  'regen-copy': () =>
    run(async () => {
      ev = await api(`/api/events/${id}/generate/copy`, { method: 'POST' });
      render();
    }, '文案已重新生成'),
  'add-budget-row': () => {
    const tbody = document.querySelector('#budgetTable tbody');
    tbody.insertAdjacentHTML('beforeend', budgetRow({ category: '', item: '', spec: '', qty: 1, unit: '项', unit_price: 0, note: '' }));
    setDirty(true);
  },
  'del-budget-row': (btn) => {
    btn.closest('tr').remove();
    setDirty(true);
  },
  'add-li': (btn) => {
    const list = document.getElementById(btn.dataset.target);
    list.insertAdjacentHTML('beforeend', '<li><span contenteditable="true"></span><button class="x" data-act="del-li" title="删除">×</button></li>');
    list.lastElementChild.querySelector('span').focus();
    setDirty(true);
  },
  'del-li': (btn) => {
    btn.closest('li').remove();
    setDirty(true);
  },
  'add-risk': () => {
    const tbody = document.querySelector('#p_risks tbody');
    tbody.insertAdjacentHTML('beforeend', '<tr><td contenteditable="true"></td><td contenteditable="true"></td><td><button class="btn sm danger" data-act="del-risk" title="删除">×</button></td></tr>');
    setDirty(true);
  },
  'del-risk': (btn) => {
    btn.closest('tr').remove();
    setDirty(true);
  },
  'export-plan': () => download(`/api/events/${id}/plan.md`),
  'export-copy': () => download(`/api/events/${id}/copy.txt`),
  'export-wrap': () => download(`/api/events/${id}/wrap.md`),
  'export-csv': () => download(`/api/events/${id}/registrations.csv`),
  print: () => window.print(),
  'copy-field': (btn) => copyText(val(`#${btn.dataset.id}`)),
  'poster-ai': () =>
    run(async () => {
      toast('AI 生图约需 1 分钟，请稍候…');
      const r = await api(`/api/events/${id}/ai/poster`, { method: 'POST', body: {} });
      ev.ai_poster = r.url;
      posterOpts.aiBg = true;
      localStorage.setItem('jj_poster_ai_bg', '1');
      posterAiImg = null;
      posterAiImgUrl = '';
      render();
      toast(`AI 海报插画已生成（${r.model}，${Math.round(r.ms / 1000)} 秒）`, 'ok');
    }),
  'poster-download': () =>
    run(async () => {
      const canvas = $('#poster');
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `海报_${ev.title}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, '海报已下载'),
  'refresh-reg': () => run(loadRegs),
  'send-reminder': (btn) =>
    run(async () => {
      const r = await api(`/api/events/${id}/reminders/${btn.dataset.id}/send`, { method: 'POST' });
      ev = r.event;
      render();
      toast(`已发送，覆盖 ${r.sent} 人次`, 'ok');
    }),
  'run-reminders': () =>
    run(async () => {
      const r = await api(`/api/events/${id}/reminders/run`, { method: 'POST' });
      ev = r.event;
      render();
      toast(r.due ? `发送 ${r.due} 条提醒，覆盖 ${r.sent} 人次` : '当前没有到期提醒', 'ok');
    }),
  'sim-set': () =>
    run(async () => {
      const v = val('#simInput');
      if (!v) return toast('请先选择时间', 'err');
      const r = await api(`/api/events/${id}/sim`, { method: 'POST', body: { sim_now: v } });
      ev = r.event;
      render();
      toast(r.due ? `时间已拨到 ${cnTime(r.now)}，自动发送 ${r.due} 条提醒` : `时间已拨到 ${cnTime(r.now)}，暂无到期提醒`, 'ok');
    }),
  'sim-next': () =>
    run(async () => {
      const next = ev.reminders.find((r) => r.status === 'scheduled' && r.due_at);
      if (!next) return toast('没有待发送的提醒了', 'err');
      const t = new Date(next.due_at).getTime() + 5 * 60000;
      const shifted = new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 16);
      const r = await api(`/api/events/${id}/sim`, { method: 'POST', body: { sim_now: shifted } });
      ev = r.event;
      render();
      toast(r.due ? `时间已拨到 ${cnTime(r.now)}，自动发送 ${r.due} 条提醒` : `时间已拨到 ${cnTime(r.now)}`, 'ok');
    }),
  'sim-clear': () =>
    run(async () => {
      const r = await api(`/api/events/${id}/sim`, { method: 'POST', body: { sim_now: '' } });
      ev = r.event;
      render();
    }, '已恢复真实时间'),
  purge: () =>
    run(async () => {
      if (!window.confirm('将清除全部报名的姓名、手机号与备注，且不可恢复。确定清除？')) return;
      ev = await api(`/api/events/${id}/purge`, { method: 'POST' });
      render();
    }, '报名信息已清除'),

  // ── AI 抽屉 ──
  'ai-open': () => {
    AI.open = true;
    AI.tab = AI_PRESETS[tab]?.kind ? 'draft' : 'check';
    renderAi();
  },
  'ai-close': () => {
    AI.open = false;
    renderAi();
  },
  'ai-preset': (btn) => aiRun(btn.dataset.text),
  'ai-run': () => aiRun($('#aiText')?.value.trim() || ''),
  'ai-again': () => aiRun(AI.draft?.instruction || ''),
  'ai-discard': () => {
    clearDraft();
    renderAi();
  },
  'ai-load-snap': (btn) => {
    const kind = btn.dataset.kind;
    const snap = AI.snaps?.[kind];
    if (!snap?.data) return toast('没有可载入的快照', 'err');
    AI.tab = 'draft';
    AI.draft = { kind, data: snap.data, instruction: snap.instruction || '' };
    AI.error = '';
    renderAi();
    toast(`已载入 ${cnTime(snap.at)} 的草稿（不会自动写入）`, 'ok');
  },
  'ai-accept': () => run(() => aiAccept(false)),
  'ai-accept-all': () => run(() => aiAccept(true)),
  'check-run': () => checkRun(),
  'fix-budget': () =>
    run(async () => {
      ev = await api(`/api/events/${id}/check/fix`, { method: 'POST', body: { type: 'trim_budget' } });
      render();
      toast('已按比例缩小单价，预算压到上限内', 'ok');
      await checkRun({ ai: false });
    }),
  'chat-send': () => chatSend(),
  'chat-preset': (btn) => chatSend(btn.dataset.text),

  'audit-toggle': (btn) => {
    const table = btn.previousElementSibling.querySelector('table');
    const folded = table.classList.toggle('folded');
    btn.textContent = folded ? `展开全部 ${table.querySelectorAll('tbody tr').length} 条` : '收起';
  },
  next: async () => {
    const n = PAGE_NEXT[tab];
    if (!n) return;
    if (PAGE_SAVE[tab] && dirty) {
      try {
        await saveCurrent();
      } catch (e) {
        toast(e.message, 'err');
        return;
      }
    }
    tab = n[0];
    dirty = false;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },
  prev: () => {
    const p = PAGE_PREV[tab];
    if (!p) return;
    tab = p;
    dirty = false;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },
};

document.addEventListener('click', (e) => {
  const aiTab = e.target.closest('[data-ai-tab]');
  if (aiTab) {
    AI.tab = aiTab.dataset.aiTab;
    renderAi();
    return;
  }
  const tabEl = e.target.closest('[data-tab]');
  if (tabEl) {
    tab = tabEl.dataset.tab;
    dirty = false;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const fn = actions[btn.dataset.act];
  if (fn) {
    const r = fn(btn);
    if (r && typeof r.then === 'function') r.catch((err) => toast(err.message, 'err'));
  }
});

document.addEventListener('change', (e) => {
  if (e.target.name === 'ptheme') {
    posterOpts.theme = e.target.value;
    localStorage.setItem('jj_poster_theme', posterOpts.theme);
    redrawPoster();
  }
  if (e.target.id === 'psize') {
    posterOpts.size = e.target.value;
    redrawPoster();
  }
  if (e.target.id === 'paiBg') {
    posterOpts.aiBg = e.target.checked;
    localStorage.setItem('jj_poster_ai_bg', posterOpts.aiBg ? '1' : '0');
    redrawPoster();
  }
  if (e.target.id === 'checkAi') AI.checkAi = e.target.checked;
  if (e.target.closest('#panel') && !e.target.matches('[name="ptheme"], #psize, #paiBg')) setDirty(true);
});

document.addEventListener('input', (e) => {
  if (e.target.closest('#panel') && !e.target.matches('#psize, #paiBg')) setDirty(true);
  if (!e.target.matches('[data-bf]')) return;
  const tr = e.target.closest('tr');
  const qty = Number(tr.querySelector('[data-bf="qty"]').value) || 0;
  const price = Number(tr.querySelector('[data-bf="unit_price"]').value) || 0;
  tr.querySelector('[data-sub]').textContent = money(qty * price);
  const total = [...document.querySelectorAll('#budgetTable tbody tr')].reduce(
    (s, row) => s + (Number(row.querySelector('[data-bf="qty"]').value) || 0) * (Number(row.querySelector('[data-bf="unit_price"]').value) || 0),
    0,
  );
  $('#budgetTotal').textContent = money(total);
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveCurrentAction();
    return;
  }
  if (e.target.id === 'chatText' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    chatSend();
    return;
  }
  if (e.target.id === 'aiText' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    aiRun(e.target.value.trim());
  }
});

(async () => {
  if (!id) {
    $('#title').textContent = '缺少活动编号';
    return;
  }
  if (!PAGE_NAMES[tab]) tab = 'overview';
  try {
    meta = await api('/api/meta');
    await load();
  } catch (e) {
    $('#title').textContent = '加载失败';
    $('#panel').innerHTML = `<div class="card"><div class="empty">${esc(e.message)}</div></div>`;
  }
  if (qs('imported') === '1') {
    toast('已根据导入文件自动生成活动、策划案和文案，请核对', 'ok');
    const clean = new URL(location.href);
    clean.searchParams.delete('imported');
    history.replaceState(null, '', clean);
  }
  api('/api/ai/status')
    .then((s) => {
      AI.status = s;
      renderAi();
      loadSnaps();
    })
    .catch(() => {
      AI.status = { enabled: false };
      renderAi();
    });
})();