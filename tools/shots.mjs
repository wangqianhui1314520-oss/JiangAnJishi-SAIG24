// 江岸集事 · 截图与样例导出
// 用法：先启动服务（node app/server.mjs），再运行 node tools/shots.mjs
// 用本机 Chrome / Edge 无头模式，通过 DevTools 协议截整页图、导出海报原图与样例文件。
// 可选环境变量：BASE_URL（默认 http://localhost:3210）、CHROME_PATH（浏览器路径）

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toCsv } from '../app/lib/util.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASE = (process.env.BASE_URL || 'http://localhost:3210').replace(/\/+$/, '');
const SHOTS = join(ROOT, '截图');
const SAMPLES = join(ROOT, '样例');
const WIDTH = 1440;
mkdirSync(SHOTS, { recursive: true });
mkdirSync(SAMPLES, { recursive: true });

const exe = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => p && existsSync(p));
if (!exe) {
  console.error('未找到 Chrome / Edge，可用 CHROME_PATH 指定浏览器路径');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'jj-shots-'));
const browser = spawn(
  exe,
  [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    // 端口交给浏览器自己挑，再从 DevToolsActivePort 读回来，避免和机器上其他工具撞端口
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    `--window-size=${WIDTH},1000`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);
// 看门狗：正常约 2 分钟，超过 8 分钟视为卡死
const watchdog = setTimeout(() => {
  console.error('超时未完成，强制退出');
  spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
  process.exit(1);
}, 8 * 60 * 1000);

let ws;
let seq = 0;
const pending = new Map();
const listeners = new Set();

async function connect() {
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 120; i++) {
    if (existsSync(portFile)) {
      const port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const target = list.find((t) => t.type === 'page');
        if (target) return target.webSocketDebuggerUrl;
      } catch {
        /* 端口还没就绪 */
      }
    }
    await sleep(250);
  }
  throw new Error('无法连接无头浏览器');
}

function send(method, params = {}) {
  return new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

function once(method) {
  return new Promise((res) => {
    const fn = (msg) => {
      if (msg.method === method) {
        listeners.delete(fn);
        res(msg.params);
      }
    };
    listeners.add(fn);
  });
}

async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

async function goto(url, wait = 900) {
  const loaded = once('Page.loadEventFired');
  await send('Page.navigate', { url });
  await loaded;
  await sleep(wait);
}

async function shot(file, maxHeight = 4200) {
  const height = await evalJs(`Math.min(${maxHeight}, Math.ceil(document.documentElement.scrollHeight))`);
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height, deviceScaleFactor: 1, mobile: false });
  await sleep(350);
  const { data } = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: WIDTH, height, scale: 1 },
  });
  writeFileSync(join(SHOTS, file), Buffer.from(data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 1000, deviceScaleFactor: 1, mobile: false });
  console.log(`  截图 ${file}（${WIDTH}×${height}）`);
}

async function saveFrom(url, file) {
  const res = await fetch(`${BASE}${url}`);
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  writeFileSync(join(SAMPLES, file), Buffer.from(await res.arrayBuffer()));
  console.log(`  样例 ${file}`);
}

async function waitFor(expr, timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await evalJs(`!!(${expr})`)) return true;
    await sleep(400);
  }
  return false;
}

/** 打开 AI 助手，点一条预设指令，等草稿出来后截图（只预览，不采纳） */
async function aiDraft(text, file) {
  await evalJs(`document.querySelector('[data-act="ai-open"]').click()`);
  await sleep(300);
  await evalJs(`document.querySelector('[data-act="ai-preset"][data-text="${text}"]').click()`);
  await waitFor(`document.querySelector('#aiBody .draft') || document.querySelector('#aiBody .notice.red')`, 90000);
  await sleep(500);
  await shot(file);
  await evalJs(`document.querySelector('[data-act="ai-close"]').click()`);
  await sleep(300);
}

const api = async (path) => (await fetch(`${BASE}${path}`)).json();

try {
  const wsUrl = await connect();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    } else if (msg.method) {
      listeners.forEach((fn) => fn(msg));
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 1000, deviceScaleFactor: 1, mobile: false });

  const events = await api('/api/events');
  const A = events.find((e) => e.slug === 'sample-walk');
  const B = events.find((e) => e.slug === 'sample-reading');
  if (!A || !B) throw new Error('未找到样例活动，请先运行 node tools/seed.mjs');
  const admin = (ev, tab) => `${BASE}/event.html?id=${ev.id}&tab=${tab}`;

  console.log('截图');
  await goto(`${BASE}/`);
  await shot('01-工作台首页.png');

  // 一句话建活动：点「AI 新建」页签（导入文件 + 一句话描述同屏），让 AI 解析回填表单（只填表，不提交）
  await evalJs(`document.querySelector('.quick-tab[data-qt="ai"]').click()`);
  await sleep(300);
  await evalJs(`(() => {
    document.querySelector('#brief').value = '12月26日下午在黎黄陂路办一场20人的老街漫步，预算1500元';
    document.querySelector('#briefBtn').click();
    return true;
  })()`);
  await waitFor(`(document.querySelector('#briefNote')?.textContent || '').includes('填了')`, 40000);
  await shot('02-一句话建活动.png');

  await goto(admin(A, 'overview'));
  await shot('03-活动概览.png');

  await goto(admin(A, 'plan'));
  await shot('04-策划案.png', 5200);
  await aiDraft('重新生成更紧凑的流程', '05-AI策划案草稿.png');

  await goto(admin(A, 'copy'));
  await shot('06-宣传文案.png', 3600);
  await aiDraft('语气更年轻一点', '07-AI文案草稿.png');

  // 17：AI 体检（规则检查 + AI 建议 + 一键压预算入口）
  await goto(admin(A, 'plan'));
  await evalJs(`document.querySelector('[data-act="ai-open"]').click()`);
  await sleep(300);
  await evalJs(`document.querySelector('[data-ai-tab="check"]').click()`);
  await sleep(300);
  await evalJs(`document.querySelector('[data-act="check-run"]').click()`);
  await waitFor(`document.querySelector('#aiBody .issue') || document.querySelector('#aiBody .notice.ok')`, 90000);
  await sleep(500);
  await shot('17-AI体检与修复.png', 1600);
  await evalJs(`document.querySelector('[data-act="ai-close"]').click()`);
  await sleep(300);

  // 18：流式对话（只读工具 + 主持词）
  await evalJs(`document.querySelector('[data-act="ai-open"]').click()`);
  await sleep(300);
  await evalJs(`document.querySelector('[data-ai-tab="chat"]').click()`);
  await sleep(300);
  await evalJs(`document.querySelector('[data-act="chat-preset"]').click()`);
  await waitFor(`document.querySelector('#chatBox .msg.ai:not(.streaming)')`, 120000);
  await sleep(500);
  await shot('18-AI流式对话.png', 1600);
  await evalJs(`document.querySelector('[data-act="ai-close"]').click()`);
  await sleep(300);

  await goto(admin(A, 'poster'), 1400);
  await shot('08-海报.png');
  const posterData = await evalJs(`document.querySelector('#poster').toDataURL('image/png')`);
  writeFileSync(join(SAMPLES, '海报_巷陌江岸_1080x1920.png'), Buffer.from(posterData.split(',')[1], 'base64'));
  console.log('  样例 海报_巷陌江岸_1080x1920.png');

  await goto(admin(A, 'reg'));
  await shot('09-报名管理.png');

  await goto(admin(A, 'remind'));
  await shot('10-自动提醒.png', 3600);
  // 演示：把时间拨到下一条提醒，自动发送后截图，再恢复真实时间
  await evalJs(`document.querySelector('[data-act="sim-next"]').click()`);
  await sleep(1500);
  await evalJs(`document.querySelector('[data-act="sim-clear"]').click()`);
  await sleep(4200);
  await shot('11-提醒自动发送.png', 3600);

  await goto(`${BASE}/e/sample-walk`);
  await shot('12-报名页.png');
  await evalJs(`(() => {
    const set = (sel, v) => { const el = document.querySelector(sel); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set('#f_name', '演示报名'); set('#f_phone', '13900000001'); set('#f_note', '现场演示用');
    document.querySelector('#f_consent').checked = true;
    document.querySelector('#form').requestSubmit();
    return true;
  })()`);
  await sleep(1500);
  await shot('13-报名成功票号.png');
  const ticket = await evalJs(`document.querySelector('.ticket .code')?.textContent || ''`);

  // 签到：拿刚报名的票号演示核销
  await goto(`${BASE}/checkin?ticket=${encodeURIComponent(ticket)}`);
  await evalJs(`document.querySelector('#confirm').click()`);
  await sleep(4200);
  await shot('14-签到核销.png');

  await goto(admin(B, 'wrap'));
  await shot('15-活动小结.png', 3600);

  // 16：一键导入 docx 活动通知，等待自动跳到生成好的活动页
  const docx = join(ROOT, '样例导入', '活动通知_非遗手作工作坊.docx');
  if (existsSync(docx)) {
    await goto(`${BASE}/`);
    await send('DOM.enable');
    const { root } = await send('DOM.getDocument', { depth: 1 });
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#fileInput' });
    await send('DOM.setFileInputFiles', { nodeId, files: [docx] });
    let ok = false;
    for (let i = 0; i < 360 && !ok; i++) {
      const u = await evalJs('location.href');
      if (/event\.html\?id=/.test(u)) {
        const ready = await evalJs(`document.querySelector('#title')?.textContent !== '加载中…'`);
        if (ready) {
          ok = true;
          const eventId = new URL(u).searchParams.get('id');
          await sleep(900);
          await shot('16-一键导入.png', 2800);
          await fetch(`${BASE}/api/events/${eventId}`, { method: 'DELETE' });
        }
      }
      if (!ok) await sleep(400);
    }
    if (!ok) console.log('  一键导入截图超时，已跳过');
  }

  console.log('样例文件');
  await saveFrom(`/api/events/${A.id}/plan.md`, '策划案_巷陌江岸.md');
  await saveFrom(`/api/events/${A.id}/copy.txt`, '宣传文案_巷陌江岸.txt');
  await saveFrom(`/api/events/${A.id}/registrations.csv`, '报名表_巷陌江岸.csv');
  await saveFrom(`/api/events/${B.id}/wrap.md`, '活动小结_江岸书房.md');
  await saveFrom(`/api/events/${B.id}/registrations.csv`, '报名表_江岸书房.csv');
  const outbox = await api(`/api/events/${A.id}/outbox`);
  const rows = [['发送时间', '规则', '姓名', '手机号', '正文']];
  outbox.forEach((o) => rows.push([o.created_at, o.rule === 'confirm' ? '报名成功确认' : o.rule, o.to_name, o.to_phone_mask, o.body]));
  writeFileSync(join(SAMPLES, '提醒发件箱_巷陌江岸.csv'), toCsv(rows));
  console.log('  样例 提醒发件箱_巷陌江岸.csv');
  console.log('完成');
} catch (e) {
  console.error('失败：', e.message);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  try {
    ws?.close();
  } catch {
    /* 忽略 */
  }
  browser.kill();
  // 连同子进程一起结束，避免留下孤儿进程
  spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
