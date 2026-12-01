import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ANNOUNCEMENT_CATEGORY_OPTIONS,
  buildAnnouncementPreview,
  formatAnnouncementTime,
  getAnnouncementCategoryMeta,
  getAnnouncementsSeenStorageKey,
  isAnnouncementUnread,
  readSeenTimestamp,
  writeSeenTimestamp,
} from '../src/utils/announcements.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
  }
}

test('category metadata resolves known categories and falls back cleanly', () => {
  assert.equal(ANNOUNCEMENT_CATEGORY_OPTIONS.length, 4)
  assert.equal(getAnnouncementCategoryMeta('courseware').label, '课件上新')
  assert.equal(getAnnouncementCategoryMeta('feature').tagType, 'primary')
  assert.equal(getAnnouncementCategoryMeta('unknown').label, 'unknown')
})

test('seen timestamp is isolated per user and ignores invalid values', () => {
  const storage = createMemoryStorage()
  assert.equal(getAnnouncementsSeenStorageKey(42), 'edusimu_announcements_seen_at_42')
  assert.equal(readSeenTimestamp(42, storage), null)

  assert.equal(writeSeenTimestamp(42, '2026-12-01T12:00:00Z', storage), true)
  assert.equal(readSeenTimestamp(42, storage), '2026-12-01T12:00:00.000Z')
  assert.equal(readSeenTimestamp(99, storage), null)

  assert.equal(writeSeenTimestamp(42, 'not-a-date', storage), false)
})

test('isAnnouncementUnread compares against seen timestamp or 30-day window', () => {
  const nowMs = Date.parse('2026-12-01T12:00:00Z')
  const recent = { published_at: '2026-11-30T12:00:00Z' }
  const old = { published_at: '2026-10-01T12:00:00Z' }

  assert.equal(isAnnouncementUnread(recent, null, nowMs), true)
  assert.equal(isAnnouncementUnread(old, null, nowMs), false)

  assert.equal(isAnnouncementUnread(recent, '2026-11-29T00:00:00Z', nowMs), true)
  assert.equal(isAnnouncementUnread(recent, '2026-12-01T00:00:00Z', nowMs), false)
})

test('preview and time formatting handle summaries and multi-line content', () => {
  assert.equal(
    buildAnnouncementPreview({ summary: '重点更新摘要', content: '长正文' }, 20),
    '重点更新摘要'
  )
  assert.equal(
    buildAnnouncementPreview({ content: '第一行\n  第二行内容' }, 8),
    '第一行 第二行…'
  )
  assert.equal(formatAnnouncementTime(null), '未发布')
  assert.match(formatAnnouncementTime('2026-12-01T08:30:00Z'), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
})
