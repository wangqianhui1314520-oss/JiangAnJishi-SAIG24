// 江岸集事 · 演示视频
// 把 截图/ 里的关键截图做成带字幕的滑动幻灯片（长页面自动向下滚动）。
// 用法：node tools/video.mjs      需要本机已安装 ffmpeg
// 可选环境变量：VIDEO_OUT（输出路径）、FONT_FILE（字幕字体）

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SHOTS = join(ROOT, '截图');
const OUT = process.env.VIDEO_OUT || resolve(ROOT, '..', '..', '..', '演示视频_1219', '24-江岸集事文化活动策划和报名助手.mp4');
const FONT = process.env.FONT_FILE || 'C:\\Windows\\Fonts\\msyh.ttc';
const W = 1440;
const H = 900;

const CAPTIONS = {
  '01-工作台首页.png': '活动工作台：一键导入文件、一句话建活动、已有活动',
  '02-一句话建活动.png': '一句话建活动：AI 解析后自动填表',
  '03-活动概览.png': '活动概览：报名入口二维码与基本信息',
  '04-策划案.png': '策划案：流程、分工、预算、物料、风险、执行清单',
  '05-AI策划案草稿.png': 'AI 助手：起草策划案，改动摘要 + 分块勾选采纳',
  '06-宣传文案.png': '宣传文案：公众号、朋友圈、小红书、社群、短信、邀请函',
  '07-AI文案草稿.png': 'AI 助手：按要求改写文案，分渠道采纳',
  '08-海报.png': '海报：4 套配色、2 种尺寸，一键下载 PNG',
  '09-报名管理.png': '报名管理：手机号按掩码显示，可导出 CSV',
  '10-自动提醒.png': '自动提醒：5 条规则，到点自动发送',
  '11-提醒自动发送.png': '时间模拟：拨到活动前 1 天，提醒自动发出',
  '12-报名页.png': '报名页：填写信息并勾选同意条款',
  '13-报名成功票号.png': '报名成功：票号与签到二维码',
  '14-签到核销.png': '签到核销：凭票号核销',
  '15-活动小结.png': '活动小结：数据、渠道、亮点与待改进，可一键清除报名信息',
  '16-一键导入.png': '一键导入：上传活动通知，AI 识别并自动生成活动、策划案与文案',
  '17-AI体检与修复.png': 'AI 助手 · 检查：规则体检 + AI 建议，超支可一键压到上限内',
  '18-AI流式对话.png': 'AI 助手 · 对话：流式回复，只读工具查体检与统计，可写主持词',
};

const files = readdirSync(SHOTS).filter((f) => f.endsWith('.png')).sort();
if (!files.length) {
  console.error('截图目录为空，请先运行 node tools/shots.mjs');
  process.exit(1);
}

const tmp = mkdtempSync(join(tmpdir(), 'jj-video-'));
const segs = [];
let failed = false;

for (const [i, file] of files.entries()) {
  const src = join(SHOTS, file);
  const png = readFileSync(src);
  const height = png.readUInt32BE(20);
  const dur = Math.min(12, Math.max(4, height / 300));
  const y = height > H ? `min(${((height - H) / dur).toFixed(2)}*t, ${height - H})` : '0';
  const caption = CAPTIONS[file] || file.replace(/^\d+-|\.png$/g, '');
  const font = FONT.replace(/\\/g, '/').replace(/:/g, '\\:');
  const vf = [
    `crop=${W}:${H}:0:'${y}'`,
    `drawtext=fontfile='${font}':text='${caption}':x=36:y=h-84:fontsize=34:fontcolor=0x22262B:box=1:boxcolor=0xFFFFFF@0.92:boxborderw=18`,
  ].join(',');
  const seg = join(tmp, `seg${String(i).padStart(2, '0')}.mp4`);
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-t', dur.toFixed(2), '-i', src, '-vf', vf, '-r', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', seg], {
    stdio: 'inherit',
  });
  if (r.status !== 0) {
    failed = true;
    break;
  }
  segs.push(seg);
  console.log(`  ${file} → ${dur.toFixed(1)} 秒`);
}

if (!failed) {
  writeFileSync(join(tmp, 'list.txt'), segs.map((s) => `file '${s.replace(/\\/g, '/')}'`).join('\n'));
  const out = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(tmp, 'list.txt'), '-c', 'copy', '-movflags', '+faststart', OUT], {
    stdio: 'inherit',
  });
  if (out.status !== 0) failed = true;
  else console.log(`完成：${OUT}`);
}

rmSync(tmp, { recursive: true, force: true });
if (failed) process.exit(1);

