import assert from 'node:assert/strict'
import test from 'node:test'
import { webcrypto } from 'node:crypto'
import axios from 'axios'
import { createPinia } from 'pinia'
import { useUserStore } from '../src/stores/user.js'
import {
  parseLink,
  returnLink,
  uuid,
  beforeLogin,
  activeFrame,
  api,
  clearNavigation,
  leave,
  watchSession,
} from '../src/utils/integration.js'

if (!globalThis.crypto) globalThis.crypto = webcrypto
const nav = uuid()
const path = '/edusimu/animations/9'
const from = '/physics/app?module=bank'
const id = 'A'.repeat(43)
const link = path + '?handoff_id=' + id + '&nav_id=' + nav + '&return_to=' + encodeURIComponent(from)
const stackKey = 'campus_learning_nav_stack'
const query = { handoff_id: id, nav_id: nav, return_to: from }
const to = { path: '/animations/9', fullPath: link.slice(8), query, name: 'AnimationPlayer' }

test('canonical paths only, including anchors and nested queries', () => {
  assert.deepEqual(parseLink(link), { path, ticket: id, nav, back: null, from })
  assert.equal(returnLink({ path: from + '#q-one', nav_id: nav }), from + '&back_id=' + nav + '#q-one')
  for (const bad of [
    link + '&nav_id=' + nav,
    link + '&back_id=' + nav,
    link.replace(/%2F/g, '%2f'),
    path + '?nav_id=' + nav + '&return_to=x',
    link.replace(encodeURIComponent(from), '%252F%252Fevil'),
    link.replace(encodeURIComponent(from), '%2Fphysics%2Fapp%3Fnext%3Dredirect'),
    path + '?back_id=1',
    path + '#bad',
  ]) {
    assert.throws(() => parseLink(bad))
  }
})

test('fallback UUID uses getRandomValues and sets RFC 4122 bits', () => {
  assert.match(nav, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  assert.notEqual(uuid(), nav)
})

function storage() {
  const data = new Map()
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
  }
}

function browser() {
  const origin = 'http://127.0.0.1:18080'
  const mask = {
    querySelector() {
      return {}
    },
  }
  globalThis.document = { getElementById: () => mask }
  globalThis.location = { origin, replace() {} }
  globalThis.window = { scrollY: 900 }
  globalThis.sessionStorage = storage()
  globalThis.localStorage = storage()
  localStorage.setItem('token', 'synthetic')
  clearNavigation()
  const state = { userId: 1, session: null }
  const ok = (body) => ({ ok: true, json: async () => body })
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/open')) {
      const last = uuid()
      state.last = last
      const v = JSON.parse(options.body)
      return ok({
        nav_id: last,
        url:
          origin +
          '/physics/app?start_question=q&handoff_id=' +
          id +
          '&nav_id=' +
          last +
          '&return_to=' +
          encodeURIComponent(v.return_to),
      })
    }
    if (url.endsWith('/me')) return ok({ role: 'student', id: state.userId })
    if (url.endsWith('/consume')) {
      const { nav_id, return_to, target_path } = JSON.parse(options.body)
      return ok({ path: target_path, session: state.session, nav_id, return_to })
    }
    if (url.endsWith(state.last)) return ok({ return_to: path })
    return ok({ return_to: from })
  }
  return state
}

const stack = () => JSON.parse(sessionStorage.getItem(stackKey)).frames
const seed = (...frames) => sessionStorage.setItem(stackKey, JSON.stringify({ v: 1, frames }))
const peer = (source_app, path, nav_id = uuid()) => ({ source_app, path, nav_id, created_at: Date.now() })

test('departure retains at most five frames and return validates origin, path and ownership first', async () => {
  const state = browser()
  for (let i = 1; i <= 6; i++) await leave({ target: { app: 'hsp' }, return_to: '/edusimu/animations/' + i })
  const { last } = state
  const frames = stack()
  assert.equal(frames.length, 5)
  assert.equal(frames[0].path, '/edusimu/animations/2')
  assert.equal(JSON.stringify(frames).includes('synthetic'), false)
  const back = { ...to, fullPath: '/animations/9?back_id=' + last, query: { back_id: last } }
  const restored = await beforeLogin(back, {})
  assert.equal(restored.replace, true)
  assert.equal(restored.query.nav_id, undefined)
  seed({ ...frames[0], path }, frames[1])
  const loop = await beforeLogin(to, {})
  assert.deepEqual(loop.query, {})
  assert.equal(stack().length, 0)
  clearNavigation()
  globalThis.sessionStorage = {
    getItem() {
      throw Error()
    },
    setItem() {
      throw Error()
    },
  }
  const clean = await beforeLogin(to, {})
  assert.equal(clean.query.nav_id, nav)
  assert.equal(
    await beforeLogin({ ...to, fullPath: '/animations/9?nav_id=' + nav, query: { nav_id: nav } }, {}),
    true,
  )
  assert.equal(activeFrame().path, from)
})

for (const cold of [false, true]) {
  test(`ES9 → HSP → SA → ES9 with ${cold ? 'cold' : 'warm'} login leaves no return bar or nav_id`, async () => {
    const state = browser()
    await leave({ target: { app: 'hsp' }, return_to: path })
    const [root] = stack()
    assert.equal(root.path, path)
    const chat = '/studyagent/student?c=7#msg-3'
    // The other apps append their own frames before leaving.
    seed(root, peer('hsp', from), peer('studyagent', chat, nav))
    if (cold) {
      localStorage.removeItem('token')
      state.session = { app: 'edusimu', token: 'new-campus-session' }
    }
    const store = useUserStore(createPinia())
    const result = await beforeLogin({
      ...to,
      fullPath: to.fullPath.replace(encodeURIComponent(from), encodeURIComponent(chat)),
      query: { ...query, return_to: chat },
    }, store)
    assert.equal(store.token, cold ? state.session.token : 'synthetic')
    assert.deepEqual(result, { path: '/animations/9', query: {}, replace: true })
    assert.deepEqual(stack(), [])
    assert.equal(await beforeLogin({ ...result, fullPath: result.path, name: to.name }, store), true)
    assert.equal(activeFrame(), null)
  })
}

test('departure replaces only the current animation and arrival keeps only its ancestors', async () => {
  browser()
  const parent = peer('hsp', from)
  const stale = peer('edusimu', path + '#q-old')
  seed(parent, stale, peer('studyagent', '/studyagent/student?c=1'))
  await leave({ target: { app: 'hsp' }, return_to: path })
  const frames = stack()
  assert.deepEqual(frames.map((f) => f.path), [from, path])
  assert.notEqual(frames[1].nav_id, stale.nav_id)
  seed(...frames, peer('hsp', from, nav))
  assert.deepEqual((await beforeLogin(to, {})).query, { nav_id: parent.nav_id })
  assert.deepEqual(stack(), [parent])
})

test('only the top incoming frame suppresses a push, and a repeat consume preserves its scroll', async () => {
  browser()
  const incoming = { ...peer('hsp', from, nav), scroll_y: 120 }
  seed(incoming)
  await beforeLogin(to, {})
  assert.deepEqual(stack(), [incoming])
  seed(incoming, peer('studyagent', '/studyagent/student?c=1'))
  await beforeLogin(to, {})
  assert.equal(stack().length, 3)
  assert.equal(stack()[2].nav_id, nav)
})

test('cold login and same-user renewal retain ancestors, another user and logout clear them', async (t) => {
  const state = browser()
  localStorage.removeItem('token')
  const store = useUserStore(createPinia())
  const parent = peer('studyagent', '/studyagent/student?c=7')
  seed(parent)
  state.session = { app: 'edusimu', token: 'first' }
  await beforeLogin(to, store)
  assert.deepEqual(stack().map((f) => f.path), [parent.path, from])
  state.session.token = 'renewed'
  await beforeLogin(to, store)
  assert.deepEqual(stack().map((f) => f.path), [parent.path, from])
  state.session.token = 'another'
  state.userId = 2
  await beforeLogin(to, store)
  assert.deepEqual(stack().map((f) => f.path), [from])
  t.mock.method(axios, 'post', async () => ({}))
  await store.logout()
  assert.equal(sessionStorage.getItem(stackKey), null)
  assert.equal(activeFrame(), null)
})

test('full-page login callbacks compare the last verified account across store instances', async (t) => {
  const state = browser()
  t.mock.method(axios, 'get', async () => ({ data: { id: state.userId, role: 'student' } }))
  const parent = peer('hsp', from)
  seed(parent)
  await useUserStore(createPinia()).initAuth()
  localStorage.setItem('token', 'renewed')
  await useUserStore(createPinia()).initAuth()
  assert.deepEqual(stack(), [parent])
  state.userId = 2
  localStorage.setItem('token', 'another')
  await useUserStore(createPinia()).initAuth()
  assert.equal(sessionStorage.getItem(stackKey), null)
})

test('focus and visibility share one campus check, then clear the expired JWT and whole stack', async (t) => {
  browser()
  localStorage.setItem('edusimu_campus_sso', '1')
  const store = useUserStore(createPinia())
  await beforeLogin({ query: {} }, store)
  seed(peer('hsp', from))
  const listeners = {}
  window.addEventListener = document.addEventListener = (name, fn) => { listeners[name] = fn }
  const labels = {}
  const node = { querySelector: (tag) => labels[tag] ??= {} }
  document.getElementById = () => node
  let requests = 0
  let reject
  t.mock.method(axios, 'get', (url) => {
    assert.equal(url, '/api/auth/me')
    requests++
    return new Promise((_resolve, fail) => { reject = fail })
  })
  location.replace = () => assert.fail('Unexpected redirect')
  watchSession(store)
  const first = listeners.focus()
  const visible = listeners.visibilitychange()
  assert.equal(first, listeners.focus())
  assert.equal(requests, 1)
  reject({ response: { status: 401, data: { error: 'campus_session_invalidated' } } })
  await Promise.all([first, visible])
  assert.equal(store.campusSessionInvalidated, true)
  assert.equal(store.token, null)
  assert.equal(localStorage.getItem('token'), null)
  assert.equal(sessionStorage.getItem(stackKey), null)
  assert.equal(labels.p.textContent, '请从学校中控重新打开')
  assert.equal(node.textContent, '统一目录登录')
})

test('fetch invalidation and missing binding both stop recovery before OIDC', async () => {
  browser()
  const store = useUserStore(createPinia())
  await beforeLogin({ query: {} }, store)
  const nodes = {}
  const labels = {}
  document.getElementById = (id) => nodes[id] ??= { querySelector: (tag) => labels[tag] ??= {} }
  document.querySelector = () => ({})
  window.addEventListener = document.addEventListener = () => {}
  location.replace = () => assert.fail('Unexpected redirect')
  watchSession(store)
  let body = { error: 'identity_unbound', resume: id }
  globalThis.fetch = async () => ({ ok: false, status: body.resume ? 403 : 401, json: async () => body })
  assert.equal(await beforeLogin(to, store), false)
  assert.equal(labels.p.textContent, '请先从学校中控打开一次目标应用完成首次确认，之后即可免登互通')
  seed(peer('hsp', from))
  body = { error: 'campus_session_invalidated' }
  await assert.rejects(api('config'), { error: 'campus_session_invalidated' })
  assert.equal(labels.p.textContent, '请从学校中控重新打开')
  assert.equal(nodes['integration-login'].hidden, false)
  assert.equal(sessionStorage.getItem(stackKey), null)
  assert.equal(localStorage.getItem('token'), null)
})

function campusJwt(id, ceh, jti = 'renewed') {
  const claims = { local_user_id: id, ceh, jti, integration_auth: 'campus' }
  return 'e30.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.c2ln'
}

for (const [label, next, renewed] of [
  ['same user and epoch', campusJwt(1, 'a'), true],
  ['another user', campusJwt(2, 'a'), false],
  ['another epoch', campusJwt(1, 'b'), false],
  ['missing epoch', campusJwt(1), false],
  ['malformed token', 'bad', false],
  ['removed token', null, false],
]) {
  test('cross-tab campus storage change: ' + label, async () => {
    browser()
    const old = campusJwt(1, 'a', 'original')
    localStorage.setItem('token', old)
    localStorage.setItem('edusimu_campus_sso', '1')
    const store = useUserStore(createPinia())
    store.user = { id: 1 }
    await beforeLogin({ query: {} }, store)
    const frame = peer('hsp', from)
    seed(frame)
    const listeners = {}
    window.addEventListener = document.addEventListener = (name, fn) => { listeners[name] = fn }
    const labels = {}
    document.getElementById = () => ({ querySelector: (tag) => labels[tag] ??= {} })
    location.replace = () => assert.fail('Unexpected redirect')
    watchSession(store)
    if (next) localStorage.setItem('token', next)
    else localStorage.removeItem('token')
    listeners.storage({ key: 'token', oldValue: old, newValue: next })
    assert.equal(store.campusSessionInvalidated, !renewed)
    if (renewed) {
      assert.equal(store.token, next)
      assert.equal(axios.defaults.headers.common.Authorization, 'Bearer ' + next)
      assert.equal(store.user.id, 1)
      assert.equal(store.generation, 0)
      assert.deepEqual(stack(), [frame])
      assert.equal(labels.p, undefined)
    } else {
      assert.equal(store.token, null)
      assert.equal(sessionStorage.getItem(stackKey), null)
      assert.equal(labels.p.textContent, '请从学校中控重新打开')
    }
  })
}

function deadEnd() {
  const origin = 'http://127.0.0.1:18080'
  const nodes = {}
  const labels = {}
  globalThis.document = {
    getElementById: (id) => (nodes[id] ??= { hidden: false, querySelector: (tag) => (labels[tag] ??= {}) }),
    querySelector: () => ({}),
  }
  globalThis.location = { origin, replace() {} }
  globalThis.window = { scrollY: 0 }
  globalThis.sessionStorage = storage()
  globalThis.localStorage = storage()
  clearNavigation()
  return { nodes, labels }
}

const player = (fullPath, query, hash) => ({
  path: '/animations/9',
  name: 'AnimationPlayer',
  fullPath,
  query,
  hash,
})

test('an unusable courseware link still offers the plain courseware URL', async () => {
  for (const [label, to] of [
    ['malformed nav_id', player('/animations/9?nav_id=999', { nav_id: '999' })],
    ['anchor on the link', player('/animations/9?nav_id=' + nav, { nav_id: nav }, '#bad')],
    ['extra tracking parameter', player('/animations/9?nav_id=' + nav + '&from=x', { nav_id: nav, from: 'x' })],
  ]) {
    const { nodes, labels } = deadEnd()
    assert.equal(await beforeLogin(to, {}), false, label)
    assert.equal(
      labels.p.textContent,
      '链接无效或无法安全保存登录状态，请从原页面重新打开。',
      label,
    )
    const direct = nodes['integration-direct']
    assert.equal(direct.hidden, false, label)
    assert.ok(direct.href.endsWith('/animations/9'), label + ': ' + direct.href)
    assert.equal(direct.href.includes('?') || direct.href.includes('#'), false, label)
  }
})

test('an expired navigation record without a session also offers the plain courseware URL', async () => {
  const { nodes } = deadEnd()
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) })
  const expired = uuid()
  assert.equal(await beforeLogin(player('/animations/9?nav_id=' + expired, { nav_id: expired }), {}), false)
  assert.equal(nodes['integration-direct'].hidden, false)
  assert.ok(nodes['integration-direct'].href.endsWith('/animations/9'))
})

test('the plain URL escape stays hidden when it would loop or another recovery exists', async () => {
  {
    const { nodes, labels } = deadEnd()
    globalThis.fetch = async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: 'identity_unbound', resume: id }),
    })
    assert.equal(await beforeLogin(to, {}), false)
    assert.equal(labels.p.textContent, '请先从学校中控打开一次目标应用完成首次确认，之后即可免登互通')
    assert.equal(nodes['integration-direct'].hidden, true)
  }
  {
    const { nodes } = deadEnd()
    globalThis.fetch = async () => {
      throw new Error('network down')
    }
    assert.equal(await beforeLogin(to, {}), false)
    assert.equal(nodes['integration-direct'].hidden, true)
  }
  {
    const { nodes } = deadEnd()
    assert.equal(
      await beforeLogin({ path: '/home', name: 'Home', fullPath: '/home?nav_id=999', query: { nav_id: '999' } }, {}),
      false,
    )
    assert.equal(nodes['integration-direct'], undefined)
  }
})

test('a refused resume on a courseware link also offers the plain courseware URL', async () => {
  const { nodes, labels } = deadEnd()
  globalThis.fetch = async (url) =>
    url.endsWith('/resume')
      ? { ok: false, status: 403, json: async () => ({ message: '暂时无法打开，请返回原页。' }) }
      : { ok: false, status: 403, json: async () => ({}) }
  const expired = uuid()
  assert.equal(await beforeLogin(player('/animations/9?nav_id=' + expired, { nav_id: expired }), {}), false)
  assert.equal(labels.p.textContent, '暂时无法打开，请返回原页。')
  assert.equal(nodes['integration-direct'].hidden, false)
  assert.ok(nodes['integration-direct'].href.endsWith('/animations/9'))
})
