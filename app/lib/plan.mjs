// 江岸集事 · 策划案生成
// 规则 + 模板生成，不联网、不调用大模型，现场断网也能跑。
// 输入活动基本信息，输出可执行策划案：流程、分工、预算、物料、风险、宣传节奏、执行清单、效果指标。

import { dateLabel, addDays, timeToMin, minToTime, nowCN, uid } from './util.mjs';

export const ACTIVITY_TYPES = [
  { key: 'talk', name: '分享会 / 读书会', short: '分享会' },
  { key: 'workshop', name: '工作坊 / 手作体验', short: '工作坊' },
  { key: 'walk', name: '城市漫步 / 导览', short: '城市漫步' },
  { key: 'market', name: '市集 / 展演', short: '市集' },
  { key: 'exhibit', name: '展览 / 看展', short: '展览' },
  { key: 'show', name: '演出 / 放映', short: '演出' },
];

export const TYPE_NAMES = Object.fromEntries(ACTIVITY_TYPES.map((t) => [t.key, t.name]));
export const TYPE_SHORT = Object.fromEntries(ACTIVITY_TYPES.map((t) => [t.key, t.short]));

// 关键词按优先级匹配，先匹配到的类型胜出
const TYPE_KEYWORDS = [
  ['walk', ['漫步', '导览', '走读', '寻访', '徒步', '老街', '老巷', '巷陌', '街巷', 'citywalk']],
  ['workshop', ['工作坊', '手作', '工坊', '手工', '体验课', '制作', '扎染', '陶艺', '非遗', '手作课']],
  ['market', ['市集', '集市', '摆摊', '摊主', '赶集']],
  ['exhibit', ['展览', '看展', '展陈', '展厅', '艺术展']],
  ['show', ['演出', '音乐会', '放映', '电影', '戏曲', '表演', '演唱', 'live']],
  ['talk', ['读书会', '分享', '讲座', '沙龙', '对谈', '讲堂', '读书']],
];

export function detectType(title = '', explicit = '') {
  if (TYPE_NAMES[explicit]) return explicit;
  const t = String(title);
  for (const [key, words] of TYPE_KEYWORDS) {
    if (words.some((w) => t.includes(w))) return key;
  }
  return 'talk';
}

// ───────────────────────── 流程模板 ─────────────────────────
// fixed：固定分钟数；null：主体环节，吃剩余时间
const TIMELINES = {
  talk: [
    { item: '签到入场', detail: '核对报名信息、发放签到牌与饮用水', fixed: 20, owner: '报名与签到' },
    { item: '开场介绍', detail: '主持人说明活动背景、流程与注意事项', fixed: 10, owner: '统筹' },
    { item: '主题分享', detail: '主讲人围绕「{title}」展开分享', fixed: null, owner: '主讲 / 带队' },
    { item: '互动交流', detail: '现场提问与自由讨论', fixed: 20, owner: '主讲 / 带队' },
    { item: '合影与收尾', detail: '合影留念、填写反馈、提醒带走随身物品', fixed: 15, owner: '摄影记录' },
  ],
  workshop: [
    { item: '签到入场', detail: '核对报名信息、领取材料包', fixed: 20, owner: '报名与签到' },
    { item: '讲解与示范', detail: '老师讲解要点并演示制作步骤', fixed: 20, owner: '主讲 / 带队' },
    { item: '手作实践', detail: '参与者动手制作，老师巡回指导', fixed: null, owner: '主讲 / 带队' },
    { item: '作品展示与交流', detail: '展示成品、互相点评与交流', fixed: 20, owner: '现场执行' },
    { item: '合影与收尾', detail: '合影留念、成品打包、填写反馈', fixed: 15, owner: '摄影记录' },
  ],
  walk: [
    { item: '集合签到', detail: '集合点核对报名信息、发放标识与饮用水', fixed: 20, owner: '报名与签到' },
    { item: '路线说明与安全提示', detail: '介绍路线、时长、集合规则与安全须知', fixed: 10, owner: '统筹' },
    { item: '分段导览', detail: '沿路线边走边讲，中途设 2–3 个停留点', fixed: null, owner: '主讲 / 带队' },
    { item: '终点交流与反馈', detail: '终点集合交流感受、填写反馈', fixed: 20, owner: '现场执行' },
    { item: '解散', detail: '清点人数、提醒带走随身物品', fixed: 10, owner: '报名与签到' },
  ],
  market: [
    { item: '摊主签到与布展', detail: '摊主到场签到、摆放物料', fixed: 30, owner: '场地与物料' },
    { item: '开市', detail: '主持人开场、介绍主题与摊位', fixed: 10, owner: '统筹' },
    { item: '自由逛集与互动', detail: '市民逛集、互动体验、主题小游戏', fixed: null, owner: '现场执行' },
    { item: '分享与抽奖', detail: '现场分享与抽奖环节', fixed: 20, owner: '统筹' },
    { item: '收市与清场', detail: '清点物料、清理场地、合影', fixed: 20, owner: '场地与物料' },
  ],
  exhibit: [
    { item: '签到入场', detail: '核对报名信息、发放导览手册', fixed: 20, owner: '报名与签到' },
    { item: '策展导览', detail: '策展人带领讲解展览脉络与重点展品', fixed: null, owner: '主讲 / 带队' },
    { item: '自由观展', detail: '自行参观、记录与交流', fixed: 30, owner: '现场执行' },
    { item: '交流与反馈', detail: '分享观展感受、填写反馈', fixed: 15, owner: '摄影记录' },
  ],
  show: [
    { item: '签到入场', detail: '核对报名信息、对号入座', fixed: 20, owner: '报名与签到' },
    { item: '开场', detail: '主持人介绍演出背景与流程', fixed: 10, owner: '统筹' },
    { item: '正式演出', detail: '「{title}」演出 / 放映', fixed: null, owner: '主讲 / 带队' },
    { item: '演后交流', detail: '演后交流与提问', fixed: 20, owner: '主讲 / 带队' },
    { item: '合影与收尾', detail: '合影留念、填写反馈', fixed: 15, owner: '摄影记录' },
  ],
};

// ───────────────────────── 分工 ─────────────────────────
const ROLES = [
  ['统筹', '整体进度把控、现场总协调、突发情况决策', 1],
  ['报名与签到', '发布报名表、核对报名信息、现场签到与核销', 1],
  ['场地与物料', '场地对接、物料采购与布置、结束后清场', 1],
  ['宣传', '文案与海报发布、社群转发、报名进度跟进', 1],
  ['摄影记录', '现场拍照与素材整理、活动小结素材', 1],
  ['主讲 / 带队', '内容准备与现场讲解、互动答疑', 1],
  ['现场执行', '引导、秩序维护、参与者服务', 'volunteers'],
];

export function volunteerCount(capacity) {
  return Math.max(2, Math.ceil((Number(capacity) || 30) / 15));
}

// ───────────────────────── 预算模板 ─────────────────────────
// 数量写法：fixed:N 固定数量；cap 按名额；capx:系数 名额×系数（向上取整）；staff 按志愿者人数；pct:比例 按小计计提
const BUDGET = {
  talk: [
    ['场地与布置', '场地使用', '合作场地 / 社区空间', 'fixed:1', '场', 0, '优先使用合作免费场地，如需付费以实际为准'],
    ['场地与布置', '签到台与引导牌', '签到表、签到牌、桌牌', 'fixed:1', '套', 80, ''],
    ['宣传物料', '海报与推文配图', '电子版为主，必要时打印', 'fixed:1', '套', 60, '线上发布可省'],
    ['物料', '饮用水', '550ml 瓶装', 'cap', '瓶', 3, ''],
    ['物料', '纸笔与便签', '签到笔、留言便签', 'cap', '份', 2, ''],
    ['人员', '主讲人劳务', '按约定', 'fixed:1', '场', 500, '志愿讲解可记 0'],
    ['人员', '志愿者餐补与交通', '按志愿者人数', 'staff', '人', 40, ''],
    ['备用金', '不可预见支出', '', 'pct:0.1', '项', 1, '实报实销'],
  ],
  workshop: [
    ['场地与布置', '场地使用', '合作场地 / 社区空间', 'fixed:1', '场', 0, '优先使用合作免费场地'],
    ['物料', '材料包', '按名额配置，含主材与辅材', 'cap', '份', 35, '可按实际材料调整'],
    ['物料', '工具与耗材', '公用工具、垫板、围裙', 'fixed:1', '套', 150, ''],
    ['物料', '成品包装', '手提袋 / 包装盒', 'cap', '份', 5, ''],
    ['场地与布置', '签到台与引导牌', '签到表、签到牌', 'fixed:1', '套', 60, ''],
    ['宣传物料', '海报与推文配图', '电子版为主', 'fixed:1', '套', 60, ''],
    ['人员', '老师劳务', '按约定', 'fixed:1', '场', 600, ''],
    ['人员', '志愿者餐补与交通', '按志愿者人数', 'staff', '人', 40, ''],
    ['备用金', '不可预见支出', '', 'pct:0.1', '项', 1, '实报实销'],
  ],
  walk: [
    ['场地与布置', '集合点标识', '横幅 / 手牌 / 集合牌', 'fixed:1', '套', 80, ''],
    ['物料', '讲解设备', '讲解耳机或扩音器（租赁）', 'cap', '套', 8, '人数少时可用扩音器替代'],
    ['物料', '户外保险', '按参与人数投保', 'cap', '人', 5, ''],
    ['物料', '饮用水', '550ml 瓶装', 'cap', '瓶', 3, ''],
    ['物料', '应急药品包', '创可贴、碘伏、藿香正气等', 'fixed:1', '套', 50, ''],
    ['宣传物料', '海报与推文配图', '电子版为主', 'fixed:1', '套', 60, ''],
    ['人员', '带队讲解劳务', '按约定', 'fixed:1', '场', 400, '志愿讲解可记 0'],
    ['人员', '志愿者餐补与交通', '按志愿者人数', 'staff', '人', 40, ''],
    ['备用金', '不可预见支出', '', 'pct:0.1', '项', 1, '实报实销'],
  ],
  market: [
    ['场地与布置', '场地布置', '摊位桌椅、遮阳棚、指示牌', 'fixed:1', '套', 300, ''],
    ['物料', '摊位物料', '桌布、桌牌、价签', 'fixed:1', '套', 200, ''],
    ['物料', '互动物料', '小游戏道具、抽奖箱、奖品', 'fixed:1', '套', 200, ''],
    ['物料', '音响与话筒', '租赁', 'fixed:1', '套', 150, ''],
    ['宣传物料', '海报与推文配图', '电子版 + 现场打印', 'fixed:1', '套', 150, ''],
    ['物料', '饮用水', '550ml 瓶装', 'staff', '瓶', 3, ''],
    ['人员', '志愿者餐补与交通', '按志愿者人数', 'staff', '人', 40, ''],
    ['备用金', '不可预见支出', '', 'pct:0.1', '项', 1, '实报实销'],
  ],
  exhibit: [
    ['场地与布置', '场地使用', '合作场地 / 社区空间', 'fixed:1', '场', 0, '优先使用合作免费场地'],
    ['场地与布置', '展陈物料', '展架、展签、灯光', 'fixed:1', '套', 400, ''],
    ['物料', '导览手册', '按名额打印', 'cap', '份', 4, ''],
    ['宣传物料', '海报与推文配图', '电子版为主', 'fixed:1', '套', 100, ''],
    ['人员', '策展导览劳务', '按约定', 'fixed:1', '场', 300, '志愿导览可记 0'],
    ['人员', '志愿者餐补与交通', '按志愿者人数', 'staff', '人', 40, ''],
    ['备用金', '不可预见支出', '', 'pct:0.1', '项', 1, '实报实销'],
  ],
  show: [
    ['场地与布置', '场地使用', '合作场地 / 社区空间', 'fixed:1', '场', 0, '优先使用合作免费场地'],
    ['场地与布置', '设备租赁', '音响、投影、灯光', 'fixed:1', '套', 500, ''],
    ['物料', '节目单', '按名额打印', 'cap', '份', 3, ''],
    ['宣传物料', '海报与推文配图', '电子版 + 现场打印', 'fixed:1', '套', 150, ''],
    ['人员', '演出人员劳务', '按约定', 'fixed:1', '场', 800, '志愿演出可记 0'],
    ['人员', '志愿者餐补与交通', '按志愿者人数', 'staff', '人', 40, ''],
    ['备用金', '不可预见支出', '', 'pct:0.1', '项', 1, '实报实销'],
  ],
};

// ───────────────────────── 物料 ─────────────────────────
const MATERIALS = {
  talk: ['签到表与签到牌', '饮用水', '纸笔与便签', '投影 / 音响（提前调试）', '活动反馈问卷', '合影道具'],
  workshop: ['材料包（按人数）', '公用工具与耗材', '桌布与垫板', '成品包装', '签到表与签到牌', '活动反馈问卷'],
  walk: ['集合点标识（横幅 / 手牌）', '讲解设备（耳机 / 扩音器）', '饮用水', '参保名单', '应急药品包', '活动反馈问卷'],
  market: ['摊位桌布与桌牌', '互动道具与奖品', '音响与话筒', '指示牌', '饮用水', '活动反馈问卷'],
  exhibit: ['展架与展签', '导览手册', '灯光 / 投影', '签到表与签到牌', '活动反馈问卷'],
  show: ['音响与投影', '座椅与座号', '节目单', '签到表与签到牌', '活动反馈问卷'],
};

// ───────────────────────── 风险 ─────────────────────────
const RISKS_COMMON = [
  { risk: '报名不足', plan: '活动前 3 天报名不足 50% 时加大社群转发；必要时缩小规模或延期，并在报名页更新说明' },
  { risk: '临时缺席', plan: '建立候补名单，活动前 1 天确认到场情况并释放名额' },
  { risk: '迟到与超时', plan: '每环节设置时间提示，主持人把控节奏，全场预留 10 分钟机动' },
  { risk: '设备故障', plan: '投影 / 音响提前 30 分钟调试，准备备用设备与离线素材' },
];
const RISKS_BY_TYPE = {
  walk: [
    { risk: '天气变化', plan: '活动前 1 天查看天气，遇雨雪改为室内替代方案或延期，提前短信通知' },
    { risk: '户外安全', plan: '全程清点人数、配备应急药品，路线避开施工与危险路段' },
  ],
  market: [
    { risk: '天气变化', plan: '户外场地遇雨雪改为室内备用场地或延期，提前通知摊主与参与者' },
    { risk: '现场秩序', plan: '设置单向动线与指示牌，高峰时段安排引导人员' },
  ],
  workshop: [{ risk: '用具安全', plan: '工具使用前统一讲解，配备手套与创可贴，未成年人需家长陪同' }],
  show: [{ risk: '现场秩序', plan: '控制入场人数与通道，演出期间安排引导人员' }],
};

const DEFAULT_AUDIENCE = {
  talk: '社区居民、文化爱好者',
  workshop: '零基础爱好者、亲子家庭',
  walk: '对城市文化感兴趣的市民',
  market: '周边居民与游客',
  exhibit: '艺术爱好者、学生群体',
  show: '社区居民、演出爱好者',
};

const HIGHLIGHTS = {
  talk: (ev) => ['主讲人面对面分享，留足互动提问时间', `小规模（限 ${ev.capacity} 人），人人都有发言机会`, '现场交流加反馈，结束后出具活动小结'],
  workshop: (ev) => ['零基础可参与，老师巡回指导', '材料包已含，成品可带走', `小班制（限 ${ev.capacity} 人），保证指导质量`],
  walk: (ev) => ['本地讲述人带队，边走边讲', `小团制（限 ${ev.capacity} 人），讲解更清楚`, '全程约半天，中途设停留点'],
  market: () => ['主题摊位集中开放，一次逛全', '互动体验与小游戏，适合亲子', '摊主与参与者面对面交流'],
  exhibit: () => ['策展人导览，讲清展览脉络', '重点展品逐一讲解', '观展与交流结合'],
  show: (ev) => ['现场演出 / 放映，沉浸式体验', '演后交流环节', `限定 ${ev.capacity} 个席位`],
};

const fill = (tpl, ev) =>
  String(tpl)
    .replace(/\{title\}/g, ev.title || '')
    .replace(/\{venue\}/g, ev.venue || '')
    .replace(/\{audience\}/g, ev.audience || '')
    .replace(/\{organizer\}/g, ev.organizer || '');

function buildTimeline(ev, typeKey) {
  const startMin = timeToMin(ev.start_time);
  let total = timeToMin(ev.end_time) - startMin;
  const endValid = total >= 30;
  if (!endValid) total = 120;
  const tpl = TIMELINES[typeKey] || TIMELINES.talk;
  const fixedSum = tpl.reduce((s, t) => s + (t.fixed || 0), 0);
  const mainMin = 30;
  // 时间不够时整体压缩；时间富余时主体环节吃掉剩余时间
  const tight = total < fixedSum + mainMin;
  const scale = tight ? total / (fixedSum + mainMin) : 1;
  const durOf = (t) => {
    const raw = t.fixed === null ? (tight ? mainMin * scale : total - fixedSum) : t.fixed * scale;
    return Math.max(5, Math.round(raw / 5) * 5);
  };
  let cursor = startMin;
  const rows = tpl.map((t) => {
    const dur = durOf(t);
    const row = {
      time: `${minToTime(cursor)}–${minToTime(cursor + dur)}`,
      dur,
      item: t.item,
      detail: fill(t.detail, ev),
      owner: t.owner,
    };
    cursor += dur;
    return row;
  });
  // 末环节对齐到活动结束时间
  const endMin = endValid ? timeToMin(ev.end_time) : cursor;
  const last = rows[rows.length - 1];
  const lastStart = Math.max(startMin, endMin - last.dur);
  last.time = `${minToTime(lastStart)}–${minToTime(endMin)}`;
  return rows;
}

export function buildBudget(ev, typeKey) {
  const cap = Math.max(1, Number(ev.capacity) || 30);
  const volunteers = volunteerCount(cap);
  const rows = (BUDGET[typeKey] || BUDGET.talk).map(([category, item, spec, qtySpec, unit, unitPrice, note], i) => {
    let qty = 1;
    let unit2 = unit;
    if (qtySpec.startsWith('fixed:')) qty = Number(qtySpec.slice(6));
    else if (qtySpec === 'cap') qty = cap;
    else if (qtySpec.startsWith('capx:')) qty = Math.ceil(cap * Number(qtySpec.slice(5)));
    else if (qtySpec === 'staff') qty = volunteers;
    else if (qtySpec.startsWith('pct:')) {
      qty = 0;
      unit2 = '项';
    }
    return {
      id: uid('bud'),
      category,
      item,
      spec,
      qty,
      unit: unit2,
      unit_price: unitPrice,
      note: note || '',
      sort: i,
      _pct: qtySpec.startsWith('pct:') ? Number(qtySpec.slice(4)) : 0,
    };
  });
  const subtotal = rows.reduce((s, r) => s + r.qty * r.unit_price, 0);
  for (const r of rows) {
    if (r._pct) {
      r.qty = Math.round(subtotal * r._pct * 100) / 100;
      r.spec = `按小计 ${r._pct * 100}% 计提`;
    }
  }
  const total = Math.round(rows.reduce((s, r) => s + r.qty * r.unit_price, 0) * 100) / 100;
  return { items: rows.map(({ _pct, ...r }) => r), total };
}

export function budgetTotal(items = []) {
  return Math.round(items.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.unit_price) || 0), 0) * 100) / 100;
}

const yuan = (n) => String(Math.round((Number(n) || 0) * 100) / 100);

/** 预算预估与上限的对比说明 */
export function budgetNote(ev, total) {
  if (!Number(ev.budget_total)) return `预估合计 ${yuan(total)} 元（未设置预算上限）`;
  const diff = Math.round((total - Number(ev.budget_total)) * 100) / 100;
  if (diff > 0) return `预估合计 ${yuan(total)} 元，超出预算上限 ${yuan(ev.budget_total)} 元 共 ${yuan(diff)} 元，建议压缩物料或申请追加预算`;
  return `预估合计 ${yuan(total)} 元，预算上限 ${yuan(ev.budget_total)} 元，结余 ${yuan(-diff)} 元`;
}

/** 生成策划案。ev 需含 title/date/start_time/end_time/venue/capacity 等字段 */
export function generatePlan(ev) {
  const typeKey = detectType(ev.title, ev.activity_type);
  const typeName = TYPE_NAMES[typeKey];
  const audience = ev.audience || DEFAULT_AUDIENCE[typeKey];
  const organizer = ev.organizer || '主办方';
  const fee = ev.fee || '免费参加';
  const durationMin = Math.max(30, timeToMin(ev.end_time) - timeToMin(ev.start_time) || 120);
  const hours = Math.round((durationMin / 60) * 10) / 10;

  const summary = `「${ev.title}」是一场面向${audience}的${typeName}，${dateLabel(ev.date)} ${ev.start_time}–${ev.end_time} 在${ev.venue || '待定场地'}举行，限 ${ev.capacity} 人，${fee}。`;
  const background = `小型文化活动往往策划、海报、报名、提醒各做一遍，每次从头来。本次活动由${organizer}发起，以「${ev.title}」为主题，把${ev.venue || '待定场地'}作为活动现场，面向${audience}，用${typeName}的形式，在约 ${hours} 小时内完成一次完整的文化体验，并为后续活动沉淀可复用的流程与素材。`;

  const plan = {
    version: 1,
    generated_at: nowCN(),
    type_key: typeKey,
    type_name: typeName,
    summary,
    background,
    goals: [
      `围绕「${ev.title}」完成一次可落地的${typeName}，形成可复用的活动模板`,
      `服务${audience}，到场率不低于 80%`,
      '沉淀活动素材与参与者反馈，为下一场活动提供依据',
    ],
    audience,
    highlights: (HIGHLIGHTS[typeKey] || HIGHLIGHTS.talk)(ev),
    timeline: buildTimeline(ev, typeKey),
    roles: ROLES.map(([role, duty, count]) => ({
      role,
      duty,
      count: count === 'volunteers' ? volunteerCount(ev.capacity) : count,
    })),
    materials: MATERIALS[typeKey] || MATERIALS.talk,
    risks: [...RISKS_COMMON, ...(RISKS_BY_TYPE[typeKey] || [])],
    promo: [
      { phase: '预热', when: dateLabel(addDays(ev.date, -7)), action: '朋友圈 / 社群发布活动预告，收集参与意向' },
      { phase: '开放报名', when: dateLabel(addDays(ev.date, -5)), action: '公众号推文 + 海报 + 报名表同步上线' },
      { phase: '二次传播', when: dateLabel(addDays(ev.date, -3)), action: '社群转发、往期参与者邀请，同步报名进度' },
      { phase: '活动提醒', when: dateLabel(addDays(ev.date, -1)), action: '向已报名者发送提醒，确认到场情况' },
      { phase: '活动当天', when: dateLabel(ev.date), action: '现场签到、流程把控、拍照记录' },
      { phase: '复盘', when: dateLabel(addDays(ev.date, 1)), action: '发布活动小结与反馈问卷，按约定清除报名信息' },
    ],
    kpi: [
      { name: '报名人数', target: `不少于名额的 90%（${Math.ceil((Number(ev.capacity) || 0) * 0.9)} 人）` },
      { name: '到场率', target: '不低于 80%（以现场签到为准）' },
      { name: '满意度', target: '反馈问卷好评率不低于 90%' },
      { name: '预算执行', target: '实际支出与预估偏差不超过 10%' },
      { name: '素材沉淀', target: '现场照片不少于 20 张，产出 1 页活动小结' },
    ],
    checklist: [
      { when: dateLabel(addDays(ev.date, -7)), task: '确定主题、日期、场地与人数上限，生成策划案', done: false },
      { when: dateLabel(addDays(ev.date, -5)), task: '生成宣传文案与海报，发布报名表', done: false },
      { when: dateLabel(addDays(ev.date, -3)), task: '检查报名进度，必要时二次传播', done: false },
      { when: dateLabel(addDays(ev.date, -1)), task: '发送活动提醒，准备签到表与物料', done: false },
      { when: dateLabel(ev.date), task: '现场签到、流程把控、拍照记录', done: false },
      { when: dateLabel(addDays(ev.date, 1)), task: '填写活动小结，按约定清除报名信息', done: false },
    ],
    signup: {
      method: '线上报名表（扫码报名），报名成功即生成入场票号',
      capacity: `${ev.capacity} 人（满员即止）`,
      fee,
      deadline: `${dateLabel(addDays(ev.date, -1))} 20:00 或名额报满`,
      note: '报名信息仅用于本次活动，结束后按约定清除',
    },
    budget_note: '',
  };
  return plan;
}

/** 策划案 + 预算 → Markdown（用于导出与样例） */
export function renderPlanMd(ev, plan, budget = []) {
  const cell = (s) => String(s ?? '').replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
  const money = (n) => (Math.round((Number(n) || 0) * 100) / 100).toString();
  const total = budgetTotal(budget);
  const L = [];
  L.push(`# 「${ev.title}」活动策划案`, '');
  L.push(`> ${plan.summary}`, '');
  L.push(`- 活动类型：${plan.type_name}`);
  L.push(`- 时间：${dateLabel(ev.date)} ${ev.start_time}–${ev.end_time}`);
  L.push(`- 地点：${ev.venue || '待定'}${ev.address ? `（${ev.address}）` : ''}`);
  L.push(`- 主办：${ev.organizer || '—'}`);
  L.push(`- 名额：${ev.capacity} 人`);
  L.push(`- 费用：${ev.fee || '免费参加'}`);
  L.push(`- 生成时间：${plan.generated_at}`, '');
  L.push('## 一、活动背景与目标', '', plan.background, '');
  plan.goals.forEach((g, i) => L.push(`${i + 1}. ${g}`));
  L.push('', '## 二、目标受众', '', plan.audience, '');
  L.push('## 三、活动亮点', '');
  plan.highlights.forEach((h) => L.push(`- ${h}`));
  L.push('', '## 四、活动流程', '', '| 时间 | 时长 | 环节 | 内容 | 负责 |', '|---|---|---|---|---|');
  plan.timeline.forEach((t) => L.push(`| ${cell(t.time)} | ${t.dur} 分钟 | ${cell(t.item)} | ${cell(t.detail)} | ${cell(t.owner)} |`));
  L.push('', '## 五、人员分工', '', '| 角色 | 职责 | 人数 |', '|---|---|---|');
  plan.roles.forEach((r) => L.push(`| ${cell(r.role)} | ${cell(r.duty)} | ${r.count} |`));
  L.push('', '## 六、预算明细', '', '| 类别 | 项目 | 规格 | 数量 | 单位 | 单价 | 小计 | 备注 |', '|---|---|---|---|---|---|---|---|');
  budget.forEach((b) => {
    const sub = (Number(b.qty) || 0) * (Number(b.unit_price) || 0);
    L.push(`| ${cell(b.category)} | ${cell(b.item)} | ${cell(b.spec)} | ${b.qty} | ${cell(b.unit)} | ${money(b.unit_price)} | ${money(sub)} | ${cell(b.note)} |`);
  });
  L.push(`| **合计** | | | | | | **${money(total)}** | |`);
  if (plan.budget_note) L.push('', plan.budget_note);
  L.push('', '## 七、物料清单', '');
  plan.materials.forEach((m) => L.push(`- ${m}`));
  L.push('', '## 八、风险预案', '');
  plan.risks.forEach((r) => L.push(`- **${r.risk}**：${r.plan}`));
  L.push('', '## 九、宣传节奏', '', '| 阶段 | 日期 | 动作 |', '|---|---|---|');
  plan.promo.forEach((p) => L.push(`| ${cell(p.phase)} | ${cell(p.when)} | ${cell(p.action)} |`));
  L.push('', '## 十、报名方式', '');
  L.push(`- 方式：${plan.signup.method}`);
  L.push(`- 名额：${plan.signup.capacity}`);
  L.push(`- 费用：${plan.signup.fee}`);
  L.push(`- 截止：${plan.signup.deadline}`);
  L.push(`- 说明：${plan.signup.note}`);
  L.push('', '## 十一、执行清单', '');
  plan.checklist.forEach((c) => L.push(`- [${c.done ? 'x' : ' '}] ${c.when}　${c.task}`));
  L.push('', '## 十二、效果指标', '');
  plan.kpi.forEach((k) => L.push(`- ${k.name}：${k.target}`));
  L.push('');
  return L.join('\n');
}
