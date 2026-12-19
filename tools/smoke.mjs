// 江岸集事 · 接口自测
// 用法：node tools/smoke.mjs
// 会在临时数据库上启动一个独立服务，把「创建 → 生成 → 发布 → 报名 → 签到 → 提醒 → 小结 → 清除」全流程跑一遍。

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = process.env.SMOKE_PORT || '3211';
const DB_PATH = join(ROOT, 'app', 'data', 'smoke.sqlite');
const BASE = `http://localhost:${PORT}`;

let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failed++;
    console.log(`  ✗ ${name} ${extra}`);
  }
};

async function req(method, path, body, raw = false) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = text;
  if (!raw) {
    try {
      data = JSON.parse(text);
    } catch {
      /* 保留文本 */
    }
  }
  return { status: res.status, data, headers: res.headers };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  return false;
}

const nextDay = (dateStr) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  return dt.toISOString().slice(0, 10);
};

for (const f of ['', '-wal', '-shm']) rmSync(`${DB_PATH}${f}`, { force: true });

const server = spawn(process.execPath, [join(ROOT, 'app', 'server.mjs')], {
  env: { ...process.env, PORT, DB_PATH, TICK_MS: '600000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));

try {
  if (!(await waitServer())) throw new Error(`服务未启动：${serverLog}`);

  console.log('一、创建与生成');
  const created = await req('POST', '/api/events', { title: '自测活动 · 手作体验课', venue: '社区活动室', capacity: 3, budget_total: 500 });
  check('创建活动返回 201', created.status === 201, `实际 ${created.status}`);
  const ev = created.data;
  const id = ev?.id;
  check('自动识别活动类型', ev?.activity_type === 'workshop', `实际 ${ev?.activity_type}`);
  check('生成策划案含流程', (ev?.plan?.timeline || []).length >= 3);
  check('生成预算明细', (ev?.budget || []).length > 0 && ev.budget_sum > 0, `合计 ${ev?.budget_sum}`);
  check('生成宣传文案', (ev?.copy?.wechat?.body || '').includes(ev.title));
  check('默认状态为草稿', ev?.status === 'draft');

  const second = await req('POST', '/api/events', { title: '自测活动二 · 读书会', venue: '书房', capacity: 10 });
  check('同时存在多场活动时预算互不冲突', second.status === 201 && second.data?.budget_sum > 0, JSON.stringify(second.data).slice(0, 200));
  await req('DELETE', `/api/events/${second.data?.id}`);

  console.log('二、编辑与保存');
  const patched = await req('PATCH', `/api/events/${id}`, { venue: '江岸社区活动室', capacity: 3, budget_total: 600 });
  check('修改基本信息', patched.status === 200 && patched.data.venue === '江岸社区活动室');
  const plan = structuredClone(ev.plan);
  plan.summary = '自测摘要';
  const savedPlan = await req('PUT', `/api/events/${id}/plan`, { plan });
  check('保存策划案', savedPlan.data?.plan?.summary === '自测摘要');
  const items = ev.budget.map((b) => ({ ...b, qty: 1 }));
  const savedBudget = await req('PUT', `/api/events/${id}/budget`, { items });
  check('保存预算并重算合计', savedBudget.data?.budget_sum === items.reduce((s, b) => s + b.unit_price, 0), `实际 ${savedBudget.data?.budget_sum}`);

  console.log('三、发布与报名');
  const pub = await req('POST', `/api/events/${id}/publish`);
  check('发布后状态为已发布', pub.data?.status === 'published');
  check('生成 5 条提醒规则', (pub.data?.reminders || []).length === 5, `实际 ${pub.data?.reminders?.length}`);
  const slug = pub.data.slug;
  const page = await req('GET', `/api/public/${slug}`);
  check('公开报名页可访问', page.status === 200 && page.data.open === true);
  const shortUrl = await req('GET', '/e/any-slug', undefined, true);
  check('短链接页面使用绝对路径引用资源', shortUrl.status === 200 && shortUrl.data.includes('src="/js/rsvp.js"'));
  const css = await req('GET', '/css/app.css', undefined, true);
  check('样式文件可访问', css.status === 200);

  const noConsent = await req('POST', `/api/public/${slug}/register`, { name: '张三', phone: '13800000001', people: 1, consent: false });
  check('未勾选同意时拒绝报名', noConsent.status === 400);
  const badPhone = await req('POST', `/api/public/${slug}/register`, { name: '张三', phone: '12345', people: 1, consent: true });
  check('手机号格式错误时拒绝', badPhone.status === 400);

  const r1 = await req('POST', `/api/public/${slug}/register`, { name: '张三', phone: '13800000001', people: 1, channel: '公众号', consent: true });
  check('报名成功并返回票号', r1.status === 200 && /^JJ-[0-9A-F]{6}$/.test(r1.data?.ticket || ''), JSON.stringify(r1.data));
  const ticket = r1.data.ticket;
  const dup = await req('POST', `/api/public/${slug}/register`, { name: '张三', phone: '13800000001', people: 1, consent: true });
  check('同一手机号重复报名返回原票号', dup.data?.duplicate === true && dup.data?.ticket === ticket);
  const outbox1 = await req('GET', `/api/events/${id}/outbox`);
  check('报名成功即发确认提醒', outbox1.data.some((o) => o.rule === 'confirm' && o.to_phone_mask === '138****0001'));

  const r2 = await req('POST', `/api/public/${slug}/register`, { name: '李四', phone: '13800000002', people: 2, consent: true });
  check('第二人报名成功', r2.status === 200);
  const full = await req('POST', `/api/public/${slug}/register`, { name: '王五', phone: '13800000003', people: 1, consent: true });
  check('超出名额时拒绝', full.status === 400, JSON.stringify(full.data));

  const regs = await req('GET', `/api/events/${id}/registrations`);
  check('报名列表手机号按掩码显示', regs.data.every((r) => r.phone.includes('****')) && regs.data.length === 2);

  console.log('四、AI 助手');
  const ai = await req('GET', '/api/ai/status');
  check('AI 状态接口', ai.status === 200 && typeof ai.data.enabled === 'boolean');
  if (ai.data.enabled) {
    const brief = await req('POST', '/api/ai/parse-brief', { text: '12月26日下午在黎黄陂路办一场20人的老街漫步' });
    check('一句话解析（联网）', brief.data?.source === 'ai' && /^\d{4}-\d{2}-\d{2}$/.test(brief.data.fields?.date || '') && brief.data.fields?.capacity === 20, JSON.stringify(brief.data).slice(0, 200));
    const draft = await req('POST', `/api/events/${id}/ai/plan`, {});
    check('AI 策划案草稿（联网）', draft.data?.source === 'ai' && draft.data.plan.timeline.length >= 3 && draft.data.budget.length >= 2, draft.data?.note || JSON.stringify(draft.data).slice(0, 200));
    check('草稿不改动已保存的策划案', (await req('GET', `/api/events/${id}`)).data.plan.summary === '自测摘要');
    const draftCopy = await req('POST', `/api/events/${id}/ai/copy`, { instruction: '缩短一半' });
    check('AI 文案草稿（联网）', draftCopy.data?.source === 'ai' && draftCopy.data.copy.wechat.body.includes(slug), draftCopy.data?.note || '');

    console.log('　· 一键导入（联网）');
    const notice = '江岸区“非遗手作体验工作坊”活动通知\n主办单位：江岸区墨以文化\n将于 12 月 27 日（周日）下午 14:30—16:30 在江岸区文化馆二楼活动室举办非遗手作体验工作坊。\n活动名额：25 人\n活动费用：免费参加\n活动预算：1200 元';
    const imp = await req('POST', '/api/import', { filename: '活动通知.txt', data_base64: Buffer.from(notice, 'utf8').toString('base64') });
    check('导入 txt 返回 200', imp.status === 200 && imp.data?.ok === true, JSON.stringify(imp.data).slice(0, 200));
    const ie = imp.data?.event;
    check('识别出关键字段', ie?.title && ie.date === '2026-12-27' && ie.capacity === 25 && ie.venue?.includes('文化馆'), JSON.stringify({ t: ie?.title, d: ie?.date, c: ie?.capacity, v: ie?.venue }));
    check('自动生成策划案、预算与文案', ie?.plan?.timeline?.length >= 3 && ie?.budget?.length >= 2 && ie?.copy?.wechat?.body?.includes(ie.slug));
    check('导入写入操作记录', (await req('GET', `/api/events/${ie?.id}/audit`)).data?.some((a) => a.action === '导入文件'));
    await req('DELETE', `/api/events/${ie?.id}`);
    const badImp = await req('POST', '/api/import', { filename: '表格.pdf', data_base64: Buffer.from('x').toString('base64') });
    check('不支持的格式给出明确提示', badImp.status === 400 && badImp.data?.error?.includes('暂不支持'));
  } else {
    console.log('  （未配置 AI 密钥，跳过联网检查）');
  }

  console.log('五、签到');
  const look = await req('GET', `/api/checkin?ticket=${ticket}`);
  check('凭票号可查询', look.status === 200 && look.data.name === '张三');
  const ci = await req('POST', '/api/checkin', { ticket });
  check('签到成功', ci.data?.ok === true && !!ci.data?.checked_in_at);
  const again = await req('POST', '/api/checkin', { ticket });
  check('重复签到不重复核销', again.data?.already === true);
  const badTicket = await req('GET', '/api/checkin?ticket=JJ-000000');
  check('无效票号返回 404', badTicket.status === 404);

  console.log('六、自动提醒');
  const before = (await req('GET', `/api/events/${id}`)).data;
  const simTime = `${nextDay(before.date)}T10:05`;
  const sim = await req('POST', `/api/events/${id}/sim`, { sim_now: simTime });
  check('模拟时间触发活动后回访', sim.data?.due >= 1, JSON.stringify({ due: sim.data?.due, sent: sim.data?.sent }));
  const outbox2 = await req('GET', `/api/events/${id}/outbox`);
  check('发件箱新增回访记录', outbox2.data.some((o) => o.rule === 'after1'));
  check('发件箱不含完整手机号', outbox2.data.every((o) => !/1[3-9]\d{9}/.test(o.to_phone_mask)));
  const clear = await req('POST', `/api/events/${id}/sim`, { sim_now: '' });
  check('恢复真实时间', clear.data?.event?.sim_now === '');

  console.log('七、导出');
  const csv = await req('GET', `/api/events/${id}/registrations.csv`, undefined, true);
  check('报名表 CSV 含掩码手机号', csv.data.includes('138****0001') && !csv.data.includes('13800000001'));
  const md = await req('GET', `/api/events/${id}/plan.md`, undefined, true);
  check('策划案 Markdown 可导出', md.data.includes('活动流程') && md.data.includes('预算明细'));
  const txt = await req('GET', `/api/events/${id}/copy.txt`, undefined, true);
  check('文案 TXT 可导出', txt.data.includes('公众号正文'));
  const ics = await req('GET', `/api/public/${slug}/ics`, undefined, true);
  check('日历 ICS 可导出', ics.data.includes('BEGIN:VCALENDAR'));
  const wrapMd = await req('GET', `/api/events/${id}/wrap.md`, undefined, true);
  check('小结 Markdown 可导出', wrapMd.data.includes('数据概览'));

  console.log('八、小结与清除');
  const wrapSaved = await req('PUT', `/api/events/${id}/wrap`, { highlights: '自测亮点', issues: '自测问题' });
  check('保存小结', wrapSaved.data?.wrap?.highlights === '自测亮点');
  check('小结统计到场率', wrapSaved.data?.stats?.checked_people === 1 && wrapSaved.data?.stats?.reg_people === 3);
  const purged = await req('POST', `/api/events/${id}/purge`);
  check('清除报名信息', !!purged.data?.purged_at);
  const regsAfter = await req('GET', `/api/events/${id}/registrations`);
  check('清除后姓名与手机号被抹去', regsAfter.data.every((r) => r.name === '（已清除）' && r.phone === ''));
  const regAfterPurge = await req('POST', `/api/public/${slug}/register`, { name: '赵六', phone: '13800000009', people: 1, consent: true });
  check('清除后不能再报名', regAfterPurge.status === 400);

  console.log('九、检查、分块采纳与演示模式');
  const chk0 = await req('POST', `/api/events/${id}/check`, { ai: false });
  check('体检接口返回问题清单与汇总', chk0.status === 200 && Array.isArray(chk0.data.issues) && typeof chk0.data.summary?.errors === 'number', JSON.stringify(chk0.data).slice(0, 160));

  const cur0 = (await req('GET', `/api/events/${id}`)).data;
  const partPlan = { ...cur0.plan, summary: '只采纳这一段摘要', background: '不应被覆盖的背景' };
  const partSaved = await req('PUT', `/api/events/${id}/plan`, { plan: partPlan, sections: ['summary'], labels: ['摘要'] });
  check('策划案分块采纳：只覆盖勾选分区', partSaved.data?.plan?.summary === '只采纳这一段摘要' && partSaved.data?.plan?.background === cur0.plan.background);
  check('分块采纳写入操作记录', (await req('GET', `/api/events/${id}/audit`)).data?.some((a) => a.action === '采纳 AI 策划案草稿' && a.detail.includes('摘要')));
  const partCopy = { ...cur0.copy, sms: ['分块短信甲', '分块短信乙'], wechat: { titles: ['不改'], body: '不该覆盖的正文' } };
  const partCopySaved = await req('PUT', `/api/events/${id}/copy`, { copy: partCopy, sections: ['sms'], labels: ['短信'] });
  check('文案分块采纳：只覆盖勾选渠道', partCopySaved.data?.copy?.sms?.[0] === '分块短信甲' && partCopySaved.data?.copy?.wechat?.body === cur0.copy.wechat.body);

  // 一键压预算：把上限调到 1 元，再让体检给出修复项并调用修复
  await req('PATCH', `/api/events/${id}`, { budget_total: 1 });
  const chkOver = await req('POST', `/api/events/${id}/check`, { ai: false });
  check('预算超支时体检报错并给出修复项', chkOver.data.issues?.some((i) => i.level === 'error' && i.fix?.type === 'trim_budget'), JSON.stringify(chkOver.data.issues || []).slice(0, 200));
  const fixed = await req('POST', `/api/events/${id}/check/fix`, { type: 'trim_budget' });
  check('一键压预算后合计不超过上限', fixed.status === 200 && fixed.data?.budget_sum <= 1 && fixed.data?.budget?.length > 0, `合计 ${fixed.data?.budget_sum}`);
  const chkAfter = await req('POST', `/api/events/${id}/check`, { ai: false });
  check('修复后体检不再报预算超支', !chkAfter.data.issues?.some((i) => i.fix?.type === 'trim_budget'));

  // 演示模式：开启后不联网，优先返回上次快照
  const modeOn = await req('POST', '/api/ai/mode', { demo: true });
  check('开启演示模式', modeOn.data?.demo_mode === true && (await req('GET', '/api/ai/status')).data.demo_mode === true);
  const demoDraft = await req('POST', `/api/events/${id}/ai/plan`, { instruction: '演示测试' });
  check('演示模式策划案草稿不联网（读快照或模板）', demoDraft.status === 200 && demoDraft.data?.from_cache === true && !!demoDraft.data?.plan?.timeline?.length, demoDraft.data?.note);
  if (ai.data.enabled) {
    const snaps = await req('GET', `/api/events/${id}/ai/snaps`);
    check('联网生成后已保存草稿快照', !!snaps.data?.snaps?.plan && !!snaps.data?.snaps?.copy);
    check('演示模式优先返回上次快照', demoDraft.data?.source === 'ai' && demoDraft.data.note.includes('演示模式'), demoDraft.data?.note);
  }
  const demoChat = await req('POST', `/api/events/${id}/ai/chat`, { messages: [{ role: 'user', content: '你好' }] });
  check('演示模式关闭实时对话并给出说明', demoChat.status === 400 && demoChat.data?.error?.includes('演示模式'));
  const modeOff = await req('POST', '/api/ai/mode', { demo: false });
  check('关闭演示模式恢复实时 AI', modeOff.data?.demo_mode === false);

  if (ai.data.enabled) {
    const res = await fetch(`${BASE}/api/events/${id}/ai/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: '用一句话介绍这场活动' }] }) });
    let all = '';
    for await (const chunk of res.body) all += Buffer.from(chunk).toString('utf8');
    let text = '';
    let done = false;
    let err = '';
    for (const line of all.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try {
        const j = JSON.parse(line.slice(5));
        if (j.delta) text += j.delta;
        if (j.done) done = true;
        if (j.error) err = j.error;
      } catch {
        /* 忽略非 JSON 行 */
      }
    }
    check('流式对话（SSE）逐段返回并正常结束', res.status === 200 && (res.headers.get('content-type') || '').includes('text/event-stream') && text.length > 5 && done && !err, err || text.slice(0, 80));
  }

  console.log('十、AI 回退（关闭 AI 的独立实例）');
  const port2 = String(Number(PORT) + 1);
  const server2 = spawn(process.execPath, [join(ROOT, 'app', 'server.mjs')], {
    env: { ...process.env, PORT: port2, DB_PATH, TICK_MS: '600000', AI_ENABLED: '0' },
    stdio: 'ignore',
  });
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      try {
        up = (await fetch(`http://localhost:${port2}/api/health`)).ok;
      } catch {
        await sleep(250);
      }
    }
    const post = async (path, body) =>
      (await fetch(`http://localhost:${port2}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    const st2 = await (await fetch(`http://localhost:${port2}/api/ai/status`)).json();
    check('关闭 AI 后状态为未启用', up && st2.enabled === false && st2.configured === true);
    const fb = await post(`/api/events/${id}/ai/plan`, {});
    check('关闭 AI 时策划案回退模板', fb.source === 'template' && fb.note.includes('AI 已关闭') && fb.plan.timeline.length >= 3, fb.note);
    const fb2 = await post('/api/ai/parse-brief', { text: '12月26日下午在黎黄陂路办一场20人的老街漫步' });
    check('关闭 AI 时一句话解析走本地规则', fb2.source === 'local' && fb2.fields.capacity === 20 && fb2.fields.venue === '黎黄陂路', JSON.stringify(fb2.fields));
    const docxPath = join(ROOT, '样例导入', '活动通知_非遗手作工作坊.docx');
    if (existsSync(docxPath)) {
      const imp2 = await post('/api/import', { filename: '活动通知.docx', data_base64: readFileSync(docxPath).toString('base64') });
      check('关闭 AI 时 docx 导入走本地规则并生成模板策划案', imp2.ok === true && imp2.recognize?.kind === 'docx' && imp2.recognize?.source === 'local' && imp2.plan_source === 'template' && imp2.event?.plan?.timeline?.length >= 3 && imp2.event?.copy?.wechat?.body, JSON.stringify(imp2).slice(0, 200));
      if (imp2.event?.id) await fetch(`http://localhost:${port2}/api/events/${imp2.event.id}`, { method: 'DELETE' });
    } else {
      console.log('  （缺少 样例导入 的 docx，跳过 docx 回退检查；先运行 node tools/make-import-samples.mjs）');
    }
    const imgImp = await post('/api/import', { filename: '海报.png', data_base64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') });
    check('关闭 AI 时图片导入给出明确提示', imgImp.error?.includes('图片需要 AI 识别'));
  } finally {
    server2.kill();
  }

  console.log('十一、清理');
  const del = await req('DELETE', `/api/events/${id}`);
  check('删除活动', del.status === 200);
  const gone = await req('GET', `/api/events/${id}`);
  check('删除后查不到', gone.status === 404);
} catch (e) {
  failed++;
  console.error('自测中断：', e.message);
} finally {
  server.kill();
  await sleep(300);
  for (const f of ['', '-wal', '-shm', '.ai-cache.json', '.ai-settings.json']) rmSync(`${DB_PATH}${f}`, { force: true });
}

console.log(failed ? `\n有 ${failed} 项未通过` : '\n全部通过');
process.exit(failed ? 1 : 0);
