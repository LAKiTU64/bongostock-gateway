/**
 * Static HTML for the watchlist management page. Served at GET /watchlist
 * without authentication; every data call behind it uses the same Bearer
 * token as the desktop client.
 */
export function renderWatchlistPage(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BongoStock 自选管理</title>
<style>
  :root {
    --bg: #f5f6f8;
    --card: #ffffff;
    --border: #e2e5ea;
    --text: #1f2329;
    --muted: #8a919f;
    --accent: #185fa5;
    --accent-soft: #e6f1fb;
    --danger: #a32d2d;
    --danger-soft: #fcebeb;
    --radius: 10px;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif;
    background: var(--bg); color: var(--text); font-size: 14px; line-height: 1.6;
  }
  .wrap { max-width: 720px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 20px; font-weight: 600; margin-bottom: 4px; }
  .sub { color: var(--muted); font-size: 13px; margin-bottom: 20px; }
  .card {
    background: var(--card); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 14px 16px; margin-bottom: 14px;
  }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  input[type=text], input[type=password] {
    flex: 1; min-width: 160px; padding: 7px 10px; font-size: 14px;
    border: 1px solid var(--border); border-radius: 8px; outline: none;
  }
  input:focus { border-color: var(--accent); }
  button {
    padding: 7px 14px; font-size: 13px; border: none; border-radius: 8px; cursor: pointer;
    background: var(--accent); color: #fff; white-space: nowrap;
  }
  button:hover { opacity: 0.9; }
  button.ghost { background: transparent; color: var(--accent); border: 1px solid var(--accent); }
  button.danger { background: transparent; color: var(--danger); border: 1px solid var(--danger); }
  button.small { padding: 3px 9px; font-size: 12px; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .msg { font-size: 13px; min-height: 20px; margin: 6px 0 0; }
  .msg.ok { color: #0f6e56; }
  .msg.err { color: var(--danger); }
  .group-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
  .group-name { font-size: 15px; font-weight: 600; }
  .count { color: var(--muted); font-size: 12px; font-weight: 400; margin-left: 6px; }
  .stock-list { list-style: none; }
  .stock-list li {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 4px 8px; border-radius: 6px; border: 1px solid var(--border); margin-bottom: 4px;
  }
  .drag-handle { display: inline-block; padding: 2px 8px; margin-right: 4px; cursor: grab; color: var(--muted); user-select: none; }
  .drag-handle:hover { color: var(--accent); background: var(--accent-soft); border-radius: 4px; }
  .stock-list li, .group-card, .drop-end { position: relative; }
  .dragging { opacity: 0.4; }
  .drop-before::before, .drop-after::after { content: ''; position: absolute; left: 0; right: 0; height: 3px; background: var(--accent); pointer-events: none; }
  .drop-before::before { top: -4px; }
  .drop-after::after { bottom: -4px; }
  .drop-end, .stock-list li.drop-end { min-height: 14px; border: 1px dashed transparent; padding: 0 8px; color: transparent; font-size: 12px; }
  .sorting .drop-end { border-color: var(--border); color: var(--muted); }
  .drop-end.drop-before { color: var(--accent); background: var(--accent-soft); }
  #operationMsg { margin-bottom: 10px; }
  .stock-code { font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 13px; }
  .stock-name { color: var(--muted); font-size: 13px; }
  .row-actions { display: flex; gap: 4px; align-items: center; flex-shrink: 0; }
  .row-actions button { padding: 2px 7px; font-size: 12px; }
  .empty { color: var(--muted); font-size: 13px; padding: 6px 2px; }
  .hint-drag { color: var(--muted); font-size: 12px; margin-top: 8px; }
  .add-stock { margin-top: 10px; }
  .candidates { margin-top: 8px; }
  .candidate {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 6px 10px; border-radius: 8px; border: 1px solid var(--border);
    background: var(--bg); margin-bottom: 4px; cursor: pointer;
  }
  .candidate:hover { border-color: var(--accent); }
  .candidate .hint { color: var(--muted); font-size: 12px; margin-left: 6px; }
  .tag {
    display: inline-block; background: var(--accent-soft); color: var(--accent);
    border-radius: 6px; padding: 1px 8px; font-size: 12px; margin-right: 6px;
  }
  .toolbar { margin-bottom: 14px; }
  .hidden { display: none; }
  .loading { color: var(--muted); font-size: 13px; padding: 20px 0; text-align: center; }
</style>
</head>
<body>
<div class="wrap">
  <h1>BongoStock 自选管理</h1>
  <div class="sub">与桌面客户端共用同一个 Bearer Token · 数据保存在云端网关<br>从客户端「打开自选管理页」进入可免输入</div>

  <div class="card toolbar" id="login">
    <div class="row">
      <input type="password" id="token" placeholder="输入 Bearer Token（与客户端相同）" autocomplete="off">
      <button id="connect">连接</button>
    </div>
    <p class="msg" id="authMsg"></p>
  </div>

  <div id="app" class="hidden">
    <div class="card" style="display:flex;gap:8px;align-items:center">
      <input type="text" id="newGroupName" placeholder="新分组名称" maxlength="20">
      <button id="addGroup" class="ghost">新建分组</button>
      <button id="refresh" class="ghost" style="margin-left:auto">刷新</button>
    </div>
    <p class="msg" id="operationMsg" role="status" aria-live="polite"></p>
    <p class="hint-drag">拖动 ⋮⋮ 手柄到蓝线位置调整顺序；股票只能在本组内排序。也可使用 ↑ ↓ 按钮，顺序会同步到桌面客户端。</p>
    <div id="groups"></div>
  </div>
</div>

<script>
(function () {
  var state = { token: '', data: null, session: false }
  var tokenInput = document.getElementById('token')
  var app = document.getElementById('app')
  var groupsEl = document.getElementById('groups')
  var msgEl = document.getElementById('authMsg')
  var operationMsg = document.getElementById('operationMsg')
  var confirmed = null
  var orderQueue = []
  var saving = false
  var busy = false
  var needsRefresh = false

  var saved = null
  try { saved = localStorage.getItem('bongostock.watchlist.token') } catch (e) { /* ignore */ }
  if (saved) {
    state.token = saved
    tokenInput.value = saved
  }

  function setMsg(text, ok) {
    msgEl.textContent = text || ''
    msgEl.className = 'msg ' + (ok ? 'ok' : 'err')
    operationMsg.textContent = msgEl.textContent
    operationMsg.className = msgEl.className
  }

  async function api(method, path, body) {
    // Cookie sessions authorize watchlist routes only; search still needs a saved Bearer token.
    var headers = { 'Content-Type': 'application/json' }
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token

    var response = await fetch(path, {
      method: method,
      headers: headers,
      body: body ? JSON.stringify(body) : undefined
    })
    var payload = null
    var text = await response.text()
    try { payload = JSON.parse(text) } catch (e) { /* non-json */ }
    if (!response.ok) {
      var message = (payload && payload.error) || ('HTTP ' + response.status)
      var error = new Error(message)
      error.status = response.status
      error.data = payload
      throw error
    }
    return payload
  }

  function copy(value) { return JSON.parse(JSON.stringify(value)) }

  function checkedState(data) {
    if (!data || !Array.isArray(data.groups) || !Number.isFinite(data.updatedAt) || !data.names) {
      throw new Error('服务端返回了无效的自选数据')
    }
    return data
  }

  function canEdit(orderOnly) {
    if (needsRefresh) { setMsg('数据尚未确认，请先刷新再操作', false); return false }
    if (busy || (saving && !orderOnly)) { setMsg('正在保存或加载，请稍后再操作', true); return false }
    return !!state.data
  }

  async function load() {
    if (busy || saving) { setMsg('正在保存或加载，请稍后再刷新', true); return }
    busy = true
    clearDrag()
    setMsg('加载中…', true)
    try {
      state.data = checkedState(await api('GET', '/v1/watchlist'))
      confirmed = copy(state.data)
      needsRefresh = false
      render()
      setMsg('', true)
    } catch (error) {
      needsRefresh = true
      setMsg('加载失败：' + error.message + '；请刷新重试', false)
    } finally { busy = false }
  }

  // Structural edits must not race a full-list order replacement or a refresh.
  async function mutate(method, path, body) {
    if (!canEdit(false)) return false
    busy = true
    clearDrag()
    try {
      state.data = checkedState(await api(method, path, body))
      confirmed = copy(state.data)
      render()
      setMsg('已保存', true)
      return true
    } catch (error) {
      // Structured 400 validation errors are returned before any write. Keep the
      // user's input editable; uncertain outcomes still require a cloud refresh.
      var rejected = error.status === 400 && error.data && typeof error.data.error === 'string' && error.data.error.length > 0
      needsRefresh = !rejected
      setMsg('操作失败：' + error.message + (rejected ? '' : '；请刷新确认云端数据'), false)
      return false
    } finally { busy = false }
  }

  function render() {
    if (!state.data) return
    clearDrag()
    var groups = state.data.groups || []
    var names = state.data.names || {}
    var html = ''
    for (var i = 0; i < groups.length; i++) {
      var group = groups[i]
      var first = i === 0
      var last = i === groups.length - 1
      html += '<div class="card group-card" data-action="group-row" data-id="' + esc(group.id) + '">'
      html += '<div class="group-head" data-drop="group" data-id="' + esc(group.id) + '"><div><span class="drag-handle" draggable="true" data-drag="group" title="拖动分组；也可使用右侧上下按钮" aria-label="拖动分组">⋮⋮</span><span class="group-name">' + esc(group.name) + '</span><span class="count">' + group.codes.length + ' 只</span></div>'
      html += '<div class="row-actions">'
      html += '<button class="ghost small" data-action="move-group" data-id="' + esc(group.id) + '" data-dir="-1"' + (first ? ' disabled' : '') + '>↑</button>'
      html += '<button class="ghost small" data-action="move-group" data-id="' + esc(group.id) + '" data-dir="1"' + (last ? ' disabled' : '') + '>↓</button>'
      html += '<button class="danger small" data-action="del-group" data-id="' + esc(group.id) + '">删除分组</button></div></div>'
      html += '<ul class="stock-list">'
      if (group.codes.length === 0) {
        html += '<li class="empty">暂无股票</li>'
      } else {
        for (var j = 0; j < group.codes.length; j++) {
          var code = group.codes[j]
          var name = names[code]
          var codeFirst = j === 0
          var codeLast = j === group.codes.length - 1
          html += '<li data-action="code-row" data-drop="code" data-id="' + esc(group.id) + '" data-code="' + esc(code) + '"><div><span class="drag-handle" draggable="true" data-drag="code" title="拖动股票；也可使用右侧上下按钮" aria-label="拖动股票">⋮⋮</span><span class="stock-code">' + esc(code) + '</span>'
          if (name) html += ' <span class="stock-name">' + esc(name) + '</span>'
          html += '</div><div class="row-actions">'
          html += '<button class="ghost small" data-action="move-code" data-id="' + esc(group.id) + '" data-code="' + esc(code) + '" data-dir="-1"' + (codeFirst ? ' disabled' : '') + '>↑</button>'
          html += '<button class="ghost small" data-action="move-code" data-id="' + esc(group.id) + '" data-code="' + esc(code) + '" data-dir="1"' + (codeLast ? ' disabled' : '') + '>↓</button>'
          html += '<button class="danger small" data-action="del-code" data-id="' + esc(group.id) + '" data-code="' + esc(code) + '">删除</button>'
          html += '</div></li>'
        }
      }
      html += '<li class="drop-end" data-drop="code-end" data-id="' + esc(group.id) + '">放到本组末尾</li></ul>'
      html += '<div class="add-stock">'
      html += '<div class="row"><input type="text" data-action="code-input" data-id="' + esc(group.id) + '" placeholder="输入 6 位代码或名称，如 000001 / 平安 / SH600519" maxlength="32"><button class="ghost small" data-action="search-code" data-id="' + esc(group.id) + '">搜索</button></div>'
      html += '<div class="candidates" data-candidates="' + esc(group.id) + '"></div>'
      html += '</div>'
      html += '</div>'
    }
    if (groups.length === 0) {
      html = '<div class="card empty">还没有分组，先在上方新建一个。</div>'
    }
    groupsEl.innerHTML = html + '<div class="drop-end" data-drop="group-end">放到所有分组末尾</div>'
  }

  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }

  var dragFrom = null
  var dropMarker = null

  function clearMarker() {
    if (dropMarker) dropMarker.classList.remove('drop-before', 'drop-after')
    dropMarker = null
  }

  function clearDrag() {
    clearMarker()
    if (dragFrom) dragFrom.row.classList.remove('dragging')
    dragFrom = null
    groupsEl.classList.remove('sorting')
  }

  function dropTarget(event) {
    if (!dragFrom || busy || needsRefresh) return null
    if (event.target.closest('input, button, select, textarea, a, [contenteditable="true"]')) return null
    var target = dragFrom.kind === 'group'
      ? event.target.closest('[data-action="group-row"], [data-drop="group-end"]')
      : event.target.closest('[data-drop]')
    if (!target || !groupsEl.contains(target)) return null
    var kind = target.getAttribute('data-action') === 'group-row' ? 'group' : target.getAttribute('data-drop')
    if (kind !== dragFrom.kind && kind !== dragFrom.kind + '-end') return null
    if (dragFrom.kind === 'code' && target.getAttribute('data-id') !== dragFrom.groupId) return null
    var end = kind === dragFrom.kind + '-end'
    var rect = target.getBoundingClientRect()
    return {
      target: target,
      marker: kind === 'group' ? target.closest('.group-card') : target,
      end: end,
      after: !end && event.clientY >= rect.top + rect.height / 2
    }
  }

  // Delegate each event once. Only handles are draggable, never their nested rows/cards.
  groupsEl.addEventListener('dragstart', function (event) {
    event.stopPropagation()
    clearDrag()
    var handle = event.target.closest('[data-drag]')
    if (!handle || !groupsEl.contains(handle) || !canEdit(true) || !event.dataTransfer) {
      event.preventDefault()
      return
    }
    var row = handle.closest('[data-action="code-row"], [data-action="group-row"]')
    dragFrom = { kind: handle.getAttribute('data-drag'), groupId: row.getAttribute('data-id'), code: row.getAttribute('data-code'), row: row }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', dragFrom.code || dragFrom.groupId)
    row.classList.add('dragging')
    groupsEl.classList.add('sorting')
  })

  groupsEl.addEventListener('dragover', function (event) {
    event.stopPropagation()
    clearMarker()
    var drop = dropTarget(event)
    if (event.dataTransfer) event.dataTransfer.dropEffect = drop ? 'move' : 'none'
    if (!drop) return
    event.preventDefault()
    dropMarker = drop.marker
    dropMarker.classList.add(drop.after ? 'drop-after' : 'drop-before')
  })

  groupsEl.addEventListener('dragleave', function (event) {
    event.stopPropagation()
    if (dropMarker && !dropMarker.contains(event.relatedTarget)) clearMarker()
  })

  groupsEl.addEventListener('dragend', function (event) {
    event.stopPropagation()
    clearDrag()
  })

  // Inputs outside #groups can also accept the native text/plain payload.
  document.addEventListener('drop', function (event) {
    if (!dragFrom) return // Leave external text drops and their default actions alone.
    event.stopPropagation()
    var drop = dropTarget(event)
    var source = dragFrom
    clearDrag() // Consume the gesture before mutating: no parent or repeated drop can save twice.
    event.preventDefault() // Internal drag text must not get inserted into an input.
    if (!drop) return
    var list, from, boundary
    if (source.kind === 'group') {
      list = state.data.groups
      from = list.findIndex(function (g) { return g.id === source.groupId })
      boundary = drop.end ? list.length : list.findIndex(function (g) { return g.id === drop.target.getAttribute('data-id') })
    } else {
      var group = findGroup(source.groupId)
      if (!group) return
      list = group.codes
      from = list.indexOf(source.code)
      boundary = drop.end ? list.length : list.indexOf(drop.target.getAttribute('data-code'))
    }
    if (from < 0 || boundary < 0) return
    if (drop.after) boundary++
    // The insertion boundary refers to the list BEFORE removing its source.
    var to = boundary - (from < boundary ? 1 : 0)
    if (to === from) return
    list.splice(to, 0, list.splice(from, 1)[0])
    persistOrder()
  })

  function findGroup(groupId) {
    return (state.data.groups || []).find(function (g) { return g.id === groupId })
  }

  function moveGroup(groupId, direction) {
    if (!canEdit(true) || (direction !== -1 && direction !== 1)) return
    var groups = state.data.groups
    var index = groups.findIndex(function (g) { return g.id === groupId })
    var target = index + direction
    if (index < 0 || target < 0 || target >= groups.length) return
    var moved = groups.splice(index, 1)[0]
    groups.splice(target, 0, moved)
    persistOrder()
  }

  function moveCode(groupId, code, direction) {
    if (!canEdit(true) || (direction !== -1 && direction !== 1)) return
    var group = findGroup(groupId)
    if (!group) return
    var index = group.codes.indexOf(code)
    var target = index + direction
    if (index < 0 || target < 0 || target >= group.codes.length) return
    group.codes.splice(index, 1)
    group.codes.splice(target, 0, code)
    persistOrder()
  }

  function persistOrder() {
    orderQueue.push(copy(state.data.groups))
    render()
    setMsg('正在保存顺序…', true)
    if (!saving) saveOrders()
  }

  async function saveOrders() {
    saving = true
    try {
      while (orderQueue.length) {
        // Each gesture owns a snapshot; only the acknowledged revision feeds the next write.
        var groups = orderQueue.shift()
        var data = checkedState(await api('POST', '/v1/watchlist/replace', {
          groups: groups, baseUpdatedAt: confirmed.updatedAt
        }))
        confirmed = copy(data)
        state.data.updatedAt = data.updatedAt
        state.data.names = data.names
      }
      var changed = JSON.stringify(state.data.groups) !== JSON.stringify(confirmed.groups)
      state.data = copy(confirmed)
      // An acknowledgement must not detach a second drag already in progress.
      if (changed) render()
      setMsg('顺序已保存', true)
    } catch (error) {
      orderQueue = []
      needsRefresh = true
      clearDrag()
      var reason = error.status === 409 ? '云端已有更新，排序未保存' : '保存顺序失败：' + error.message
      try {
        // 409 includes the authoritative WatchlistState. Other failures may have
        // reached the server, so read back instead of claiming a local rollback saved.
        var latest = error.status === 409 ? error.data : await api('GET', '/v1/watchlist')
        state.data = checkedState(latest)
        confirmed = copy(state.data)
        needsRefresh = false
        setMsg(reason + '；已恢复云端数据，未继续保存的排序已取消，请重新排序', false)
      } catch (reloadError) {
        state.data = copy(confirmed)
        needsRefresh = true
        setMsg(reason + '；无法确认云端数据，显示上次确认的顺序。请刷新后再操作', false)
      }
      render()
    } finally { saving = false }
  }

  function inputFor(element) {
    var container = element.closest ? element.closest('.card') : null
    if (!container) return null
    return container.querySelector('input[data-action="code-input"]')
  }

  function candidatesFor(groupId) {
    return document.querySelector('[data-candidates="' + groupId + '"]')
  }

  // 与客户端 searchSecurityCandidates 一致：6 位纯数字精确匹配后 6 位，
  // 带 SH/SZ 前缀精确匹配，其余按名称/代码模糊匹配。
  function filterCandidates(candidates, query) {
    var q = query.trim().toUpperCase()
    if (/^(?:SH|SZ)\d{6}$/.test(q)) {
      return candidates.filter(function (c) { return c.code.toUpperCase() === q })
    }
    if (/^\d{6}$/.test(q)) {
      return candidates.filter(function (c) { return /^(?:SH|SZ)\d{6}$/.test(c.code) && c.code.slice(2) === q })
    }
    return candidates
  }

  async function searchCode(groupId, query) {
    var candidates = candidatesFor(groupId)
    if (!candidates) return
    var value = (query ?? '').trim()
    if (!value) { setMsg('请输入 6 位代码或名称', false); return }
    candidates.innerHTML = ''
    try {
      var payload = await api('POST', '/v1/search', { query: value })
      var rows = (payload && Array.isArray(payload.candidates)) ? payload.candidates : []
      var matches = filterCandidates(rows, value)
      if (matches.length === 0) {
        candidates.innerHTML = '<div class="candidate"><span class="stock-name">没有找到匹配的证券</span></div>'
        return
      }
      if (matches.length === 1) {
        await addCandidate(groupId, matches[0])
        return
      }
      var html = ''
      for (var i = 0; i < matches.length; i++) {
        var c = matches[i]
        html += '<div class="candidate" data-action="pick-candidate" data-id="' + esc(groupId) + '" data-code="' + esc(c.code) + '" data-name="' + esc(c.name || '') + '">'
        html += '<div><span class="stock-code">' + esc(c.code) + '</span><span class="hint">' + esc(c.name || '') + '</span></div>'
        html += '<span class="tag">添加</span></div>'
      }
      candidates.innerHTML = html
    } catch (error) {
      candidates.innerHTML = '<div class="candidate"><span class="stock-name">搜索失败：' + esc(error.message) + '</span></div>'
    }
  }

  async function addCandidate(groupId, candidate) {
    var candidates = candidatesFor(groupId)
    if (await mutate('POST', '/v1/watchlist/groups/' + encodeURIComponent(groupId) + '/codes', { code: candidate.code })) {
      if (candidates) candidates.innerHTML = ''
      var input = document.querySelector('input[data-action="code-input"][data-id="' + groupId + '"]')
      if (input) input.value = ''
    }
  }

  document.getElementById('connect').addEventListener('click', async function () {
    if (busy || saving) return
    var token = tokenInput.value.trim()
    if (!token) { setMsg('请输入 Token', false); return }
    state.token = token
    try { localStorage.setItem('bongostock.watchlist.token', token) } catch (e) { /* ignore */ }
    app.classList.remove('hidden')
    await load()
  })

  document.getElementById('addGroup').addEventListener('click', async function () {
    var input = document.getElementById('newGroupName')
    var name = input.value.trim()
    if (!name) { setMsg('请输入分组名称', false); return }
    if (await mutate('POST', '/v1/watchlist/groups', { name: name })) input.value = ''
  })

  document.getElementById('refresh').addEventListener('click', load)

  // 带 ?t=<token> 打开过一次后，服务端已经下发 HttpOnly cookie。
  // 先探一次：能用 cookie 就直接进管理界面，不打扰用户；否则退回手输 token 的老路。
  async function probeSession() {
    try {
      var response = await fetch('/v1/watchlist', { method: 'GET' })
      return response.ok
    } catch (e) {
      return false
    }
  }

  async function boot() {
    if (await probeSession()) {
      state.session = true
      tokenInput.value = ''
      document.getElementById('login').classList.add('hidden')
      app.classList.remove('hidden')
      await load()
      return
    }

    if (saved) {
      document.getElementById('login').classList.add('hidden')
      app.classList.remove('hidden')
      await load()
    }
  }

  boot()

  groupsEl.addEventListener('click', async function (event) {
    var button = event.target.closest('button[data-action], [data-action="pick-candidate"]')
    if (!button) return
    var action = button.getAttribute('data-action')
    var id = button.getAttribute('data-id')
    var code = button.getAttribute('data-code')
    var name = button.getAttribute('data-name')
    try {
      if (action === 'del-group') {
        if (!canEdit(false) || !confirm('确定删除该分组？')) return
        await mutate('DELETE', '/v1/watchlist/groups/' + encodeURIComponent(id))
      } else if (action === 'del-code') {
        await mutate('DELETE', '/v1/watchlist/groups/' + encodeURIComponent(id) + '/codes/' + encodeURIComponent(code))
      } else if (action === 'move-group') {
        var groupDirection = Number(button.getAttribute('data-dir') || 0)
        moveGroup(id, groupDirection)
        return
      } else if (action === 'move-code') {
        var codeDirection = Number(button.getAttribute('data-dir') || 0)
        moveCode(id, code, codeDirection)
        return
      } else if (action === 'search-code') {
        var input = inputFor(button)
        await searchCode(id, input ? input.value : '')
        return
      } else if (action === 'pick-candidate') {
        await addCandidate(id, { code: code, name: name || '' })
        return
      }
    } catch (error) { setMsg('操作失败：' + error.message, false) }
  })

  groupsEl.addEventListener('keydown', async function (event) {
    if (event.key !== 'Enter') return
    var input = event.target.closest('input[data-action="code-input"]')
    if (!input) return
    var id = input.getAttribute('data-id')
    await searchCode(id, input.value)
  })
})()
</script>
</body>
</html>`
}
