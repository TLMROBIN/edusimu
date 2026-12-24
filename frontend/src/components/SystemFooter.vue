<script setup>
import { computed } from 'vue'
import { GITHUB_REPO_META } from '../utils/projectMeta'

const props = defineProps({
  maxWidth: {
    type: String,
    default: '1240px'
  },
  flush: {
    type: Boolean,
    default: false
  }
})

const footerStyle = computed(() => ({
  '--system-footer-max-width': props.maxWidth
}))
</script>

<template>
  <footer class="system-footer" :class="{ 'is-flush': flush }" :style="footerStyle" aria-label="系统与开源仓库信息">
    <div class="system-footer__inner">
      <span class="system-footer__meta">{{ GITHUB_REPO_META.systemTitle }}</span>
      <span class="system-footer__github">
        <svg class="system-footer__github-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            fill="currentColor"
            fill-rule="evenodd"
            d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
          />
        </svg>
        <span>{{ GITHUB_REPO_META.label }}</span>
      </span>
    </div>
  </footer>
</template>

<style scoped>
.system-footer {
  width: 100%;
  padding: 0 24px 20px;
  flex-shrink: 0;
}

.system-footer.is-flush {
  padding: 16px 0 0;
}

.system-footer__inner {
  width: min(var(--system-footer-max-width, 1240px), 100%);
  margin: 0 auto;
  padding-top: 14px;
  border-top: 1px solid var(--app-border, rgba(16, 35, 63, 0.09));
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  color: var(--app-text-muted, #52647c);
  font-size: 12px;
  line-height: 1.5;
}

.system-footer__meta {
  min-width: 0;
}

.system-footer__github {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  user-select: text;
}

.system-footer__github-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

@media (max-width: 900px) {
  .system-footer {
    padding: 0 18px 20px;
  }

  .system-footer.is-flush {
    padding: 16px 0 0;
  }
}

@media (max-width: 520px) {
  .system-footer {
    padding: 0 14px 18px;
  }

  .system-footer.is-flush {
    padding: 14px 0 0;
  }
}

</style>
