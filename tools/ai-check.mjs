// 江岸集事 · AI 连通性自检
// 用法：node tools/ai-check.mjs
// 依次检查：密钥与模型配置 → 一句话解析 → 策划案草稿 → 文案草稿，并打印耗时与 token 用量。

import { aiStatus, parseBrief, aiPlan, aiCopy } from '../app/lib/ai.mjs';
import { nowCN } from '../app/lib/util.mjs';

const status = aiStatus();
console.log('配置：', JSON.stringify(status));
if (!status.configured) {
  console.log('未配置密钥，跳过联网检查。');
  process.exit(0);
}

const show = (name, r) => {
  const extra = [r.ms ? `${(r.ms / 1000).toFixed(1)} 秒` : '', r.usage?.total_tokens ? `${r.usage.total_tokens} tokens` : '', r.note].filter(Boolean).join('，');
  console.log(`${name}：来源 ${r.source}${extra ? `（${extra}）` : ''}`);
};

const brief = await parseBrief('12月26日下午在黎黄陂路办一场20人的老街漫步，预算1500元', nowCN().slice(0, 10));
show('一句话解析', brief);
console.log('  字段：', JSON.stringify(brief.fields));

const ev = {
  id: 'ev_test',
  slug: 'ai-check',
  title: brief.fields.title || '巷陌江岸 · 冬日老街漫步',
  subtitle: '',
  activity_type: brief.fields.activity_type || 'walk',
  date: brief.fields.date || '2026-12-26',
  start_time: brief.fields.start_time || '14:00',
  end_time: brief.fields.end_time || '16:30',
  venue: brief.fields.venue || '黎黄陂路片区',
  address: '',
  capacity: brief.fields.capacity || 20,
  budget_total: brief.fields.budget_total || 1500,
  audience: '',
  organizer: '江岸区墨以文化',
  fee: '免费参加',
};

const plan = await aiPlan(ev);
show('策划案草稿', plan);
console.log('  环节：', plan.plan.timeline.map((t) => `${t.time} ${t.item}`).join(' ｜ '));
console.log('  预算：', `${plan.budget.length} 项，合计 ${plan.budget_total} 元`, '｜', plan.plan.budget_note);

const copy = await aiCopy(ev, plan.plan, 'http://localhost:3210/e/ai-check');
show('文案草稿', copy);
console.log('  标题：', copy.copy.wechat.titles.join(' / '));
console.log('  链接已嵌入：', copy.copy.wechat.body.includes('http://localhost:3210/e/ai-check'));
