// Reuse the desktop app icon without a separate asset request.
const appIcon = 'data:image/png;base64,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'

/** Standalone management UI served by GET /watchlist. */
export function renderWatchlistPage(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BongoStock 自选管理</title>
<link rel="icon" href="${appIcon}">
<style>
  :root {
    color-scheme: light dark;
    --canvas: #f5efe7;
    --surface: #fffaf3;
    --subtle: #f6efe6;
    --ink: #443d3e;
    --muted: #73675f;
    --line: #ddd6cf;
    --accent: #755946;
    --accent-hover: #594435;
    --accent-ink: #fff;
    --selected: #eedfcf;
    --danger: #ac3737;
    --danger-bg: #fbecec;
    --radius: 12px;
    --control-radius: 7px;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --canvas: #211e1c; --surface: #2b2623; --subtle: #352f2a;
      --ink: #f8efe4; --muted: #c6b8aa; --line: #51483f;
      --accent: #e5c3a4; --accent-hover: #f2d5ba; --accent-ink: #35271f;
      --selected: #493b31; --danger: #f4a7a3; --danger-bg: #442a29;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--canvas); color: var(--ink); font: 15px/1.5 "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  h1, h2, p, ul { margin: 0; }
  ul { list-style: none; padding: 0; }
  button, input { font: inherit; }
  button { cursor: pointer; }
  button:disabled { cursor: default; opacity: .36; }
  button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .hidden, [hidden] { display: none !important; }
  .wrap { width: min(100% - 64px, 1060px); margin-inline: auto; }
  .masthead { background: var(--surface); border-bottom: 1px solid var(--line); }
  .brand { display: flex; gap: 10px; align-items: center; height: 60px; font-size: 18px; font-weight: 700; letter-spacing: -.6px; }
  .brand img { width: 30px; height: 30px; }
  main.wrap { padding-block: 36px 64px; }
  .page-heading, .panel-heading, .tools, .group-select, .create-group, .stock-search { display: flex; align-items: center; }
  .page-heading, .panel-heading { justify-content: space-between; gap: 12px; }
  .page-heading { margin-bottom: 22px; }
  h1 { font-size: clamp(25px, 3vw, 32px); line-height: 1.25; letter-spacing: -.04em; }
  h2 { font-size: 19px; line-height: 1.4; overflow-wrap: anywhere; }
  .tools { gap: 12px; }
  .control, input { min-height: 38px; border: 1px solid var(--line); border-radius: var(--control-radius); }
  .control { display: inline-flex; align-items: center; justify-content: center; padding: 6px 14px; color: var(--ink); background: var(--surface); font-size: 14px; font-weight: 550; white-space: nowrap; }
  .control:hover { background: var(--subtle); }
  .primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  .primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
  input { width: 100%; min-width: 0; padding: 7px 11px; color: var(--ink); background: var(--surface); }
  input::placeholder { color: var(--muted); opacity: 1; }
  .msg, .search-message { color: var(--muted); font-size: 13px; }
  .msg:empty { display: none; }
  .msg.err { color: var(--danger); }
  .workspace { display: grid; grid-template-columns: minmax(208px, 26%) minmax(0, 1fr); gap: 20px; align-items: start; }
  .panel { min-width: 0; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); }
  .panel-heading { min-height: 65px; padding: 16px 20px; }
  .panel-heading .count, .group-count { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .group-panel .panel-heading { padding-bottom: 10px; }
  .group-list { padding: 0 9px; }
  .group-row { position: relative; display: flex; align-items: center; gap: 2px; border-radius: var(--control-radius); }
  .group-row + .group-row { margin-top: 3px; }
  .group-row:hover, .stock-row:hover { background: var(--subtle); }
  .group-row.selected { color: var(--accent); background: var(--selected); }
  .group-row.selected .group-count { color: var(--accent); }
  .group-select { flex: 1; min-width: 0; align-self: stretch; justify-content: space-between; gap: 8px; min-height: 45px; padding: 7px 12px 7px 0; color: inherit; background: transparent; border: 0; border-radius: var(--control-radius); text-align: start; }
  .group-row.selected .group-select { font-weight: 650; }
  .group-name, .stock-name { min-width: 0; overflow-wrap: anywhere; }
  .create-group { gap: 6px; padding: 12px; border-top: 1px solid var(--line); }
  .create-group input { flex: 1; }
  .group-title { display: flex; gap: 10px; align-items: baseline; min-width: 0; }
  .stock-search { gap: 8px; }
  .search-area { padding: 0 20px 18px; }
  .stock-head, .stock-row { display: grid; grid-template-columns: 30px minmax(0, 1fr) minmax(86px, 24%) 36px; gap: 8px; align-items: center; padding-inline: 14px; }
  .stock-head { min-height: 33px; color: var(--muted); background: var(--subtle); border-block: 1px solid var(--line); font-size: 12px; }
  .stock-head span:first-child { grid-column: 2; }
  .stock-row { position: relative; min-height: 51px; padding-block: 3px; }
  .stock-row + .stock-row { border-top: 1px solid var(--line); }
  .stock-row .stock-name { font-weight: 550; }
  .stock-code { color: var(--muted); font: 13px/1.4 "SFMono-Regular", Consolas, "Liberation Mono", monospace; white-space: nowrap; }
  .drag-handle, .remove { display: inline-grid; place-items: center; flex: none; width: 30px; height: 34px; padding: 0; color: var(--muted); border: 0; border-radius: 6px; background: transparent; }
  .drag-handle { cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
  .drag-handle::before { content: ''; width: 10px; height: 15px; background: radial-gradient(circle, currentColor 1.25px, transparent 1.5px) 0 0 / 5px 5px; pointer-events: none; }
  .drag-handle:hover, .drag-handle:active { color: var(--accent); background: var(--selected); }
  .sorting .drag-handle { cursor: grabbing; }
  .dragging { opacity: .45; }
  .remove { justify-self: end; font: 16px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .remove:not(:disabled):hover, .remove:focus-visible { color: var(--danger); background: var(--danger-bg); }
  .drop-end { position: relative; min-height: 10px; }
  .drop-before::before, .drop-after::after { content: ''; position: absolute; z-index: 1; inset-inline: 4px; height: 3px; border-radius: 2px; background: var(--accent); pointer-events: none; }
  .drop-before::before { top: -1px; }
  .drop-after::after { bottom: -1px; }
  .empty { padding: 20px; text-align: center; color: var(--muted); font-size: 14px; }
  .candidates:not(:empty) { margin-top: 8px; padding: 4px; border: 1px solid var(--line); border-radius: var(--control-radius); }
  .candidate { display: flex; width: 100%; align-items: center; justify-content: space-between; gap: 10px; padding: 8px; border: 0; border-radius: 4px; background: transparent; color: var(--ink); text-align: start; }
  .candidate:hover { background: var(--subtle); }
  .candidate .hint { margin-inline-start: 10px; overflow-wrap: anywhere; }
  .candidate .tag { color: var(--accent); white-space: nowrap; }
  .search-message { padding: 6px; }
  .login-panel { max-width: 430px; padding: 22px; }
  .login-panel label { display: block; margin-bottom: 8px; font-weight: 600; }
  .login-panel .msg:not(:empty) { margin-top: 10px; }
  #login:not(.hidden) + #app:not(.hidden) { margin-top: 16px; }
  @media (max-width: 720px) {
    .wrap { width: calc(100% - 32px); }
    .brand { height: 50px; }
    main.wrap { padding-block: 22px 40px; }
    .page-heading { flex-wrap: wrap; margin-bottom: 16px; }
    .tools { flex-wrap: wrap; justify-content: end; }
    .workspace { grid-template-columns: minmax(0, 1fr); gap: 14px; }
    .panel-heading { min-height: 55px; padding: 12px 14px; }
    .search-area { padding: 0 14px 14px; }
    .stock-head, .stock-row { grid-template-columns: 26px minmax(0, 1fr) 76px 32px; gap: 5px; padding-inline: 8px; }
    .stock-code { font-size: 12px; }
  }
  @media (pointer: coarse) {
    .remove, .drag-handle { height: 44px; }
    .control, input { min-height: 44px; }
    input { font-size: 16px; }
  }
</style>
</head>
<body>
<header class="masthead">
  <div class="wrap brand"><img src="${appIcon}" width="30" height="30" alt=""><span>BongoStock</span></div>
</header>
<main class="wrap">
  <header class="page-heading">
    <h1>自选管理</h1>
    <div class="tools hidden" id="pageTools">
      <p class="msg" id="operationMsg" role="status" aria-live="polite"></p>
      <button class="control" id="refresh">刷新</button>
    </div>
  </header>
  <section id="login">
    <div class="panel login-panel">
      <label for="token">访问令牌</label>
      <div class="stock-search">
        <input type="password" id="token" autocomplete="off" spellcheck="false">
        <button class="control primary" id="connect">连接</button>
      </div>
      <p class="msg" id="authMsg" role="status" aria-live="polite"></p>
    </div>
  </section>
  <section id="app" class="hidden">
    <div class="workspace" id="groups">
      <section class="panel group-panel" aria-labelledby="groupsTitle">
        <header class="panel-heading"><h2 id="groupsTitle">分组</h2><span class="count" id="groupCount"></span></header>
        <ul class="group-list" id="groupList"></ul>
        <div class="create-group">
          <input type="text" id="newGroupName" aria-label="新分组名称" placeholder="分组名称" maxlength="20">
          <button class="control" id="addGroup" aria-label="新建分组">新建</button>
        </div>
      </section>
      <section class="panel" id="groupDetail" aria-label="分组证券"></section>
    </div>
  </section>
</main>

<script>
(function () {
  var state = { token: '', data: null }
  var tokenInput = document.getElementById('token')
  var app = document.getElementById('app')
  var pageTools = document.getElementById('pageTools')
  var groupsEl = document.getElementById('groups')
  var msgEl = document.getElementById('authMsg')
  var operationMsg = document.getElementById('operationMsg')
  var confirmed = null
  var orderQueue = []
  var saving = false
  var busy = false
  var needsRefresh = false
  var selectedGroupId = null
  var searchRevision = 0

  function selectedGroup() {
    var groups = state.data ? state.data.groups : []
    var group = groups.find(function (item) { return item.id === selectedGroupId }) || groups[0]
    selectedGroupId = group ? group.id : null
    return group
  }

  function selectGroup(id) {
    if (id === selectedGroupId || !findGroup(id)) return
    selectedGroupId = id
    searchRevision++
    render()
    var selected = groupsEl.querySelector('[data-action="select-group"][aria-current="true"]')
    if (selected && selected.focus) selected.focus({ preventScroll: true })
  }

  function acceptState(data, selectNewGroup) {
    var previous = state.data ? state.data.groups : []
    state.data = checkedState(data)
    var groups = state.data.groups
    // addGroup appends to its response snapshot, including when another client added groups first.
    var added = selectNewGroup && groups[groups.length - 1]
    if (added) {
      selectedGroupId = added.id
    } else if (!findGroup(selectedGroupId)) {
      var oldIndex = previous.findIndex(function (group) { return group.id === selectedGroupId })
      var next = groups[Math.max(0, Math.min(oldIndex, groups.length - 1))]
      selectedGroupId = next ? next.id : null
    }
  }

  var login = document.getElementById('login')
  var connectionAttempt = 0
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

  async function api(method, path, body, verifyBearer) {
    // Cookie sessions authorize watchlist routes only; search still needs a saved Bearer token.
    var headers = { 'Content-Type': 'application/json' }
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token

    var response = await fetch(path, {
      method: method,
      headers: headers,
      credentials: verifyBearer ? 'omit' : 'same-origin',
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

  async function load(verifyBearer) {
    if (busy || saving) { setMsg('正在保存或加载，请稍后再刷新', true); return }
    busy = true
    searchRevision++
    clearDrag()
    setMsg('加载中…', true)
    try {
      acceptState(await api('GET', '/v1/watchlist', null, verifyBearer === true))
      confirmed = copy(state.data)
      needsRefresh = false
      render()
      login.classList.add('hidden')
      app.classList.remove('hidden')
      pageTools.classList.remove('hidden')
      setMsg('', true)
      return true
    } catch (error) {
      needsRefresh = true
      if (error.status === 401) {
        login.classList.remove('hidden')
        app.classList.add('hidden')
        pageTools.classList.add('hidden')
        setMsg('令牌无效或已过期，请重新输入', false)
        return false
      }
      if (!state.data && verifyBearer !== true) {
        login.classList.add('hidden')
        pageTools.classList.remove('hidden')
      }
      setMsg('加载失败：' + error.message + (pageTools.classList.contains('hidden') ? '，请重新连接' : '，请刷新重试'), false)
    } finally { busy = false }
  }

  // Structural edits must not race a full-list order replacement or a refresh.
  async function mutate(method, path, body, selectNewGroup) {
    if (!canEdit(false)) return false
    busy = true
    var revision = ++searchRevision
    clearDrag()
    try {
      var response = await api(method, path, body)
      acceptState(response, selectNewGroup && revision === searchRevision)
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

  function render(groupOrderOnly) {
    if (!state.data) return
    clearDrag()
    var groups = state.data.groups
    var names = state.data.names
    var current = selectedGroup()
    var list = groups.map(function (group) {
      var id = esc(group.id)
      var active = group.id === current.id
      return '<li class="group-row' + (active ? ' selected' : '') + '" data-action="group-row" data-id="' + id + '" data-drop="group">'
        + '<span class="drag-handle" draggable="true" data-drag="group" title="拖动分组" aria-label="拖动分组' + esc(group.name) + '"></span>'
        + '<button type="button" class="group-select" data-action="select-group" data-id="' + id + '" aria-current="' + active + '">'
        + '<span class="group-name">' + esc(group.name) + '</span><span class="group-count">' + group.codes.length + '</span></button></li>'
    })
    document.getElementById('groupCount').textContent = groups.length + ' 组'
    document.getElementById('groupList').innerHTML = list.join('') + '<li class="drop-end" data-drop="group-end" aria-hidden="true"></li>'
    if (groupOrderOnly) return
    var detail = document.getElementById('groupDetail')
    if (!current) {
      detail.innerHTML = '<p class="empty">暂无分组</p>'
      return
    }

    var id = esc(current.id)
    var groupName = esc(current.name)
    var rows = current.codes.map(function (code) {
      var escapedCode = esc(code)
      var stockName = esc(names[code] || '')
      return '<li class="stock-row" data-action="code-row" data-drop="code" data-id="' + id + '" data-code="' + escapedCode + '">'
        + '<span class="drag-handle" draggable="true" data-drag="code" title="拖动证券" aria-label="拖动' + escapedCode + '"></span>'
        + '<span class="stock-name">' + (stockName || '—') + '</span><span class="stock-code">' + escapedCode + '</span>'
        + '<button type="button" class="remove" data-action="del-code" data-id="' + id + '" data-code="' + escapedCode
        + '" title="从分组移除" aria-label="移除' + (stockName ? stockName + ' ' : '') + escapedCode + '">✕</button></li>'
    })
    detail.innerHTML = '<div data-action="group-detail" data-id="' + id + '">'
      + '<header class="panel-heading"><div class="group-title"><h2>' + groupName + '</h2><span class="count">' + current.codes.length + ' 只</span></div>'
      + '<button type="button" class="remove" data-action="del-group" data-id="' + id + '" aria-label="删除分组' + groupName + '" '
      + (groups.length === 1 ? 'disabled title="至少保留一个分组"' : 'title="删除分组"') + '>✕</button></header>'
      + '<div class="search-area"><div class="stock-search"><input type="text" data-action="code-input" data-id="' + id + '" placeholder="证券名称或代码" aria-label="证券名称或代码" maxlength="32">'
      + '<button type="button" class="control primary" data-action="search-code" data-id="' + id + '">添加证券</button></div>'
      + '<div class="candidates" data-candidates="' + id + '" aria-live="polite"></div></div>'
      + (rows.length ? '<div class="stock-head" aria-hidden="true"><span>证券名称</span><span>代码</span></div>' : '')
      + '<ul class="stock-list">' + (rows.join('') || '<li class="empty">暂无证券</li>')
      + '<li class="drop-end" data-id="' + id + '" data-drop="code-end" aria-hidden="true"></li></ul></div>'
  }

  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }

  var dragFrom = null
  var dropMarker = null
  var touchDrag = null
  var scrollFrame = 0

  function clearMarker() {
    if (dropMarker) dropMarker.classList.remove('drop-before', 'drop-after')
    dropMarker = null
  }

  function clearDrag() {
    clearMarker()
    if (dragFrom) dragFrom.row.classList.remove('dragging')
    dragFrom = null
    groupsEl.classList.remove('sorting')
    if (scrollFrame) cancelAnimationFrame(scrollFrame)
    scrollFrame = 0
    var touch = touchDrag
    touchDrag = null
    if (touch && touch.handle.hasPointerCapture && touch.handle.hasPointerCapture(touch.id)) {
      touch.handle.releasePointerCapture(touch.id)
    }
  }

  function dragSource(handle) {
    if (!handle || !groupsEl.contains(handle) || !canEdit(true)) return null
    var kind = handle.getAttribute('data-drag')
    var row = handle.closest(kind === 'group' ? '[data-action="group-row"]' : '[data-action="code-row"]')
    if (!row || (kind !== 'code' && kind !== 'group')) return null
    var groupId = row.getAttribute('data-id')
    if (!findGroup(groupId) || (kind === 'code' && groupId !== selectedGroupId)) return null
    return { kind: kind, groupId: groupId, code: row.getAttribute('data-code'), row: row }
  }

  function beginDrag(source) {
    dragFrom = source
    source.row.classList.add('dragging')
    groupsEl.classList.add('sorting')
  }

  function dropTarget(element, y) {
    if (!dragFrom || !element || !element.closest || busy || needsRefresh) return null
    var control = element.closest('input, button, select, textarea, a, [contenteditable="true"]')
    if (control && !(dragFrom.kind === 'group' && control.getAttribute('data-action') === 'select-group')) return null
    var target = element.closest('[data-drop]')
    if (!target || !groupsEl.contains(target)) return null
    var kind = target.getAttribute('data-drop')
    if (kind !== dragFrom.kind && kind !== dragFrom.kind + '-end') return null
    if (dragFrom.kind === 'code' && target.getAttribute('data-id') !== dragFrom.groupId) return null
    var end = kind === dragFrom.kind + '-end'
    var rect = target.getBoundingClientRect()
    return { target: target, end: end, after: !end && y >= rect.top + rect.height / 2 }
  }

  function markDrop(drop) {
    clearMarker()
    if (!drop) return
    dropMarker = drop.target
    dropMarker.classList.add(drop.after ? 'drop-after' : 'drop-before')
  }

  function finishDrop(drop) {
    var source = dragFrom
    clearDrag()
    if (!drop || !source) return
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
    // The insertion boundary refers to the list before removing its source.
    var to = boundary - (from < boundary ? 1 : 0)
    if (to === from) return
    list.splice(to, 0, list.splice(from, 1)[0])
    persistOrder(source.kind === 'group')
  }

  groupsEl.addEventListener('dragstart', function (event) {
    event.stopPropagation()
    // Touch owns its pointer sequence even on browsers that also dispatch native drags.
    if (touchDrag) { event.preventDefault(); return }
    clearDrag()
    var source = dragSource(event.target.closest('[data-drag]'))
    if (!source || !event.dataTransfer) { event.preventDefault(); return }
    beginDrag(source)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', source.code || source.groupId)
  })

  groupsEl.addEventListener('dragover', function (event) {
    if (touchDrag) return
    event.stopPropagation()
    var drop = dropTarget(event.target, event.clientY)
    markDrop(drop)
    if (event.dataTransfer) event.dataTransfer.dropEffect = drop ? 'move' : 'none'
    if (drop) event.preventDefault()
  })

  groupsEl.addEventListener('dragleave', function (event) {
    if (!touchDrag && dropMarker && !dropMarker.contains(event.relatedTarget)) clearMarker()
  })

  groupsEl.addEventListener('dragend', function () { if (!touchDrag) clearDrag() })

  document.addEventListener('drop', function (event) {
    if (!dragFrom || touchDrag) return
    event.stopPropagation()
    event.preventDefault() // Internal drag text must not get inserted into an input.
    finishDrop(dropTarget(event.target, event.clientY))
  })

  function touchTarget() {
    return dropTarget(document.elementFromPoint(touchDrag.x, touchDrag.y), touchDrag.y)
  }

  // Native HTML drag-and-drop is inconsistent on touchscreens. Capture the handle
  // and hit-test the underlying row while allowing ordinary scrolling elsewhere.
  groupsEl.addEventListener('pointerdown', function (event) {
    if ((event.pointerType !== 'touch' && event.pointerType !== 'pen') || event.isPrimary === false || touchDrag) return
    var handle = event.target.closest('[data-drag]')
    var source = dragSource(handle)
    if (!source) return
    event.preventDefault()
    clearDrag()
    touchDrag = { id: event.pointerId, handle: handle, source: source, x: event.clientX, y: event.clientY }
    if (handle.setPointerCapture) handle.setPointerCapture(event.pointerId)
  })

  function scrollTouch() {
    scrollFrame = 0
    if (!touchDrag || !dragFrom) return
    var root = document.scrollingElement
    if (!root) return
    var y = touchDrag.y
    var height = document.documentElement.clientHeight
    var edge = Math.min(48, height / 4)
    var distance = y < edge ? y - edge : y > height - edge ? y - (height - edge) : 0
    var previous = root.scrollTop
    root.scrollTop += Math.sign(distance) * Math.min(16, Math.ceil(Math.abs(distance) / 3))
    if (root.scrollTop === previous) return
    markDrop(touchTarget())
    scrollFrame = requestAnimationFrame(scrollTouch)
  }

  document.addEventListener('pointermove', function (event) {
    if (!touchDrag || touchDrag.id !== event.pointerId) return
    if (!dragFrom && Math.hypot(event.clientX - touchDrag.x, event.clientY - touchDrag.y) < 4) return
    if (!dragFrom) beginDrag(touchDrag.source)
    event.preventDefault()
    touchDrag.x = event.clientX
    touchDrag.y = event.clientY
    markDrop(touchTarget())
    if (!scrollFrame && typeof requestAnimationFrame === 'function') scrollFrame = requestAnimationFrame(scrollTouch)
  })

  document.addEventListener('pointerup', function (event) {
    if (!touchDrag || touchDrag.id !== event.pointerId) return
    touchDrag.x = event.clientX
    touchDrag.y = event.clientY
    finishDrop(dragFrom ? touchTarget() : null)
  })

  function cancelTouch(event) {
    if (touchDrag && touchDrag.id === event.pointerId) clearDrag()
  }
  document.addEventListener('pointercancel', cancelTouch)
  document.addEventListener('lostpointercapture', cancelTouch)

  function findGroup(groupId) {
    return state.data && state.data.groups.find(function (group) { return group.id === groupId })
  }

  function persistOrder(groupOrderOnly) {
    orderQueue.push(copy(state.data.groups))
    render(groupOrderOnly)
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
      acceptState(copy(confirmed))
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
        acceptState(latest)
        confirmed = copy(state.data)
        needsRefresh = false
        setMsg(reason + '；已恢复云端数据，未继续保存的排序已取消，请重新排序', false)
      } catch (reloadError) {
        acceptState(copy(confirmed))
        needsRefresh = true
        setMsg(reason + '；无法确认云端数据，显示上次确认的顺序。请刷新后再操作', false)
      }
      render()
    } finally { saving = false }
  }

  function inputFor(groupId) {
    var input = document.getElementById('groupDetail').querySelector('input[data-action="code-input"]')
    return input && input.getAttribute('data-id') === groupId ? input : null
  }

  function candidatesFor(groupId) {
    var list = document.getElementById('groupDetail').querySelector('[data-candidates]')
    return list && list.getAttribute('data-candidates') === groupId ? list : null
  }

  function filterCandidates(candidates, query) {
    var q = query.trim().toUpperCase()
    if (/^(?:SH|SZ)[0-9]{6}$/.test(q)) {
      return candidates.filter(function (c) { return c.code.toUpperCase() === q })
    }
    if (/^[0-9]{6}$/.test(q)) {
      return candidates.filter(function (c) { return /^(?:SH|SZ)[0-9]{6}$/.test(c.code) && c.code.slice(2) === q })
    }
    return candidates
  }

  async function searchCode(groupId) {
    var input = inputFor(groupId)
    var candidates = candidatesFor(groupId)
    if (selectedGroupId !== groupId || !input || !candidates || !canEdit(false)) return
    var revision = ++searchRevision
    var value = input.value.trim()
    candidates.innerHTML = ''
    if (!value) { setMsg('请输入 6 位代码或名称', false); return }
    function isCurrent() {
      return revision === searchRevision && selectedGroupId === groupId && inputFor(groupId) === input && input.value.trim() === value
    }
    try {
      var payload = await api('POST', '/v1/search', { query: value })
      if (!isCurrent()) return
      var rows = (payload && Array.isArray(payload.candidates)) ? payload.candidates : []
      var matches = filterCandidates(rows, value)
      if (matches.length === 0) {
        candidates.innerHTML = '<p class="search-message">没有找到匹配的证券</p>'
        return
      }
      if (matches.length === 1 && !saving) {
        await addCandidate(groupId, matches[0].code)
        return
      }
      var html = ''
      for (var i = 0; i < matches.length; i++) {
        var c = matches[i]
        html += '<button type="button" class="candidate" data-action="pick-candidate" data-id="' + esc(groupId) + '" data-code="' + esc(c.code) + '">'
        html += '<span><span class="stock-code">' + esc(c.code) + '</span> <span class="hint">' + esc(c.name || '') + '</span></span>'
        html += '<span class="tag">添加</span></button>'
      }
      candidates.innerHTML = html
    } catch (error) {
      if (!isCurrent()) return
      if (error.status === 401) {
        candidates.innerHTML = '<p class="search-message">搜索需要有效的访问令牌 <button class="control" type="button" data-action="enter-token">输入令牌</button></p>'
      } else {
        candidates.innerHTML = '<p class="search-message">搜索失败：' + esc(error.message) + '</p>'
      }
    }
  }

  async function addCandidate(groupId, code) {
    if (selectedGroupId !== groupId || !findGroup(groupId)) return
    await mutate('POST', '/v1/watchlist/groups/' + encodeURIComponent(groupId) + '/codes', { code: code })
  }

  async function connect() {
    if (busy || saving) return
    var token = tokenInput.value.trim()
    if (!token) { setMsg('请输入 Token', false); return }
    connectionAttempt++
    state.token = token
    var input = inputFor(selectedGroupId)
    var previousQuery = input ? input.value : ''
    if (await load(true)) {
      try { localStorage.setItem('bongostock.watchlist.token', token) } catch (e) { /* unavailable storage */ }
      tokenInput.value = ''
      var currentInput = inputFor(input && input.getAttribute('data-id'))
      if (currentInput) currentInput.value = previousQuery
    }
  }

  async function addGroup() {
    var input = document.getElementById('newGroupName')
    var name = input.value.trim()
    if (!name) { setMsg('请输入分组名称', false); return }
    if (await mutate('POST', '/v1/watchlist/groups', { name: name }, true)) input.value = ''
  }

  function onEnter(input, action) {
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault()
        action()
      }
    })
  }

  document.getElementById('connect').addEventListener('click', connect)
  document.getElementById('addGroup').addEventListener('click', addGroup)
  onEnter(tokenInput, connect)
  onEnter(document.getElementById('newGroupName'), addGroup)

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
    var session = await probeSession()
    if (connectionAttempt || (!session && !saved)) return
    await load()
  }

  boot()

  groupsEl.addEventListener('click', async function (event) {
    var button = event.target.closest('button[data-action]')
    if (!button || !groupsEl.contains(button)) return
    var action = button.getAttribute('data-action')
    var row = button.closest('[data-id]')
    var id = row && row.getAttribute('data-id')
    if (action === 'select-group') { selectGroup(id); return }
    if (id !== selectedGroupId) return
    var code = button.getAttribute('data-code')
    if (action === 'enter-token') {
      login.classList.remove('hidden')
      tokenInput.focus()
    } else if (action === 'del-group') {
      var group = findGroup(id)
      if (!group || !canEdit(false)) return
      var consequence = group.codes.length ? '组内 ' + group.codes.length + ' 只证券将随分组移除。' : ''
      if (!confirm('删除分组「' + group.name + '」？' + consequence)) return
      await mutate('DELETE', '/v1/watchlist/groups/' + encodeURIComponent(id))
    } else if (action === 'del-code') {
      await mutate('DELETE', '/v1/watchlist/groups/' + encodeURIComponent(id) + '/codes/' + encodeURIComponent(code))
    } else if (action === 'search-code') {
      await searchCode(id)
    } else if (action === 'pick-candidate') {
      await addCandidate(id, code)
    }
  })

  groupsEl.addEventListener('input', function (event) {
    var input = event.target.closest('input[data-action="code-input"]')
    if (!input) return
    searchRevision++
    var candidates = candidatesFor(input.getAttribute('data-id'))
    if (candidates) candidates.innerHTML = ''
  })

  groupsEl.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
    var input = event.target.closest('input[data-action="code-input"]')
    if (!input) return
    event.preventDefault()
    searchCode(input.getAttribute('data-id'))
  })
})()
</script>
</body>
</html>`
}
