// 江岸集事 · 一键导入自检
// 用法：先启动服务（node app/server.mjs）并生成样例（node tools/make-import-samples.mjs），再运行 node tools/import-check.mjs
// 依次把 docx / txt / 海报图片 导入，打印识别出的字段与自动生成结果；检查完会删除这些测试活动，不影响样例数据。

import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASE = (process.env.BASE_URL || 'http://localhost:3210').replace(/\/+$/, '');

const cases = [
  ['样例导入/活动通知_非遗手作工作坊.docx', 'docx 文档'],
  ['样例导入/活动通知_非遗手作工作坊.txt', 'txt 通知'],
  ['样例/海报_巷陌江岸_1080x1920.png', '海报图片（视觉识别）'],
];

let failed = 0;
for (const [rel, label] of cases) {
  const file = join(ROOT, rel);
  if (!existsSync(file)) {
    console.log(`- 跳过 ${label}：缺少 ${rel}`);
    continue;
  }
  const t0 = Date.now();
  const res = await fetch(`${BASE}/api/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: rel.split('/').pop(), data_base64: readFileSync(file).toString('base64') }),
  });
  const data = await res.json().catch(() => ({}));
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  if (!res.ok) {
    failed++;
    console.log(`✗ ${label}：${data.error || res.status}（${sec} 秒）`);
    continue;
  }
  const ev = data.event;
  const r = data.recognize;
  console.log(`✓ ${label}（${sec} 秒）`);
  console.log(`  识别：${r.source === 'ai' ? 'AI' : '本地规则'}，${r.kind}，读取 ${r.chars || '—'} 字${r.note ? `，${r.note}` : ''}`);
  console.log(`  字段：${ev.title}｜${ev.type_name}｜${ev.date} ${ev.start_time}–${ev.end_time}｜${ev.venue || '（未识别地点）'}｜名额 ${ev.capacity}｜预算 ${ev.budget_total}｜主办 ${ev.organizer}`);
  console.log(`  自动打理：策划案 ${data.plan_source === 'ai' ? 'AI' : '模板'}（${ev.plan.timeline.length} 个环节、预算 ${ev.budget.length} 项合计 ${ev.budget_sum} 元），文案 ${data.copy_source === 'ai' ? 'AI' : '模板'}`);
  const core = ev.title && ev.date && ev.plan?.timeline?.length >= 3 && ev.copy?.wechat?.body && ev.budget?.length >= 2;
  if (!core) {
    failed++;
    console.log('  ✗ 自动打理结果不完整');
  }
  await fetch(`${BASE}/api/events/${ev.id}`, { method: 'DELETE' });
  console.log('  （测试活动已删除）');
}
console.log(failed ? `\n有 ${failed} 项未通过` : '\n全部通过');
process.exit(failed ? 1 : 0);