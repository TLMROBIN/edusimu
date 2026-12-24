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
import { resolveApiBase } from './utils/apiBase'

axios.defaults.baseURL = resolveApiBase()

const app = createApp(App)
const pinia = createPinia()

app.component('ToolboxLink', ToolboxLink)
app.component('AnnouncementNavButton', AnnouncementNavButton)
app.component('SystemFooter', SystemFooter)
app.use(pinia)
app.use(router)
app.use(ElementPlus)

const userStore = useUserStore()
userStore.initAuth()

app.mount('#app')
