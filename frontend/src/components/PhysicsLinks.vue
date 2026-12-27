<template>
  <section v-if="visible" class="physics-links" aria-label="物理课件联动">
    <div class="actions">
      <button v-if="back" class="return" @click="goBack">← {{ back.title }}</button>
      <button v-if="cards.length" :aria-expanded="expanded" @click="expanded = !expanded">
        相关物理练习（{{ cards.length }}）{{ expanded ? '收起' : '展开' }}
      </button>
      <button v-if="config.ask" class="primary" :disabled="busy" @click="ask">问这个课件</button>
      <label v-if="config.ask && Object.keys(parameters).length">
        <input type="checkbox" v-model="withParameters" />带入当前参数
      </label>
      <label v-if="config.ask && animation.integration.quizzes.length">
        随堂错题
        <select v-model="quiz">
          <option value="">不带入错题</option>
          <option v-for="q in animation.integration.quizzes" :key="q.key" :value="q.key">
            {{ q.title }}
          </option>
        </select>
      </label>
    </div>
    <div class="trial-notice" role="note" aria-label="试行版说明">
      <span class="trial-badge">{{ INTEGRATION_TRIAL_NOTICE.badge }}</span>
      <span class="trial-text">{{ INTEGRATION_TRIAL_NOTICE.text }}</span>
    </div>
    <div v-if="expanded && cards.length" class="exercises">
      <label
        ><input type="checkbox" v-model="config.auto_expand" @change="savePreference" />下次自动展开</label
      >
      <button
        v-for="(q, index) in cards"
        :key="q.question_id"
        :disabled="busy"
        @click="open({ app: 'hsp', question_id: q.question_id, version: q.version })"
      >
        <strong>练习 {{ index + 1 }}</strong> {{ q.child_label }} {{ q.preview }}
      </button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>
<script setup>
import { computed, ref, onMounted } from 'vue'
import {
  INTEGRATION_TRIAL_NOTICE,
  activeFrame,
  api,
  goBack,
  hasPhysicsLinksVisible,
  leave,
  uuid,
} from '../utils/integration'

const props = defineProps({
  animation: { type: Object, required: true },
  parameters: { type: Object, required: true },
})
const back = activeFrame()
const config = ref({})
const cards = ref([])
const quiz = ref('')
const withParameters = ref(false)
const expanded = ref(false)
const busy = ref(false)
const error = ref('')
const visible = computed(() =>
  hasPhysicsLinksVisible({ back, cards: cards.value, config: config.value }),
)
const lesson = { kind: 'animation', animation_id: props.animation.id, quiz_key: null }
let retry = null

onMounted(async () => {
  if (!props.animation.integration) return
  try {
    config.value = await api('config')
    if (!config.value.enabled || !config.value.recommendations) return
    const results = await api('recommendations', { source: lesson })
    cards.value = results.questions
    expanded.value = config.value.auto_expand
  } catch {
    cards.value = []
  }
})
async function savePreference() {
  try {
    await api('preference', { auto_expand: config.value.auto_expand }, 'PUT')
  } catch {
    config.value.auto_expand = !config.value.auto_expand
  }
}
async function open(target, extra = {}) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const input = {
    source: lesson,
    target,
    return_to: '/edusimu/animations/' + lesson.animation_id,
    parent_id: back?.nav_id || null,
    ...extra,
  }
  const fingerprint = JSON.stringify(input)
  if (retry?.fingerprint !== fingerprint) retry = { fingerprint, id: uuid() }
  try {
    await leave({ ...input, request_id: retry.id })
  } catch (e) {
    const canRetry = !e.status || e.status >= 500 || e.status === 429
    if (!canRetry) retry = null
    error.value = canRetry ? '暂时无法连接，点刚才的按钮可重试。' : '内容或登录状态已变化，请刷新后重试。'
    busy.value = false
  }
}
function ask() {
  open(
    { app: 'studyagent' },
    {
      source: { ...lesson, quiz_key: quiz.value || null },
      parameters: withParameters.value ? props.parameters : {},
    },
  )
}
</script>
<style scoped>
.physics-links {
  padding: 10px 20px;
  background: white;
  border-bottom: 1px solid var(--app-border);
  color: var(--app-text);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
}
button,
label,
select {
  min-width: 44px;
  min-height: 44px;
  font: inherit;
  color: inherit;
}
button,
select {
  border: 1px solid #b5cbe4;
  background: #f6faff;
  border-radius: 10px;
  padding: 8px 16px;
  cursor: pointer;
}
.actions > * {
  margin: 3px 12px 3px 0;
}
button.primary {
  background: #1555c8;
  color: white;
  border-color: #1555c8;
}
button.return {
  font-weight: 600;
  background: white;
}
button:disabled {
  opacity: 0.65;
}
button:hover {
  border-color: #1555c8;
}
label {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}
input {
  width: 20px;
  height: 20px;
  margin-right: 8px;
}
select {
  max-width: 380px;
  margin-left: 10px;
}
.exercises button {
  display: block;
  text-align: left;
  width: 100%;
  margin: 5px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
strong {
  color: #1555c8;
  margin-right: 12px;
}
p {
  color: #9e2f42;
  margin: 6px 0;
}
.trial-notice {
  display: flex;
  align-items: flex-start;
  margin-top: 6px;
  padding: 6px 10px;
  background: var(--app-bg, #f7f9fc);
  border: 1px solid var(--app-border, rgba(16, 35, 63, 0.09));
  border-radius: 8px;
  color: var(--app-text-muted, #52647c);
  font-size: 12px;
  line-height: 20px;
}
.trial-badge {
  flex-shrink: 0;
  margin-right: 8px;
  padding: 0 7px;
  border: 1px solid #b5cbe4;
  border-radius: 999px;
  background: var(--app-bg-strong, #e6f0fb);
  color: #1555c8;
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
}
.trial-text {
  min-width: 0;
  overflow-wrap: break-word;
}
@media (max-width: 640px) {
  .physics-links {
    padding: 8px 14px;
  }
  .trial-notice {
    padding: 5px 8px;
  }
}
</style>
