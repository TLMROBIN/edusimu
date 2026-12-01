<template>
  <el-card class="feedback-panel-card">
    <template #header>
      <div class="feedback-header">
        <div>
          <div class="feedback-title-row">
            <span class="feedback-title">意见反馈</span>
            <el-tag v-if="canManage" size="small" :type="summary.open > 0 ? 'warning' : 'info'" effect="plain">
              待处理 {{ summary.open }} 条
            </el-tag>
          </div>
          <p class="feedback-subtitle">
            使用课件时遇到问题或有改进建议，欢迎随时反馈给老师和管理员
          </p>
        </div>
        <el-button
          v-if="canManage"
          size="small"
          type="primary"
          plain
          @click="goManagePage"
        >
          后台查看全部
        </el-button>
      </div>
    </template>

    <section class="feedback-composer">
      <div class="composer-row">
        <span class="composer-label">反馈类型</span>
        <el-radio-group v-model="category" size="small">
          <el-radio-button label="bug">使用问题</el-radio-button>
          <el-radio-button label="content">内容纠错</el-radio-button>
          <el-radio-button label="suggestion">改进建议</el-radio-button>
          <el-radio-button label="other">其他</el-radio-button>
        </el-radio-group>
      </div>

      <el-input
        v-model="content"
        type="textarea"
        :rows="3"
        maxlength="2000"
        show-word-limit
        placeholder="请描述使用本课件时遇到的问题（如交互异常、显示错位、数据疑点）或改进建议..."
      />

      <div class="composer-footer">
        <span class="device-hint">将附带当前设备视口信息（{{ deviceInfoLabel }}）以便定位显示或触控问题</span>
        <el-button
          type="primary"
          :loading="submitting"
          :disabled="content.trim().length < 2 || cooldownRemaining > 0"
          @click="submitFeedback"
        >
          {{ cooldownRemaining > 0 ? `请 ${cooldownRemaining}s 后再提交` : '提交反馈' }}
        </el-button>
      </div>
    </section>

    <el-divider />

    <section class="feedback-list-section">
      <div class="list-header">
        <strong>{{ canManage ? `本课件收到的反馈 (${total})` : `我提交的反馈 (${total})` }}</strong>
        <div class="list-controls">
          <el-radio-group v-if="canManage" v-model="statusFilter" size="small" @change="resetAndLoad">
            <el-radio-button label="">全部</el-radio-button>
            <el-radio-button label="open">待处理</el-radio-button>
            <el-radio-button label="in_progress">处理中</el-radio-button>
            <el-radio-button label="resolved">已解决</el-radio-button>
          </el-radio-group>
          <el-button text type="primary" size="small" :loading="loading" @click="loadFeedback">
            刷新
          </el-button>
        </div>
      </div>

      <div v-loading="loading" class="feedback-list">
        <el-alert v-if="loadError" :title="loadError" type="warning" :closable="false" />
        <el-empty
          v-else-if="!items.length && !loading"
          :description="canManage ? '该课件暂未收到反馈' : '你还没有针对该课件提交过反馈'"
          :image-size="60"
        />

        <article v-for="item in items" v-else :key="item.id" class="feedback-item">
          <div class="feedback-item-meta">
            <div class="meta-tags">
              <el-tag size="small" :type="categoryTagType(item.category)" effect="light">
                {{ item.category_label }}
              </el-tag>
              <el-tag size="small" :type="statusTagType(item.status)" effect="plain">
                {{ item.status_label }}
              </el-tag>
              <span class="submitter-name">
                {{ item.submitter?.display_name || '同学' }}
                <template v-if="item.submitter?.class_name"> · {{ item.submitter.class_name }}</template>
              </span>
              <el-tag v-if="canManage && item.device_info" size="small" type="info" effect="plain">
                {{ item.device_info }}
              </el-tag>
            </div>
            <span class="feedback-time">{{ formatTime(item.created_at) }}</span>
          </div>

          <p class="feedback-content">{{ item.content }}</p>

          <div v-if="item.reply" class="feedback-reply-box">
            <div class="reply-header">
              <strong>{{ item.replied_by_name ? `${item.replied_by_name} 回复` : '处理回复' }}</strong>
              <span v-if="item.replied_at">{{ formatTime(item.replied_at) }}</span>
            </div>
            <p class="reply-body">{{ item.reply }}</p>
          </div>

          <div v-if="canManage" class="manage-inline-editor">
            <el-select
              v-model="editDrafts[item.id].status"
              size="small"
              class="status-select"
              aria-label="反馈状态"
            >
              <el-option label="待处理" value="open" />
              <el-option label="处理中" value="in_progress" />
              <el-option label="已解决" value="resolved" />
              <el-option label="已关闭" value="closed" />
            </el-select>
            <el-input
              v-model="editDrafts[item.id].reply"
              size="small"
              maxlength="2000"
              placeholder="填写处理说明或回复内容（留空可清空回复）"
              @keyup.enter="saveFeedbackUpdate(item)"
            />
            <el-button
              size="small"
              type="primary"
              plain
              :loading="Boolean(savingMap[item.id])"
              @click="saveFeedbackUpdate(item)"
            >
              保存处理
            </el-button>
          </div>
        </article>
      </div>

      <el-pagination
        v-if="total > pageSize"
        v-model:current-page="page"
        :page-size="pageSize"
        :total="total"
        :pager-count="5"
        layout="prev, pager, next"
        small
        class="feedback-pagination"
        @current-change="loadFeedback"
      />
    </section>
  </el-card>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import axios from 'axios'
import { ElMessage } from 'element-plus'
import { useUserStore } from '../stores/user'

const props = defineProps({
  animationId: { type: Number, required: true },
  animationTitle: { type: String, default: '' }
})

const router = useRouter()
const userStore = useUserStore()

const category = ref('bug')
const content = ref('')
const submitting = ref(false)
const cooldownRemaining = ref(0)
let cooldownTimer = null

const items = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = 10
const loading = ref(false)
const loadError = ref('')
const canManage = ref(false)
const statusFilter = ref('')
const summary = ref({
  total: 0,
  open: 0,
  in_progress: 0,
  resolved: 0,
  closed: 0
})
const editDrafts = reactive({})
const savingMap = ref({})
let activeRequestId = 0

const detectDeviceInfo = () => {
  if (typeof window === 'undefined') return ''
  const isTouch = window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0
  const width = Math.round(window.innerWidth || 0)
  const height = Math.round(window.innerHeight || 0)
  const kind = isTouch ? '触屏/平板' : '桌面端'
  return width && height ? `${kind} · ${width}×${height}` : kind
}

const deviceInfoLabel = computed(() => detectDeviceInfo() || '当前设备')

const startCooldown = seconds => {
  const duration = Math.max(1, Number(seconds) || 15)
  cooldownRemaining.value = duration
  if (cooldownTimer) clearInterval(cooldownTimer)
  cooldownTimer = window.setInterval(() => {
    cooldownRemaining.value = Math.max(0, cooldownRemaining.value - 1)
    if (cooldownRemaining.value <= 0 && cooldownTimer) {
      clearInterval(cooldownTimer)
      cooldownTimer = null
    }
  }, 1000)
}

const syncEditDrafts = rows => {
  for (const item of rows) {
    editDrafts[item.id] = {
      status: item.status,
      reply: item.reply || ''
    }
  }
}

const loadFeedback = async () => {
  if (!props.animationId || Number.isNaN(props.animationId)) return
  const reqId = ++activeRequestId
  loading.value = true
  loadError.value = ''
  try {
    const params = {
      page: page.value,
      page_size: pageSize
    }
    if (statusFilter.value) {
      params.status = statusFilter.value
    }
    const response = await axios.get(`/api/feedback/animations/${props.animationId}`, { params })
    if (reqId !== activeRequestId) return
    items.value = response.data.items || []
    total.value = response.data.total || 0
    canManage.value = Boolean(response.data.can_manage)
    summary.value = response.data.summary || { total: 0, open: 0, in_progress: 0, resolved: 0, closed: 0 }
    syncEditDrafts(items.value)
  } catch (error) {
    if (reqId !== activeRequestId) return
    items.value = []
    total.value = 0
    loadError.value = error.response?.data?.detail || '反馈列表加载失败'
  } finally {
    if (reqId === activeRequestId) loading.value = false
  }
}

const resetAndLoad = () => {
  page.value = 1
  loadFeedback()
}

watch(
  () => props.animationId,
  () => {
    page.value = 1
    statusFilter.value = ''
    loadFeedback()
  },
  { immediate: true }
)

const submitFeedback = async () => {
  const trimmed = content.value.trim()
  if (trimmed.length < 2) {
    ElMessage.warning('请填写至少 2 个字的反馈内容')
    return
  }
  if (submitting.value || cooldownRemaining.value > 0) return

  submitting.value = true
  try {
    await axios.post(`/api/feedback/animations/${props.animationId}`, {
      category: category.value,
      content: trimmed,
      device_info: detectDeviceInfo()
    })
    content.value = ''
    ElMessage.success('反馈已提交，感谢你的宝贵意见')
    if (userStore.user?.role === 'student') {
      startCooldown(15)
    }
    page.value = 1
    statusFilter.value = ''
    await loadFeedback()
  } catch (error) {
    if (error.response?.status === 429) {
      const retryAfter = Number(error.response?.headers?.['retry-after']) || 15
      startCooldown(retryAfter)
    }
    ElMessage.warning(error.response?.data?.detail || '提交反馈失败，请稍后重试')
  } finally {
    submitting.value = false
  }
}

const saveFeedbackUpdate = async item => {
  const draft = editDrafts[item.id]
  if (!draft || savingMap.value[item.id]) return
  savingMap.value = { ...savingMap.value, [item.id]: true }
  try {
    const response = await axios.patch(`/api/feedback/${item.id}`, {
      status: draft.status,
      reply: draft.reply
    })
    Object.assign(item, response.data)
    editDrafts[item.id] = {
      status: response.data.status,
      reply: response.data.reply || ''
    }
    ElMessage.success('处理结果已保存')
    await loadFeedback()
  } catch (error) {
    ElMessage.warning(error.response?.data?.detail || '保存失败')
  } finally {
    const next = { ...savingMap.value }
    delete next[item.id]
    savingMap.value = next
  }
}

const goManagePage = () => {
  router.push({
    path: '/admin/feedback',
    query: { animation_id: String(props.animationId) }
  })
}

const categoryTagType = value => {
  if (value === 'bug') return 'danger'
  if (value === 'content') return 'warning'
  if (value === 'suggestion') return 'primary'
  return 'info'
}

const statusTagType = value => {
  if (value === 'open') return 'warning'
  if (value === 'in_progress') return 'primary'
  if (value === 'resolved') return 'success'
  return 'info'
}

const formatTime = raw => {
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

onBeforeUnmount(() => {
  if (cooldownTimer) {
    clearInterval(cooldownTimer)
    cooldownTimer = null
  }
})
</script>

<style scoped>
.feedback-panel-card {
  margin-top: 20px;
}

.feedback-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.feedback-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.feedback-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--app-text);
}

.feedback-subtitle {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--app-text-muted);
}

.feedback-composer {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.composer-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.composer-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--app-text-secondary);
}

.composer-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.device-hint {
  font-size: 12px;
  color: var(--app-text-muted);
}

.list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.list-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.feedback-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.feedback-item {
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid var(--app-border);
  background: #f8fbff;
}

.feedback-item-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.meta-tags {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.submitter-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--app-text-secondary);
}

.feedback-time {
  font-size: 12px;
  color: var(--app-text-muted);
}

.feedback-content {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.6;
  color: var(--app-text);
  font-size: 14px;
}

.feedback-reply-box {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #eef5ff;
  border-left: 3px solid var(--app-primary);
}

.reply-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--app-primary);
  margin-bottom: 4px;
}

.reply-body {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
  line-height: 1.5;
  color: var(--app-text);
}

.manage-inline-editor {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--app-border);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.manage-inline-editor .status-select {
  width: 112px;
  flex-shrink: 0;
}

.manage-inline-editor :deep(.el-input) {
  flex: 1 1 220px;
}

.feedback-pagination {
  margin-top: 14px;
  justify-content: flex-end;
}
</style>
