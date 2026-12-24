<template>
  <el-container class="admin-shell">
    <el-header>
      <div class="page-header-bar">
        <div class="toolbox-heading">
          <ToolboxLink />
          <div class="page-header-copy">
            <h2 style="margin: 0">{{ pageTitle }}</h2>
            <div style="margin-top: 6px; color: #dce9ff; font-size: 13px">
              {{ pageSubtitle }}
            </div>
          </div>
        </div>
        <div class="page-header-actions">
          <el-button @click="$router.push('/admin')">返回后台</el-button>
          <el-button type="danger" @click="handleLogout">退出</el-button>
        </div>
      </div>
    </el-header>

    <el-container class="content-layout">
      <el-aside width="168px" class="sidebar">
        <el-menu :default-active="$route.path" router>
          <el-menu-item index="/admin">
            <span>数据统计</span>
          </el-menu-item>
          <el-menu-item index="/admin/animations">
            <span>动画管理</span>
          </el-menu-item>
          <el-menu-item index="/admin/feedback">
            <span>意见反馈</span>
          </el-menu-item>
          <el-menu-item v-if="isAdmin" index="/admin/collections">
            <span>合集与 Banner</span>
          </el-menu-item>
          <el-menu-item v-if="isAdmin" index="/admin/announcements">
            <span>更新公告</span>
          </el-menu-item>
          <el-menu-item index="/admin/geogebra">
            <span>GeoGebra 制作</span>
          </el-menu-item>
          <el-menu-item v-if="isAdmin" index="/admin/users">
            <span>用户管理</span>
          </el-menu-item>
          <el-menu-item v-if="isAdmin" index="/admin/textbooks">
            <span>教材目录</span>
          </el-menu-item>
        </el-menu>
      </el-aside>

      <el-main>
        <section class="glass-panel feedback-hero">
          <div>
            <div class="section-title">{{ isAdmin ? '全站课件反馈总览' : '我上传课件的学生反馈' }}</div>
            <div class="feedback-hero-copy">
              {{
                isAdmin
                  ? '集中查看所有动画课件的问题反馈与改进建议，支持处理回复，并管理供 AI Agent 读取的后台 API 密钥。'
                  : '这里仅展示你自己上传的动画课件收到的学生反馈与改进建议，你可以直接跟踪状态并回复学生。'
              }}
            </div>
          </div>
          <div class="feedback-hero-actions">
            <el-button v-if="isAdmin" type="primary" @click="openAgentDialog">
              AI Agent 接口与密钥
            </el-button>
          </div>
        </section>

        <el-row :gutter="18" style="margin-bottom: 20px">
          <el-col :xs="12" :sm="12" :md="6">
            <el-card class="stats-card">
              <div class="stats-number">{{ summary.total }}</div>
              <div class="stats-label">反馈总数</div>
            </el-card>
          </el-col>
          <el-col :xs="12" :sm="12" :md="6">
            <el-card class="stats-card">
              <div class="stats-number">{{ summary.open }}</div>
              <div class="stats-label">待处理</div>
            </el-card>
          </el-col>
          <el-col :xs="12" :sm="12" :md="6">
            <el-card class="stats-card">
              <div class="stats-number">{{ summary.in_progress }}</div>
              <div class="stats-label">处理中</div>
            </el-card>
          </el-col>
          <el-col :xs="12" :sm="12" :md="6">
            <el-card class="stats-card">
              <div class="stats-number">{{ summary.resolved }}</div>
              <div class="stats-label">已解决</div>
            </el-card>
          </el-col>
        </el-row>

        <section class="glass-panel filter-panel">
          <el-row :gutter="14">
            <el-col :xs="24" :sm="12" :md="5">
              <el-select v-model="filters.subject_id" placeholder="筛选学科" clearable style="width: 100%" @change="handleFilterChange">
                <el-option
                  v-for="subject in subjects"
                  :key="subject.id"
                  :label="subject.display_name"
                  :value="subject.id"
                />
              </el-select>
            </el-col>
            <el-col :xs="24" :sm="12" :md="4">
              <el-select v-model="filters.status" placeholder="筛选状态" clearable style="width: 100%" @change="handleFilterChange">
                <el-option label="待处理" value="open" />
                <el-option label="处理中" value="in_progress" />
                <el-option label="已解决" value="resolved" />
                <el-option label="已关闭" value="closed" />
              </el-select>
            </el-col>
            <el-col :xs="24" :sm="12" :md="4">
              <el-select v-model="filters.category" placeholder="筛选类型" clearable style="width: 100%" @change="handleFilterChange">
                <el-option label="使用问题" value="bug" />
                <el-option label="内容纠错" value="content" />
                <el-option label="改进建议" value="suggestion" />
                <el-option label="其他" value="other" />
              </el-select>
            </el-col>
            <el-col :xs="24" :sm="12" :md="7">
              <el-input
                v-model="filters.q"
                placeholder="搜索反馈内容、课件名称、学生姓名或班级"
                clearable
                @clear="handleFilterChange"
                @keyup.enter="handleFilterChange"
              />
            </el-col>
            <el-col :xs="24" :sm="24" :md="4" class="filter-action-col">
              <el-button type="primary" @click="handleFilterChange">查询</el-button>
              <el-button @click="resetFilters">重置</el-button>
            </el-col>
          </el-row>

          <div v-if="filters.animation_id" class="active-animation-chip">
            <el-tag type="primary" closable @close="clearAnimationFilter">
              当前仅看课件 #{{ filters.animation_id }}{{ activeAnimationTitle ? `：${activeAnimationTitle}` : '' }}
            </el-tag>
          </div>
        </section>

        <el-card>
          <template #header>
            <div class="table-header-row">
              <span>反馈列表 ({{ total }})</span>
              <el-button size="small" text type="primary" :loading="loading" @click="loadFeedback">刷新</el-button>
            </div>
          </template>

          <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" style="margin-bottom: 16px" />

          <div v-loading="loading" class="responsive-table">
            <el-table :data="items" style="width: 100%; min-width: 980px" empty-text="暂无符合条件的反馈记录">
              <el-table-column label="课件" min-width="220">
                <template #default="scope">
                  <div class="courseware-cell">
                    <el-button link type="primary" @click="openAnimation(scope.row.animation.id)">
                      {{ scope.row.animation.title }}
                    </el-button>
                    <div class="cell-sub">
                      <span>{{ scope.row.animation.subject_name || '未分类' }}</span>
                      <template v-if="scope.row.animation.textbook_path">
                        · {{ scope.row.animation.textbook_path }}
                      </template>
                    </div>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="类型" width="100">
                <template #default="scope">
                  <el-tag size="small" :type="categoryTagType(scope.row.category)" effect="light">
                    {{ scope.row.category_label }}
                  </el-tag>
                </template>
              </el-table-column>

              <el-table-column label="反馈内容与回复" min-width="320">
                <template #default="scope">
                  <div class="feedback-content-cell">{{ scope.row.content }}</div>
                  <div v-if="scope.row.device_info" class="cell-sub" style="margin-top: 6px">
                    <el-tag size="small" type="info" effect="plain">{{ scope.row.device_info }}</el-tag>
                  </div>
                  <div v-if="scope.row.reply" class="reply-preview">
                    <strong>{{ scope.row.replied_by_name ? `${scope.row.replied_by_name}：` : '回复：' }}</strong>
                    <span>{{ scope.row.reply }}</span>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="提交人" min-width="150">
                <template #default="scope">
                  <div class="submitter-cell">
                    <strong>{{ scope.row.submitter.display_name }}</strong>
                    <el-tag size="small" effect="plain">{{ roleLabel(scope.row.submitter.role) }}</el-tag>
                  </div>
                  <div class="cell-sub">
                    {{ [scope.row.submitter.grade_level, scope.row.submitter.class_name].filter(Boolean).join(' · ') || scope.row.submitter.username }}
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="状态" width="100">
                <template #default="scope">
                  <el-tag size="small" :type="statusTagType(scope.row.status)">
                    {{ scope.row.status_label }}
                  </el-tag>
                </template>
              </el-table-column>

              <el-table-column label="提交时间" width="160">
                <template #default="scope">
                  {{ formatTime(scope.row.created_at) }}
                </template>
              </el-table-column>

              <el-table-column label="操作" width="210" fixed="right">
                <template #default="scope">
                  <div class="table-actions">
                    <el-button size="small" type="primary" plain @click="openEditDialog(scope.row)">
                      处理 / 回复
                    </el-button>
                    <el-button size="small" @click="openAnimation(scope.row.animation.id)">
                      打开课件
                    </el-button>
                    <el-popconfirm
                      v-if="isAdmin"
                      title="确认删除这条反馈记录？"
                      width="210"
                      @confirm="deleteFeedback(scope.row)"
                    >
                      <template #reference>
                        <el-button size="small" type="danger" plain>删除</el-button>
                      </template>
                    </el-popconfirm>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <el-pagination
            v-if="total > pageSize"
            v-model:current-page="page"
            :page-size="pageSize"
            :total="total"
            layout="total, prev, pager, next"
            style="margin-top: 16px; justify-content: flex-end"
            @current-change="loadFeedback"
          />
        </el-card>

        <el-dialog v-model="editDialogVisible" title="处理与回复反馈" width="580px">
          <template v-if="editingItem">
            <div class="edit-summary-box">
              <div><strong>课件：</strong>{{ editingItem.animation.title }}</div>
              <div>
                <strong>提交人：</strong>{{ editingItem.submitter.display_name }}
                <template v-if="editingItem.submitter.class_name">（{{ editingItem.submitter.class_name }}）</template>
              </div>
              <div><strong>类型：</strong>{{ editingItem.category_label }}</div>
              <div v-if="editingItem.device_info"><strong>设备：</strong>{{ editingItem.device_info }}</div>
              <div class="edit-summary-content">{{ editingItem.content }}</div>
            </div>

            <el-form label-width="84px" style="margin-top: 16px">
              <el-form-item label="处理状态">
                <el-select v-model="editForm.status" style="width: 100%">
                  <el-option label="待处理" value="open" />
                  <el-option label="处理中" value="in_progress" />
                  <el-option label="已解决" value="resolved" />
                  <el-option label="已关闭" value="closed" />
                </el-select>
              </el-form-item>
              <el-form-item label="回复说明">
                <el-input
                  v-model="editForm.reply"
                  type="textarea"
                  :rows="4"
                  maxlength="2000"
                  show-word-limit
                  placeholder="填写处理说明、改进结果或给学生的回复（留空将清除已有回复）"
                />
              </el-form-item>
            </el-form>
          </template>
          <template #footer>
            <el-button @click="editDialogVisible = false">取消</el-button>
            <el-button type="primary" :loading="savingEdit" @click="submitEditDialog">保存</el-button>
          </template>
        </el-dialog>

        <el-dialog v-if="isAdmin" v-model="agentDialogVisible" title="AI Agent 反馈接口与密钥管理" width="840px">
          <el-alert
            type="info"
            :closable="false"
            title="AI Agent 可通过 HTTP API 读取各动画课件的问题反馈与聚合统计；如分配 feedback:write 权限，还可回写处理状态与回复。"
            style="margin-bottom: 16px"
          />

          <section class="agent-create-box">
            <div class="agent-section-title">生成新的 Agent API Key</div>
            <div class="agent-create-row">
              <el-input v-model="newKeyForm.name" placeholder="密钥名称，如：自动巡检 Agent" maxlength="100" />
              <el-select v-model="newKeyForm.scope" style="width: 190px">
                <el-option label="只读 (feedback:read)" value="feedback:read" />
                <el-option label="读写 (feedback:write)" value="feedback:write" />
              </el-select>
              <el-button type="primary" :loading="creatingKey" @click="createAgentKey">
                生成密钥
              </el-button>
            </div>
          </section>

          <el-alert
            v-if="newlyCreatedKey"
            type="success"
            :closable="true"
            style="margin-top: 14px"
            @close="newlyCreatedKey = ''"
          >
            <template #title>
              <span>请立即复制保存新密钥（仅此次完整显示）：</span>
            </template>
            <div class="new-key-row">
              <code>{{ newlyCreatedKey }}</code>
              <el-button size="small" type="primary" @click="copyText(newlyCreatedKey, '密钥已复制')">
                复制密钥
              </el-button>
            </div>
          </el-alert>

          <section style="margin-top: 18px">
            <div class="agent-section-title">已有密钥 ({{ agentKeys.length }})</div>
            <div v-loading="keysLoading" class="responsive-table">
              <el-table :data="agentKeys" size="small" style="width: 100%; min-width: 720px" empty-text="暂未创建 Agent 密钥">
                <el-table-column prop="name" label="名称" min-width="140" />
                <el-table-column label="前缀" width="175">
                  <template #default="scope">
                    <code>{{ scope.row.key_prefix }}...</code>
                  </template>
                </el-table-column>
                <el-table-column label="权限" width="125">
                  <template #default="scope">
                    <el-tag size="small" :type="scope.row.scope === 'feedback:write' ? 'warning' : 'info'">
                      {{ scope.row.scope }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column label="状态" width="88">
                  <template #default="scope">
                    <el-tag size="small" :type="scope.row.is_active ? 'success' : 'danger'">
                      {{ scope.row.is_active ? '启用' : '停用' }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column label="最近使用" width="150">
                  <template #default="scope">
                    {{ scope.row.last_used_at ? formatTime(scope.row.last_used_at) : '尚未使用' }}
                  </template>
                </el-table-column>
                <el-table-column label="操作" width="145" fixed="right">
                  <template #default="scope">
                    <div class="table-actions">
                      <el-button size="small" @click="toggleAgentKey(scope.row)">
                        {{ scope.row.is_active ? '停用' : '启用' }}
                      </el-button>
                      <el-popconfirm title="确认删除此密钥？" width="180" @confirm="deleteAgentKey(scope.row)">
                        <template #reference>
                          <el-button size="small" type="danger" plain>删除</el-button>
                        </template>
                      </el-popconfirm>
                    </div>
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </section>

          <section class="agent-docs-box">
            <div class="agent-section-title">接口调用示例</div>
            <p class="agent-docs-hint">
              支持 <code>X-Agent-Api-Key: &lt;key&gt;</code> 或 <code>Authorization: Bearer &lt;key&gt;</code> 请求头。
            </p>
            <div v-for="example in curlExamples" :key="example.title" class="curl-card">
              <div class="curl-header">
                <span>{{ example.title }}</span>
                <el-button size="small" text type="primary" @click="copyText(example.cmd, '命令已复制')">
                  复制 curl
                </el-button>
              </div>
              <pre class="curl-pre">{{ example.cmd }}</pre>
            </div>
          </section>

          <template #footer>
            <el-button @click="agentDialogVisible = false">关闭</el-button>
          </template>
        </el-dialog>
      </el-main>
    </el-container>

    <SystemFooter max-width="100%" />
  </el-container>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import axios from 'axios'
import { ElMessage } from 'element-plus'
import { useUserStore } from '../stores/user'
import { resolveApiBase } from '../utils/apiBase'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()

const isAdmin = computed(() => userStore.user?.role === 'admin')
const pageTitle = computed(() => (isAdmin.value ? '意见反馈管理' : '我的课件反馈'))
const pageSubtitle = computed(() =>
  isAdmin.value
    ? '查看全站动画课件的学生问题反馈与改进建议，支持处理回复与 AI Agent 接口配置。'
    : '查看并回复学生对你提交的动画课件提出的问题与改进建议。'
)

const subjects = ref([])
const items = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const loading = ref(false)
const loadError = ref('')
const summary = ref({
  total: 0,
  open: 0,
  in_progress: 0,
  resolved: 0,
  closed: 0
})

const parseAnimationIdQuery = raw => {
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : null
}

const filters = reactive({
  animation_id: parseAnimationIdQuery(route.query.animation_id),
  subject_id: null,
  status: '',
  category: '',
  q: ''
})

const activeAnimationTitle = computed(() => {
  if (!filters.animation_id || !items.value.length) return ''
  return items.value[0]?.animation?.title || ''
})

const editDialogVisible = ref(false)
const editingItem = ref(null)
const savingEdit = ref(false)
const editForm = reactive({
  status: 'open',
  reply: ''
})

const agentDialogVisible = ref(false)
const agentKeys = ref([])
const keysLoading = ref(false)
const creatingKey = ref(false)
const newlyCreatedKey = ref('')
const newKeyForm = reactive({
  name: '',
  scope: 'feedback:read'
})

const agentBaseUrl = computed(() => {
  if (typeof window === 'undefined') return '/api/agent'
  return `${window.location.origin}${resolveApiBase()}/api/agent`
})

const curlExamples = computed(() => {
  const tokenPlaceholder = newlyCreatedKey.value || '<YOUR_AGENT_API_KEY>'
  return [
    {
      title: '1. 读取待处理的课件反馈明细（支持按 animation_id / subject_id / since / q 分页筛选）',
      cmd: `curl -sS -H "X-Agent-Api-Key: ${tokenPlaceholder}" "${agentBaseUrl.value}/feedback?status=open&page=1&page_size=50"`
    },
    {
      title: '2. 按课件聚合统计反馈数量（优先查看待处理最多/最新的课件）',
      cmd: `curl -sS -H "X-Agent-Api-Key: ${tokenPlaceholder}" "${agentBaseUrl.value}/feedback/summary?only_open=true"`
    },
    {
      title: '3. 读取单条反馈详情',
      cmd: `curl -sS -H "X-Agent-Api-Key: ${tokenPlaceholder}" "${agentBaseUrl.value}/feedback/1"`
    },
    {
      title: '4. 回写处理状态与修复说明（需 feedback:write 权限）',
      cmd: `curl -sS -X PATCH -H "X-Agent-Api-Key: ${tokenPlaceholder}" -H "Content-Type: application/json" -d '{"status":"resolved","reply":"已修复该课件的交互问题"}' "${agentBaseUrl.value}/feedback/1"`
    }
  ]
})

const loadSubjects = async () => {
  try {
    const response = await axios.get('/api/animations/subjects')
    subjects.value = response.data || []
  } catch (error) {
    console.error('加载学科失败:', error)
  }
}

const loadFeedback = async () => {
  loading.value = true
  loadError.value = ''
  try {
    const params = {
      page: page.value,
      page_size: pageSize
    }
    if (filters.animation_id) params.animation_id = filters.animation_id
    if (filters.subject_id) params.subject_id = filters.subject_id
    if (filters.status) params.status = filters.status
    if (filters.category) params.category = filters.category
    if (filters.q.trim()) params.q = filters.q.trim()

    const response = await axios.get('/api/feedback/manage', { params })
    items.value = response.data.items || []
    total.value = response.data.total || 0
    summary.value = response.data.summary || { total: 0, open: 0, in_progress: 0, resolved: 0, closed: 0 }
  } catch (error) {
    items.value = []
    total.value = 0
    loadError.value = error.response?.data?.detail || '反馈列表加载失败'
  } finally {
    loading.value = false
  }
}

const handleFilterChange = () => {
  page.value = 1
  loadFeedback()
}

const clearAnimationFilter = () => {
  filters.animation_id = null
  const nextQuery = { ...route.query }
  delete nextQuery.animation_id
  router.replace({ query: nextQuery })
  handleFilterChange()
}

const resetFilters = () => {
  filters.subject_id = null
  filters.status = ''
  filters.category = ''
  filters.q = ''
  if (filters.animation_id) {
    clearAnimationFilter()
    return
  }
  handleFilterChange()
}

watch(
  () => route.query.animation_id,
  nextVal => {
    const parsed = parseAnimationIdQuery(nextVal)
    if (parsed !== filters.animation_id) {
      filters.animation_id = parsed
      page.value = 1
      loadFeedback()
    }
  }
)

const openAnimation = animationId => {
  router.push(`/animations/${animationId}`)
}

const openEditDialog = item => {
  editingItem.value = item
  editForm.status = item.status
  editForm.reply = item.reply || ''
  editDialogVisible.value = true
}

const submitEditDialog = async () => {
  if (!editingItem.value || savingEdit.value) return
  savingEdit.value = true
  try {
    await axios.patch(`/api/feedback/${editingItem.value.id}`, {
      status: editForm.status,
      reply: editForm.reply
    })
    ElMessage.success('反馈处理状态已更新')
    editDialogVisible.value = false
    await loadFeedback()
  } catch (error) {
    ElMessage.warning(error.response?.data?.detail || '更新失败')
  } finally {
    savingEdit.value = false
  }
}

const deleteFeedback = async item => {
  try {
    await axios.delete(`/api/feedback/${item.id}`)
    ElMessage.success('反馈已删除')
    if (items.value.length === 1 && page.value > 1) {
      page.value -= 1
    }
    await loadFeedback()
  } catch (error) {
    ElMessage.warning(error.response?.data?.detail || '删除失败')
  }
}

const loadAgentKeys = async () => {
  if (!isAdmin.value) return
  keysLoading.value = true
  try {
    const response = await axios.get('/api/feedback/agent-keys')
    agentKeys.value = response.data || []
  } catch (error) {
    ElMessage.warning(error.response?.data?.detail || '加载 Agent 密钥失败')
  } finally {
    keysLoading.value = false
  }
}

const openAgentDialog = () => {
  agentDialogVisible.value = true
  loadAgentKeys()
}

const createAgentKey = async () => {
  const name = newKeyForm.name.trim()
  if (!name) {
    ElMessage.warning('请填写密钥名称')
    return
  }
  creatingKey.value = true
  try {
    const response = await axios.post('/api/feedback/agent-keys', {
      name,
      scope: newKeyForm.scope
    })
    newlyCreatedKey.value = response.data.api_key
    newKeyForm.name = ''
    ElMessage.success('已生成新的 Agent API Key')
    await loadAgentKeys()
  } catch (error) {
    ElMessage.warning(error.response?.data?.detail || '创建密钥失败')
  } finally {
    creatingKey.value = false
  }
}

const toggleAgentKey = async keyRecord => {
  try {
    await axios.patch(`/api/feedback/agent-keys/${keyRecord.id}`, {
      is_active: !keyRecord.is_active
    })
    ElMessage.success(keyRecord.is_active ? '密钥已停用' : '密钥已启用')
    await loadAgentKeys()
  } catch (error) {
    ElMessage.warning(error.response?.data?.detail || '操作失败')
  }
}

const deleteAgentKey = async keyRecord => {
  try {
    await axios.delete(`/api/feedback/agent-keys/${keyRecord.id}`)
    ElMessage.success('密钥已删除')
    await loadAgentKeys()
  } catch (error) {
    ElMessage.warning(error.response?.data?.detail || '删除密钥失败')
  }
}

const copyText = async (text, successMsg) => {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      document.execCommand('copy')
      document.body.removeChild(textarea)
    }
    ElMessage.success(successMsg)
  } catch (error) {
    ElMessage.warning('自动复制失败，请手动选中复制')
  }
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

const roleLabel = role => {
  if (role === 'student') return '学生'
  if (role === 'teacher') return '教师'
  if (role === 'admin') return '管理员'
  return '用户'
}

const formatTime = raw => {
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

const handleLogout = async () => {
  if (!window.confirm('确定退出登录吗？')) return
  const redirectedToSso = await userStore.logout()
  if (redirectedToSso) return
  ElMessage.success('已退出登录')
  router.push('/login')
}

onMounted(() => {
  loadSubjects()
  loadFeedback()
})
</script>

<style scoped>
.feedback-hero {
  margin-bottom: 20px;
  padding: 22px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.feedback-hero-copy {
  margin-top: 8px;
  max-width: 760px;
  color: var(--app-text-muted);
  line-height: 1.7;
}

.feedback-hero-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.filter-panel {
  margin-bottom: 20px;
  padding: 18px;
}

.filter-action-col {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.active-animation-chip {
  margin-top: 12px;
}

.table-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.courseware-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.courseware-cell :deep(.el-button) {
  padding: 0;
  height: auto;
  white-space: normal;
  text-align: left;
  font-weight: 600;
}

.cell-sub {
  font-size: 12px;
  color: var(--app-text-muted);
  line-height: 1.4;
}

.feedback-content-cell {
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.55;
  color: var(--app-text);
}

.reply-preview {
  margin-top: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: #eef5ff;
  border-left: 3px solid var(--app-primary);
  font-size: 12px;
  line-height: 1.5;
  color: var(--app-text);
  white-space: pre-wrap;
  word-break: break-word;
}

.submitter-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.table-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.edit-summary-box {
  padding: 12px 14px;
  border-radius: 12px;
  background: #f6f9fe;
  border: 1px solid var(--app-border);
  font-size: 13px;
  line-height: 1.65;
}

.edit-summary-content {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--app-border);
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--app-text);
}

.agent-create-box {
  padding: 14px;
  border-radius: 12px;
  background: #f6f9fe;
  border: 1px solid var(--app-border);
}

.agent-section-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--app-text);
  margin-bottom: 10px;
}

.agent-create-row {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}

.agent-create-row :deep(.el-input) {
  flex: 1 1 220px;
}

.new-key-row {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.new-key-row code {
  padding: 4px 8px;
  border-radius: 6px;
  background: rgba(16, 35, 63, 0.08);
  font-family: SFMono-Regular, Consolas, Monaco, monospace;
  word-break: break-all;
}

.agent-docs-box {
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px solid var(--app-border);
}

.agent-docs-hint {
  margin: 0 0 10px;
  font-size: 13px;
  color: var(--app-text-muted);
}

.curl-card {
  margin-bottom: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--app-border);
  background: #f8fbff;
}

.curl-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--app-text-secondary);
}

.curl-pre {
  margin: 6px 0 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: #10233f;
  color: #f5fbff;
  font-family: SFMono-Regular, Consolas, Monaco, monospace;
  font-size: 12px;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
