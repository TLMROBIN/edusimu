<template>
  <el-container class="admin-shell announcement-manage">
    <el-header>
      <div class="page-header-bar">
        <div class="toolbox-heading">
          <ToolboxLink />
          <div class="page-header-copy">
            <h2 style="margin: 0">更新公告管理</h2>
            <div class="page-subtitle">
              发布系统功能更新、新上线课件与维护通知，支持关联课件与后端直接推送。
            </div>
          </div>
        </div>
        <div class="page-header-actions">
          <AnnouncementNavButton />
          <el-button @click="$router.push('/admin')">返回后台</el-button>
          <el-button type="danger" @click="handleLogout">退出</el-button>
        </div>
      </div>
    </el-header>

    <el-container class="content-layout">
      <el-aside width="168px" class="sidebar">
        <el-menu :default-active="$route.path" router>
          <el-menu-item index="/admin"><span>数据统计</span></el-menu-item>
          <el-menu-item index="/admin/animations"><span>动画管理</span></el-menu-item>
          <el-menu-item index="/admin/feedback"><span>意见反馈</span></el-menu-item>
          <el-menu-item index="/admin/collections"><span>合集与 Banner</span></el-menu-item>
          <el-menu-item index="/admin/announcements"><span>更新公告</span></el-menu-item>
          <el-menu-item index="/admin/geogebra"><span>GeoGebra 制作</span></el-menu-item>
          <el-menu-item index="/admin/users"><span>用户管理</span></el-menu-item>
          <el-menu-item index="/admin/textbooks"><span>教材目录</span></el-menu-item>
        </el-menu>
      </el-aside>

      <el-main>
        <section class="glass-panel manage-hero">
          <div>
            <div class="section-title">全站更新公告中枢</div>
            <div class="manage-hero-copy">
              已发布公告会立即同步到导航栏「更新公告」小窗；每当有新课件上传并发布时，系统也会自动记录一条「课件上新」公告。
            </div>
          </div>
          <div class="manage-hero-actions">
            <el-button @click="guideDialogVisible = true">后端直接添加说明</el-button>
            <el-button type="primary" @click="openCreateDialog">发布新公告</el-button>
          </div>
        </section>

        <el-row :gutter="18" style="margin-bottom: 20px">
          <el-col :xs="12" :sm="12" :md="6">
            <el-card class="stats-card">
              <div class="stats-number">{{ summary.total }}</div>
              <div class="stats-label">公告总数</div>
            </el-card>
          </el-col>
          <el-col :xs="12" :sm="12" :md="6">
            <el-card class="stats-card">
              <div class="stats-number">{{ summary.published }}</div>
              <div class="stats-label">已发布</div>
            </el-card>
          </el-col>
          <el-col :xs="12" :sm="12" :md="6">
            <el-card class="stats-card">
              <div class="stats-number">{{ summary.pinned }}</div>
              <div class="stats-label">置顶展示</div>
            </el-card>
          </el-col>
          <el-col :xs="12" :sm="12" :md="6">
            <el-card class="stats-card">
              <div class="stats-number">{{ summary.draft }}</div>
              <div class="stats-label">草稿 / 未发布</div>
            </el-card>
          </el-col>
        </el-row>

        <section class="glass-panel filter-panel">
          <el-row :gutter="14">
            <el-col :xs="24" :sm="12" :md="5">
              <el-select
                v-model="filters.category"
                placeholder="筛选类型"
                clearable
                style="width: 100%"
                @change="handleFilterChange"
              >
                <el-option
                  v-for="opt in ANNOUNCEMENT_CATEGORY_OPTIONS"
                  :key="opt.value"
                  :label="opt.label"
                  :value="opt.value"
                />
              </el-select>
            </el-col>
            <el-col :xs="24" :sm="12" :md="5">
              <el-select
                v-model="filters.is_published"
                placeholder="发布状态"
                clearable
                style="width: 100%"
                @change="handleFilterChange"
              >
                <el-option label="已发布" :value="true" />
                <el-option label="草稿" :value="false" />
              </el-select>
            </el-col>
            <el-col :xs="24" :sm="16" :md="10">
              <el-input
                v-model="filters.q"
                placeholder="搜索标题、摘要、正文或版本号"
                clearable
                @keyup.enter="handleFilterChange"
                @clear="handleFilterChange"
              >
                <template #append>
                  <el-button @click="handleFilterChange">搜索</el-button>
                </template>
              </el-input>
            </el-col>
            <el-col :xs="24" :sm="8" :md="4">
              <el-button style="width: 100%" @click="resetFilters">重置</el-button>
            </el-col>
          </el-row>
        </section>

        <section class="glass-panel table-panel">
          <div v-if="status === 'loading'" class="state-box" role="status">正在加载更新公告…</div>
          <div v-else-if="status === 'error'" class="state-box error-box" role="alert">
            <strong>更新公告加载失败</strong>
            <p>{{ errorMessage }}</p>
            <el-button type="primary" @click="loadAnnouncements">重新加载</el-button>
          </div>
          <div v-else-if="!items.length" class="state-box">
            <strong>还没有更新公告</strong>
            <p>点击右上角「发布新公告」，或查看「后端直接添加说明」从服务器命令行写入。</p>
            <el-button type="primary" @click="openCreateDialog">发布第一条公告</el-button>
          </div>
          <div v-else class="responsive-table">
            <el-table :data="items" style="width: 100%; min-width: 980px">
              <el-table-column label="公告标题与摘要" min-width="340">
                <template #default="{ row }">
                  <div class="title-cell">
                    <div class="title-badges">
                      <el-tag v-if="row.is_pinned" size="small" type="primary">置顶</el-tag>
                      <span v-if="row.version" class="version-pill">{{ row.version }}</span>
                      <span v-if="row.related_animations?.length" class="linked-pill">
                        关联 {{ row.related_animations.length }} 个课件
                      </span>
                    </div>
                    <strong class="title-text">{{ row.title }}</strong>
                    <p class="preview-text">{{ buildAnnouncementPreview(row, 110) }}</p>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="类型" width="110">
                <template #default="{ row }">
                  <el-tag :type="getAnnouncementCategoryMeta(row.category).tagType">
                    {{ row.category_label }}
                  </el-tag>
                </template>
              </el-table-column>

              <el-table-column label="状态" width="100">
                <template #default="{ row }">
                  <el-tag :type="row.is_published ? 'success' : 'info'">
                    {{ row.is_published ? '已发布' : '草稿' }}
                  </el-tag>
                </template>
              </el-table-column>

              <el-table-column label="发布时间" width="160">
                <template #default="{ row }">
                  {{ formatAnnouncementTime(row.published_at || row.created_at) }}
                </template>
              </el-table-column>

              <el-table-column prop="created_by_name" label="发布人" width="130" />

              <el-table-column label="操作" width="290" fixed="right">
                <template #default="{ row }">
                  <div class="table-actions">
                    <el-button size="small" @click="togglePin(row)">
                      {{ row.is_pinned ? '取消置顶' : '置顶' }}
                    </el-button>
                    <el-button size="small" @click="togglePublish(row)">
                      {{ row.is_published ? '下架' : '发布' }}
                    </el-button>
                    <el-button size="small" type="primary" plain @click="openEditDialog(row)">
                      编辑
                    </el-button>
                    <el-button size="small" type="danger" plain @click="deleteItem(row)">
                      删除
                    </el-button>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div v-if="total > pageSize" class="pagination-bar">
            <el-pagination
              v-model:current-page="page"
              :page-size="pageSize"
              :total="total"
              layout="total, prev, pager, next"
              @current-change="loadAnnouncements"
            />
          </div>
        </section>

        <el-dialog
          v-model="dialogVisible"
          :title="editingId ? '编辑更新公告' : '发布新公告'"
          width="min(720px, calc(100% - 24px))"
          :close-on-click-modal="false"
          :close-on-press-escape="!saving"
          :show-close="!saving"
          @closed="resetForm"
        >
          <el-form label-position="top" :disabled="saving">
            <el-form-item label="公告标题" required>
              <el-input
                v-model="form.title"
                maxlength="200"
                show-word-limit
                placeholder="例如：新增导航栏更新公告，并上线电学系列交互课件"
              />
            </el-form-item>

            <el-row :gutter="16">
              <el-col :xs="24" :sm="8">
                <el-form-item label="公告类型" required>
                  <el-select v-model="form.category" style="width: 100%">
                    <el-option
                      v-for="opt in ANNOUNCEMENT_CATEGORY_OPTIONS"
                      :key="opt.value"
                      :label="opt.label"
                      :value="opt.value"
                    />
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :xs="24" :sm="8">
                <el-form-item label="版本号（可选）">
                  <el-input v-model="form.version" maxlength="40" placeholder="例如：v2.5.0" />
                </el-form-item>
              </el-col>
              <el-col :xs="24" :sm="8">
                <el-form-item label="显示发布人（可选）">
                  <el-input v-model="form.created_by_name" maxlength="100" placeholder="留空则默认当前管理员姓名" />
                </el-form-item>
              </el-col>
            </el-row>

            <el-form-item label="一句话摘要（可选）">
              <el-input
                v-model="form.summary"
                maxlength="300"
                show-word-limit
                placeholder="简短概括本次功能升级或上新重点，展示在正文上方"
              />
            </el-form-item>

            <el-form-item label="公告正文" required>
              <el-input
                v-model="form.content"
                type="textarea"
                :rows="6"
                maxlength="5000"
                show-word-limit
                placeholder="详细说明本次新增或优化的系统功能、上新课件使用提示等（支持换行）"
              />
            </el-form-item>

            <el-form-item label="关联上新课件（可选）">
              <el-select
                v-model="form.animation_ids"
                multiple
                filterable
                collapse-tags
                collapse-tags-tooltip
                :multiple-limit="50"
                placeholder="搜索并选择本次上新或推荐的已发布课件"
                style="width: 100%"
              >
                <el-option
                  v-for="anim in animations"
                  :key="anim.id"
                  :label="`${anim.title}（${anim.subject_name || '未分类'}）`"
                  :value="anim.id"
                >
                  <span>{{ anim.title }}</span>
                  <span class="option-meta">{{ anim.subject_name || '未分类' }}</span>
                </el-option>
              </el-select>
              <span class="field-hint">
                已关联的课件会在导航栏公告抽屉中展示为可点击卡片，师生点击即可直接打开。
              </span>
            </el-form-item>

            <div class="switch-row">
              <el-form-item label="立即公开发布">
                <el-switch v-model="form.is_published" />
              </el-form-item>
              <el-form-item label="置顶展示">
                <el-switch v-model="form.is_pinned" />
              </el-form-item>
            </div>
          </el-form>

          <template #footer>
            <el-button :disabled="saving" @click="dialogVisible = false">取消</el-button>
            <el-button type="primary" :loading="saving" @click="saveAnnouncement">
              {{ editingId ? '保存修改' : '确认发布' }}
            </el-button>
          </template>
        </el-dialog>

        <el-dialog
          v-model="guideDialogVisible"
          title="在服务器后端直接添加更新公告"
          width="min(700px, calc(100% - 24px))"
        >
          <div class="guide-body">
            <p class="guide-intro">
              除网页后台外，你可以直接在服务器命令行或通过 HTTP API 写入公告，适合在部署新版本或批量导入课件后顺手同步更新记录。
            </p>

            <div class="guide-block">
              <div class="guide-block__header">
                <strong>方式一：服务器本地脚本（CLI）</strong>
                <el-button size="small" @click="copySnippet(cliSnippet)">复制命令</el-button>
              </div>
              <pre><code>{{ cliSnippet }}</code></pre>
              <p class="guide-hint">在服务器的发布工作区执行，并将 <code>EDUSIMU_LIVE_BACKEND_DIR</code> 设为线上后端目录。</p>
            </div>

            <div class="guide-block">
              <div class="guide-block__header">
                <strong>方式二：HTTP API（POST /api/agent/announcements）</strong>
                <el-button size="small" @click="copySnippet(apiSnippet)">复制请求</el-button>
              </div>
              <pre><code>{{ apiSnippet }}</code></pre>
              <p class="guide-hint">
                需要具备 <code>feedback:write</code> 权限的 Agent API Key（可在「意见反馈 -> AI Agent 接口与密钥」创建）或管理员 JWT。
              </p>
            </div>
          </div>
          <template #footer>
            <el-button @click="$router.push('/admin/feedback')">管理 Agent 密钥</el-button>
            <el-button type="primary" @click="guideDialogVisible = false">知道了</el-button>
          </template>
        </el-dialog>
      </el-main>
    </el-container>

    <SystemFooter max-width="100%" />
  </el-container>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import axios from 'axios'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useUserStore } from '../stores/user'
import { resolveApiBase } from '../utils/apiBase'
import {
  ANNOUNCEMENT_CATEGORY_OPTIONS,
  buildAnnouncementPreview,
  formatAnnouncementTime,
  getAnnouncementCategoryMeta,
} from '../utils/announcements'

const router = useRouter()
const userStore = useUserStore()

const status = ref('loading')
const errorMessage = ref('')
const items = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const animations = ref([])

const summary = reactive({
  total: 0,
  published: 0,
  draft: 0,
  pinned: 0,
})

const filters = reactive({
  category: '',
  is_published: '',
  q: '',
})

const dialogVisible = ref(false)
const guideDialogVisible = ref(false)
const saving = ref(false)
const editingId = ref(null)

const emptyForm = () => ({
  title: '',
  category: 'feature',
  version: '',
  created_by_name: '',
  summary: '',
  content: '',
  animation_ids: [],
  is_published: true,
  is_pinned: false,
})

const form = ref(emptyForm())

const cliSnippet = `EDUSIMU_BACKEND_DIR="$EDUSIMU_LIVE_BACKEND_DIR" \\
  "$EDUSIMU_LIVE_BACKEND_DIR/venv/bin/python" \\
  scripts/manage_announcements.py add \\
  --category courseware \\
  --version v2.5.0 \\
  --title "新上线一批互动实验课件" \\
  --summary "补充力学与电学单元交互实验。" \\
  --content "1. 新增多个章节交互实验。\n2. 优化平板触控与反馈体验。" \\
  --animation-ids 101,102 \\
  --pinned`

const announcementsUrl = new URL(`${resolveApiBase()}/api/agent/announcements`, window.location.origin).href

const apiSnippet = `curl -sS -X POST \\
  -H "X-Agent-Api-Key: edusimu_agent_xxx" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"系统功能更新","category":"feature","content":"更新说明正文","is_pinned":true,"is_published":true}' \\
  "${announcementsUrl}"`

const loadAnnouncements = async (targetPage = page.value) => {
  page.value = targetPage
  status.value = 'loading'
  errorMessage.value = ''
  try {
    const params = {
      page: page.value,
      page_size: pageSize,
    }
    if (filters.category) params.category = filters.category
    if (filters.is_published !== '' && filters.is_published !== null && filters.is_published !== undefined) {
      params.is_published = filters.is_published
    }
    if (filters.q.trim()) params.q = filters.q.trim()

    const { data } = await axios.get('/api/announcements/manage', { params })
    items.value = data.items || []
    total.value = Number(data.total || 0)
    if (data.summary) {
      summary.total = data.summary.total
      summary.published = data.summary.published
      summary.draft = data.summary.draft
      summary.pinned = data.summary.pinned
    }
    status.value = 'success'
  } catch (error) {
    status.value = 'error'
    errorMessage.value = error.response?.data?.detail || '服务器暂时没有响应，请稍后重试。'
  }
}

const loadPublishedAnimations = async () => {
  try {
    const limit = 100
    let collected = []
    for (let skip = 0; ; skip += limit) {
      const { data } = await axios.get('/api/animations/', {
        params: { is_published: true, skip, limit },
      })
      collected = [...collected, ...data]
      if (data.length < limit) break
    }
    animations.value = [...new Map(collected.map((item) => [item.id, item])).values()]
  } catch {
    ElMessage.warning('已发布课件列表加载失败，暂不影响公告文字编辑')
  }
}

const handleFilterChange = () => {
  loadAnnouncements(1)
}

const resetFilters = () => {
  filters.category = ''
  filters.is_published = ''
  filters.q = ''
  loadAnnouncements(1)
}

const resetForm = () => {
  editingId.value = null
  form.value = emptyForm()
}

const openCreateDialog = () => {
  resetForm()
  dialogVisible.value = true
}

const openEditDialog = (row) => {
  editingId.value = row.id
  form.value = {
    title: row.title || '',
    category: row.category || 'feature',
    version: row.version || '',
    created_by_name: row.created_by_name || '',
    summary: row.summary || '',
    content: row.content || '',
    animation_ids: (row.related_animations || []).map((item) => item.id),
    is_published: Boolean(row.is_published),
    is_pinned: Boolean(row.is_pinned),
  }
  dialogVisible.value = true
}

const saveAnnouncement = async () => {
  if (saving.value) return
  if (!form.value.title.trim()) {
    ElMessage.error('请填写公告标题')
    return
  }
  if (!form.value.content.trim()) {
    ElMessage.error('请填写公告正文')
    return
  }

  saving.value = true
  try {
    const payload = {
      title: form.value.title.trim(),
      category: form.value.category,
      version: form.value.version.trim() || null,
      created_by_name: form.value.created_by_name.trim() || null,
      summary: form.value.summary.trim() || null,
      content: form.value.content.trim(),
      animation_ids: form.value.animation_ids,
      is_published: form.value.is_published,
      is_pinned: form.value.is_pinned,
    }
    if (editingId.value) {
      await axios.put(`/api/announcements/${editingId.value}`, payload)
      ElMessage.success('更新公告已保存')
    } else {
      await axios.post('/api/announcements/', payload)
      ElMessage.success(payload.is_published ? '更新公告已发布' : '已保存为草稿')
    }
    dialogVisible.value = false
    await loadAnnouncements()
  } catch (error) {
    ElMessage.error(error.response?.data?.detail || '保存更新公告失败')
  } finally {
    saving.value = false
  }
}

const togglePin = async (row) => {
  try {
    await axios.patch(`/api/announcements/${row.id}`, { is_pinned: !row.is_pinned })
    ElMessage.success(row.is_pinned ? '已取消置顶' : '已设为置顶')
    await loadAnnouncements()
  } catch (error) {
    ElMessage.error(error.response?.data?.detail || '操作失败')
  }
}

const togglePublish = async (row) => {
  try {
    await axios.patch(`/api/announcements/${row.id}`, { is_published: !row.is_published })
    ElMessage.success(row.is_published ? '已下架为草稿' : '已公开发布')
    await loadAnnouncements()
  } catch (error) {
    ElMessage.error(error.response?.data?.detail || '操作失败')
  }
}

const deleteItem = async (row) => {
  try {
    await ElMessageBox.confirm(`确定删除公告「${row.title}」吗？删除后不可恢复。`, '删除确认', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
  } catch {
    return
  }

  try {
    await axios.delete(`/api/announcements/${row.id}`)
    ElMessage.success('更新公告已删除')
    const nextPage = items.value.length === 1 && page.value > 1 ? page.value - 1 : page.value
    await loadAnnouncements(nextPage)
  } catch (error) {
    ElMessage.error(error.response?.data?.detail || '删除失败')
  }
}

const copySnippet = async (text) => {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('已复制到剪贴板')
  } catch {
    ElMessage.info('请手动选中上方命令复制')
  }
}

const handleLogout = async () => {
  if (!window.confirm('确定退出登录吗？')) return
  const redirectedToSso = await userStore.logout()
  if (redirectedToSso) return
  ElMessage.success('已退出登录')
  router.push('/login')
}

onMounted(() => {
  loadAnnouncements(1)
  loadPublishedAnimations()
})
</script>

<style scoped>
.page-subtitle {
  margin-top: 6px;
  color: #dce9ff;
  font-size: 13px;
}

.manage-hero {
  padding: 20px 24px;
  margin-bottom: 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.section-title {
  font-size: 18px;
  font-weight: 700;
  color: var(--app-text);
}

.manage-hero-copy {
  margin-top: 6px;
  color: var(--app-text-muted);
  font-size: 14px;
  line-height: 1.6;
}

.manage-hero-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.filter-panel,
.table-panel {
  padding: 18px;
  margin-bottom: 20px;
}

.state-box {
  padding: 32px 20px;
  text-align: center;
  display: grid;
  gap: 10px;
  justify-items: center;
}

.state-box p {
  margin: 0;
  color: var(--app-text-muted);
}

.error-box {
  color: var(--app-danger);
}

.title-cell {
  display: grid;
  gap: 4px;
}

.title-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.version-pill,
.linked-pill {
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}

.version-pill {
  font-family: SFMono-Regular, Consolas, Monaco, monospace;
  background: #f1f5fa;
  color: #40536b;
}

.linked-pill {
  background: #e6f0fb;
  color: #1661ff;
}

.title-text {
  font-size: 15px;
  color: var(--app-text);
}

.preview-text {
  margin: 0;
  font-size: 13px;
  color: var(--app-text-muted);
  line-height: 1.5;
}

.table-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.pagination-bar {
  margin-top: 18px;
  display: flex;
  justify-content: flex-end;
}

.option-meta {
  float: right;
  color: var(--app-text-muted);
  font-size: 12px;
}

.field-hint {
  display: block;
  margin-top: 6px;
  color: var(--app-text-muted);
  font-size: 12px;
  line-height: 1.5;
}

.switch-row {
  display: flex;
  align-items: center;
  gap: 28px;
  flex-wrap: wrap;
}

.guide-body {
  display: grid;
  gap: 16px;
}

.guide-intro,
.guide-hint {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
  color: var(--app-text-secondary);
}

.guide-block {
  padding: 14px;
  border-radius: 14px;
  background: #f3f8fd;
  border: 1px solid var(--app-border);
  display: grid;
  gap: 10px;
}

.guide-block__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.guide-block pre {
  margin: 0;
  padding: 12px;
  border-radius: 10px;
  background: #10233f;
  color: #f5fbff;
  font-family: SFMono-Regular, Consolas, Monaco, monospace;
  font-size: 12px;
  line-height: 1.6;
  overflow-x: auto;
}
</style>
