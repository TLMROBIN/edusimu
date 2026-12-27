// Array helpers used by Element Plus and Vue are newer than WebView 83.
import 'core-js/actual/array/at'
import 'core-js/actual/array/to-reversed'
import 'core-js/actual/array/to-sorted'
import 'core-js/actual/array/to-spliced'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import axios from 'axios'
import App from './App.vue'
import AnnouncementNavButton from './components/AnnouncementNavButton.vue'
import SystemFooter from './components/SystemFooter.vue'
import ToolboxLink from './components/ToolboxLink.vue'
import router from './router'
import './assets/style.css'
import { useUserStore } from './stores/user'
import { isCampusSessionInvalidated, storedToken, watchSession, reveal } from './utils/integration'
import { resolveApiBase } from './utils/apiBase'

axios.defaults.baseURL = resolveApiBase()

const app = createApp(App)
const pinia = createPinia()

app.component('ToolboxLink', ToolboxLink)
app.component('AnnouncementNavButton', AnnouncementNavButton)
app.component('SystemFooter', SystemFooter)
app.use(pinia)
app.use(ElementPlus)

const userStore = useUserStore()
watchSession(userStore)
userStore.finishLogout()
window.addEventListener('online', userStore.finishLogout)
axios.interceptors.request.use((config) => {
  config.sessionGeneration = userStore.generation
  return config
})
axios.interceptors.response.use((response) => {
  if (response.config.sessionGeneration !== userStore.generation) throw new Error('账号已切换')
  return response
}, (error) => {
  const response = error.response
  if (
    response?.config?.sessionGeneration === userStore.generation &&
    userStore.token && userStore.token === storedToken() &&
    response.config.headers.get('Authorization') === 'Bearer ' + userStore.token &&
    isCampusSessionInvalidated(response.status, response.data)
  ) userStore.invalidateCampusSession()
  return Promise.reject(error)
})
app.use(router)

router
  .isReady()
  .then(() => {
    app.mount('#app')
    reveal()
  })
  .catch(() => {})
