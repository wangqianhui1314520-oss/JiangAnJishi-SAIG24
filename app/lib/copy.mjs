// 江岸集事 · 宣传文案生成
// 按活动信息套用模板，输出公众号、朋友圈、小红书、社群、短信、邀请函六类文案。
// 文案只描述活动本身，不写入任何未经核实的历史事实。

import { dateLabel, addDays, shortDate, nowCN } from './util.mjs';
import { TYPE_SHORT } from './plan.mjs';

export function generateCopy(ev, plan, link = '') {
  const typeKey = plan?.type_key || ev.activity_type || 'talk';
  const typeName = plan?.type_name || '文化活动';
  const typeShort = TYPE_SHORT[typeKey] || '活动';
  const audience = plan?.audience || ev.audience || '社区居民';
  const highlights = plan?.highlights?.length ? plan.highlights : ['内容充实，流程紧凑', `名额有限（限 ${ev.capacity} 人）`];
  const when = `${dateLabel(ev.date)} ${ev.start_time}–${ev.end_time}`;
  const where = ev.venue || '待定场地';
  const fee = ev.fee || '免费参加';
  const org = ev.organizer || '主办方';
  const deadline = plan?.signup?.deadline || `${dateLabel(addDays(ev.date, -1))} 20:00`;
  const linkText = link || '（报名链接）';
  const subtitle = ev.subtitle || `${typeShort}｜${when}｜${where}`;

  const titles = [
    `${ev.title}｜${dateLabel(ev.date)}，在${where}见面`,
    `名额 ${ev.capacity} 人的${typeShort}，这次别错过`,
    `${org}请你来：${ev.title}`,
  ];

  const wechatBody = [
    `${org}邀请你参加「${ev.title}」。`,
    '',
    subtitle,
    '',
    `这是一场面向${audience}的${typeName}。`,
    '',
    ...highlights.map((h) => `· ${h}`),
    '',
    '活动信息',
    `· 时间：${when}`,
    `· 地点：${where}`,
    `· 名额：${ev.capacity} 人（满员即止）`,
    `· 费用：${fee}`,
    `· 主办：${org}`,
    '',
    '报名方式',
    `扫描海报二维码或打开报名链接，填写姓名与手机号即可报名：${linkText}`,
    '报名成功后会生成入场票号，活动前我们也会通过短信提醒。',
    `报名截止：${deadline}。`,
    '',
    '报名信息仅用于本次活动，结束后按约定清除。',
    '',
    `—— ${org}`,
  ].join('\n');

  const moments = [
    `${dateLabel(ev.date)}，${where}，「${ev.title}」开放报名。限 ${ev.capacity} 人，${fee}。想来的扫海报二维码，或直接找我要报名链接。`,
    `这个${typeShort}排上日程了：${ev.title}。${highlights[0]}。${dateLabel(ev.date)}见，位置只有 ${ev.capacity} 个。`,
  ];

  const xhsTitle = `${ev.title}｜${ev.capacity}人小团${typeShort}`.slice(0, 20);
  const xhsBody = [
    subtitle,
    '',
    `📍 地点：${where}`,
    `🕒 时间：${when}`,
    `👥 名额：${ev.capacity} 人`,
    `💰 费用：${fee}`,
    '',
    ...highlights.map((h) => `✅ ${h}`),
    '',
    `报名：扫海报二维码，或私信发「报名」`,
    `截止：${deadline}`,
    '报名信息仅用于本次活动',
  ].join('\n');
  const xhsTags = ['江岸', '武汉', '文化活动', typeShort, '周末去哪儿', '同城活动'];

  const group = [
    `【报名】${ev.title}，${dateLabel(ev.date)} ${ev.start_time}，${where}，限 ${ev.capacity} 人，${fee}。报名链接：${linkText}`,
    `提醒：${ev.title}还剩少量名额，截止 ${deadline}，想参加的朋友尽快报名。`,
  ];

  const sms = [
    `【${org}】${ev.title}开放报名：${shortDate(ev.date)} ${ev.start_time}，${where}，限${ev.capacity}人。报名：${linkText}`,
    `【${org}】您报名的${ev.title}将于${shortDate(ev.date)} ${ev.start_time}在${where}开始，请凭票号入场。`,
  ];

  const invite = [
    `尊敬的${audience}：`,
    '',
    `诚邀您参加「${ev.title}」。本次活动由${org}主办，${when}在${where}举行。`,
    '',
    subtitle,
    '',
    `名额有限（限 ${ev.capacity} 人），${fee}。敬请于${deadline}前通过报名链接完成报名：${linkText}`,
    '',
    org,
    dateLabel(ev.date),
  ].join('\n');

  return {
    generated_at: nowCN(),
    wechat: { titles, body: wechatBody },
    moments,
    xhs: { title: xhsTitle, body: xhsBody, tags: xhsTags },
    group,
    sms,
    invite,
  };
}

/** 文案 → 纯文本（用于导出与样例） */
export function renderCopyTxt(ev, copy) {
  const L = [];
  L.push(`「${ev.title}」宣传文案`, '');
  L.push('【公众号标题（三选一）】');
  copy.wechat.titles.forEach((t, i) => L.push(`${i + 1}. ${t}`));
  L.push('', '【公众号正文】', copy.wechat.body, '');
  L.push('【朋友圈】');
  copy.moments.forEach((m, i) => L.push(`${i + 1}. ${m}`));
  L.push('', '【小红书】', `标题：${copy.xhs.title}`, copy.xhs.body, `标签：${copy.xhs.tags.map((t) => `#${t}`).join(' ')}`, '');
  L.push('【社群】');
  copy.group.forEach((g, i) => L.push(`${i + 1}. ${g}`));
  L.push('', '【短信】');
  copy.sms.forEach((s, i) => L.push(`${i + 1}. ${s}`));
  L.push('', '【邀请函】', copy.invite, '');
  return L.join('\n');
}
