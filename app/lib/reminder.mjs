// 江岸集事 · 自动提醒
// 活动发布后按规则生成提醒，到点自动发送（本地模拟短信，写入发件箱）。
// 发件箱只保存掩码手机号，报名信息不外发。

import { isoCN, addDays, dateLabel, maskPhone, uid } from './util.mjs';

export const RULES = [
  { rule: 'confirm', label: '报名成功即时确认', when: () => '', body: '报名成功即发送，含票号' },
  { rule: 'd3', label: '活动前 3 天提醒', when: (ev) => isoCN(addDays(ev.date, -3), '10:00') },
  { rule: 'd1', label: '活动前 1 天提醒', when: (ev) => isoCN(addDays(ev.date, -1), '19:00') },
  { rule: 'h2', label: '活动当天 2 小时前', when: (ev) => isoCN(ev.date, ev.start_time, -120) },
  { rule: 'after1', label: '活动后 1 天回访', when: (ev) => isoCN(addDays(ev.date, 1), '10:00') },
];

export const RULE_LABELS = Object.fromEntries(RULES.map((r) => [r.rule, r.label]));

/** 生成或刷新提醒规则：已发送的不动，未发送的按最新活动日期重算时间 */
export function buildReminders(db, ev) {
  const existing = db.prepare('SELECT * FROM reminders WHERE event_id = ?').all(ev.id);
  const byRule = Object.fromEntries(existing.map((r) => [r.rule, r]));
  const ins = db.prepare(
    'INSERT INTO reminders (id, event_id, rule, label, due_at, status, sent_at, sent_count, body) VALUES (?,?,?,?,?,?,?,?,?)',
  );
  const upd = db.prepare('UPDATE reminders SET label = ?, due_at = ?, body = ? WHERE id = ?');
  for (const r of RULES) {
    const due = r.when(ev);
    const body = r.body || sampleBody(r.rule, ev);
    const cur = byRule[r.rule];
    if (!cur) {
      ins.run(uid('rem'), ev.id, r.rule, r.label, due, 'scheduled', '', 0, body);
    } else if (cur.status !== 'sent') {
      upd.run(r.label, due, body, cur.id);
    }
  }
}

const whenText = (ev) => `${dateLabel(ev.date)} ${ev.start_time}`;
const whereText = (ev) => ev.venue || '待定场地';

/** 提醒正文样例（列表里展示用，不含个人信息） */
export function sampleBody(rule, ev) {
  const t = whenText(ev);
  const w = whereText(ev);
  switch (rule) {
    case 'd3':
      return `【${ev.organizer || '主办方'}】{姓名}您好，「${ev.title}」将于${t}在${w}举行，名额有限。如需调整请通过报名页取消。`;
    case 'd1':
      return `【${ev.organizer || '主办方'}】{姓名}您好，明天见！「${ev.title}」${t}开始，地点：${w}。请提前 10 分钟到场签到。`;
    case 'h2':
      return `【${ev.organizer || '主办方'}】{姓名}您好，「${ev.title}」2 小时后开始（${ev.start_time}），地点：${w}。请凭票号签到。`;
    case 'after1':
      return `【${ev.organizer || '主办方'}】{姓名}您好，感谢参加「${ev.title}」。欢迎填写活动反馈。报名信息仅用于本次活动。`;
    case 'confirm':
      return `【${ev.organizer || '主办方'}】{姓名}您好，已收到您对「${ev.title}」的报名，票号 {票号}。时间：${t}，地点：${w}。报名信息仅用于本次活动。`;
    default:
      return '';
  }
}

/** 针对某位报名者的提醒正文 */
export function reminderBody(rule, ev, reg, link = '') {
  const t = whenText(ev);
  const w = whereText(ev);
  const org = ev.organizer || '主办方';
  const tail = link ? ` 报名页：${link}` : '';
  switch (rule) {
    case 'd3':
      return `【${org}】${reg.name}您好，「${ev.title}」将于${t}在${w}举行，名额有限。如需调整请通过报名页取消，凭票号 ${reg.ticket} 入场。${tail}`;
    case 'd1':
      return `【${org}】${reg.name}您好，明天见！「${ev.title}」${t}开始，地点：${w}。请提前 10 分钟到场签到，票号 ${reg.ticket}。${tail}`;
    case 'h2':
      return `【${org}】${reg.name}您好，「${ev.title}」2 小时后开始（${ev.start_time}），地点：${w}。请凭票号 ${reg.ticket} 签到。${tail}`;
    case 'after1':
      return `【${org}】${reg.name}您好，感谢参加「${ev.title}」。欢迎填写活动反馈。报名信息仅用于本次活动。${tail}`;
    case 'confirm':
      return confirmBody(ev, reg, link);
    default:
      return '';
  }
}

export function confirmBody(ev, reg, link = '') {
  const org = ev.organizer || '主办方';
  const tail = link ? ` 报名页：${link}` : '';
  return `【${org}】${reg.name}您好，已收到您对「${ev.title}」的报名，票号 ${reg.ticket}，${reg.people} 人。时间：${whenText(ev)}，地点：${whereText(ev)}。报名信息仅用于本次活动。${tail}`;
}

/** 发送一条提醒：给所有有效报名者各写一条发件箱记录 */
export function sendReminder(db, ev, rem, now, link = '') {
  const regs = db
    .prepare("SELECT * FROM registrations WHERE event_id = ? AND status != 'cancelled'")
    .all(ev.id);
  const ins = db.prepare(
    'INSERT INTO outbox (id, event_id, reminder_id, rule, to_name, to_phone_mask, channel, body, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  );
  let count = 0;
  for (const r of regs) {
    ins.run(uid('out'), ev.id, rem.id, rem.rule, r.name, maskPhone(r.phone), '本地模拟短信', reminderBody(rem.rule, ev, r, link), now);
    count += Number(r.people) || 1;
  }
  db.prepare('UPDATE reminders SET status = ?, sent_at = ?, sent_count = ? WHERE id = ?').run('sent', now, count, rem.id);
  return count;
}

/** 执行所有到期提醒，返回 { due, sent } */
export function runDue(db, ev, now, link = '') {
  const due = db
    .prepare("SELECT * FROM reminders WHERE event_id = ? AND status = 'scheduled' AND due_at != '' AND due_at <= ? ORDER BY due_at")
    .all(ev.id, now);
  let sent = 0;
  for (const rem of due) sent += sendReminder(db, ev, rem, now, link);
  return { due: due.length, sent };
}

/** 报名成功时写一条即时确认 */
export function sendConfirm(db, ev, reg, now, link = '') {
  db.prepare(
    'INSERT INTO outbox (id, event_id, reminder_id, rule, to_name, to_phone_mask, channel, body, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(uid('out'), ev.id, '', 'confirm', reg.name, maskPhone(reg.phone), '本地模拟短信', confirmBody(ev, reg, link), now);
  db.prepare("UPDATE reminders SET status = 'sent', sent_at = ?, sent_count = sent_count + ? WHERE event_id = ? AND rule = 'confirm'").run(
    now,
    Number(reg.people) || 1,
    ev.id,
  );
}
