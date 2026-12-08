// A slower response must not replace the data or status of a newer selection.
export function createLatestRequest(loading, error) {
  let sequence = 0
  return {
    invalidate() {
      sequence++
      loading.value = false
    },
    async load(request, onSuccess, onFailure, fallback) {
      const id = ++sequence
      loading.value = true
      error.value = ''
      try {
        const result = await request()
        if (id === sequence) onSuccess(result)
      } catch (requestError) {
        if (id === sequence) {
          onFailure()
          const detail = requestError?.response?.data?.detail
          error.value = typeof detail === 'string' && detail ? detail : fallback
        }
      } finally {
        if (id === sequence) loading.value = false
      }
    }
  }
}
