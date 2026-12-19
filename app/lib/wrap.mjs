// 江岸集事 · 活动后小结
// 统计报名、签到、渠道、预算与提醒执行情况，配合可编辑的亮点 / 待改进 / 下一步，输出一页小结。

import { dateLabel } from './util.mjs';

const round1 = (n) => Math.round(n * 10) / 10;
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function wrapStats(db, ev) {
  const regs = db.prepare('SELECT * FROM registrations WHERE event_id = ?').all(ev.id);
  const active = regs.filter((r) => r.status !== 'cancelled');
  const people = active.reduce((s, r) => s + (Number(r.people) || 1), 0);
  const checked = active.filter((r) => r.checked_in_at);
  const checkedPeople = checked.reduce((s, r) => s + (Number(r.people) || 1), 0);
  const channels = {};
  for (const r of active) {
    const key = r.channel || '其他';
    channels[key] = (channels[key] || 0) + (Number(r.people) || 1);
  }
  const budget = db.prepare('SELECT * FROM budget_items WHERE event_id = ? ORDER BY sort').all(ev.id);
  const budgetSum = money(budget.reduce((s, b) => s + (Number(b.qty) || 0) * (Number(b.unit_price) || 0), 0));
  const budgetTotal = money(ev.budget_total);
  const reminders = db.prepare('SELECT * FROM reminders WHERE event_id = ? ORDER BY due_at').all(ev.id);
  const outboxCount = db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE event_id = ?').get(ev.id).n;
  const cap = Number(ev.capacity) || 0;
  return {
    capacity: cap,
    reg_count: active.length,
    reg_people: people,
    cancelled: regs.length - active.length,
    checked_count: checked.length,
    checked_people: checkedPeople,
    checkin_rate: people ? round1((checkedPeople / people) * 100) : 0,
    fill_rate: cap ? round1((people / cap) * 100) : 0,
    channels: Object.entries(channels)
      .map(([name, n]) => ({ name, n }))
      .sort((a, b) => b.n - a.n),
    budget_sum: budgetSum,
    budget_total: budgetTotal,
    budget_diff: budgetTotal ? money(budgetSum - budgetTotal) : null,
    reminders_total: reminders.length,
    reminders_sent: reminders.filter((r) => r.status === 'sent').length,
    reminders_scheduled: reminders.filter((r) => r.status === 'scheduled').length,
    outbox_count: outboxCount,
    purged: !!ev.purged_at,
  };
}

/** 一句话结论：没填就按数据自动生成 */
export function wrapSummary(ev, wrap, stats) {
  if (wrap?.summary) return wrap.summary;
  const budgetText = stats.budget_total
    ? `预算预估 ${stats.budget_sum} 元 / 上限 ${stats.budget_total} 元`
    : `预算预估 ${stats.budget_sum} 元`;
  return `「${ev.title}」${dateLabel(ev.date)}在${ev.venue || '待定场地'}举行，报名 ${stats.reg_people} 人，到场 ${stats.checked_people} 人（到场率 ${stats.checkin_rate}%），${budgetText}。`;
}

export function renderWrapMd(ev, wrap, stats) {
  const L = [];
  L.push(`# 「${ev.title}」活动小结`, '');
  L.push(`> ${wrapSummary(ev, wrap, stats)}`, '');
  L.push(`- 时间：${dateLabel(ev.date)} ${ev.start_time}–${ev.end_time}`);
  L.push(`- 地点：${ev.venue || '待定'}`);
  L.push(`- 主办：${ev.organizer || '—'}`);
  L.push(`- 名额：${stats.capacity} 人`, '');
  L.push('## 一、数据概览', '', '| 指标 | 数值 |', '|---|---|');
  L.push(`| 报名人数 | ${stats.reg_people} 人（${stats.reg_count} 笔） |`);
  L.push(`| 名额报满率 | ${stats.fill_rate}% |`);
  L.push(`| 实际到场 | ${stats.checked_people} 人 |`);
  L.push(`| 到场率 | ${stats.checkin_rate}% |`);
  L.push(`| 取消报名 | ${stats.cancelled} 笔 |`);
  L.push(`| 预算预估 | ${stats.budget_sum} 元${stats.budget_total ? `（上限 ${stats.budget_total} 元，${stats.budget_diff > 0 ? '超出' : '结余'} ${Math.abs(stats.budget_diff)} 元）` : ''} |`);
  L.push(`| 提醒执行 | ${stats.reminders_sent} / ${stats.reminders_total} 条已发送，发件箱 ${stats.outbox_count} 条 |`);
  L.push(`| 报名信息 | ${stats.purged ? `已于 ${ev.purged_at.slice(0, 16).replace('T', ' ')} 清除` : '活动结束后按约定清除'} |`);
  if (stats.channels.length) {
    L.push('', '## 二、报名渠道', '', '| 渠道 | 人数 |', '|---|---|');
    stats.channels.forEach((c) => L.push(`| ${c.name} | ${c.n} |`));
  }
  L.push('', '## 三、活动亮点', '', wrap?.highlights || '（待填写）', '');
  L.push('## 四、待改进', '', wrap?.issues || '（待填写）', '');
  L.push('## 五、下一步', '', wrap?.next || '（待填写）', '');
  if (wrap?.feedback) L.push('## 六、参与者反馈', '', wrap.feedback, '');
  if (wrap?.updated_at) L.push('', `更新于 ${wrap.updated_at}`);
  L.push('');
  return L.join('\n');
}
