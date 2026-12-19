// 江岸集事 · 公开报名页
import { api, esc, toast, dateLabel, drawQr } from './api.js';

const $ = (sel) => document.querySelector(sel);
const box = $('#box');
const slug = (() => {
  const m = /^\/e\/([^/?#]+)/.exec(location.pathname);
  return m ? decodeURIComponent(m[1]) : new URLSearchParams(location.search).get('e') || '';
})();
const CHANNELS = ['公众号', '朋友圈', '小红书', '社群', '朋友推荐', '现场', '其他'];
let ev = null;

function infoRow(k, v) {
  return `<div class="row" style="align-items:flex-start;gap:10px"><span class="muted" style="width:52px;flex:none">${k}</span><span class="grow">${esc(v)}</span></div>`;
}

function render() {
  const when = `${dateLabel(ev.date)} ${ev.start_time}–${ev.end_time}`;
  const head = `
    <div class="card">
      <span class="chip">${esc(ev.type_name)}</span>
      <h1 class="page-title" style="margin-top:6px">${esc(ev.title)}</h1>
      ${ev.subtitle ? `<p class="page-sub">${esc(ev.subtitle)}</p>` : '<div style="height:10px"></div>'}
      <div class="stack">
        ${infoRow('时间', when)}
        ${infoRow('地点', [ev.venue, ev.address].filter(Boolean).join('（') + (ev.address ? '）' : ''))}
        ${infoRow('名额', `限 ${ev.capacity} 人，已报名 ${ev.registered} 人，剩余 ${ev.remaining} 人`)}
        ${infoRow('费用', ev.fee || '免费参加')}
        ${infoRow('主办', ev.organizer || '—')}
        ${ev.deadline ? infoRow('截止', ev.deadline) : ''}
        ${ev.contact ? infoRow('联系', ev.contact) : ''}
      </div>
      ${ev.highlights.length ? `<h3>活动亮点</h3><ul style="margin:0;padding-left:20px">${ev.highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
    </div>`;

  let body = '';
  if (ev.purged) {
    body = `<div class="card"><div class="notice green" style="margin:0">活动已结束，报名信息已按约定清除。</div></div>`;
  } else if (ev.ended) {
    body = `<div class="card"><div class="notice" style="margin:0">活动已结束，报名已截止。</div></div>`;
  } else if (!ev.open) {
    body = `<div class="card"><div class="notice" style="margin:0">该活动尚未开放报名，请稍后再来。</div></div>`;
  } else if (ev.full) {
    body = `<div class="card"><div class="notice red" style="margin:0">名额已满，如需候补请联系主办方。</div></div>`;
  } else {
    body = `
    <div class="card">
      <h2>填写报名信息</h2>
      <form id="form">
        <div class="field"><label for="f_name">姓名 *</label><input id="f_name" type="text" required maxlength="20" autocomplete="name" /></div>
        <div class="field"><label for="f_phone">手机号 *（用于接收活动提醒）</label><input id="f_phone" type="tel" required maxlength="11" inputmode="numeric" autocomplete="tel" placeholder="11 位手机号" /></div>
        <div class="grid">
          <div class="field"><label for="f_people">参加人数</label><select id="f_people">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}">${n} 人</option>`).join('')}</select></div>
          <div class="field"><label for="f_channel">从哪里知道的活动</label><select id="f_channel">${CHANNELS.map((c) => `<option value="${c}">${c}</option>`).join('')}</select></div>
        </div>
        <div class="field"><label for="f_note">备注（选填）</label><input id="f_note" type="text" maxlength="200" placeholder="例如：带一位老人同行" /></div>
        <div class="field inline" style="align-items:flex-start">
          <input id="f_consent" type="checkbox" required style="margin-top:5px" />
          <label for="f_consent" style="color:var(--ink)">我同意：${esc(ev.signup_note || '报名信息仅用于本次活动，结束后按约定清除')}。</label>
        </div>
        <button class="btn primary" type="submit" style="width:100%;justify-content:center">提交报名</button>
      </form>
      <details style="margin-top:16px">
        <summary class="small muted" style="cursor:pointer">已报名，需要取消？</summary>
        <div class="row" style="margin-top:10px">
          <input id="c_ticket" type="text" placeholder="票号（如 JJ-XXXXXX）" style="max-width:200px" />
          <input id="c_phone" type="tel" placeholder="报名手机号" style="max-width:180px" />
          <button class="btn danger" id="cancelBtn" type="button">取消报名</button>
        </div>
      </details>
    </div>`;
  }
  box.innerHTML = head + body;
  $('#form')?.addEventListener('submit', submit);
  $('#cancelBtn')?.addEventListener('click', cancel);
}

function renderSuccess(r) {
  const when = `${dateLabel(ev.date)} ${ev.start_time}–${ev.end_time}`;
  box.innerHTML = `
    <div class="card">
      <div class="notice green">${r.duplicate ? '您已报名过本次活动，以下是您的入场票号。' : '报名成功！请保存下方票号，活动当天凭票号签到。'}</div>
      <div class="ticket">
        <div class="muted small">${esc(ev.title)}</div>
        <div class="code">${esc(r.ticket)}</div>
        <div class="small">${esc(r.name)} · ${r.people} 人</div>
        <canvas id="ticketQr" width="220" height="220"></canvas>
        <div class="small muted" style="margin-top:8px">签到二维码（工作人员扫码可核销）</div>
      </div>
      <div class="stack" style="margin-top:16px">
        ${infoRow('时间', when)}
        ${infoRow('地点', [ev.venue, ev.address].filter(Boolean).join('（') + (ev.address ? '）' : ''))}
      </div>
      <div class="btn-row" style="margin-top:16px">
        <a class="btn" href="/api/public/${encodeURIComponent(ev.slug)}/ics">加入日历（.ics）</a>
        <button class="btn" id="again" type="button">返回报名页</button>
      </div>
      <p class="small muted" style="margin:14px 0 0">报名信息仅用于本次活动，活动结束后按约定清除。</p>
    </div>`;
  drawQr($('#ticketQr'), `${location.origin}/checkin?ticket=${encodeURIComponent(r.ticket)}`, { size: 220 });
  $('#again').addEventListener('click', load);
}

async function submit(e) {
  e.preventDefault();
  try {
    const r = await api(`/api/public/${encodeURIComponent(slug)}/register`, {
      method: 'POST',
      body: {
        name: $('#f_name').value,
        phone: $('#f_phone').value,
        people: Number($('#f_people').value),
        channel: $('#f_channel').value,
        note: $('#f_note').value,
        consent: $('#f_consent').checked,
      },
    });
    renderSuccess(r);
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function cancel() {
  try {
    await api(`/api/public/${encodeURIComponent(slug)}/cancel`, {
      method: 'POST',
      body: { ticket: $('#c_ticket').value, phone: $('#c_phone').value },
    });
    toast('已取消报名，名额已释放', 'ok');
    load();
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function load() {
  try {
    ev = await api(`/api/public/${encodeURIComponent(slug)}`);
    render();
  } catch (e) {
    box.innerHTML = `<div class="card"><div class="empty">${esc(e.message)}</div></div>`;
  }
}

load();
