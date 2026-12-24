import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { GITHUB_REPO_META } from '../src/utils/projectMeta.js'

test('GitHub footer label includes the repository address as text', () => {
  assert.equal(GITHUB_REPO_META.label, 'GitHub: github.com/TLMROBIN/edusimu · 欢迎提交 PR 共创')
})

test('SystemFooter displays the GitHub label in a span with no navigation', () => {
  const source = readFileSync(new URL('../src/components/SystemFooter.vue', import.meta.url), 'utf8')
  assert.match(source, /<span class="system-footer__github">/)
  assert.match(source, /<span>\s*\{\{\s*GITHUB_REPO_META\.label\s*\}\}\s*<\/span>/)
  assert.doesNotMatch(source, /<a\b|\b(?:href|target|rel|onclick)\s*=|@click\b|v-on:click\b|window\.open\b|cursor\s*:\s*pointer/i)
  assert.match(source, /<svg[^>]+aria-hidden="true"/)
  assert.match(source, /font-size:\s*1[12]px/)
})
