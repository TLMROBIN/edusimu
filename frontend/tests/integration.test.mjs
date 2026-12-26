import assert from 'node:assert/strict'
import test from 'node:test'
import { webcrypto } from 'node:crypto'
import {
  parseLink,
  returnLink,
  uuid,
  beforeLogin,
  activeFrame,
  clearNavigation,
  leave,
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

test('departure retains at most five frames and return validates origin, path and ownership first', async () => {
  const data = new Map()
  const origin = 'http://127.0.0.1:18080'
  const mask = {
    querySelector() {
      return {}
    },
  }
  globalThis.document = { getElementById: () => mask }
  globalThis.location = { origin, replace() {} }
  globalThis.window = { scrollY: 900 }
  globalThis.sessionStorage = {
    getItem: (k) => data.get(k),
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
  }
  globalThis.localStorage = { getItem: (k) => (k === 'token' ? 'synthetic' : null) }
  const ok = (body) => ({ ok: true, json: async () => body })
  let last
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/open')) {
      last = uuid()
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
    if (url.endsWith('/me')) return ok({ role: 'student' })
    if (url.endsWith('/consume')) return ok({ path, session: null, nav_id: nav, return_to: from })
    if (url.endsWith(last)) return ok({ return_to: path })
    return ok({ return_to: from })
  }
  for (let i = 1; i <= 6; i++) await leave({ target: { app: 'hsp' }, return_to: '/edusimu/animations/' + i })
  const frames = JSON.parse(data.get(stackKey)).frames
  assert.equal(frames.length, 5)
  assert.equal(frames[0].path, '/edusimu/animations/2')
  assert.equal(JSON.stringify(frames).includes('synthetic'), false)
  const back = { ...to, fullPath: '/animations/9?back_id=' + last, query: { back_id: last } }
  const restored = await beforeLogin(back, {})
  assert.equal(restored.replace, true)
  assert.equal(restored.query.nav_id, undefined)
  data.set(stackKey, JSON.stringify({ v: 1, frames: [{ ...frames[0], path }, frames[1]] }))
  const loop = await beforeLogin(to, {})
  assert.deepEqual(loop.query, {})
  assert.equal(JSON.parse(data.get(stackKey)).frames.length, 0)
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
