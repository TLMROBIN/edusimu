<template>
  <el-dialog
    :model-value="modelValue"
    width="min(680px, 92vw)"
    align-center
    append-to-body
    class="welcome-intro-dialog"
    :close-on-click-modal="!firstLogin"
    :close-on-press-escape="true"
    :show-close="true"
    @update:model-value="handleVisibilityChange"
  >
    <template #header>
      <div class="welcome-header">
        <h2>欢迎来到教育动画展示系统</h2>
        <p class="welcome-subtitle">
          把课堂里的交互仿真实验，留成你随时可打开的随身实验台。
        </p>
      </div>
    </template>

    <div class="welcome-body">
      <ol class="welcome-points">
        <li
          v-for="item in introItems"
          :key="item.index"
          class="welcome-point-card"
          :class="{ 'is-highlight': item.highlight }"
        >
          <div class="point-heading">
            <span class="point-index">{{ item.index }}</span>
            <h3>{{ item.title }}</h3>
          </div>
          <p class="point-body">{{ item.body }}</p>
        </li>
      </ol>
    </div>

    <template #footer>
      <div class="welcome-footer" :class="{ 'is-manual': !firstLogin }">
        <span v-if="firstLogin" class="welcome-footer-hint">
          之后可随时点击首页顶部「平台介绍」再次查看
        </span>
        <el-button
          type="primary"
          class="welcome-confirm-btn"
          @click="handleConfirm"
        >
          {{ firstLogin ? '我知道了，开始探索' : '关闭' }}
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script>
export const WELCOME_NOTICE_VERSION = 'v1'
</script>

<script setup>
import { watch } from 'vue'

const props = defineProps({
  modelValue: {
    type: Boolean,
    default: false
  },
  firstLogin: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['update:modelValue', 'acknowledge'])

const introItems = [
  {
    index: '01',
    title: '随时重做实验，把抽象概念看明白',
    body: '这里汇集了老师们整理和制作的各类仿真模拟课件。像物理等学科的课堂实验，在实验室里往往只能亲手做上一回；回到这里，你可以在模拟实验台里反复调节参数、重做实验，把过程彻底弄懂。遇到抽象难懂的概念，也可以通过拖动和观察动态变化来加深理解。课余时间随时打开看一看，课件的作用才能真正发挥出来。',
    highlight: false
  },
  {
    index: '02',
    title: '让交互课件持续陪伴自主学习',
    body: '如今越来越多老师借助 AI 制作出交互性很强的 HTML 动画课件。这些花心思做出来的课件不该只停留在某一堂课上，在这里你可以反复动手体验、按自己的节奏查漏补缺，找到适合自己的学习方式。',
    highlight: false
  },
  {
    index: '03',
    title: '网络收录课件的使用提示与反馈',
    body: '平台中有一部分优秀课件取自网络，都已标明原作者。由于这些作品原本未必针对校内平板做过适配，在校内平板上打开时偶尔可能出现卡顿或排版错位。如果遇到这类情况，欢迎直接在课件页面的「意见反馈」里告诉我们。同时也非常推荐你回家后用自己的电脑和网络访问原作者的网站，去体验更完整的效果。',
    highlight: true
  },
  {
    index: '04',
    title: '欢迎投稿，一起共建',
    body: '如果你自己用代码或 AI 做出了有趣的互动演示，或者发现了很棒的教学动画资源，随时欢迎联系老师投稿，把好内容分享给全校同学。',
    highlight: true
  }
]

let acknowledgedForOpen = false

watch(
  () => props.modelValue,
  (isOpen) => {
    if (isOpen) {
      acknowledgedForOpen = false
    }
  },
  { immediate: true }
)

const emitAcknowledgeOnce = () => {
  if (!acknowledgedForOpen) {
    acknowledgedForOpen = true
    emit('acknowledge')
  }
}

const handleVisibilityChange = (visible) => {
  if (!visible) {
    emitAcknowledgeOnce()
  }
  emit('update:modelValue', visible)
}

const handleConfirm = () => {
  emitAcknowledgeOnce()
  emit('update:modelValue', false)
}
</script>

<style scoped>
.welcome-header h2 {
  margin: 0;
  color: var(--app-text, #10233f);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.4;
}

.welcome-subtitle {
  margin: 6px 0 0;
  color: var(--app-text-muted, #52647c);
  font-size: 14px;
  line-height: 1.65;
}

.welcome-body {
  max-height: min(62vh, 520px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 4px;
  scrollbar-width: thin;
  scrollbar-color: rgba(84, 125, 173, 0.42) transparent;
}

.welcome-body::-webkit-scrollbar {
  width: 6px;
}

.welcome-body::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: rgba(84, 125, 173, 0.42);
}

.welcome-points {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.welcome-point-card {
  padding: 14px 16px;
  border: 1px solid var(--app-border, rgba(16, 35, 63, 0.09));
  border-radius: 14px;
  background: #f7f9fc;
}

.welcome-point-card.is-highlight {
  background: #f2f8fc;
  border-color: rgba(18, 169, 196, 0.24);
}

.point-heading {
  display: flex;
  align-items: center;
  gap: 10px;
}

.point-index {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  background: #e6f0fb;
  color: #1661ff;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
}

.welcome-point-card.is-highlight .point-index {
  background: rgba(18, 169, 196, 0.14);
  color: #0d7c91;
}

.point-heading h3 {
  margin: 0;
  color: var(--app-text, #10233f);
  font-size: 15px;
  font-weight: 700;
  line-height: 1.45;
}

.point-body {
  margin: 8px 0 0;
  color: var(--app-text-secondary, #40536b);
  font-size: 14px;
  line-height: 1.75;
}

.welcome-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.welcome-footer.is-manual {
  justify-content: flex-end;
}

.welcome-footer-hint {
  color: var(--app-text-muted, #52647c);
  font-size: 13px;
  line-height: 1.5;
  text-align: left;
}

.welcome-confirm-btn {
  min-height: 44px;
  min-width: 156px;
  border-radius: 14px !important;
}

@media (max-width: 560px) {
  .welcome-footer {
    flex-direction: column;
    align-items: stretch;
  }

  .welcome-confirm-btn {
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .welcome-confirm-btn {
    transition: none;
  }
}
</style>
