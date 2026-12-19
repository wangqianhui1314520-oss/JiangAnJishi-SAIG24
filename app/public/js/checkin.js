// 江岸集事 · 签到核销
import { api, esc, toast, cnTime, qs } from './api.js';

const $ = (sel) => document.querySelector(sel);
const result = $('#result');

function show(r, extra = '') {
  const badge = r.checked_in_at
    ? `<span class="badge ok">已签到 ${esc(cnTime(r.checked_in_at))}</span>`
    : '<span class="badge warn">未签到</span>';
  result.innerHTML = `
    <div class="ticket" style="text-align:left">
      <div class="row"><b>${esc(r.event.title)}</b>${badge}</div>
      <div class="stack" style="margin-top:10px">
        <div><span class="muted">票号：</span><code>${esc(r.ticket)}</code></div>
        <div><span class="muted">姓名：</span>${esc(r.name)}</div>
        <div><span class="muted">手机号：</span>${esc(r.phone)}</div>
        <div><span class="muted">人数：</span>${r.people} 人</div>
        ${r.status === 'cancelled' ? '<div><span class="badge red">该报名已取消</span></div>' : ''}
      </div>
      ${extra}
    </div>`;
}

async function lookup() {
  const ticket = $('#ticket').value.trim();
  if (!ticket) return toast('请输入票号', 'err');
  try {
    show(await api(`/api/checkin?ticket=${encodeURIComponent(ticket)}`));
  } catch (e) {
    result.innerHTML = `<div class="notice red">${esc(e.message)}</div>`;
  }
}

async function confirm() {
  const ticket = $('#ticket').value.trim();
  if (!ticket) return toast('请输入票号', 'err');
  try {
    const r = await api('/api/checkin', { method: 'POST', body: { ticket } });
    show(r, r.already ? '<div class="notice" style="margin-top:12px">该票号此前已签到，无需重复核销。</div>' : '<div class="notice green" style="margin-top:12px">签到成功。</div>');
    toast(r.already ? '已签到过' : '签到成功', 'ok');
  } catch (e) {
    result.innerHTML = `<div class="notice red">${esc(e.message)}</div>`;
  }
}

$('#lookup').addEventListener('click', lookup);
$('#confirm').addEventListener('click', confirm);
$('#ticket').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') lookup();
});

const t = qs('ticket');
if (t) {
  $('#ticket').value = t;
  lookup();
}
