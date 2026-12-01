<template>
  <span ref="triggerRef" class="announcement-nav-anchor">
    <el-button
      class="announcement-nav-btn"
      :class="{ 'is-open': isOpen }"
      :aria-expanded="String(isOpen)"
      aria-haspopup="dialog"
      :aria-label="buttonAriaLabel"
      @click="togglePanel"
    >
      <span class="announcement-nav-btn__content">
        <span class="announcement-nav-btn__icon-wrap">
          <svg class="announcement-nav-btn__icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
          <span v-if="unreadCount > 0" class="announcement-nav-btn__dot" aria-hidden="true"></span>
        </span>
        <span>更新公告</span>
      </span>
    </el-button>
  </span>

  <Teleport to="body">
    <section
      v-if="isOpen"
      ref="panelRef"
      class="announcement-popover"
      role="dialog"
      aria-label="更新公告"
      :style="popoverStyle"
    >
      <header class="announcement-popover__header">
        <div class="announcement-popover__title-group">
          <h2>更新公告</h2>
          <span class="announcement-popover__subtitle">系统更新与新课件上线动态</span>
        </div>
        <div class="announcement-popover__header-actions">
          <el-button
            v-if="userStore.user?.role === 'admin'"
            size="small"
            type="primary"
            plain
            @click="goToManage"
          >
            管理
          </el-button>
          <button
            type="button"
            class="announcement-popover__collapse"
            aria-label="收起更新公告"
            @click="closePanel"
          >
            收起
          </button>
        </div>
      </header>

      <div class="announcement-popover__filters" role="group" aria-label="按公告类型筛选">
        <button
          type="button"
          class="announcement-filter-chip"
          :class="{ active: activeCategory === '' }"
          :aria-pressed="activeCategory === ''"
          @click="selectCategory('')"
        >
          全部
        </button>
        <button
          v-for="opt in ANNOUNCEMENT_CATEGORY_OPTIONS"
          :key="opt.value"
          type="button"
          class="announcement-filter-chip"
          :class="{ active: activeCategory === opt.value }"
          :aria-pressed="activeCategory === opt.value"
          @click="selectCategory(opt.value)"
        >
          {{ opt.label }}
        </button>
      </div>

      <div class="announcement-popover__body">
        <div v-if="status === 'loading'" class="announcement-state" role="status" aria-live="polite">
          正在加载最新更新公告…
        </div>

        <div v-else-if="status === 'error'" class="announcement-state announcement-state--error" role="alert">
          <strong>更新公告加载失败</strong>
          <p>{{ errorMessage }}</p>
          <el-button size="small" type="primary" @click="loadAnnouncements(1)">重新加载</el-button>
        </div>

        <div v-else-if="!items.length" class="announcement-state">
          <strong>暂无{{ activeCategory ? getAnnouncementCategoryMeta(activeCategory).label : '' }}更新记录</strong>
          <p>有新功能上线或新课件上传时，这里会自动记录并提醒。</p>
          <el-button
            v-if="userStore.user?.role === 'admin'"
            size="small"
            type="primary"
            @click="goToManage"
          >
            去发布公告
          </el-button>
        </div>

        <div v-else class="announcement-list">
          <article
            v-for="item in items"
            :key="item.id"
            class="announcement-card"
            :class="{ 'is-pinned': item.is_pinned }"
          >
            <div class="announcement-card__meta">
              <div class="announcement-card__tags">
                <span v-if="item.is_pinned" class="announcement-chip announcement-chip--pin">置顶</span>
                <span v-if="isItemNew(item)" class="announcement-chip announcement-chip--new">新</span>
                <el-tag size="small" :type="getAnnouncementCategoryMeta(item.category).tagType">
                  {{ item.category_label || getAnnouncementCategoryMeta(item.category).label }}
                </el-tag>
                <span v-if="item.version" class="announcement-chip announcement-chip--version">
                  {{ item.version }}
                </span>
              </div>
              <time class="announcement-card__time">
                {{ formatAnnouncementTime(item.published_at || item.created_at) }}
              </time>
            </div>

            <h3 class="announcement-card__title">{{ item.title }}</h3>
            <p v-if="item.summary" class="announcement-card__summary">{{ item.summary }}</p>
            <div class="announcement-card__content">{{ item.content }}</div>

            <div
              v-if="item.related_animations?.length"
              class="announcement-courseware"
              :aria-label="`关联上新课件（${item.related_animations.length} 个）`"
            >
              <button
                v-for="anim in item.related_animations"
                :key="anim.id"
                type="button"
                class="announcement-courseware__item"
                @click="openAnimation(anim.id)"
              >
                <span class="announcement-courseware__info">
                  <strong>{{ anim.title }}</strong>
                  <span class="announcement-courseware__path">
                    {{ anim.subject_name || '未分类' }}
                    <template v-if="anim.textbook_path"> · {{ anim.textbook_path }}</template>
                  </span>
                </span>
                <span v-if="anim.has_quiz" class="announcement-courseware__quiz">随堂练</span>
                <span class="announcement-courseware__open">打开</span>
              </button>
            </div>

            <footer class="announcement-card__footer">
              <span>发布人：{{ item.created_by_name }}</span>
            </footer>
          </article>

          <div v-if="hasMore" class="announcement-load-more">
            <el-button size="small" :loading="loadingMore" @click="loadAnnouncements(page + 1)">
              加载更多
            </el-button>
          </div>
        </div>
      </div>
    </section>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import axios from 'axios'
import { useUserStore } from '../stores/user'
import {
  ANNOUNCEMENT_CATEGORY_OPTIONS,
  formatAnnouncementTime,
  getAnnouncementCategoryMeta,
  isAnnouncementUnread,
  readSeenTimestamp,
  writeSeenTimestamp,
} from '../utils/announcements'

const router = useRouter()
const userStore = useUserStore()

const triggerRef = ref(null)
const panelRef = ref(null)
const isOpen = ref(false)
const unreadCount = ref(0)
const activeCategory = ref('')
const items = ref([])
const status = ref('idle')
const errorMessage = ref('')
const page = ref(1)
const hasMore = ref(false)
const loadingMore = ref(false)
const seenSnapshot = ref(null)
const popoverStyle = ref({})

const currentUserId = computed(() => userStore.user?.id || 'anon')
const buttonAriaLabel = computed(() =>
  unreadCount.value > 0
    ? `更新公告，有 ${unreadCount.value} 条未读更新`
    : '更新公告'
)

const isItemNew = (item) => isAnnouncementUnread(item, seenSnapshot.value)

const updatePopoverPosition = () => {
  const triggerEl = triggerRef.value
  if (!triggerEl) return
  const rect = triggerEl.getBoundingClientRect()
  const width = Math.min(420, window.innerWidth - 24)
  const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12))
  const top = Math.min(rect.bottom + 8, window.innerHeight - 240)
  const maxHeight = Math.max(260, Math.min(540, window.innerHeight - top - 16))
  popoverStyle.value = {
    width: `${width}px`,
    left: `${left}px`,
    top: `${top}px`,
    maxHeight: `${maxHeight}px`,
  }
}

const loadSummary = async () => {
  if (!userStore.isLoggedIn) {
    unreadCount.value = 0
    return
  }
  try {
    const since = readSeenTimestamp(currentUserId.value)
    const params = since ? { since } : {}
    const { data } = await axios.get('/api/announcements/summary', { params })
    unreadCount.value = Number(data?.unread_count || 0)
  } catch {
    // 摘要请求失败不影响主页面浏览
  }
}

const markSeenFromItems = (rows) => {
  const latestTimestamp = rows.reduce((maxIso, item) => {
    const candidate = item?.published_at || item?.created_at
    if (!candidate) return maxIso
    if (!maxIso) return candidate
    return Date.parse(candidate) > Date.parse(maxIso) ? candidate : maxIso
  }, null)
  const targetIso = latestTimestamp || new Date().toISOString()
  writeSeenTimestamp(currentUserId.value, targetIso)
  unreadCount.value = 0
}

const loadAnnouncements = async (targetPage = 1) => {
  const isAppend = targetPage > 1
  if (isAppend) {
    loadingMore.value = true
  } else {
    status.value = 'loading'
    errorMessage.value = ''
  }

  try {
    const params = {
      page: targetPage,
      page_size: 10,
    }
    if (activeCategory.value) {
      params.category = activeCategory.value
    }
    const { data } = await axios.get('/api/announcements/', { params })
    const fetched = Array.isArray(data?.items) ? data.items : []
    items.value = isAppend ? [...items.value, ...fetched] : fetched
    page.value = targetPage
    hasMore.value = Boolean(data?.has_more)
    status.value = 'success'
    if (!isAppend && !activeCategory.value) {
      markSeenFromItems(fetched)
    } else if (!isAppend) {
      writeSeenTimestamp(currentUserId.value, new Date().toISOString())
      unreadCount.value = 0
    }
  } catch (error) {
    if (!isAppend) {
      status.value = 'error'
      errorMessage.value = error.response?.data?.detail || '服务器暂时没有响应，请稍后重试。'
    }
  } finally {
    loadingMore.value = false
  }
}

const closePanel = () => {
  isOpen.value = false
}

const openPanel = async () => {
  seenSnapshot.value = readSeenTimestamp(currentUserId.value)
  isOpen.value = true
  await nextTick()
  updatePopoverPosition()
  loadAnnouncements(1)
}

const togglePanel = () => {
  if (isOpen.value) {
    closePanel()
  } else {
    openPanel()
  }
}

const selectCategory = (category) => {
  if (activeCategory.value === category) return
  activeCategory.value = category
  loadAnnouncements(1)
}

const openAnimation = (animationId) => {
  closePanel()
  router.push(`/animations/${animationId}`)
}

const goToManage = () => {
  closePanel()
  router.push('/admin/announcements')
}

const handleDocumentPointerDown = (event) => {
  if (!isOpen.value) return
  const target = event.target
  if (triggerRef.value?.contains(target) || panelRef.value?.contains(target)) {
    return
  }
  closePanel()
}

const handleDocumentKeyDown = (event) => {
  if (isOpen.value && event.key === 'Escape') {
    closePanel()
  }
}

const handleWindowResize = () => {
  if (isOpen.value) {
    updatePopoverPosition()
  }
}

watch(
  () => userStore.user?.id,
  () => {
    loadSummary()
  }
)

onMounted(() => {
  loadSummary()
  document.addEventListener('pointerdown', handleDocumentPointerDown)
  document.addEventListener('keydown', handleDocumentKeyDown)
  window.addEventListener('resize', handleWindowResize)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
  document.removeEventListener('keydown', handleDocumentKeyDown)
  window.removeEventListener('resize', handleWindowResize)
})
</script>

<style scoped>
.announcement-nav-anchor {
  display: inline-flex;
  align-items: center;
}

.announcement-nav-btn {
  min-height: 36px;
}

.announcement-nav-btn.is-open {
  border-color: #1661ff !important;
  color: #1661ff !important;
  background: #e6f0fb !important;
}

.announcement-nav-btn__content {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.announcement-nav-btn__icon-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.announcement-nav-btn__icon {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex-shrink: 0;
}

.announcement-nav-btn__dot {
  position: absolute;
  top: -3px;
  right: -4px;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #ef4444;
  box-shadow: 0 0 0 1.5px #ffffff;
}
</style>

<style>
.announcement-popover {
  position: fixed;
  z-index: 2600;
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  border: 1px solid rgba(16, 35, 63, 0.14);
  background: #ffffff;
  color: #10233f;
  box-shadow: 0 16px 40px rgba(16, 35, 63, 0.16);
  overflow: hidden;
}

.announcement-popover__header {
  padding: 14px 16px 12px;
  background: #f3f8fd;
  border-bottom: 1px solid rgba(16, 35, 63, 0.09);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.announcement-popover__title-group {
  min-width: 0;
}

.announcement-popover__title-group h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.35;
  color: #10233f;
}

.announcement-popover__subtitle {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: #5f7694;
}

.announcement-popover__header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.announcement-popover__collapse {
  min-height: 28px;
  padding: 4px 10px;
  border: 1px solid rgba(16, 35, 63, 0.14);
  border-radius: 8px;
  background: #ffffff;
  color: #40536b;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.announcement-popover__collapse:hover {
  background: #eef4fc;
  color: #10233f;
}

.announcement-popover__collapse:focus-visible {
  outline: 2px solid #1661ff;
  outline-offset: 2px;
}

.announcement-popover__filters {
  padding: 10px 14px;
  background: #ffffff;
  border-bottom: 1px solid rgba(16, 35, 63, 0.08);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.announcement-popover .announcement-filter-chip {
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(16, 35, 63, 0.12);
  background: #ffffff;
  color: #10233f;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
}

.announcement-popover .announcement-filter-chip:hover {
  border-color: rgba(22, 97, 255, 0.4);
  background: #f3f8fd;
}

.announcement-popover .announcement-filter-chip.active {
  border-color: #1661ff;
  background: #e6f0fb;
  color: #1661ff;
}

.announcement-popover__body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 12px 14px 16px;
  background: #f8fbff;
}

.announcement-popover .announcement-state {
  padding: 22px 16px;
  border: 1px solid rgba(16, 35, 63, 0.08);
  border-radius: 14px;
  background: #ffffff;
  text-align: center;
  display: grid;
  gap: 8px;
  justify-items: center;
}

.announcement-popover .announcement-state p {
  margin: 0;
  color: #52647c;
  font-size: 13px;
  line-height: 1.55;
}

.announcement-popover .announcement-state--error {
  border-color: rgba(199, 55, 75, 0.28);
}

.announcement-popover .announcement-list {
  display: grid;
  gap: 10px;
}

.announcement-popover .announcement-card {
  padding: 13px 14px;
  border: 1px solid rgba(16, 35, 63, 0.09);
  border-radius: 14px;
  background: #ffffff;
  display: grid;
  gap: 7px;
}

.announcement-popover .announcement-card.is-pinned {
  border-color: rgba(22, 97, 255, 0.36);
  background: #f9fcff;
}

.announcement-popover .announcement-card__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.announcement-popover .announcement-card__tags {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.announcement-popover .announcement-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.5;
}

.announcement-popover .announcement-chip--pin {
  background: #e6f0fb;
  color: #1661ff;
}

.announcement-popover .announcement-chip--new {
  background: rgba(239, 68, 68, 0.12);
  color: #c7374b;
}

.announcement-popover .announcement-chip--version {
  font-family: SFMono-Regular, Consolas, Monaco, monospace;
  background: #f1f5fa;
  color: #40536b;
  font-weight: 600;
}

.announcement-popover .announcement-card__time {
  font-size: 11px;
  color: #5f7694;
}

.announcement-popover .announcement-card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.4;
  color: #10233f;
}

.announcement-popover .announcement-card__summary {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.5;
  color: #274469;
}

.announcement-popover .announcement-card__content {
  font-size: 13px;
  line-height: 1.65;
  color: #364963;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.announcement-popover .announcement-courseware {
  margin-top: 2px;
  display: grid;
  gap: 6px;
}

.announcement-popover .announcement-courseware__item {
  width: 100%;
  min-height: 40px;
  padding: 6px 10px;
  border: 1px solid rgba(16, 35, 63, 0.1);
  border-radius: 10px;
  background: #f3f8fd;
  color: #10233f;
  font-family: inherit;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  transition: border-color 150ms ease, background-color 150ms ease;
}

.announcement-popover .announcement-courseware__item:hover {
  border-color: rgba(22, 97, 255, 0.42);
  background: #e9f2fe;
}

.announcement-popover .announcement-courseware__info {
  min-width: 0;
  flex: 1 1 auto;
  display: grid;
  gap: 1px;
}

.announcement-popover .announcement-courseware__info strong {
  font-size: 13px;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.announcement-popover .announcement-courseware__path {
  font-size: 11px;
  color: #5f7694;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.announcement-popover .announcement-courseware__quiz {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(18, 169, 196, 0.14);
  color: #0b7a8e;
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}

.announcement-popover .announcement-courseware__open {
  font-size: 12px;
  font-weight: 600;
  color: #1661ff;
  flex-shrink: 0;
}

.announcement-popover .announcement-card__footer {
  padding-top: 6px;
  border-top: 1px solid rgba(16, 35, 63, 0.06);
  font-size: 11px;
  color: #5f7694;
}

.announcement-popover .announcement-load-more {
  display: flex;
  justify-content: center;
  padding-top: 4px;
}

@media (prefers-reduced-motion: reduce) {
  .announcement-popover .announcement-filter-chip,
  .announcement-popover .announcement-courseware__item {
    transition: none;
  }
}
</style>
