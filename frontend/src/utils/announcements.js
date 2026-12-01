export const ANNOUNCEMENT_CATEGORY_OPTIONS = [
  { value: 'feature', label: '功能更新', tagType: 'primary' },
  { value: 'courseware', label: '课件上新', tagType: 'success' },
  { value: 'mixed', label: '综合更新', tagType: 'warning' },
  { value: 'maintenance', label: '系统维护', tagType: 'info' },
]

const CATEGORY_MAP = new Map(ANNOUNCEMENT_CATEGORY_OPTIONS.map((item) => [item.value, item]))

export function getAnnouncementCategoryMeta(category) {
  return CATEGORY_MAP.get(category) || {
    value: category || 'feature',
    label: category || '系统通知',
    tagType: 'info',
  }
}

export function getAnnouncementsSeenStorageKey(userId) {
  return `edusimu_announcements_seen_at_${userId || 'anon'}`
}

export function readSeenTimestamp(userId, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return null
  try {
    const raw = storage.getItem(getAnnouncementsSeenStorageKey(userId))
    if (!raw) return null
    const parsed = Date.parse(raw)
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString()
  } catch {
    return null
  }
}

export function writeSeenTimestamp(userId, isoString, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage || !isoString) return false
  try {
    const parsed = Date.parse(isoString)
    if (Number.isNaN(parsed)) return false
    storage.setItem(getAnnouncementsSeenStorageKey(userId), new Date(parsed).toISOString())
    return true
  } catch {
    return false
  }
}

export function isAnnouncementUnread(item, previousSeenAt, nowMs = Date.now()) {
  if (!item) return false
  const timestamp = Date.parse(item.published_at || item.created_at || '')
  if (Number.isNaN(timestamp)) return false
  if (previousSeenAt) {
    const seenMs = Date.parse(previousSeenAt)
    if (!Number.isNaN(seenMs)) {
      return timestamp > seenMs
    }
  }
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000
  return timestamp >= nowMs - thirtyDaysMs
}

export function formatAnnouncementTime(value) {
  if (!value) return '未发布'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (num) => String(num).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function buildAnnouncementPreview(item, maxLength = 110) {
  if (!item) return ''
  const raw = (item.summary || item.content || '').replace(/\s+/g, ' ').trim()
  if (!raw) return ''
  if (raw.length <= maxLength) return raw
  return `${raw.slice(0, maxLength - 1)}…`
}
