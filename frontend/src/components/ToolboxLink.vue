<script setup>
import { ElMessage } from 'element-plus'
import { useUserStore } from '../stores/user'

const user = useUserStore()
const toolboxUrl = import.meta.env.VITE_TOOLBOX_URL || 'http://10.50.159.62/platform/'

function showCampusNotice() {
  ElMessage.warning('当前入口不支持此跳转方式')
}
</script>

<template>
  <button v-if="user.isCampusSso" class="toolbox-link" type="button" @click="showCampusNotice">于博的工具箱</button>
  <a v-else class="toolbox-link" :href="toolboxUrl" aria-label="于博的工具箱，返回功能选择目录页">于博的工具箱</a>
</template>
