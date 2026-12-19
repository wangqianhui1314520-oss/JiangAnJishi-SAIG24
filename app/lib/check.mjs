// 江岸集事 · 活动体检（规则检查）
// 不联网、不花 token：把策划案、预算、文案、提醒、清单之间的不一致找出来。
// 每条问题：{ id, level: 'error'|'warn'|'info', section, title, detail, fix? }

import { timeToMin, parseDate, nowCN } from './util.mjs';
import { budgetTotal } from './plan.mjs';

const pad2 = (n) => String(n).padStart(2, '0');

/** '14:00–14:20' / '14:00-14:20' / '14:00 至 14:20' → { s, e }（分钟） */
export function parseRange(text) {
  const m = /(\d{1,2}):(\d{2})\s*[–\-—~至到]\s*(\d{1,2}):(\d{2})/.exec(String(text || ''));
  if (!m) return null;
  return { s: Number(m[1]) * 60 + Number(m[2]), e: Number(m[3]) * 60 + Number(m[4]) };
}

const fmt = (min) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;

function mdToDate(when, today) {
  const m = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(String(when || ''));
  if (!m) return null;
  return `${today.slice(0, 4)}-${pad2(Number(m[1]))}-${pad2(Number(m[2]))}`;
}

function allCopyTexts(copy) {
  if (!copy) return [];
  const out = [];
  const push = (where, text) => {
    if (typeof text === 'string' && text.trim()) out.push({ where, text });
  };
  (copy.wechat?.titles || []).forEach((t, i) => push(`公众号标题 ${i + 1}`, t));
  push('公众号正文', copy.wechat?.body);
  (copy.moments || []).forEach((t, i) => push(`朋友圈 ${i + 1}`, t));
  push('小红书标题', copy.xhs?.title);
  push('小红书正文', copy.xhs?.body);
  (copy.group || []).forEach((t, i) => push(`社群 ${i + 1}`, t));
  (copy.sms || []).forEach((t, i) => push(`短信 ${i + 1}`, t));
  push('邀请函', copy.invite);
  return out;
}

/**
 * 规则体检。today 形如 '2026-12-19'；now 形如 '2026-12-19T14:30:00+08:00'
 */
export function runChecks({ ev, plan, budget = [], copy = null, reminders = [], today, now, simNow = '' }) {
  const issues = [];
  const add = (level, section, title, detail, extra = {}) => issues.push({ id: `c${issues.length + 1}`, level, section, title, detail, ...extra });
  const startMin = timeToMin(ev.start_time || '14:00');
  const endMin = timeToMin(ev.end_time || '16:30');
  const cap = Number(ev.capacity) || 0;

  // 1. 活动日期
  if (ev.date < today) add('error', 'overview', '活动日期已过', `活动日期是 ${ev.date}，早于今天（${today}）。如仍要使用请修改日期。`);

  // 2. 流程时间
  if (!plan) {
    add('error', 'plan', '还没有策划案', '先到「策划案」页让 AI 起草或使用模板生成。', { fix: { type: 'goto', tab: 'plan', label: '去策划案' } });
  } else {
    const rows = plan.timeline || [];
    if (rows.length < 3) add('warn', 'plan', '活动流程过短', `当前只有 ${rows.length} 个环节，建议至少 4 个环节（含签到与收尾）。`);
    let prevEnd = null;
    let firstStart = null;
    let lastEnd = null;
    let badFormat = 0;
    rows.forEach((t, i) => {
      const r = parseRange(t.time);
      if (!r) {
        badFormat++;
        return;
      }
      if (r.s >= r.e) add('error', 'plan', `流程第 ${i + 1} 段时间倒挂`, `「${t.item}」时间 ${t.time} 结束早于或等于开始。`);
      if (i === 0) firstStart = r.s;
      lastEnd = r.e;
      if (prevEnd !== null) {
        if (r.s < prevEnd) add('error', 'plan', `流程第 ${i} 与第 ${i + 1} 段时间重叠`, `上一环节到 ${fmt(prevEnd)}，下一环节 ${t.time} 提前开始。`);
        else if (r.s > prevEnd) add('warn', 'plan', `流程中间有 ${r.s - prevEnd} 分钟空档`, `「${rows[i - 1].item}」到「${t.item}」之间没有安排。`);
      }
      prevEnd = r.e;
    });
    if (badFormat) add('warn', 'plan', `有 ${badFormat} 个环节的时间格式无法识别`, '时间应写成 14:00–14:20 这样的起止格式。');
    if (firstStart !== null && firstStart !== startMin) {
      if (firstStart < startMin) add('error', 'plan', '流程开始早于活动开始时间', `流程从 ${fmt(firstStart)} 开始，活动 ${ev.start_time} 才开始。`);
      else add('warn', 'plan', '流程开始时间与活动开始时间不一致', `流程 ${fmt(firstStart)} 开始，活动写的是 ${ev.start_time}。`);
    }
    if (lastEnd !== null && lastEnd !== endMin) {
      if (lastEnd > endMin) add('error', 'plan', '流程结束晚于活动结束时间', `流程到 ${fmt(lastEnd)} 才结束，活动 ${ev.end_time} 就结束。`);
      else add('warn', 'plan', '流程结束时间早于活动结束时间', `流程 ${fmt(lastEnd)} 结束，活动写的是 ${ev.end_time}，会空出 ${endMin - lastEnd} 分钟。`);
    }
  }

  // 3. 预算
  const total = budgetTotal(budget);
  const limit = Number(ev.budget_total) || 0;
  if (limit > 0 && total > limit) {
    add('error', 'budget', '预算超出上限', `预算明细合计 ${total} 元，超过上限 ${limit} 元 共 ${Math.round((total - limit) * 100) / 100} 元。`, {
      fix: { type: 'trim_budget', label: '一键压到上限内' },
    });
  }
  // 4. 物料数量与名额
  for (const b of budget) {
    const name = `${b.item || ''}${b.spec || ''}`;
    const perPerson = /(饮用水|矿泉水|材料包|包装|导览手册|节目单|纸笔|手册|礼品|伴手礼|纪念品)/.test(name);
    const qty = Number(b.qty) || 0;
    if (perPerson && cap > 0 && qty > 0 && qty < cap) {
      add('warn', 'budget', `「${b.item}」数量少于名额`, `数量 ${qty}${b.unit || ''}，名额 ${cap} 人，按人手一份算还差 ${cap - qty}。`);
    }
  }

  // 5. 文案日期一致性
  if (copy) {
    const evMd = `${parseDate(ev.date).m}月${parseDate(ev.date).d}日`;
    const target = { m: parseDate(ev.date).m, d: parseDate(ev.date).d };
    const wrong = new Map();
    for (const { where, text } of allCopyTexts(copy)) {
      for (const m of text.matchAll(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) {
        const mm = Number(m[1]);
        const dd = Number(m[2]);
        // 报名截止日、材料提交日等不是活动日期，跳过
        const before = text.slice(Math.max(0, (m.index || 0) - 12), m.index || 0);
        const after = text.slice((m.index || 0) + m[0].length, (m.index || 0) + m[0].length + 32);
        if (/截止|截至|报名截|前报名/.test(before) || /报满|前通过报名|前报名/.test(after)) continue;
        if (mm !== target.m || dd !== target.d) {
          const label = `${mm}月${dd}日`;
          if (!wrong.has(label)) wrong.set(label, where);
        }
      }
    }
    if (wrong.size) {
      const list = [...wrong.entries()].map(([d, w]) => `${d}（${w}）`).join('、');
      add('warn', 'copy', '文案里的日期与活动日期不一致', `活动日期是 ${evMd}，但文案里出现了：${list}。`, { fix: { type: 'goto', tab: 'copy', label: '去文案页' } });
    }
  }

  // 6. 执行清单过期未勾选
  if (plan?.checklist) {
    const overdue = plan.checklist.filter((c) => !c.done && mdToDate(c.when, today) && mdToDate(c.when, today) < today);
    if (overdue.length) {
      add('warn', 'plan', `执行清单有 ${overdue.length} 项已过期未完成`, overdue.slice(0, 3).map((c) => `${c.when} ${c.task}`).join('；'), { fix: { type: 'goto', tab: 'plan', label: '去执行清单' } });
    }
  }

  // 7. 提醒
  if (ev.status === 'published') {
    const cur = simNow || now;
    const due = reminders.filter((r) => r.status === 'scheduled' && r.due_at && r.due_at <= cur);
    if (due.length) add('warn', 'remind', `有 ${due.length} 条提醒已到点但未发送`, due.map((r) => r.label).join('、') + '。服务未运行时到点不会发送，可点「立即检查到期提醒」。', { fix: { type: 'goto', tab: 'remind', label: '去提醒页' } });
    if (reminders.length < 5) add('info', 'remind', '提醒规则不完整', `当前只有 ${reminders.length} 条规则，建议到提醒页重新生成规则。`, { fix: { type: 'goto', tab: 'remind', label: '去提醒页' } });
  }

  // 8. 必填信息
  if (!ev.venue) add('warn', 'overview', '没有填写活动地点', '策划案、文案和海报都会用到地点，请到基本信息补充。', { fix: { type: 'goto', tab: 'overview', label: '去基本信息' } });
  if (!ev.audience) add('info', 'overview', '没有填写目标受众', '填写后策划案和文案会更准确。', { fix: { type: 'goto', tab: 'overview', label: '去基本信息' } });
  if (!Number(ev.budget_total)) add('info', 'overview', '没有设置预算上限', '不设上限也能出预算明细，但无法检查是否超支。', { fix: { type: 'goto', tab: 'overview', label: '去基本信息' } });

  const summary = { errors: issues.filter((i) => i.level === 'error').length, warns: issues.filter((i) => i.level === 'warn').length, infos: issues.filter((i) => i.level === 'info').length };
  return { issues, summary, checked_at: now || nowCN(), total: total };
}

/** 预算压到上限以内：等比缩小单价，保留两位小数，并确保合计不超过上限 */
export function trimBudgetToCap(budget, cap) {
  const total = budgetTotal(budget);
  if (!(cap > 0) || total <= cap) return budget;
  const ratio = cap / total;
  const rows = budget.map((b) => ({ ...b, unit_price: Math.floor((Number(b.unit_price) || 0) * ratio * 100) / 100 }));
  return rows;
}