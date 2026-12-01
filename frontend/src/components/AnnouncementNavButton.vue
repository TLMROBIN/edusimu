<template>
  <el-button
    class="announcement-nav-btn"
    :aria-label="buttonAriaLabel"
    @click="openDrawer"
  >
    <span class="announcement-nav-btn__content">
      <svg class="announcement-nav-btn__icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      </svg>
      <span>更新公告</span>
      <span v-if="unreadCount > 0" class="announcement-nav-btn__badge">
        {{ unreadCount > 99 ? '99+' : unreadCount }}
      </span>
    </span>
  </el-button>

  <el-drawer
    v-model="drawerVisible"
    class="announcement-drawer"
    size="min(560px, 100vw)"
    append-to-body
    :with-header="false"
  >
    <div class="announcement-drawer__shell">
      <header class="announcement-drawer__header">
        <div class="announcement-drawer__title-group">
          <h2>更新公告</h2>
          <p>平台功能迭代、新上线课件与维护通知</p>
        </div>
        <div class="announcement-drawer__header-actions">
          <el-button
            v-if="userStore.user?.role === 'admin'"
            size="small"
            type="primary"
            plain
            @click="goToManage"
          >
            管理公告
          </el-button>
          <button
            type="button"
            class="announcement-drawer__close"
            aria-label="关闭更新公告"
            @click="drawerVisible = false"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </header>

      <div class="announcement-drawer__filters" role="group" aria-label="按公告类型筛选">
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

      <div class="announcement-drawer__body">
        <div v-if="status === 'loading'" class="announcement-state" role="status" aria-live="polite">
          正在加载最新更新公告…
        </div>

        <div v-else-if="status === 'error'" class="announcement-state announcement-state--error" role="alert">
          <strong>更新公告加载失败</strong>
          <p>{{ errorMessage }}</p>
          <el-button type="primary" @click="loadAnnouncements(1)">重新加载</el-button>
        </div>

        <div v-else-if="!items.length" class="announcement-state">
          <strong>暂无{{ activeCategory ? getAnnouncementCategoryMeta(activeCategory).label : '' }}更新公告</strong>
          <p>平台发布新功能或新课件时，会第一时间在这里同步。</p>
          <el-button
            v-if="userStore.user?.role === 'admin'"
            type="primary"
            @click="goToManage"
          >
            前往发布公告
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

            <section
              v-if="item.related_animations?.length"
              class="announcement-courseware"
              :aria-label="`关联上新课件（${item.related_animations.length} 个）`"
            >
              <div class="announcement-courseware__heading">
                上新课件（{{ item.related_animations.length }}）
              </div>
              <div class="announcement-courseware__list">
                <button
                  v-for="anim in item.related_animations"
                  :key="anim.id"
                  type="button"
                  class="announcement-courseware__item"
                  @click="openAnimation(anim.id)"
                >
                  <span class="announcement-courseware__thumb">
                    <img
                      v-if="anim.thumbnail"
                      :src="resolveAssetUrl(anim.thumbnail)"
                      :alt="`${anim.title}缩略图`"
                      loading="lazy"
                    />
                    <span v-else class="announcement-courseware__thumb-fallback">
                      {{ anim.subject_name || '课件' }}
                    </span>
                  </span>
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
            </section>

            <footer class="announcement-card__footer">
              <span>发布人：{{ item.created_by_name }}</span>
            </footer>
          </article>

          <div v-if="hasMore" class="announcement-load-more">
            <el-button :loading="loadingMore" @click="loadAnnouncements(page + 1)">
              加载更多公告
            </el-button>
          </div>
        </div>
      </div>
    </div>
  </el-drawer>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import axios from 'axios'
import { useUserStore } from '../stores/user'
import { resolveAssetUrl } from '../utils/apiBase'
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

const drawerVisible = ref(false)
const unreadCount = ref(0)
const activeCategory = ref('')
const items = ref([])
const status = ref('idle')
const errorMessage = ref('')
const page = ref(1)
const hasMore = ref(false)
const loadingMore = ref(false)
const seenSnapshot = ref(null)

const currentUserId = computed(() => userStore.user?.id || 'anon')
const buttonAriaLabel = computed(() =>
  unreadCount.value > 0
    ? `更新公告，有 ${unreadCount.value} 条未读更新`
    : '更新公告'
)

const isItemNew = (item) => isAnnouncementUnread(item, seenSnapshot.value)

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
      page_size: 12,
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

const openDrawer = () => {
  seenSnapshot.value = readSeenTimestamp(currentUserId.value)
  drawerVisible.value = true
  loadAnnouncements(1)
}

const selectCategory = (category) => {
  if (activeCategory.value === category) return
  activeCategory.value = category
  loadAnnouncements(1)
}

const openAnimation = (animationId) => {
  drawerVisible.value = false
  router.push(`/animations/${animationId}`)
}

const goToManage = () => {
  drawerVisible.value = false
  router.push('/admin/announcements')
}

watch(
  () => userStore.user?.id,
  () => {
    loadSummary()
  }
)

onMounted(() => {
  loadSummary()
})
</script>

<style scoped>
.announcement-nav-btn {
  min-height: 36px;
}

.announcement-nav-btn__content {
  display: inline-flex;
  align-items: center;
  gap: 6px;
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

.announcement-nav-btn__badge {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: #12a9c4;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  line-height: 18px;
  text-align: center;
}
</style>

<style>
.announcement-drawer .el-drawer__body {
  padding: 0;
  background: #f3f8fd;
  color: #10233f;
}

.announcement-drawer__shell {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.announcement-drawer__header {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 18px 20px 14px;
  background: #10233f;
  color: #f5fbff;
  border-bottom: 1px solid rgba(245, 251, 255, 0.16);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.announcement-drawer__title-group h2 {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
  line-height: 1.35;
}

.announcement-drawer__title-group p {
  margin: 4px 0 0;
  font-size: 13px;
  color: rgba(245, 251, 255, 0.8);
}

.announcement-drawer__header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.announcement-drawer__close {
  width: 36px;
  height: 36px;
  border: 1px solid rgba(245, 251, 255, 0.24);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.08);
  color: #f5fbff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.announcement-drawer__close:hover {
  background: rgba(255, 255, 255, 0.16);
}

.announcement-drawer__close:focus-visible {
  outline: 2px solid #12a9c4;
  outline-offset: 2px;
}

.announcement-drawer__close svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}

.announcement-drawer__filters {
  padding: 12px 20px;
  background: #ffffff;
  border-bottom: 1px solid rgba(16, 35, 63, 0.09);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.announcement-filter-chip {
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(16, 35, 63, 0.12);
  background: #ffffff;
  color: #10233f;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
}

.announcement-filter-chip:hover {
  border-color: rgba(22, 97, 255, 0.4);
  background: #f3f8fd;
}

.announcement-filter-chip.active {
  border-color: #1661ff;
  background: #e6f0fb;
  color: #1661ff;
}

.announcement-drawer__body {
  flex: 1 1 auto;
  padding: 16px 20px 28px;
}

.announcement-state {
  padding: 28px 20px;
  border: 1px solid rgba(16, 35, 63, 0.09);
  border-radius: 18px;
  background: #ffffff;
  text-align: center;
  display: grid;
  gap: 10px;
  justify-items: center;
}

.announcement-state p {
  margin: 0;
  color: #52647c;
  font-size: 14px;
  line-height: 1.6;
}

.announcement-state--error {
  border-color: rgba(199, 55, 75, 0.28);
}

.announcement-list {
  display: grid;
  gap: 14px;
}

.announcement-card {
  padding: 18px;
  border: 1px solid rgba(16, 35, 63, 0.09);
  border-radius: 18px;
  background: #ffffff;
  display: grid;
  gap: 10px;
}

.announcement-card.is-pinned {
  border-color: rgba(22, 97, 255, 0.36);
  background: #f9fcff;
}

.announcement-card__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.announcement-card__tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.announcement-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.5;
}

.announcement-chip--pin {
  background: #e6f0fb;
  color: #1661ff;
}

.announcement-chip--new {
  background: rgba(18, 169, 196, 0.14);
  color: #0b7a8e;
}

.announcement-chip--version {
  font-family: SFMono-Regular, Consolas, Monaco, monospace;
  background: #f1f5fa;
  color: #40536b;
  font-weight: 600;
}

.announcement-card__time {
  font-size: 12px;
  color: #5f7694;
}

.announcement-card__title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.4;
  color: #10233f;
}

.announcement-card__summary {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.6;
  color: #274469;
}

.announcement-card__content {
  font-size: 14px;
  line-height: 1.75;
  color: #364963;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.announcement-courseware {
  margin-top: 4px;
  padding: 12px;
  border-radius: 14px;
  background: #f3f8fd;
  border: 1px solid rgba(16, 35, 63, 0.08);
  display: grid;
  gap: 8px;
}

.announcement-courseware__heading {
  font-size: 12px;
  font-weight: 700;
  color: #1661ff;
}

.announcement-courseware__list {
  display: grid;
  gap: 8px;
}

.announcement-courseware__item {
  width: 100%;
  min-height: 48px;
  padding: 8px 10px;
  border: 1px solid rgba(16, 35, 63, 0.09);
  border-radius: 12px;
  background: #ffffff;
  color: #10233f;
  font-family: inherit;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  transition: border-color 150ms ease, background-color 150ms ease;
}

.announcement-courseware__item:hover {
  border-color: rgba(22, 97, 255, 0.4);
  background: #f9fcff;
}

.announcement-courseware__thumb {
  width: 52px;
  height: 36px;
  border-radius: 8px;
  overflow: hidden;
  background: #e6f0fb;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.announcement-courseware__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.announcement-courseware__thumb-fallback {
  font-size: 11px;
  font-weight: 600;
  color: #1661ff;
}

.announcement-courseware__info {
  min-width: 0;
  flex: 1 1 auto;
  display: grid;
  gap: 2px;
}

.announcement-courseware__info strong {
  font-size: 14px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.announcement-courseware__path {
  font-size: 12px;
  color: #5f7694;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.announcement-courseware__quiz {
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(18, 169, 196, 0.14);
  color: #0b7a8e;
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}

.announcement-courseware__open {
  font-size: 13px;
  font-weight: 600;
  color: #1661ff;
  flex-shrink: 0;
}

.announcement-card__footer {
  padding-top: 8px;
  border-top: 1px solid rgba(16, 35, 63, 0.07);
  font-size: 12px;
  color: #5f7694;
}

.announcement-load-more {
  display: flex;
  justify-content: center;
  padding-top: 4px;
}

@media (prefers-reduced-motion: reduce) {
  .announcement-filter-chip,
  .announcement-courseware__item {
    transition: none;
  }
}
</style>
