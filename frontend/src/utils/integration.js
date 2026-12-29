import { resolveApiBase } from './apiBase.js'

const STACK = 'campus_learning_nav_stack'
const OWNER = 'edusimu_nav_user'
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const OPAQUE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/
const titles = { studyagent: '返回答疑', hsp: '返回练习', edusimu: '返回动画' }
const base = resolveApiBase()
let generation = 0
let navigation = null
let resumeScroll = 0
let pending = false
let sessionStore = null
const campusReopen = '请从学校中控重新打开'
const identityUnbound = '请先从学校中控打开一次目标应用完成首次确认，之后即可免登互通'

export const INTEGRATION_TRIAL_NOTICE = Object.freeze({
  badge: '试行版',
  text: '新功能刚上线，可能还不稳定，如遇异常可返回原入口或反馈。',
})

export function hasPhysicsLinksVisible({ back, cards, config } = {}) {
  return Boolean(back || (Array.isArray(cards) && cards.length > 0) || (config && config.ask))
}

export function uuid() {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  return Array.from(
    b,
    (v, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + v.toString(16).padStart(2, '0'),
  ).join('')
}

export function storedToken() {
  try {
    return localStorage.getItem('edusimu_logout_pending') ? null : localStorage.getItem('token')
  } catch {
    return null
  }
}

function tokenClaims(token) {
  if (typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null
  try {
    const bytes = Uint8Array.from(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return null
  }
}

function sameCampusSession(current, next) {
  const before = tokenClaims(current)
  const after = tokenClaims(next)
  return Number.isSafeInteger(before?.local_user_id) && before.local_user_id > 0 &&
    before.local_user_id === after?.local_user_id && typeof before.ceh === 'string' &&
    Boolean(before.ceh.trim()) && before.ceh === after.ceh
}

function ensure(condition) {
  if (!condition) throw new Error('invalid_link')
}

function encode(value) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  )
}

function source(path) {
  ensure(
    typeof path === 'string' &&
      !/[\\\s]|\/\/|\.\./.test(path) &&
      new TextEncoder().encode(path).length <= 1536,
  )
  const [clean, hash, extra] = path.split('#')
  ensure(extra === undefined && (hash === undefined || /^(msg-[1-9]\d*|q-[A-Za-z0-9_-]{1,128})$/.test(hash)))
  if (/^\/edusimu\/animations\/[1-9]\d*$/.test(clean)) return 'edusimu'
  if (/^\/studyagent\/student\?c=[1-9]\d*$/.test(clean)) return 'studyagent'
  ensure(/^\/physics\/app(?:\?|$)/.test(clean))
  const query = new URLSearchParams(clean.split('?')[1] || '')
  const seen = new Set()
  const pairs = []
  for (const [k, v] of query) {
    ensure(
      !seen.has(k) &&
        /^(module|trial|practice|back|queue|knowledge|level|type|page|page_size|ability|literacy|cause|weak_knowledge|view|batch|paper)$/.test(
          k,
        ),
    )
    ensure(/^[A-Za-z0-9_.,-]+$/.test(v))
    seen.add(k)
    pairs.push(k + '=' + encode(v))
  }
  ensure(clean === '/physics/app' + (pairs.length ? '?' + pairs.join('&') : ''))
  return 'hsp'
}

export function parseLink(raw) {
  const [path, query, ...tail] = raw.split('?')
  ensure(
    !tail.length &&
      /^\/edusimu\/animations\/[1-9]\d*$/.test(path) &&
      Number.isSafeInteger(Number(path.split('/').pop())),
  )
  const q = new URLSearchParams(query)
  const nav = q.get('nav_id')
  const back = q.get('back_id')
  const ticket = q.get('handoff_id')
  const from = q.get('return_to')
  if (ticket) {
    ensure(OPAQUE.test(ticket) && UUID.test(nav) && source(from) !== 'edusimu')
    ensure(query === 'handoff_id=' + ticket + '&nav_id=' + nav + '&return_to=' + encode(from))
  } else if (nav) ensure(UUID.test(nav) && query === 'nav_id=' + nav)
  else if (back) ensure(UUID.test(back) && query === 'back_id=' + back)
  else ensure(query === undefined)
  return { path, ticket, nav, back, from }
}

function readStack() {
  try {
    const data = JSON.parse(sessionStorage.getItem(STACK))
    if (data?.v !== 1 || !Array.isArray(data.frames)) return []
    return data.frames
      .filter(
        (f) =>
          UUID.test(f.nav_id) &&
          source(f.path) === f.source_app &&
          Number.isSafeInteger(f.created_at) &&
          Date.now() - f.created_at < 7200000 &&
          f.created_at <= Date.now() + 60000,
      )
      .slice(-5)
  } catch {
    return []
  }
}

function writeStack(frames) {
  try {
    sessionStorage.setItem(STACK, JSON.stringify({ v: 1, frames: frames.slice(-5) }))
  } catch {
    /* Single hop remains available via navigation. */
  }
}

export function resetNavigation() {
  generation++
  navigation = null
  resumeScroll = 0
}

export function clearNavigation() {
  resetNavigation()
  try {
    sessionStorage.removeItem(STACK)
    sessionStorage.removeItem(OWNER)
  } catch {
    /* storage disabled */
  }
}

// Only /me identifies the user. An initial login or token rotation can belong
// to the same student who already navigated through the other applications.
export function confirmNavigationUser(id) {
  if (!Number.isSafeInteger(id)) return
  try {
    const previous = sessionStorage.getItem(OWNER)
    if (previous && previous !== String(id)) clearNavigation()
    sessionStorage.setItem(OWNER, String(id))
  } catch {
    /* No persistent stack when session storage is disabled. */
  }
}

function animationIndex(frames, path) {
  const resource = path.split('#')[0]
  return frames.findIndex((f) => f.source_app === 'edusimu' && f.path.split('#')[0] === resource)
}

function frame(id, path, scroll = 0) {
  const app = source(path)
  return {
    nav_id: id,
    source_app: app,
    path,
    title: titles[app],
    filters: {},
    scroll_y: Math.max(0, Math.min(1e7, Math.round(scroll))),
    anchor: path.split('#')[1] || '',
    created_at: Date.now(),
  }
}

export function showMask(message = '正在核对登录信息…', retry = false) {
  const mask = document.getElementById('integration-mask')
  document.getElementById('app').hidden = true
  mask.hidden = false
  mask.querySelector('p').textContent = message
  mask.querySelector('button').hidden = !retry
  mask.querySelector('button').onclick = () => location.reload()
  mask.querySelector('a').href = base + '/home'
  mask.querySelector('a').textContent = '返回首页'
  mask.querySelector('#integration-login').hidden = true
  mask.querySelector('#integration-direct').hidden = true
}

export function showCampusRecovery() {
  pending = true
  showMask(campusReopen)
  const login = document.getElementById('integration-login')
  login.hidden = false
  login.href = base + '/login'
  login.textContent = '统一目录登录'
}

export function isCampusSessionInvalidated(status, body) {
  return status === 401 && (body?.error || body?.detail?.error) === 'campus_session_invalidated'
}

export function reveal() {
  if (pending) return
  document.getElementById('integration-mask').hidden = true
  document.getElementById('app').hidden = false
}

export function activeFrame() {
  return navigation
}
export function restoreScroll() {
  if (resumeScroll) {
    window.scrollTo(0, resumeScroll)
    resumeScroll = 0
  }
}

export async function api(endpoint, data, method, token = storedToken()) {
  const id = generation
  const headers = { 'X-Campus-Request': '1' }
  if (token) headers.Authorization = 'Bearer ' + token
  if (data !== undefined) headers['Content-Type'] = 'application/json'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  try {
    const res = await fetch(base + '/api/integration/v1/' + endpoint, {
      method: method || (data === undefined ? 'GET' : 'POST'),
      headers,
      body: JSON.stringify(data),
      signal: controller.signal,
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
    const body = await res.json()
    const latest = storedToken()
    ensure(id === generation && (latest === token || (res.ok && sameCampusSession(token, latest))))
    if (isCampusSessionInvalidated(res.status, body)) sessionStore?.invalidateCampusSession()
    if (!res.ok) throw Object.assign(new Error('integration'), { status: res.status, ...body })
    return body
  } finally {
    clearTimeout(timer)
  }
}

function authenticate(handle) {
  ensure(OPAQUE.test(handle))
  location.replace(base + '/api/auth/oidc/login?resume=' + handle)
  return false
}

async function verifySession(token) {
  ensure(token)
  const expected = generation
  const r = await fetch(base + '/api/auth/me', {
    headers: { Authorization: 'Bearer ' + token },
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
  })
  ensure(expected === generation && token === storedToken())
  if (r.status === 401) {
    const body = await r.json()
    ensure(expected === generation && token === storedToken())
    throw Object.assign(new Error('integration'), { status: r.status, sessionCheck: true, ...body })
  }
  ensure(r.ok)
  const user = await r.json()
  ensure(user.role === 'student' && expected === generation && token === storedToken())
  confirmNavigationUser(user.id)
}

export async function beforeLogin(to, store) {
  const linked = ['handoff_id', 'nav_id', 'back_id', 'return_to'].some((k) =>
    Object.hasOwnProperty.call(to.query, k),
  )
  const direct =
    !linked &&
    to.name === 'AnimationPlayer' &&
    !storedToken() &&
    base === '/edusimu' &&
    !to.fullPath.includes('?')
  navigation = null
  if (store.campusSessionInvalidated) return false
  if (!linked && !direct) {
    pending = false
    return true
  }
  showMask()
  pending = true
  let link
  let campus = store.isCampusSso
  try {
    campus = campus || localStorage.getItem('edusimu_campus_sso') === '1'
    ensure(!localStorage.getItem('edusimu_logout_pending'))
    const path = '/edusimu' + to.fullPath
    ensure(!to.hash && (location.origin + path).length <= 4096)
    link = parseLink(path)
    const { ticket, nav, back, from } = link
    if (direct) {
      if (campus) {
        showCampusRecovery()
        return false
      }
      const flow = await api('resume', { target_path: link.path, nav_id: null, back_id: null })
      return authenticate(flow.resume)
    }
    if (ticket) {
      const result = await api('handoffs/' + ticket + '/consume', {
        consume_id: nav,
        nav_id: nav,
        return_to: from,
        target_path: link.path,
      })
      ensure(result.path === link.path && result.nav_id === nav && result.return_to === from)
      if (result.session) {
        ensure(result.session.app === 'edusimu' && result.session.token)
        store.installCampus(result.session.token)
      }
      await verifySession(storedToken())
      const frames = readStack()
      const loop = animationIndex(frames, link.path)
      const kept = loop >= 0 ? frames.slice(0, loop) : frames
      const top = kept[kept.length - 1]
      if (loop < 0 && (!top || top.nav_id !== nav || top.path !== from)) kept.push(frame(nav, from))
      writeStack(kept)
      const parent = kept[kept.length - 1]?.nav_id
      pending = false
      return { path: to.path, query: parent ? { nav_id: parent } : {}, replace: true }
    }
    let record
    try {
      record = await api('navigation/' + (back || nav))
    } catch (e) {
      if (e.error === 'identity_unbound' || isCampusSessionInvalidated(e.status, e)) throw e
      if (!back && [404, 410].includes(e.status)) {
        await verifySession(storedToken())
        pending = false
        return { path: to.path, replace: true }
      }
      if (![401, 409, 403].includes(e.status)) throw e
      if (campus) throw e
      const flow = await api('resume', { target_path: link.path, nav_id: nav, back_id: back })
      return authenticate(flow.resume)
    }
    await verifySession(storedToken())
    if (back) {
      ensure(record.return_to === link.path)
      const frames = readStack()
      const index = frames.findIndex((f) => f.nav_id === back && f.path === link.path)
      resumeScroll = index >= 0 ? Math.min(Number(frames[index].scroll_y) || 0, 1e7) : 0
      const kept = index >= 0 ? frames.slice(0, index) : []
      writeStack(kept)
      const parent = kept[kept.length - 1]
      pending = false
      return { path: to.path, query: parent ? { nav_id: parent.nav_id } : {}, replace: true }
    }
    ensure(source(record.return_to) !== 'edusimu')
    navigation = frame(nav, record.return_to)
    pending = false
    return true
  } catch (e) {
    if (isCampusSessionInvalidated(e.status, e) || (e.sessionCheck && store.isCampusSso)) {
      if (!store.campusSessionInvalidated) store.invalidateCampusSession?.()
      showCampusRecovery()
      return false
    }
    if (
      e.message === campusReopen ||
      (campus && (e.status === 401 || ['identity_mismatch', 'handoff_expired', 'flow_expired'].includes(e.error)))
    ) {
      showCampusRecovery()
      return false
    }
    if (direct && e.status && e.status < 500) {
      pending = false
      return { path: '/login', replace: true }
    }
    if (
      e.resume &&
      ((e.status === 401 && e.error === 'login_required') ||
        (e.status === 409 && e.error === 'identity_mismatch'))
    )
      return authenticate(e.resume)
    const retry = (!e.status && e.message !== 'invalid_link') || e.status === 429 || e.status >= 500
    if (link?.ticket && !retry) writeStack(readStack().filter((f) => f.nav_id !== link.nav))
    const message = e.error === 'identity_unbound' ? identityUnbound : e.message
    showMask(
      retry
        ? '连接暂时中断，请重试。'
        : e.status
          ? message
          : '链接无效或无法安全保存登录状态，请从原页面重新打开。',
      retry,
    )
    // A student who only wanted to watch a courseware must never be left on a dead end:
    // offer the plain courseware URL, which still requires the normal session or SSO login.
    if (to.name === 'AnimationPlayer' && /^\/animations\/[1-9]\d*$/.test(to.path)) {
      const direct = document.getElementById('integration-direct')
      if (direct) {
        direct.href = base + to.path
        direct.hidden = retry || e.error === 'identity_unbound'
      }
    }
    if (link && (e.status === 401 || e.error === 'identity_mismatch')) {
      const login = document.getElementById('integration-login')
      login.hidden = false
      login.href = base + '/login'
      login.textContent = '确认本人身份继续'
    }
    if (link?.from && !retry) {
      const anchor = document.querySelector('#integration-mask a')
      anchor.href = returnLink(frame(link.nav, link.from))
      anchor.textContent = '返回原页'
    }
    return false
  }
}

export async function leave(body) {
  const result = await api('open', body)
  const target = new URL(result.url)
  ensure(target.origin === location.origin && UUID.test(result.nav_id))
  ensure(target.pathname === (body.target.app === 'hsp' ? '/physics/app' : '/studyagent/student'))
  ensure(
    target.searchParams.get('nav_id') === result.nav_id &&
      OPAQUE.test(target.searchParams.get('handoff_id')) &&
      target.searchParams.get('return_to') === body.return_to,
  )
  // Only the destination can detect a loop after a successful consume.
  const frames = readStack()
  const self = animationIndex(frames, body.return_to)
  if (self >= 0) frames.splice(self)
  frames.push(frame(result.nav_id, body.return_to, window.scrollY))
  writeStack(frames)
  pending = true
  showMask('正在打开…')
  location.replace(result.url)
}

export function returnLink(item) {
  ensure(UUID.test(item.nav_id) && source(item.path))
  const [path, anchor] = item.path.split('#')
  return path + (path.includes('?') ? '&' : '?') + 'back_id=' + item.nav_id + (anchor ? '#' + anchor : '')
}

export function goBack() {
  if (!navigation) return
  const target = returnLink(navigation)
  pending = true
  showMask('正在返回…')
  location.replace(target)
}

export function watchSession(store) {
  sessionStore = store
  const reconcile = () => {
    const next = storedToken()
    if (next === store.token) return true
    // The JWT payload is only a UI hint. Requests still use server-side verification.
    if (sameCampusSession(store.token, next)) {
      store.refreshCampusToken(next)
      return true
    }
    const current = tokenClaims(store.token)
    if (store.isCampusSso || store.campusSessionInvalidated ||
        current?.ceh || current?.auth_source === 'campus_sso' || current?.integration_auth === 'campus') {
      store.invalidateCampusSession()
      return false
    }
    pending = true
    showMask()
    if (next) resetNavigation()
    else clearNavigation()
    store.forget()
    location.replace(base + '/login')
    return false
  }
  window.addEventListener('storage', (e) => {
    if (e.key === 'token' || e.key === null || e.key === 'edusimu_logout_pending') reconcile()
  })
  window.addEventListener('pagehide', () => {
    generation++
    showMask()
  })
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) location.reload()
  })
  let lastCheck = -Infinity
  let checking = null
  const checkCampusSession = () => {
    if (document.hidden || !reconcile() || !store.isCampusSso || pending) return
    if (!checking && Date.now() - lastCheck >= 1000) {
      lastCheck = Date.now()
      checking = store.fetchUser({ probe: true }).finally(() => { checking = null })
    }
    return checking
  }
  window.addEventListener('focus', checkCampusSession)
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) {
      if (navigation) showMask()
      return
    }
    if (!reconcile()) return
    if (await checkCampusSession() === false) return
    if (!navigation || pending) return
    try {
      const current = navigation
      const result = await api('navigation/' + current.nav_id)
      ensure(result.return_to === current.path && navigation === current)
      reveal()
    } catch {
      if (!store.campusSessionInvalidated) location.reload()
    }
  })
}
