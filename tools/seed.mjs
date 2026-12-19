// 江岸集事 · 造完整样例
// 用法：node tools/seed.mjs            重建两套样例活动（不影响其他活动）
//       node tools/seed.mjs --reset    先清空全部活动再重建
// 样例一：进行中的活动（可演示报名、提醒）；样例二：已结束的活动（可演示小结）。
// 报名人姓名与手机号均为测试数据。

import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { openDb, getEvent, getEventBySlug, audit, updateEvent } from '../app/lib/db.mjs';
import { nowCN, addDays, uid, ticketCode, maskPhone, isoCN } from '../app/lib/util.mjs';
import { generatePlan, buildBudget, budgetNote } from '../app/lib/plan.mjs';
import { generateCopy } from '../app/lib/copy.mjs';
import { buildReminders, sendReminder, sendConfirm } from '../app/lib/reminder.mjs';
import { wrapStats } from '../app/lib/wrap.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DB_PATH = process.env.DB_PATH || join(ROOT, 'app', 'data', 'jiangan.sqlite');
const BASE = (process.env.BASE_URL || 'http://localhost:3210').replace(/\/+$/, '');
const db = openDb(DB_PATH);
const today = nowCN().slice(0, 10);

function removeEvent(ev) {
  for (const t of ['budget_items', 'registrations', 'reminders', 'outbox', 'audit']) {
    db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).run(ev.id);
  }
  db.prepare('DELETE FROM events WHERE id = ?').run(ev.id);
}

function createEvent(f) {
  const id = uid('ev');
  const now = nowCN();
  const ev = {
    id,
    slug: f.slug,
    title: f.title,
    subtitle: f.subtitle || '',
    activity_type: f.type,
    date: f.date,
    start_time: f.start,
    end_time: f.end,
    venue: f.venue,
    address: f.address || '',
    capacity: f.capacity,
    budget_total: f.budget || 0,
    audience: f.audience || '',
    organizer: f.organizer || '江岸区墨以文化',
    host: f.host || '',
    contact: f.contact || '',
    fee: f.fee || '免费参加',
    status: 'published',
    published_at: f.published_at,
    created_at: f.published_at,
    updated_at: now,
  };
  const cols = Object.keys(ev);
  db.prepare(`INSERT INTO events (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => ev[c]));
  let fresh = getEvent(db, id);
  const plan = generatePlan(fresh);
  const budget = buildBudget(fresh, plan.type_key);
  plan.budget_note = budgetNote(fresh, budget.total);
  updateEvent(db, id, {
    activity_type: plan.type_key,
    plan_json: JSON.stringify(plan),
    copy_json: JSON.stringify(generateCopy(fresh, plan, `${BASE}/e/${fresh.slug}`)),
  });
  const ins = db.prepare(
    'INSERT INTO budget_items (id, event_id, category, item, spec, qty, unit, unit_price, note, sort) VALUES (?,?,?,?,?,?,?,?,?,?)',
  );
  budget.items.forEach((b, i) => ins.run(b.id, id, b.category, b.item, b.spec, b.qty, b.unit, b.unit_price, b.note, i));
  fresh = getEvent(db, id);
  buildReminders(db, fresh);
  audit(db, id, '创建活动', `「${fresh.title}」（样例数据）`, f.published_at);
  audit(db, id, '发布活动', '开放报名并生成自动提醒', f.published_at);
  return fresh;
}

let phoneSeq = 1;
const nextPhone = () => `1380000${String(phoneSeq++).padStart(4, '0')}`;

function addReg(ev, { name, people = 1, channel, note = '', at, checkedIn = '' }) {
  const phone = nextPhone();
  const reg = {
    id: uid('reg'),
    event_id: ev.id,
    name,
    phone,
    people,
    channel,
    note,
    consent: 1,
    consent_at: at,
    ticket: ticketCode(),
    status: 'confirmed',
    created_at: at,
    checked_in_at: checkedIn,
  };
  const cols = Object.keys(reg);
  db.prepare(`INSERT INTO registrations (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => reg[c]));
  sendConfirm(db, ev, reg, at, `${BASE}/e/${ev.slug}`);
  audit(db, ev.id, '报名', `${maskPhone(phone)} 报名 ${people} 人，票号 ${reg.ticket}`, at);
  return reg;
}

/** 把已经到点的提醒按到期时间补发 */
function flushDue(ev) {
  const now = nowCN();
  const due = db
    .prepare("SELECT * FROM reminders WHERE event_id = ? AND status = 'scheduled' AND due_at != '' AND due_at <= ? ORDER BY due_at")
    .all(ev.id, now);
  for (const rem of due) {
    const n = sendReminder(db, ev, rem, rem.due_at, `${BASE}/e/${ev.slug}`);
    audit(db, ev.id, '自动提醒', `到点发送「${rem.label}」，覆盖 ${n} 人次`, rem.due_at);
  }
}

if (process.argv.includes('--reset')) {
  for (const ev of db.prepare('SELECT * FROM events').all()) removeEvent(ev);
  console.log('已清空全部活动');
}
for (const slug of ['sample-walk', 'sample-reading']) {
  const old = getEventBySlug(db, slug);
  if (old) removeEvent(old);
}

// ── 样例一：进行中的活动 ──
const walkDate = addDays(today, 3);
const A = createEvent({
  slug: 'sample-walk',
  title: '巷陌江岸 · 冬日老街漫步',
  subtitle: '跟着本地讲述人，走读江岸老街巷的日常与建筑',
  type: 'walk',
  date: walkDate,
  start: '14:00',
  end: '16:30',
  venue: '黎黄陂路片区',
  address: '武汉市江岸区黎黄陂路',
  capacity: 20,
  budget: 1500,
  audience: '对城市文化感兴趣的市民',
  host: '江岸集事志愿讲解队',
  contact: '报名页留言',
  published_at: isoCN(addDays(today, -2), '10:00'),
});

const walkRegs = [
  ['陈静', 1, '公众号', '带一位老人同行'],
  ['李伟', 2, '朋友圈', ''],
  ['王芳', 1, '小红书', '想多听建筑部分'],
  ['张磊', 1, '社群', ''],
  ['刘洋', 2, '公众号', ''],
  ['赵敏', 1, '朋友推荐', ''],
  ['周涛', 1, '公众号', ''],
  ['吴倩', 2, '小红书', ''],
  ['郑浩', 1, '社群', ''],
  ['孙丽', 1, '公众号', ''],
  ['马超', 2, '朋友推荐', '第一次参加'],
  ['朱琳', 1, '朋友圈', ''],
  ['胡斌', 1, '现场', ''],
];
walkRegs.forEach(([name, people, channel, note], i) => {
  const day = addDays(today, i < 5 ? -2 : i < 10 ? -1 : 0);
  const at = isoCN(day, '10:00', i * 37 + 5);
  const future = new Date(at).getTime() > Date.now();
  addReg(A, { name, people, channel, note, at: future ? nowCN() : at });
});
flushDue(A);

// ── 样例二：已结束的活动 ──
const readDate = addDays(today, -7);
const B = createEvent({
  slug: 'sample-reading',
  title: '江岸书房 · 冬日读书会',
  subtitle: '围炉共读一本书，聊聊老街与日常',
  type: 'talk',
  date: readDate,
  start: '14:30',
  end: '16:30',
  venue: '江岸社区书房',
  address: '武汉市江岸区（具体地址以报名通知为准）',
  capacity: 16,
  budget: 800,
  audience: '社区居民、读书爱好者',
  host: '社区读书会主理人',
  contact: '报名页留言',
  published_at: isoCN(addDays(today, -14), '09:30'),
});

const readRegs = [
  ['陈静', 1, '公众号', true],
  ['李伟', 2, '朋友圈', true],
  ['王芳', 1, '小红书', true],
  ['张磊', 1, '社群', true],
  ['刘洋', 2, '公众号', true],
  ['赵敏', 1, '朋友推荐', true],
  ['周涛', 1, '公众号', true],
  ['吴倩', 1, '小红书', false],
  ['郑浩', 1, '社群', true],
  ['孙丽', 1, '公众号', true],
  ['马超', 1, '朋友推荐', true],
  ['朱琳', 1, '朋友圈', true],
  ['胡斌', 1, '现场', true],
  ['何雪', 1, '公众号', false],
];
readRegs.forEach(([name, people, channel, checked], i) => {
  const at = isoCN(addDays(readDate, -5 + Math.floor(i / 4)), '11:00', i * 23);
  addReg(B, {
    name,
    people,
    channel,
    at,
    checkedIn: checked ? isoCN(readDate, '14:20', i * 2) : '',
  });
});
// 一笔已取消的报名
addReg(B, { name: '林峰', people: 1, channel: '公众号', note: '临时有事', at: isoCN(addDays(readDate, -4), '15:10') });
db.prepare("UPDATE registrations SET status = 'cancelled' WHERE event_id = ? AND name = '林峰'").run(B.id);
audit(db, B.id, '取消报名', '票号已释放 1 个名额', isoCN(addDays(readDate, -2), '20:00'));
flushDue(B);

const wrap = {
  summary: `「${B.title}」${readDate} 在${B.venue}举行，报名 16 人，到场 14 人（到场率 87.5%），预算预估与上限基本持平。`,
  highlights: '1. 主讲人从本地生活切入，参与者提问积极，互动环节超时约 10 分钟仍不愿结束。\n2. 小规模（16 人）让每个人都有发言机会。\n3. 现场共读环节带动 3 位新参与者加入社群。',
  issues: '1. 报名表发布偏晚，开放报名 2 天后名额才报满。\n2. 提醒短信在活动前 1 天发出，部分参与者未及时查看。\n3. 现场签到表与线上名单人工核对耗时约 10 分钟。',
  next: '1. 提前 5 天开放报名，发布当天同步社群转发。\n2. 活动当天 2 小时前再发一次提醒。\n3. 签到改用票号核销，减少人工核对。',
  feedback: '回收反馈 11 份，其中 10 份表示愿意参加下一场，1 份建议增加场地指引。',
  updated_at: isoCN(addDays(readDate, 1), '11:30'),
};
updateEvent(db, B.id, { wrap_json: JSON.stringify(wrap) });
audit(db, B.id, '保存活动小结', '人工填写', wrap.updated_at);

// ── 输出 ──
const show = (ev, label) => {
  const s = wrapStats(db, ev);
  console.log(`${label}「${ev.title}」`);
  console.log(`  日期：${ev.date} ${ev.start_time}–${ev.end_time}　地点：${ev.venue}`);
  console.log(`  报名 ${s.reg_people}/${s.capacity} 人，到场 ${s.checked_people} 人，提醒已发 ${s.reminders_sent}/${s.reminders_total}，发件箱 ${s.outbox_count} 条`);
  console.log(`  管理页：${BASE}/event.html?id=${ev.id}`);
  console.log(`  报名页：${BASE}/e/${ev.slug}`);
};
show(A, '样例一（进行中）');
show(B, '样例二（已结束）');
console.log('完成。');
