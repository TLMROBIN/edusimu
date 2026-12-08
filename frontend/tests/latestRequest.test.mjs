import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createLatestRequest } from '../src/utils/latestRequest.js'

test('an older response cannot replace the newer selection', async () => {
  const loading = { value: false }
  const error = { value: '' }
  const loader = createLatestRequest(loading, error)
  const results = []
  const succeed = value => results.push(value)
  let finishOld
  const old = loader.load(() => new Promise(resolve => { finishOld = resolve }), succeed, assert.fail, 'Failed')
  await loader.load(async () => 'new', succeed, assert.fail, 'Failed')
  finishOld('old')
  await old
  assert.deepEqual(results, ['new'])
  assert.equal(loading.value, false)
  assert.equal(error.value, '')
})

test('invalidating a request ignores its error and clears loading', async () => {
  const loading = { value: false }
  const error = { value: '' }
  const loader = createLatestRequest(loading, error)
  let failOld
  const old = loader.load(() => new Promise((_, reject) => { failOld = reject }), assert.fail, assert.fail, 'Failed')
  loader.invalidate()
  failOld(new Error('old error'))
  await old
  assert.equal(loading.value, false)
  assert.equal(error.value, '')
})
