import type { FastifyInstance } from 'fastify'

// 운영자용 웹 콘솔. 페이지 자체에는 비밀이 없고, 모든 데이터는 브라우저가 x-admin-key를 붙여 /admin API로 가져온다.
// 사용자 글은 textContent로만 넣는다(innerHTML 금지).

const HTML = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Nextick 관리</title>
<style>
body{font:14px -apple-system,system-ui,sans-serif;margin:0;padding:16px;max-width:960px;margin:auto;color:#222}
h1{font-size:18px}nav button{margin-right:6px}nav button.on{font-weight:700;text-decoration:underline}
.card{border:1px solid #ddd;border-radius:8px;padding:10px 12px;margin:10px 0}
.meta{color:#666;font-size:12px}.detail{background:#f6f6f6;border-radius:4px;padding:4px 6px;margin:4px 0;white-space:pre-wrap}
.actions button{margin:6px 6px 0 0}#msg{min-height:20px;color:#b00}input{padding:4px}
</style></head><body>
<h1>Nextick 관리</h1>
<div id="login"><input id="key" type="password" placeholder="관리자 키" size="40"> <button id="save">확인</button></div>
<div id="main" hidden>
<nav><button data-tab="reports" class="on">신고</button><button data-tab="appeals">이의 제기</button><button data-tab="users">사용자</button>
<button id="logout">키 지우기</button></nav>
<p id="msg"></p>
<section id="reports"><label><input type="checkbox" id="all"> 처리된 신고도 보기</label><div id="reportList"></div></section>
<section id="appeals" hidden><div id="appealList"></div></section>
<section id="users" hidden><p>사용자 ID로 이용 제한·해제</p><input id="uid" size="40" placeholder="사용자 ID">
<button id="suspend">이용 제한</button> <button id="unsuspend">제한 해제</button></section>
</div>
<script src="/admin/app.js"></script></body></html>`

const JS = `'use strict'
const $ = (id) => document.getElementById(id)
const KEY = 'nextickAdminKey'
const LABEL = { template: '루틴', comment: '댓글', user: '사용자', sent_reminder: '보낸 알림' }
const REASON = { abuse: '욕설·괴롭힘', spam: '스팸·광고', false_info: '잘못된 정보', copyright: '저작권', other: '기타' }
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = String(text); if (cls) e.className = cls; return e }
const when = (s) => s ? new Date(s).toLocaleString('ko-KR') : ''
const msg = (t) => { $('msg').textContent = t || '' }

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { 'x-admin-key': sessionStorage.getItem(KEY) || '', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined })
  const data = await res.json().catch(() => ({}))
  // 키가 틀리면 서버는 경로가 없는 것처럼 Fastify 기본 404를 준다(대상 없음은 error:'not_found').
  if (res.status === 404 && data.error !== 'not_found') throw new Error('key')
  if (!res.ok) throw new Error(data.error || String(res.status))
  return data
}
async function run(fn) { msg(''); try { await fn() } catch (e) { if (e.message === 'key') { logout(); msg('키가 맞지 않아요') } else msg('실패: ' + e.message) } }
const reason = () => { const r = prompt('사유 (사용자에게 보여요, 500자 이하)'); return r && r.trim() ? r.trim() : null }
const btn = (text, fn) => { const b = el('button', text); b.onclick = () => run(fn); return b }

async function loadReports() {
  const rows = await api('GET', '/admin/reports?status=' + ($('all').checked ? 'all' : 'open'))
  const list = $('reportList'); list.replaceChildren()
  if (!rows.length) list.append(el('p', '신고가 없어요'))
  for (const r of rows) {
    const c = el('div', null, 'card')
    c.append(el('div', LABEL[r.targetType] + ' · ' + (r.targetName ?? '(삭제됨)') + ' · 신고 ' + r.count + '건' + (r.open ? '' : ' · 처리됨')))
    c.append(el('div', Object.entries(r.reasons).filter(([, n]) => n).map(([k, n]) => REASON[k] + ' ' + n).join(', '), 'meta'))
    c.append(el('div', '대상 ID ' + r.targetId + (r.authorId ? ' · 작성자 ID ' + r.authorId : '') + ' · 최근 ' + when(r.latestAt), 'meta'))
    for (const d of r.details || []) c.append(el('div', d, 'detail'))
    const a = el('div', null, 'actions')
    if (r.open) {
      const path = r.targetType === 'template' ? 'templates' : r.targetType === 'comment' ? 'comments' : 'users'
      // 보낸 알림은 숨기지 않는다. 작성자 이용 제한이나 닫기로 처리한다.
      if (r.targetType !== 'sent_reminder') a.append(btn(r.targetType === 'user' ? '이용 제한' : '숨기기', async () => {
        const why = reason(); if (!why) return
        await api('POST', '/admin/' + path + '/' + r.targetId + (r.targetType === 'user' ? '/suspend' : '/hide'), { reason: why }); await loadReports()
      }))
      if (r.targetType !== 'user' && r.authorId) a.append(btn('작성자 이용 제한', async () => {
        const why = reason(); if (!why) return
        await api('POST', '/admin/users/' + r.authorId + '/suspend', { reason: why }); msg('작성자를 이용 제한했어요')
      }))
      a.append(btn('조치 없이 닫기', async () => {
        if (!confirm('문제가 없다고 보고 신고를 닫을까요?')) return
        await api('POST', '/admin/reports/resolve', { targetType: r.targetType, targetId: r.targetId }); await loadReports()
      }))
    }
    c.append(a); list.append(c)
  }
}

async function loadAppeals() {
  const rows = await api('GET', '/admin/appeals')
  const list = $('appealList'); list.replaceChildren()
  if (!rows.length) list.append(el('p', '처리할 이의 제기가 없어요'))
  for (const r of rows) {
    const c = el('div', null, 'card')
    c.append(el('div', LABEL[r.targetType] + ' · ' + (r.targetName ?? '(삭제됨)')))
    c.append(el('div', '조치 사유: ' + r.reason + ' · ' + when(r.createdAt), 'meta'))
    c.append(el('div', r.appeal, 'detail'))
    c.append(el('div', '사용자 ID ' + r.userId + ' · 이의 제기 ' + when(r.appealedAt), 'meta'))
    const a = el('div', null, 'actions')
    for (const [text, resolution] of [['조치 유지', 'upheld'], ['복구', 'reverted']]) a.append(btn(text, async () => {
      if (!confirm(text + '할까요? 사용자에게 결과 알림이 가요.')) return
      await api('POST', '/admin/actions/' + r.id + '/resolve', { resolution }); await loadAppeals()
    }))
    c.append(a); list.append(c)
  }
}

const loaders = { reports: loadReports, appeals: loadAppeals, users: async () => {} }
function show(tab) {
  for (const b of document.querySelectorAll('nav button[data-tab]')) b.classList.toggle('on', b.dataset.tab === tab)
  for (const s of Object.keys(loaders)) $(s).hidden = s !== tab
  run(loaders[tab])
}
function logout() { sessionStorage.removeItem(KEY); $('main').hidden = true; $('login').hidden = false }
function login() { $('login').hidden = true; $('main').hidden = false; show('reports') }

$('save').onclick = () => { sessionStorage.setItem(KEY, $('key').value.trim()); $('key').value = ''; login() }
$('logout').onclick = () => { logout(); msg('') }
$('all').onchange = () => run(loadReports)
for (const b of document.querySelectorAll('nav button[data-tab]')) b.onclick = () => show(b.dataset.tab)
$('suspend').onclick = () => run(async () => { const why = reason(); if (!why) return
  await api('POST', '/admin/users/' + $('uid').value.trim() + '/suspend', { reason: why }); msg('이용 제한했어요') })
$('unsuspend').onclick = () => run(async () => { await api('POST', '/admin/users/' + $('uid').value.trim() + '/unsuspend'); msg('제한을 해제했어요') })
if (sessionStorage.getItem(KEY)) login()
`

const HEADERS = {
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
}

export function registerAdminPage(app: FastifyInstance): void {
  app.get('/admin', async (_req, reply) => reply.headers(HEADERS).type('text/html; charset=utf-8').send(HTML))
  app.get('/admin/app.js', async (_req, reply) => reply.headers(HEADERS).type('text/javascript; charset=utf-8').send(JS))
}
