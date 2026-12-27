import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileTemplate, parse } from '@vue/compiler-sfc'
import * as Vue from 'vue'
import { createSSRApp, defineComponent } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { INTEGRATION_TRIAL_NOTICE, hasPhysicsLinksVisible } from '../src/utils/integration.js'

const physicsLinksPath = new URL('../src/components/PhysicsLinks.vue', import.meta.url)
const playerPath = new URL('../src/views/AnimationPlayer.vue', import.meta.url)

function compilePhysicsLinksRender() {
  const source = readFileSync(physicsLinksPath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: 'PhysicsLinks.vue' })
  assert.deepEqual(errors, [])
  const compiled = compileTemplate({
    source: descriptor.template.content,
    filename: 'PhysicsLinks.vue',
    id: 'physics-links-test',
    compilerOptions: { mode: 'function' },
  })
  assert.deepEqual(compiled.errors, [])
  return { descriptor, render: new Function('Vue', compiled.code)(Vue) }
}

async function renderPhysicsLinks(state) {
  const { render } = compilePhysicsLinksRender()
  const component = defineComponent({
    setup() {
      const visible = hasPhysicsLinksVisible(state)
      return {
        INTEGRATION_TRIAL_NOTICE,
        visible,
        back: state.back || null,
        cards: state.cards || [],
        config: state.config || {},
        animation: state.animation || { integration: { quizzes: [] } },
        parameters: state.parameters || {},
        expanded: Boolean(state.expanded),
        busy: false,
        quiz: '',
        withParameters: false,
        error: '',
        goBack() {},
        ask() {},
        open() {},
        savePreference() {},
      }
    },
    render,
  })
  return renderToString(createSSRApp(component))
}

test('INTEGRATION_TRIAL_NOTICE exposes the restrained trial badge and copy', () => {
  assert.equal(INTEGRATION_TRIAL_NOTICE.badge, '试行版')
  assert.equal(
    INTEGRATION_TRIAL_NOTICE.text,
    '新功能刚上线，可能还不稳定，如遇异常可返回原入口或反馈。',
  )
  assert.equal(Object.isFrozen(INTEGRATION_TRIAL_NOTICE), true)
})

test('hasPhysicsLinksVisible is false for ordinary playback and true when any interop entry is active', () => {
  assert.equal(hasPhysicsLinksVisible(), false)
  assert.equal(hasPhysicsLinksVisible({ back: null, cards: [], config: {} }), false)
  assert.equal(
    hasPhysicsLinksVisible({ back: null, cards: [], config: { enabled: false, ask: false } }),
    false,
  )
  assert.equal(
    hasPhysicsLinksVisible({ back: { title: '返回练习' }, cards: [], config: {} }),
    true,
  )
  assert.equal(
    hasPhysicsLinksVisible({ back: null, cards: [{ question_id: 'q1' }], config: {} }),
    true,
  )
  assert.equal(
    hasPhysicsLinksVisible({ back: null, cards: [], config: { enabled: true, ask: true } }),
    true,
  )
})

test('PhysicsLinks renders trial notice only when interop controls are visible', async () => {
  const hiddenHtml = await renderPhysicsLinks({ back: null, cards: [], config: {} })
  assert.equal(hiddenHtml, '<!--v-if-->')
  assert.equal(hiddenHtml.includes('physics-links'), false)
  assert.equal(hiddenHtml.includes(INTEGRATION_TRIAL_NOTICE.badge), false)
  assert.equal(hiddenHtml.includes(INTEGRATION_TRIAL_NOTICE.text), false)

  for (const scenario of [
    { back: { title: '返回练习' }, cards: [], config: {} },
    {
      back: null,
      cards: [{ question_id: 'q1', version: 1, child_label: 'A', preview: '受力分析' }],
      config: {},
    },
    { back: null, cards: [], config: { enabled: true, ask: true } },
  ]) {
    const html = await renderPhysicsLinks(scenario)
    assert.match(html, /class="physics-links"/)
    assert.match(html, /class="trial-notice"[^>]*role="note"/)
    assert.match(html, /<span class="trial-badge">试行版<\/span>/)
    assert.match(
      html,
      /<span class="trial-text">新功能刚上线，可能还不稳定，如遇异常可返回原入口或反馈。<\/span>/,
    )
  }
})

test('PhysicsLinks styles reuse design tokens and stay Chrome 83 compatible', () => {
  const { descriptor } = compilePhysicsLinksRender()
  const css = descriptor.styles.map((style) => style.content).join('\n')
  assert.match(css, /var\(--app-bg/)
  assert.match(css, /var\(--app-bg-strong/)
  assert.match(css, /var\(--app-border/)
  assert.match(css, /var\(--app-text-muted/)
  assert.doesNotMatch(css, /\bgap\s*:/)
  assert.doesNotMatch(css, /:has\(|color-mix\(|@layer\b|100dvh/)
})

test('AnimationPlayer keeps PhysicsLinks gated to non-teachers and non-presentation mode', () => {
  const source = readFileSync(playerPath, 'utf8')
  assert.match(
    source,
    /<PhysicsLinks\s+v-if="animation && !isTeacher"\s+v-show="!isPresentationMode"/,
  )
})
