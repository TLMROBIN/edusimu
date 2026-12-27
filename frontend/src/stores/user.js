import {
  clearNavigation, confirmNavigationUser, isCampusSessionInvalidated, resetNavigation,
  showCampusRecovery, storedToken,
} from '../utils/integration.js'
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import axios from 'axios'

export const useUserStore = defineStore('user', () => {
  const user = ref(null)
  const token = ref(storedToken())
  const generation = ref(0)
  const campusSessionInvalidated = ref(false)

  const isLoggedIn = computed(() => !!token.value)
  const isCampusSso = computed(() => isLoggedIn.value && localStorage.getItem('edusimu_campus_sso') === '1')

  const login = async (username, password) => {
    try {
      const formData = new FormData()
      formData.append('username', username)
      formData.append('password', password)

      const response = await axios.post('/api/auth/login', formData)
      token.value = response.data.access_token
      localStorage.setItem('token', response.data.access_token)
      localStorage.removeItem('edusimu_sso')
      localStorage.removeItem('edusimu_campus_sso')
      localStorage.removeItem('edusimu_id_token_hint')

      axios.defaults.headers.common['Authorization'] = `Bearer ${token.value}`

      await fetchUser()
      return true
    } catch (error) {
      console.error('登录失败')
      return false
    }
  }

  const forget = () => {
    generation.value++
    user.value = null
    token.value = null
    delete axios.defaults.headers.common.Authorization
  }
  const invalidateCampusSession = () => {
    if (token.value && token.value === storedToken()) {
      for (const key of ['token', 'edusimu_campus_sso', 'edusimu_sso', 'edusimu_id_token_hint'])
        localStorage.removeItem(key)
    }
    clearNavigation()
    forget()
    campusSessionInvalidated.value = true
    showCampusRecovery()
  }
  const installCampus = (next) => {
    resetNavigation()
    forget()
    for (const key of ['edusimu_id_token_hint', 'edusimu_sso'])
      localStorage.removeItem(key)
    localStorage.setItem('edusimu_campus_sso', '1')
    localStorage.setItem('token', next)
    if (storedToken() !== next) throw new Error('无法安全保存登录状态')
    refreshCampusToken(next)
  }

  const refreshCampusToken = (next) => {
    token.value = next
    axios.defaults.headers.common.Authorization = 'Bearer ' + next
  }

  const fetchUser = async ({ probe = false } = {}) => {
    const expected = generation.value
    const sentToken = token.value
    try {
      const response = await axios.get('/api/auth/me', probe ? { timeout: 5000 } : undefined)
      if (expected === generation.value && token.value === storedToken()) {
        confirmNavigationUser(response.data.id)
        user.value = response.data
        return true
      }
    } catch (error) {
      if (expected === generation.value && token.value === sentToken && sentToken === storedToken()) {
        const { status, data } = error.response || {}
        if (isCampusSessionInvalidated(status, data) || (status === 401 && isCampusSso.value)) {
          invalidateCampusSession()
        } else if (!probe) {
          forget()
        }
      }
    }
    return false
  }

  const finishLogout = async () => {
    try {
      if (!localStorage.getItem('edusimu_logout_pending')) return
      await axios.post('/api/auth/logout')
      localStorage.removeItem('edusimu_logout_pending')
    } catch {
      /* Stay locked until the next online event. */
    }
  }

  const logout = async () => {
    const ssoSession = localStorage.getItem('edusimu_sso')
    const idTokenHint = localStorage.getItem('edusimu_id_token_hint') || ''
    const old = token.value
    clearNavigation()
    forget()
    localStorage.setItem('edusimu_logout_pending', '1')
    for (const key of ['token', 'edusimu_campus_sso', 'edusimu_sso', 'edusimu_id_token_hint'])
      localStorage.removeItem(key)
    try {
      await axios.post('/api/auth/logout', {}, { headers: { Authorization: 'Bearer ' + old } })
      localStorage.removeItem('edusimu_logout_pending')
    } catch {
      return false
    }
    if (ssoSession) {
      localStorage.removeItem('edusimu_sso')
      const origin = window.location.origin
      const logoutUrl = new URL('/auth/realms/school-platform/protocol/openid-connect/logout', origin)
      logoutUrl.searchParams.set('client_id', 'edusimu')
      if (idTokenHint) {
        logoutUrl.searchParams.set('id_token_hint', idTokenHint)
      }
      logoutUrl.searchParams.set(
        'post_logout_redirect_uri',
        new URL('/directory-admin/api/auth/login', origin).toString(),
      )
      window.location.href = logoutUrl.toString()
    }
    return Boolean(ssoSession)
  }

  const initAuth = () => {
    if (token.value) {
      axios.defaults.headers.common['Authorization'] = `Bearer ${token.value}`
      return fetchUser()
    }
    return Promise.resolve()
  }

  return {
    user,
    token,
    isLoggedIn,
    isCampusSso,
    campusSessionInvalidated,
    invalidateCampusSession,
    login,
    fetchUser,
    logout,
    initAuth,
    generation,
    forget,
    installCampus,
    refreshCampusToken,
    finishLogout,
  }
})
