import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { symbol, wordmark } from '../src/brand.js'
import { renderWatchlistPage } from '../src/web.js'
import type { WatchlistState } from '../src/watchlist.js'

// Minimal DOM with real ancestor bubbling and innerHTML replacement. The tests run
// the shipped inline script, not a copied sorting/save implementation.
type Listener = (event: FakeEvent) => unknown
class Element {
  children: Element[] = []
  parentElement: Element | null = null
  listeners = new Map<string, Listener[]>()
  private capturedPointers = new Set<number>()
  value = ''
  disabled = false
  private text = ''
  constructor(readonly tagName: string, readonly attributes: Record<string, string> = {}) {}
  get className() { return this.attributes.class || '' }
  set className(value: string) { this.attributes.class = value }
  classList = {
    contains: (name: string) => this.className.split(/\s+/).includes(name),
    add: (...names: string[]) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(' ') },
    remove: (...names: string[]) => { this.className = this.className.split(/\s+/).filter(name => !names.includes(name)).join(' ') },
  }
  getAttribute(name: string) { return this.attributes[name] ?? null }
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join('') }
  set textContent(text: string) { this.text = text; this.children = [] }
  set innerHTML(html: string) {
    for (const child of this.children) child.parentElement = null
    this.children = []
    this.text = ''
    const stack: Element[] = [this]
    for (const token of html.match(/<[^>]+>|[^<]+/g) || []) {
      if (token.startsWith('</')) { stack.pop(); continue }
      const tag = /^<([a-z][a-z0-9-]*)\b([^>]*)>/i.exec(token)
      const parent = stack[stack.length - 1]!
      if (!tag) { parent.text += token; continue }
      const attrs: Record<string, string> = {}
      for (const attr of tag[2]!.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[attr[1]!] = attr[2] ?? ''
      const node = new Element(tag[1]!, attrs)
      node.parentElement = parent
      parent.children.push(node)
      if (!token.endsWith('/>') && !['input', 'br', 'meta', 'hr', 'img'].includes(node.tagName)) stack.push(node)
    }
  }
  matches(selector: string): boolean {
    return selector.split(',').some(part => {
      let rest = part.trim()
      const tag = /^[a-z][\w-]*/i.exec(rest)
      if (tag) { if (tag[0] !== this.tagName) return false; rest = rest.slice(tag[0].length) }
      for (const attr of rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
        if (!(attr[1]! in this.attributes) || (attr[2] !== undefined && this.attributes[attr[1]!] !== attr[2])) return false
      }
      rest = rest.replace(/\[[^\]]*\]/g, '')
      for (const cls of rest.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(cls[1]!)) return false
      const id = /#([\w-]+)/.exec(rest)
      return !id || this.attributes.id === id[1]
    })
  }
  closest(selector: string): Element | null {
    return this.matches(selector) ? this : this.parentElement?.closest(selector) || null
  }
  contains(node: Element | null): boolean {
    return !!node && (node === this || this.children.some(child => child.contains(node)))
  }
  querySelectorAll(selector: string): Element[] {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)])
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] || null }
  getBoundingClientRect() { return { top: 100, height: 20 } }
  setPointerCapture(id: number) { this.capturedPointers.add(id) }
  hasPointerCapture(id: number) { return this.capturedPointers.has(id) }
  releasePointerCapture(id: number) { this.capturedPointers.delete(id) }
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...this.listeners.get(type) || [], listener])
  }
  dispatch(type: string, options: Partial<FakeEvent> = {}) {
    const transferData = new Map<string, string>()
    const event: FakeEvent = {
      target: this, clientX: 20, clientY: 101, pointerType: 'mouse', pointerId: 1, button: 0, isPrimary: true,
      relatedTarget: null, key: '', defaultPrevented: false, stopped: false,
      dataTransfer: {
        effectAllowed: '', dropEffect: '',
        setData(format, data) { transferData.set(format, data) },
        getData(format) { return transferData.get(format) || '' },
      },
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() { this.stopped = true },
      ...options,
    }
    // Browser event paths are fixed before handlers run (even if render detaches a row).
    const path: Element[] = []
    for (let node: Element | null = this; node; node = node.parentElement) path.push(node)
    for (const node of path) {
      for (const listener of node.listeners.get(type) || []) listener.call(node, event)
      if (event.stopped) break
    }
    // Model the native input default action after bubbling completes.
    if (type === 'drop' && this.tagName === 'input' && !event.defaultPrevented) {
      this.value += event.dataTransfer.getData('text/plain')
    }
    return event
  }
}
interface FakeEvent {
  target: Element
  clientX: number
  clientY: number
  pointerType: string
  pointerId: number
  button: number
  isPrimary: boolean
  relatedTarget: Element | null
  key: string
  defaultPrevented: boolean
  stopped: boolean
  dataTransfer: { effectAllowed: string; dropEffect: string; setData: (type: string, data: string) => void; getData: (type: string) => string }
  preventDefault(): void
  stopPropagation(): void
}

function fixture(): WatchlistState {
  return {
    version: 1, updatedAt: 100, names: { SZ000001: 'One' },
    groups: [
      { id: 'a', name: 'Alpha', codes: ['SZ000001', 'SZ000002', 'SZ000003'] },
      { id: 'b', name: 'Beta', codes: ['SH600001', 'SH600002'] },
      { id: 'c', name: 'Gamma', codes: [] },
    ],
  }
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const response = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) })
interface Request {
  method: string
  path: string
  headers?: Record<string, string>
  body?: { groups: WatchlistState['groups']; baseUpdatedAt: number; name?: string; query?: string; code?: string }
}
type PendingRequest = { request: Request; resolve: (result: ReturnType<typeof response>) => void; reject: (error: Error) => void }

async function page(options: { savedToken?: boolean; cookie?: boolean; deferSearch?: boolean; failFirstLoad?: boolean } = {}) {
  const html = renderWatchlistPage(options.cookie === false ? undefined : 'owner')
  const document = new Element('document')
  let pointerTarget: Element | null = null
  document.innerHTML = /<body>([\s\S]*?)<script>/.exec(html)![1]!
  const el = (selector: string, root: Element = document) => {
    const result = root.querySelector(selector)
    assert.ok(result, `missing element: ${selector}`)
    return result
  }
  const requests: Request[] = []
  const writes: PendingRequest[] = []
  const mutations: PendingRequest[] = []
  const searches: PendingRequest[] = []
  let remote = fixture()
  let readError = false
  let readGate: Promise<void> | null = null
  const fetch = async (path: string, init: { method: string; body?: string; headers?: Record<string, string> }) => {
    assert.match(path, /^\.\/v1\//)
    path = new URL(path, 'https://example.test/stock').pathname
    const request: Request = { path, method: init.method }
    if (init.headers) request.headers = init.headers
    if (init.body) request.body = JSON.parse(init.body)
    requests.push(request)
    if (request.method === 'GET') {
      if (readGate) await readGate
      if (readError || (options.failFirstLoad && requests.length === 1)) throw new Error('offline')
      return response(200, clone(remote))
    }
    if (path === '/v1/watchlist/monitor') {
      const body = JSON.parse(init.body!)
      return response(200, { stars: body.value ? [{ code: body.code }] : [] })
    }
    if (path === '/v1/watchlist/replace-all') {
      return new Promise<ReturnType<typeof response>>((resolve, reject) => writes.push({ request, resolve, reject }))
    }
    if (path.startsWith('/v1/watchlist/groups')) {
      return new Promise<ReturnType<typeof response>>((resolve, reject) => mutations.push({ request, resolve, reject }))
    }
    if (path === '/v1/watchlist/search') {
      if (request.headers?.Authorization !== 'Bearer synthetic-token' && request.headers?.['X-BongoStock-Account'] !== 'owner') return response(401, { error: 'unauthorized' })
      if (options.deferSearch) {
        return new Promise<ReturnType<typeof response>>((resolve, reject) => searches.push({ request, resolve, reject }))
      }
      return response(200, { candidates: [] })
    }
    return response(200, clone(remote))
  }
  runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(html)![1]!, {
    document: {
      getElementById: (id: string) => el('#' + id),
      querySelector: (selector: string) => document.querySelector(selector),
      elementFromPoint: () => pointerTarget,
      addEventListener: document.addEventListener.bind(document),
    },
    location: { pathname: '/stock' },
    localStorage: { getItem: () => options.savedToken ? 'synthetic-token' : null, setItem() {} },
    fetch, confirm: () => true,
  })
  await tick()
  const group = (id: string) => el(`[data-action="group-row"][data-id="${id}"]`)
  const codeRow = (id: string, code: string) => el(`[data-action="code-row"][data-id="${id}"][data-code="${code}"]`)
  let transfer: FakeEvent['dataTransfer'] | undefined
  const start = (handle: Element) => {
    const event = handle.dispatch('dragstart')
    transfer = event.defaultPrevented ? undefined : event.dataTransfer
    return event
  }
  const startGroup = (id: string) => start(el('[data-drag="group"]', group(id)))
  const startCode = (id: string, code: string) => start(el('[data-drag="code"]', codeRow(id, code)))
  const select = (id: string) => el('[data-action="select-group"]', group(id)).dispatch('click')
  const detail = () => el('[data-action="group-detail"]', el('#groupDetail'))
  const groupIds = () => el('#groupList').querySelectorAll('[data-action="group-row"]').map(row => row.getAttribute('data-id'))
  const codes = () => detail().querySelectorAll('[data-action="code-row"]').map(row => row.getAttribute('data-code'))
  const drop = (target: Element, after = false) => {
    const sample = { clientY: after ? 119 : 101, ...(transfer && { dataTransfer: transfer }) }
    const over = target.dispatch('dragover', sample)
    target.dispatch('drop', sample)
    transfer = undefined
    return over
  }
  const succeed = async (index: number, revision: number) => {
    const write = writes[index]!
    remote = { ...remote, groups: clone(write.request.body!.groups), updatedAt: revision }
    write.resolve(response(200, clone(remote)))
    await tick()
  }
  return { el, group, select, detail, groupIds, codes, codeRow, startGroup, startCode, drop, requests, writes, mutations, searches, succeed,
    pointAt: (node: Element) => { pointerTarget = node },
    message: () => el('#operationMsg').textContent,
    setRemote: (data: WatchlistState) => { remote = data },
    pauseReads: () => {
      let resume!: () => void
      readGate = new Promise<void>(resolve => { resume = resolve })
      return () => { readGate = null; resume() }
    },
    failReads: () => { readError = true },
    restoreReads: () => { readError = false },
  }
}

test('the group count shows the allowance and creation reopens after removing a group', async () => {
  const p = await page()
  const full = fixture()
  full.groups = Array.from({ length: 50 }, (_, i) => ({ id: String(i), name: `Group ${i}`, codes: [] }))
  p.setRemote(full)
  p.el('#refresh').dispatch('click')
  await tick()
  assert.equal(p.el('#groupCount').textContent, '50 / 50')
  assert.equal(p.el('#addGroup').disabled, true)
  assert.equal(p.el('#newGroupName').disabled, true)
  p.el('#addGroup').dispatch('click')
  assert.equal(p.mutations.length, 0)
  p.el('[data-action="del-group"]', p.detail()).dispatch('click')
  p.mutations[0]!.resolve(response(200, { ...full, groups: full.groups.slice(1) }))
  await tick()
  assert.equal(p.el('#groupCount').textContent, '49 / 50')
  assert.equal(p.el('#addGroup').disabled, false)
  assert.equal(p.el('#newGroupName').disabled, false)
})

test('only explicit handles are draggable; operation feedback is outside the hidden login card', async () => {
  const p = await page({ savedToken: true })
  const handles = p.el('#groups').querySelectorAll('[draggable="true"]')
  assert.equal(handles.length, 6)
  assert.ok(handles.every(handle => handle.classList.contains('drag-handle')))
  assert.equal(p.group('a').getAttribute('draggable'), null)
  assert.equal(p.codeRow('a', 'SZ000001').getAttribute('draggable'), null)
  assert.equal(p.el('#operationMsg').closest('#login'), null)
  assert.equal(p.el('#operationMsg').getAttribute('role'), 'status')
  assert.equal(p.el('#operationMsg').getAttribute('aria-live'), 'polite')
  assert.ok(p.el('#login').classList.contains('hidden'))
  assert.equal(p.requests.length, 1, 'one load, even with a saved token')
})

test('stock events bubble through the card without becoming a group gesture or saving twice', async () => {
  const p = await page()
  p.startCode('a', 'SZ000001')
  assert.ok(p.codeRow('a', 'SZ000001').classList.contains('dragging'))
  assert.ok(!p.group('a').classList.contains('dragging'))
  const target = p.codeRow('a', 'SZ000003')
  const over = p.drop(p.el('.stock-code', target), true)
  assert.ok(over.defaultPrevented)
  // The detached original row and a fresh parent cannot consume the same source again.
  target.dispatch('drop')
  p.group('b').dispatch('drop')
  assert.equal(p.writes.length, 1)
  assert.deepEqual(p.codes(), ['SZ000002', 'SZ000003', 'SZ000001'])
  assert.deepEqual(p.writes[0]!.request.body!.groups.map(({ id, codes }) => ({ id, codes })), [
    { id: 'a', codes: ['SZ000002', 'SZ000003', 'SZ000001'] },
    { id: 'b', codes: ['SH600001', 'SH600002'] }, { id: 'c', codes: [] },
  ])
  assert.equal(p.writes[0]!.request.body!.baseUpdatedAt, 100)
  await p.succeed(0, 101)
  assert.equal(p.message(), '顺序已保存')
})

for (const [source, target, after, expected] of [
  ['a', 'b', false, 'abc'], ['a', 'b', true, 'bac'],
  ['c', 'a', false, 'cab'], ['c', 'a', true, 'acb'],
  ['a', 'end', false, 'bca'], ['c', 'end', false, 'abc'],
  ['b', 'b', false, 'abc'], ['b', 'b', true, 'abc'],
] as const) {
  test(`group insertion ${source} ${after ? 'after' : 'before'} ${target}`, async () => {
    const p = await page()
    p.startGroup(source)
    p.drop(target === 'end' ? p.el('[data-drop="group-end"]') : p.group(target), after)
    assert.equal(p.groupIds().join(''), expected)
    assert.equal(p.writes.length, expected === 'abc' ? 0 : 1)
  })
}

for (const [source, target, after, expected] of [
  [1, 2, false, '123'], [1, 2, true, '213'],
  [3, 1, false, '312'], [3, 1, true, '132'],
  [1, 0, false, '231'], [3, 0, false, '123'],
  [2, 2, false, '123'], [2, 2, true, '123'],
] as const) {
  test(`stock insertion ${source} ${after ? 'after' : 'before'} ${target || 'end'}`, async () => {
    const p = await page()
    p.startCode('a', 'SZ00000' + source)
    p.drop(target ? p.codeRow('a', 'SZ00000' + target) : p.el('[data-drop="code-end"]', p.detail()), after)
    assert.equal(p.codes().map(code => code!.slice(-1)).join(''), expected)
    assert.equal(p.writes.length, expected === '123' ? 0 : 1)
  })
}

test('cross-group, cross-kind, controls, external and cancelled drags cannot mutate or save', async () => {
  const p = await page()
  for (const selector of ['input', 'button', '.stock-code', '[data-action="code-row"]']) {
    assert.ok(p.el(selector, p.detail()).dispatch('dragstart').defaultPrevented)
    assert.ok(!p.drop(p.codeRow('a', 'SZ000003'), true).defaultPrevented)
  }
  for (const target of [p.group('b'), p.el('[data-action="select-group"]', p.group('a')), p.el('input', p.detail())]) {
    p.startCode('a', 'SZ000001')
    assert.ok(!p.drop(target).defaultPrevented)
  }
  p.startCode('a', 'SZ000001')
  p.select('b')
  assert.ok(!p.drop(p.codeRow('b', 'SH600001')).defaultPrevented)
  p.select('a')
  p.startCode('a', 'SZ000001')
  p.el('[data-drag="code"]', p.codeRow('a', 'SZ000001')).dispatch('dragend')
  assert.ok(!p.drop(p.codeRow('a', 'SZ000003')).defaultPrevented)
  assert.equal(p.writes.length, 0)
  assert.deepEqual(p.groupIds(), ['a', 'b', 'c'])
})

test('group dragging accepts the group selection button but does not reorder from the securities pane', async () => {
  const p = await page()
  p.startGroup('a')
  assert.ok(!p.drop(p.codeRow('a', 'SZ000001'), true).defaultPrevented)
  assert.equal(p.writes.length, 0)
  p.startGroup('a')
  assert.ok(p.drop(p.el('[data-action="select-group"]', p.group('b')), true).defaultPrevented)
  p.group('b').dispatch('drop')
  assert.deepEqual(p.groupIds(), ['b', 'a', 'c'])
  assert.equal(p.writes.length, 1)
  assert.equal(p.detail().getAttribute('data-id'), 'a')
  assert.deepEqual(p.codes(), ['SZ000001', 'SZ000002', 'SZ000003'])
})

test('insertion indicator follows before/after placement and clears on leave, invalid targets and cancel', async () => {
  const p = await page()
  p.startCode('a', 'SZ000001')
  const target = p.codeRow('a', 'SZ000003')
  target.dispatch('dragover')
  assert.ok(target.classList.contains('drop-before'))
  target.dispatch('dragover', { clientY: 119 })
  assert.ok(target.classList.contains('drop-after'))
  assert.ok(!target.classList.contains('drop-before'))
  target.dispatch('dragleave', { relatedTarget: p.el('.stock-code', target) })
  assert.ok(target.classList.contains('drop-after'), 'moving into a child keeps the marker')
  target.dispatch('dragleave')
  assert.ok(!target.classList.contains('drop-after'))
  target.dispatch('dragover')
  p.el('input', p.detail()).dispatch('dragover')
  assert.ok(!target.classList.contains('drop-before'))
  target.dispatch('dragover')
  p.el('[data-drag="code"]', p.codeRow('a', 'SZ000001')).dispatch('dragend')
  assert.ok(!target.classList.contains('drop-before'))
  assert.ok(!p.el('#groups').classList.contains('sorting'))
  assert.equal(p.writes.length, 0)
})

test('a touch drag uses the handle and hit-tested row; cancelling a second gesture makes no change', async () => {
  const p = await page()
  const groupHandle = p.el('[data-drag="group"]', p.group('a'))
  const contact = { pointerType: 'touch', pointerId: 7 }
  p.pointAt(groupHandle)
  groupHandle.dispatch('pointerdown', contact)
  p.pointAt(p.el('[data-action="select-group"]', p.group('b')))
  groupHandle.dispatch('pointermove', { ...contact, clientY: 119 })
  groupHandle.dispatch('pointerup', { ...contact, clientY: 119 })
  assert.deepEqual(p.groupIds(), ['b', 'a', 'c'])
  assert.equal(p.detail().getAttribute('data-id'), 'a')
  assert.equal(p.writes.length, 1)
  await p.succeed(0, 101)

  const codeHandle = p.el('[data-drag="code"]', p.codeRow('a', 'SZ000001'))
  p.pointAt(codeHandle)
  codeHandle.dispatch('pointerdown', contact)
  p.pointAt(p.codeRow('a', 'SZ000003'))
  codeHandle.dispatch('pointermove', { ...contact, clientY: 119 })
  codeHandle.dispatch('pointercancel', contact)
  codeHandle.dispatch('pointerup', { ...contact, clientY: 119 })
  assert.deepEqual(p.codes(), ['SZ000001', 'SZ000002', 'SZ000003'])
  assert.equal(p.writes.length, 1)
})

test('rapid reorders serialize immutable snapshots with each acknowledged server revision', async () => {
  const p = await page()
  p.startCode('a', 'SZ000001')
  p.drop(p.el('[data-drop="code-end"]', p.detail()))
  p.startGroup('a')
  p.drop(p.el('[data-drop="group-end"]'))
  assert.equal(p.writes.length, 1)
  assert.deepEqual(p.writes[0]!.request.body!.groups.map(g => g.id), ['a', 'b', 'c'])
  assert.deepEqual(p.groupIds(), ['b', 'c', 'a'])
  await p.succeed(0, 201)
  assert.equal(p.writes.length, 2)
  assert.equal(p.writes[1]!.request.body!.baseUpdatedAt, 201)
  assert.deepEqual(p.writes[1]!.request.body!.groups.map(g => g.id), ['b', 'c', 'a'])
  assert.deepEqual(p.writes[1]!.request.body!.groups[2]!.codes, ['SZ000002', 'SZ000003', 'SZ000001'])
  assert.deepEqual(p.groupIds(), ['b', 'c', 'a'])
  assert.match(p.message(), /正在保存/)
  await p.succeed(1, 301)
  assert.equal(p.message(), '顺序已保存')
  p.startGroup('b')
  p.drop(p.el('[data-drop="group-end"]'))
  assert.equal(p.writes[2]!.request.body!.baseUpdatedAt, 301)
})

test('selecting groups updates only the details and the list contains no security rows or ordering arrows', async () => {
  const p = await page()
  assert.deepEqual(p.groupIds(), ['a', 'b', 'c'])
  assert.equal(p.detail().getAttribute('data-id'), 'a')
  assert.equal(p.el('#groupList').querySelectorAll('[data-action="code-row"], [data-action="code-input"]').length, 0)
  assert.equal(p.el('#groupDetail').querySelectorAll('[data-action="group-row"]').length, 0)
  assert.match(p.el('#groupCount').textContent, /3/)
  assert.doesNotMatch(p.el('#app').textContent, /[↑↓]|上移|下移/)
  for (const [id, codes] of [['b', ['SH600001', 'SH600002']], ['c', []], ['a', ['SZ000001', 'SZ000002', 'SZ000003']]] as const) {
    p.select(id)
    assert.equal(p.detail().getAttribute('data-id'), id)
    const current = p.el('#groupList').querySelectorAll('[data-action="select-group"][aria-current="true"]')
    assert.deepEqual(current.map(button => button.getAttribute('data-id')), [id])
    assert.deepEqual(p.codes(), codes)
    const groups = p.el('#groups')
    assert.equal(groups.querySelectorAll('[data-action="move-group"], [data-action="move-code"], [data-dir]').length, 0)
    assert.doesNotMatch(groups.textContent, /[↑↓]|上移|下移/)
  }
  assert.equal(p.writes.length, 0)
  assert.equal(p.mutations.length, 0)
})

test('409 displays authoritative cloud data, discards queued orders and uses the new revision on retry', async () => {
  const p = await page()
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  p.startGroup('b'); p.drop(p.el('[data-drop="group-end"]'))
  const latest = fixture()
  latest.updatedAt = 500
  latest.groups.reverse()
  latest.groups[0]!.name = 'Cloud change'
  p.writes[0]!.resolve(response(409, { error: 'conflict', ...latest }))
  await tick()
  assert.equal(p.writes.length, 1)
  assert.deepEqual(p.groupIds(), ['c', 'b', 'a'])
  assert.match(p.group('c').textContent, /Cloud change/)
  assert.match(p.message(), /云端已有更新.*已恢复云端数据.*已取消/)
  assert.equal(p.requests.filter(r => r.method === 'GET').length, 1)
  p.startGroup('c'); p.drop(p.el('[data-drop="group-end"]'))
  assert.equal(p.writes[1]!.request.body!.baseUpdatedAt, 500)
})

for (const failure of ['network', 'http', 'malformed'] as const) {
  test(`${failure} save failure reads back cloud data and never reports a false success`, async () => {
    const p = await page()
    p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
    p.startGroup('b'); p.drop(p.el('[data-drop="group-end"]'))
    const latest = fixture()
    latest.updatedAt = 600
    // A lost response may still have committed; read-back is authoritative.
    latest.groups = clone(p.writes[0]!.request.body!.groups)
    p.setRemote(latest)
    if (failure === 'network') p.writes[0]!.reject(new Error('offline'))
    else p.writes[0]!.resolve(response(failure === 'http' ? 500 : 200, { error: 'broken' }))
    await tick()
    assert.equal(p.writes.length, 1)
    assert.deepEqual(p.groupIds(), ['b', 'c', 'a'])
    assert.match(p.message(), /保存顺序失败.*已恢复云端数据/)
    assert.equal(p.requests.filter(r => r.method === 'GET').length, 2)
    p.startGroup('b'); p.drop(p.el('[data-drop="group-end"]'))
    assert.equal(p.writes[1]!.request.body!.baseUpdatedAt, 600)
  })
}

test('unconfirmed save and failed read-back block edits until a successful explicit refresh', async () => {
  const p = await page()
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  p.failReads()
  p.writes[0]!.reject(new Error('offline'))
  await tick()
  assert.deepEqual(p.groupIds(), ['a', 'b', 'c'])
  assert.match(p.message(), /无法确认云端数据.*上次确认/)
  assert.ok(p.startGroup('a').defaultPrevented)
  p.drop(p.el('[data-drop="group-end"]'))
  p.el('[data-action="del-group"][data-id="a"]').dispatch('click')
  assert.equal(p.writes.length, 1)
  assert.equal(p.requests.filter(r => r.method === 'DELETE').length, 0)
  p.restoreReads()
  p.el('#refresh').dispatch('click')
  await tick()
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  assert.equal(p.writes.length, 2)
  await p.succeed(1, 101)
  assert.equal(p.message(), '顺序已保存')
})

test('refresh, auth changes and structural edits cannot race pending order saves', async () => {
  const p = await page()
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  p.el('#refresh').dispatch('click')
  p.el('#token').value = 'other-synthetic-token'
  p.el('#connect').dispatch('click')
  p.el('#newGroupName').value = 'Delta'
  p.el('#addGroup').dispatch('click')
  p.el('[data-action="del-code"][data-id="a"][data-code="SZ000001"]').dispatch('click')
  await tick()
  assert.equal(p.requests.length, 2, 'only initial load and order write')
  await p.succeed(0, 101)
  p.el('#refresh').dispatch('click')
  await tick()
  assert.equal(p.requests.length, 3)
  p.startGroup('b'); p.drop(p.el('[data-drop="group-end"]'))
  assert.equal(p.writes[1]!.request.body!.baseUpdatedAt, 101)
})

test('acknowledging one order does not cancel another drag already in progress', async () => {
  const p = await page()
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  p.select('b')
  p.startCode('b', 'SH600001')
  const source = p.codeRow('b', 'SH600001')
  await p.succeed(0, 101)
  assert.equal(p.codeRow('b', 'SH600001'), source, 'save acknowledgement keeps existing DOM')
  assert.ok(source.classList.contains('dragging'))
  p.drop(p.el('[data-drop="code-end"]', p.detail()))
  assert.equal(p.writes.length, 2)
  assert.equal(p.writes[1]!.request.body!.baseUpdatedAt, 101)
  assert.deepEqual(p.codes(), ['SH600002', 'SH600001'])
})

for (const selector of ['[data-action="code-input"][data-id="a"]', '#newGroupName', '#token']) {
  for (const kind of ['code', 'group'] as const) {
    test(`internal ${kind} drops on ${selector} suppress native insertion, but external text is preserved`, async () => {
      const p = await page()
      const input = p.el(selector)
      input.value = 'typed text'
      const { dataTransfer } = kind === 'code' ? p.startCode('a', 'SZ000001') : p.startGroup('a')
      assert.ok(dataTransfer.getData('text/plain'), 'internal sorting supplies native text data')
      assert.ok(input.dispatch('drop', { dataTransfer }).defaultPrevented)
      assert.equal(input.value, 'typed text')
      assert.equal(p.writes.length, 0)
      assert.equal(p.mutations.length, 0)
      assert.deepEqual(p.groupIds(), ['a', 'b', 'c'])
      assert.ok(!p.el('#groups').classList.contains('sorting'))
      dataTransfer.setData('text/plain', ' external text')
      assert.ok(!input.dispatch('drop', { dataTransfer }).defaultPrevented)
      assert.equal(input.value, 'typed text external text')
    })
  }
}

test('reconciliation and refresh block gestures until their reads finish', async () => {
  const p = await page()
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  const resume = p.pauseReads()
  p.writes[0]!.reject(new Error('offline'))
  await tick()
  assert.ok(p.startGroup('b').defaultPrevented)
  p.drop(p.el('[data-drop="group-end"]'))
  assert.equal(p.writes.length, 1)
  resume()
  await tick()
  assert.deepEqual(p.groupIds(), ['a', 'b', 'c'])
  const finishRefresh = p.pauseReads()
  p.el('#refresh').dispatch('click')
  assert.ok(p.startGroup('a').defaultPrevented)
  p.drop(p.el('[data-drop="group-end"]'))
  finishRefresh()
  await tick()
  assert.equal(p.writes.length, 1)
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  assert.equal(p.writes.length, 2)
})

test('a later failed queued save falls back to the last acknowledged order, not the original order', async () => {
  const p = await page()
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  p.startGroup('b'); p.drop(p.el('[data-drop="group-end"]'))
  await p.succeed(0, 200)
  p.failReads()
  p.writes[1]!.reject(new Error('offline'))
  await tick()
  assert.deepEqual(p.groupIds(), ['b', 'c', 'a'])
  assert.match(p.message(), /无法确认云端数据/)
  assert.ok(p.startGroup('b').defaultPrevented)
  assert.equal(p.writes.length, 2)
})

test('an authenticated first load can be retried without entering a token', async () => {
  const p = await page({ failFirstLoad: true })
  assert.ok(p.el('#login').classList.contains('hidden'))
  assert.ok(!p.el('#pageTools').classList.contains('hidden'))
  assert.match(p.message(), /请刷新重试/)
  p.el('#refresh').dispatch('click')
  await tick()
  assert.deepEqual(p.groupIds(), ['a', 'b', 'c'])
})

for (const cookie of [true, false]) {
  test(`search and watchlist use the same ${cookie ? 'cookie account even with a saved token' : 'saved token without cookies'}`, async () => {
    const p = await page({ cookie, savedToken: true })
    assert.equal(p.requests.length, 1)
    const expectedBearer = cookie ? undefined : 'Bearer synthetic-token'
    const expectedAccount = cookie ? 'owner' : undefined
    assert.equal(p.requests[0]!.headers?.Authorization, expectedBearer)
    assert.equal(p.requests[0]!.headers?.['X-BongoStock-Account'], expectedAccount)
    p.el('[data-action="code-input"][data-id="a"]').value = 'One'
    p.el('[data-action="search-code"][data-id="a"]').dispatch('click')
    await tick()
    assert.equal(p.requests.length, 2)
    assert.equal(p.requests[1]!.path, '/v1/watchlist/search')
    assert.equal(p.requests[1]!.headers?.Authorization, expectedBearer)
    assert.equal(p.requests[1]!.headers?.['X-BongoStock-Account'], expectedAccount)
    assert.match(p.el('[data-candidates="a"]').textContent, /没有找到匹配的证券/)
  })
}

test('a tab whose cookie switched accounts hides the old list and cancels queued writes', async () => {
  const p = await page({ savedToken: true })
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  p.startGroup('b'); p.drop(p.el('[data-drop="group-end"]'))
  assert.equal(p.writes[0]!.request.headers?.['X-BongoStock-Account'], 'owner')
  assert.equal(p.writes[0]!.request.headers?.Authorization, undefined)
  p.writes[0]!.resolve(response(401, { error: 'unauthorized' }))
  await tick()
  assert.equal(p.writes.length, 1)
  assert.ok(p.el('#app').classList.contains('hidden'))
  assert.ok(p.el('#login').classList.contains('hidden'))
  assert.match(p.message(), /账号已切换/)
})

for (const finalGroup of ['b', 'a']) {
  test(`leaving a group invalidates its pending search even when the final selection is ${finalGroup}`, async () => {
    const p = await page({ savedToken: true, deferSearch: true })
    p.el('[data-action="code-input"]', p.detail()).value = 'first'
    p.el('[data-action="search-code"]', p.detail()).dispatch('click')
    p.select('b')
    if (finalGroup === 'a') p.select('a')
    assert.equal(p.searches[0]!.request.body!.query, 'first')
    p.searches[0]!.resolve(response(200, { candidates: [{ code: 'SH600099', name: 'First' }] }))
    await tick()
    assert.equal(p.mutations.length, 0)
    assert.equal(p.detail().getAttribute('data-id'), finalGroup)
    assert.equal(p.el(`[data-candidates="${finalGroup}"]`).textContent.trim(), '')
  })
}

test('moving the selected group keeps its search input and actionable candidates through save acknowledgement', async () => {
  const p = await page({ savedToken: true, deferSearch: true })
  p.select('b')
  const input = p.el('[data-action="code-input"]', p.detail())
  input.value = 'Bank'
  input.dispatch('input')
  input.dispatch('keydown', { key: 'Enter' })
  p.searches[0]!.resolve(response(200, { candidates: [
    { code: 'SH600098', name: 'Bank One' }, { code: 'SH600099', name: 'Bank Two' },
  ] }))
  await tick()
  const choices = p.el('[data-candidates="b"]', p.detail())
  const second = p.el('[data-action="pick-candidate"][data-code="SH600099"]', choices)
  const assertSearchIntact = () => {
    assert.equal(p.detail().getAttribute('data-id'), 'b')
    assert.equal(p.el('[data-action="code-input"]', p.detail()), input)
    assert.equal(input.value, 'Bank')
    assert.equal(p.el('[data-candidates="b"]', p.detail()), choices)
    assert.equal(choices.querySelectorAll('[data-action="pick-candidate"]').length, 2)
    assert.equal(p.el('[data-action="pick-candidate"][data-code="SH600099"]', choices), second)
  }
  p.startGroup('b')
  p.drop(p.el('[data-drop="group-end"]'))
  assert.deepEqual(p.groupIds(), ['a', 'c', 'b'])
  assert.equal(p.writes.length, 1)
  assertSearchIntact()
  await p.succeed(0, 101)
  assertSearchIntact()

  second.dispatch('click')
  assert.equal(p.mutations.length, 1)
  assert.equal(p.mutations[0]!.request.method, 'POST')
  assert.equal(p.mutations[0]!.request.path, '/v1/watchlist/groups/b/codes')
  assert.equal(p.mutations[0]!.request.body!.code, 'SH600099')
  const updated = fixture()
  updated.groups = clone(p.writes[0]!.request.body!.groups)
  updated.groups.find(group => group.id === 'b')!.codes.push('SH600099')
  updated.updatedAt = 102
  p.mutations[0]!.resolve(response(200, updated))
  await tick()
  assert.equal(p.detail().getAttribute('data-id'), 'b')
  assert.deepEqual(p.codes(), ['SH600001', 'SH600002', 'SH600099'])
})

test('selecting a search result and deleting a security send mutations to the displayed group only', async () => {
  const p = await page({ savedToken: true, deferSearch: true })
  p.select('b')
  const input = p.el('[data-action="code-input"]', p.detail())
  input.value = 'result'
  input.dispatch('keydown', { key: 'Enter' })
  assert.equal(p.searches[0]!.request.body!.query, 'result')
  p.searches[0]!.resolve(response(200, { candidates: [
    { code: 'SZ000001', name: 'One' }, { code: 'SH600099', name: 'Another' },
  ] }))
  await tick()
  p.el('[data-action="pick-candidate"][data-code="SZ000001"]', p.detail()).dispatch('click')
  assert.equal(p.mutations.length, 1)
  assert.equal(p.mutations[0]!.request.method, 'POST')
  assert.equal(p.mutations[0]!.request.path, '/v1/watchlist/groups/b/codes')
  assert.equal(p.mutations[0]!.request.body!.code, 'SZ000001')
  const added = fixture()
  added.groups[1]!.codes.push('SZ000001')
  p.mutations[0]!.resolve(response(200, added))
  await tick()
  assert.deepEqual(p.codes(), ['SH600001', 'SH600002', 'SZ000001'])
  const remove = p.el('[data-action="del-code"]', p.codeRow('b', 'SZ000001'))
  assert.equal(remove.textContent.trim(), '✕')
  assert.match(remove.getAttribute('aria-label') ?? '', /(?:删除|移除).*(?:SZ000001|One)/)
  remove.dispatch('click')
  assert.equal(p.mutations.length, 2)
  assert.equal(p.mutations[1]!.request.method, 'DELETE')
  assert.equal(p.mutations[1]!.request.path, '/v1/watchlist/groups/b/codes/SZ000001')
  p.mutations[1]!.resolve(response(200, fixture()))
  await tick()
  p.select('a')
  assert.deepEqual(p.codes(), ['SZ000001', 'SZ000002', 'SZ000003'])
})

test('deleting the selected group selects an existing group and leaves its securities intact', async () => {
  const p = await page()
  p.select('b')
  const remove = p.el('[data-action="del-group"][data-id="b"]')
  assert.equal(remove.textContent.trim(), '✕')
  assert.match(remove.getAttribute('aria-label') ?? '', /删除.*Beta/)
  remove.dispatch('click')
  assert.equal(p.mutations.length, 1)
  assert.equal(p.mutations[0]!.request.method, 'DELETE')
  assert.equal(p.mutations[0]!.request.path, '/v1/watchlist/groups/b')
  const latest = fixture()
  latest.groups.splice(1, 1)
  p.mutations[0]!.resolve(response(200, latest))
  await tick()
  assert.deepEqual(p.groupIds(), ['a', 'c'])
  const id = p.detail().getAttribute('data-id')
  assert.ok(id === 'a' || id === 'c')
  assert.deepEqual(p.codes(), latest.groups.find(group => group.id === id)!.codes)
})

test('duplicate group validation preserves the input and permits correction and retry without refresh', async () => {
  const p = await page()
  p.el('#newGroupName').value = 'Alpha'
  p.el('#addGroup').dispatch('click')
  assert.equal(p.mutations.length, 1)
  p.mutations[0]!.resolve(response(400, { error: '已经有同名分组' }))
  await tick()
  assert.match(p.message(), /操作失败：已经有同名分组/)
  assert.doesNotMatch(p.message(), /刷新/)
  assert.equal(p.el('#operationMsg').className, 'msg err')
  assert.equal(p.el('#newGroupName').value, 'Alpha')
  assert.deepEqual(p.groupIds(), ['a', 'b', 'c'])
  p.el('#newGroupName').value = 'Delta'
  p.el('#addGroup').dispatch('click')
  assert.equal(p.mutations.length, 2)
  assert.equal(p.mutations[1]!.request.body!.name, 'Delta')
  const latest = fixture()
  latest.groups.push({ id: 'd', name: 'Delta', codes: [] })
  latest.updatedAt = 200
  p.mutations[1]!.resolve(response(200, latest))
  await tick()
  assert.equal(p.el('#newGroupName').value, '')
  assert.equal(p.message(), '已保存')
  assert.deepEqual(p.groupIds(), ['a', 'b', 'c', 'd'])
  assert.equal(p.requests.filter(r => r.method === 'GET').length, 1)
  p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
  assert.equal(p.writes[0]!.request.body!.baseUpdatedAt, 200)
})

for (const failure of ['network', 'http', 'malformed', 'unstructured-400'] as const) {
  test(`uncertain structural ${failure} failure still blocks editing until cloud reconciliation`, async () => {
    const p = await page()
    p.el('#newGroupName').value = 'Delta'
    p.el('#addGroup').dispatch('click')
    const latest = fixture()
    latest.updatedAt = 300
    latest.groups.push({ id: 'd', name: 'Delta', codes: [] })
    p.setRemote(latest)
    if (failure === 'network') p.mutations[0]!.reject(new Error('offline'))
    else p.mutations[0]!.resolve(response(failure === 'http' ? 500 : failure === 'unstructured-400' ? 400 : 200, null))
    await tick()
    assert.match(p.message(), /操作失败.*请刷新确认云端数据/)
    p.el('#addGroup').dispatch('click')
    assert.equal(p.mutations.length, 1)
    assert.ok(p.startGroup('a').defaultPrevented)
    p.drop(p.el('[data-drop="group-end"]'))
    assert.equal(p.writes.length, 0)
    p.el('#refresh').dispatch('click')
    await tick()
    assert.deepEqual(p.groupIds(), ['a', 'b', 'c', 'd'])
    p.startGroup('a'); p.drop(p.el('[data-drop="group-end"]'))
    assert.equal(p.writes[0]!.request.body!.baseUpdatedAt, 300)
  })
}

test('the group-end insertion cue is positioned relative to its own drop zone', async () => {
  const html = renderWatchlistPage()
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!
  const p = await page()
  const end = p.el('[data-drop="group-end"]')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  assert.ok(rules.some(([, selectors, declarations]) =>
    selectors!.split(',').some(selector => selector.trim() === '.drop-end') && /position:\s*relative\s*;/.test(declarations!),
  ), 'standalone .drop-end must establish the containing block for its absolute pseudo-element')
  p.startGroup('a')
  end.dispatch('dragover')
  assert.ok(end.classList.contains('drop-before'))
})

test('page icon and favicon use the same vector symbol; the brand does not need installed fonts', () => {
  const html = renderWatchlistPage()
  const icon = 'data:image/svg+xml,' + encodeURIComponent(symbol)
  assert.ok(html.includes('<link rel="icon" href="' + icon + '">'))
  assert.ok(html.includes('<img src="' + icon + '"'))
  assert.ok(html.includes(wordmark))
  assert.ok(wordmark.includes('<path') && !wordmark.includes('<text'))
})

test('clicking the star SVG affects only that security, not the watchlist order', async () => {
  const p = await page()
  const star = () => p.el('[data-action="star"]', p.codeRow('a', 'SZ000001'))
  assert.equal(star().getAttribute('aria-pressed'), 'false')
  p.el('path', star()).dispatch('click')
  await tick()
  assert.equal(star().getAttribute('aria-pressed'), 'true')
  const req = p.requests.at(-1)!
  assert.equal(req.path, '/v1/watchlist/monitor')
  assert.equal(req.headers?.['X-BongoStock-Account'], 'owner')
  assert.deepEqual(req.body, { action: 'star', code: 'SZ000001', value: true })
  star().dispatch('click')
  await tick()
  assert.equal(star().getAttribute('aria-pressed'), 'false')
  assert.equal(p.writes.length, 0)
  assert.equal(p.mutations.length, 0)
})
