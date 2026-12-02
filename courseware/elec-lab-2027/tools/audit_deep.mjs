#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('/Users/binyu/.local/opt/node-v22.22.2-darwin-arm64/lib/node_modules/playwright');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; frame-src 'none'";
const PORTRAIT_TARGETS = new Set(['E01', 'E05', 'E08', 'E11']);

const files = fs.readdirSync(DIST).filter(f => f.endsWith('.html')).sort();
if (!files.length) {
  console.error('dist/ 中未找到 HTML 文件');
  process.exit(1);
}

const browser = await chromium.launch({ headless: true });

async function openCourseware(context, injectedCsp) {
  const page = await context.newPage();
  await page.route('http://elec-audit.local/**', async route => {
    const url = route.request().url();
    if (url.endsWith('/wrapper')) {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head><meta charset="utf-8"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden}</style></head>
<body><iframe id="cw" sandbox="allow-scripts allow-same-origin"></iframe>
<script>
window.__submits = [];
window.addEventListener('message', function(e){
  if (e.data && e.data.type === 'EDUSIMU_QUIZ_SUBMIT') window.__submits.push(e.data);
});
</script></body></html>`
      });
      return;
    }
    await route.abort();
  });

  const errors = [];
  page.on('pageerror', err => errors.push('pageerror: ' + err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push('console.error: ' + msg.text()); });

  await page.goto('http://elec-audit.local/wrapper');
  await page.evaluate((src) => {
    document.getElementById('cw').srcdoc = src;
  }, injectedCsp);

  const frame = page.frameLocator('#cw');
  await frame.locator('.ml-head').waitFor({ timeout: 5000 });
  await page.waitForTimeout(150);
  return { page, frame, errors };
}

const summary = [];
let totalFail = 0;

for (const file of files) {
  const code = file.slice(0, 3);
  const html = fs.readFileSync(path.join(DIST, file), 'utf8');
  const injectedCsp = html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${CSP}">`);
  const issues = [];

  // 0. 静态检查 edusimu-quiz-manifest
  const manifestMatch = html.match(/<script[^>]*id="edusimu-quiz-manifest"[^>]*>([\s\S]*?)<\/script>/);
  let manifestCount = 0;
  if (!manifestMatch) {
    issues.push('缺少 #edusimu-quiz-manifest');
  } else {
    try {
      const manifest = JSON.parse(manifestMatch[1]);
      const qs = Array.isArray(manifest.questions) ? manifest.questions : [];
      manifestCount = qs.length;
      if (manifestCount === 0) issues.push('edusimu-quiz-manifest.questions 为空');
      const seen = new Set();
      const dups = [];
      const tooLong = [];
      for (const q of qs) {
        if (!q || typeof q.id !== 'string' || !q.id) {
          issues.push('edusimu-quiz-manifest 存在无效 question id');
          continue;
        }
        if (seen.has(q.id)) dups.push(q.id);
        seen.add(q.id);
        if (q.id.length > 80) tooLong.push(`${q.id}(${q.id.length})`);
      }
      if (dups.length) issues.push(`manifest ID 重复: ${dups.join(', ')}`);
      if (tooLong.length) issues.push(`manifest ID 超过 80 字符: ${tooLong.join(', ')}`);
    } catch (e) {
      issues.push('edusimu-quiz-manifest JSON 解析失败: ' + e.message);
    }
  }

  // 1016x563 主检查
  const context = await browser.newContext({ viewport: { width: 1016, height: 563 }, deviceScaleFactor: 1 });
  const { page, frame, errors } = await openCourseware(context, injectedCsp);

  // 注入 rAF 监控到 iframe window
  await page.evaluate(() => {
    const win = document.getElementById('cw').contentWindow;
    const origRAF = win.requestAnimationFrame.bind(win);
    win.__rafStats = { counting: false, scheduled: 0, callbacks: 0 };
    win.requestAnimationFrame = function (cb) {
      if (win.__rafStats.counting) win.__rafStats.scheduled++;
      return origRAF(function (ts) {
        if (win.__rafStats.counting) win.__rafStats.callbacks++;
        return cb(ts);
      });
    };
  });

  // 1. 空闲零 rAF 泄漏：切到 做·实验 静置 1.5s，统计接下来 500ms 内 rAF 回调次数
  await frame.locator('.ml-tab').nth(1).click();
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const win = document.getElementById('cw').contentWindow;
    win.__rafStats.scheduled = 0;
    win.__rafStats.callbacks = 0;
    win.__rafStats.counting = true;
  });
  await page.waitForTimeout(500);
  const rafRes = await page.evaluate(() => {
    const win = document.getElementById('cw').contentWindow;
    win.__rafStats.counting = false;
    return { scheduled: win.__rafStats.scheduled, callbacks: win.__rafStats.callbacks };
  });
  if (rafRes.callbacks > 0 || rafRes.scheduled > 0) {
    issues.push(`空闲 rAF 泄漏: 500ms 内 callbacks=${rafRes.callbacks}, scheduled=${rafRes.scheduled}`);
  }

  // 2. 交互与切页恢复：点击做·实验主要操作按钮后切去 学·原理 再切回 做·实验，检查永久 disabled 或报错
  const initialBtns = await page.evaluate(() => {
    const doc = document.getElementById('cw').contentDocument;
    return Array.from(doc.querySelectorAll('.ml-main button, .ml-main .chip')).map((b, idx) => ({
      idx,
      text: b.textContent.trim().replace(/\s+/g, ' ').slice(0, 24),
      disabled: !!b.disabled,
      visible: b.offsetParent !== null
    }));
  });

  const clickedTexts = await page.evaluate(async () => {
    const doc = document.getElementById('cw').contentDocument;
    const btns = Array.from(doc.querySelectorAll('.ml-main button, .ml-main .chip'));
    const clicked = [];
    for (const b of btns) {
      if (b.disabled || b.offsetParent === null) continue;
      const t = b.textContent.trim().replace(/\s+/g, ' ');
      if (!t || /重置|清空|归零|恢复/.test(t)) continue;
      if (clicked.length >= 6) break;
      b.click();
      clicked.push(t.slice(0, 20));
      await new Promise(r => setTimeout(r, 80));
    }
    return clicked;
  });

  await frame.locator('.ml-tab').nth(0).click();
  await page.waitForTimeout(120);
  await frame.locator('.ml-tab').nth(1).click();
  await page.waitForTimeout(500);

  const afterBtns = await page.evaluate(() => {
    const doc = document.getElementById('cw').contentDocument;
    return Array.from(doc.querySelectorAll('.ml-main button, .ml-main .chip')).map((b, idx) => ({
      idx,
      text: b.textContent.trim().replace(/\s+/g, ' ').slice(0, 24),
      disabled: !!b.disabled,
      visible: b.offsetParent !== null
    }));
  });

  const newlyDisabled = [];
  for (let i = 0; i < Math.min(initialBtns.length, afterBtns.length); i++) {
    if (!initialBtns[i].disabled && afterBtns[i].disabled && afterBtns[i].visible) {
      newlyDisabled.push(afterBtns[i].text || `#${i}`);
    }
  }
  if (newlyDisabled.length) {
    issues.push(`切页恢复后出现新增 disabled 按钮: ${newlyDisabled.join(', ')}`);
  }

  // 3. Reverse 反推与复现按钮：切到 诊·误差，对每个 reverse 案例点击选项并提交，点击 去实验台复现
  await frame.locator('.ml-tab').nth(2).click();
  await page.waitForTimeout(150);
  const revTotal = await frame.locator('section.rev-card').count();
  let revReplayed = 0;
  for (let i = 0; i < revTotal; i++) {
    const card = frame.locator('section.rev-card').nth(i);
    const firstOpt = card.locator('.pp-opts button.opt').first();
    if (await firstOpt.count()) await firstOpt.click();
    const subBtn = card.locator('.pq-actions button.btn.primary').first();
    if (await subBtn.count()) await subBtn.click();
    await page.waitForTimeout(100);

    const replayBtn = card.locator('.rev-out .try-actions button', { hasText: '去实验台复现' });
    if (await replayBtn.count()) {
      await replayBtn.click();
      await page.waitForTimeout(150);
      const onBench = await page.evaluate(() => {
        const doc = document.getElementById('cw').contentDocument;
        const tabs = doc.querySelectorAll('.ml-tab');
        return tabs[1] && (tabs[1].classList.contains('on') || tabs[1].getAttribute('aria-selected') === 'true');
      });
      if (!onBench) {
        issues.push(`Reverse #${i + 1} 点击“去实验台复现”后未切回做·实验`);
      } else {
        revReplayed++;
      }
      // 切回 诊·误差 继续下一个
      await frame.locator('.ml-tab').nth(2).click();
      await page.waitForTimeout(100);
    } else {
      issues.push(`Reverse #${i + 1} 提交后未出现“去实验台复现”按钮`);
    }
  }

  // 5a. 也在 练·真题 提交第一题（逐个小题作答），确保真题上报也被检验
  await frame.locator('.ml-tab').nth(3).click();
  await page.waitForTimeout(120);
  await page.evaluate(async () => {
    const doc = document.getElementById('cw').contentDocument;
    const firstQ = doc.querySelector('.pq');
    if (firstQ) {
      const parts = firstQ.querySelectorAll('.pp');
      if (parts.length) {
        parts.forEach(p => {
          const opt = p.querySelector('.opt, button.chip, .tok');
          if (opt) opt.click();
          const blank = p.querySelector('.blank');
          if (blank) {
            blank.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
          }
          const inp = p.querySelector('input');
          if (inp) { inp.value = '1'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
        });
      } else {
        const firstOpt = firstQ.querySelector('.opt, input, button.chip');
        if (firstOpt) firstOpt.click();
      }
      const subBtn = firstQ.querySelector('.pq-actions .btn.primary');
      if (subBtn) subBtn.click();
    }
    await new Promise(r => setTimeout(r, 100));
  });

  // 5b. 校验所有 EDUSIMU_QUIZ_SUBMIT 载荷格式
  const submits = await page.evaluate(() => window.__submits);
  if (!submits.length) {
    issues.push('未捕获到任何 EDUSIMU_QUIZ_SUBMIT 载荷');
  } else {
    for (let i = 0; i < submits.length; i++) {
      const s = submits[i];
      const bad = [];
      if (s.type !== 'EDUSIMU_QUIZ_SUBMIT') bad.push(`type=${s.type}`);
      if (s.version !== 1) bad.push(`version=${s.version}`);
      if (typeof s.questionId !== 'string' || !s.questionId || s.questionId.length > 80) {
        bad.push(`questionId=${JSON.stringify(s.questionId)}`);
      }
      if (typeof s.answer !== 'string' || !s.answer.length) {
        bad.push(`answer=${JSON.stringify(s.answer)}`);
      } else if (Buffer.byteLength(s.answer, 'utf8') > 1024) {
        bad.push(`answerBytes=${Buffer.byteLength(s.answer, 'utf8')}`);
      }
      if (typeof s.isCorrect !== 'boolean') bad.push(`isCorrect=${typeof s.isCorrect}`);
      if (bad.length) issues.push(`EDUSIMU_QUIZ_SUBMIT[${i}] 格式异常: ${bad.join(', ')}`);
    }
  }

  if (errors.length) issues.push(...errors);
  await context.close();

  // 4. 768x1024 竖屏抽检（E01, E05, E08, E11）
  let portraitInfo = 'skip';
  if (PORTRAIT_TARGETS.has(code)) {
    const pCtx = await browser.newContext({ viewport: { width: 768, height: 1024 }, deviceScaleFactor: 1 });
    const { page: pPage, frame: pFrame, errors: pErrs } = await openCourseware(pCtx, injectedCsp);
    const pOverflows = [];
    for (let t = 0; t < 4; t++) {
      await pFrame.locator('.ml-tab').nth(t).click();
      await pPage.waitForTimeout(150);
      const ov = await pPage.evaluate(() => {
        const doc = document.getElementById('cw').contentDocument;
        const main = doc.querySelector('.ml-main');
        return {
          docSW: doc.documentElement.scrollWidth,
          docCW: doc.documentElement.clientWidth,
          mainSW: main ? main.scrollWidth : 0,
          mainCW: main ? main.clientWidth : 0
        };
      });
      if (ov.docSW > ov.docCW + 2 || (ov.mainCW > 0 && ov.mainSW > ov.mainCW + 2)) {
        pOverflows.push(`tab${t}(doc:${ov.docSW}/${ov.docCW}, main:${ov.mainSW}/${ov.mainCW})`);
      }
    }
    if (pOverflows.length) {
      issues.push(`768×1024 竖屏横向溢出: ${pOverflows.join(', ')}`);
      portraitInfo = 'FAIL';
    } else {
      portraitInfo = 'PASS';
    }
    if (pErrs.length) issues.push(...pErrs.map(e => '[768x1024] ' + e));
    await pCtx.close();
  }

  if (issues.length) {
    totalFail++;
    console.log(`[${code}] ✕ FAIL | rAF=${rafRes.callbacks}/${rafRes.scheduled} | rev=${revReplayed}/${revTotal} | submits=${submits.length} | manifest=${manifestCount} | 768=${portraitInfo}`);
    for (const iss of issues) console.log('   - ' + iss);
  } else {
    console.log(`[${code}] ✓ PASS | rAF=${rafRes.callbacks}/${rafRes.scheduled} | clicked=${clickedTexts.length} | rev=${revReplayed}/${revTotal} | submits=${submits.length} | manifest=${manifestCount} | 768=${portraitInfo}`);
  }
  summary.push({ code, pass: issues.length === 0, raf: rafRes, revReplayed, revTotal, submits: submits.length, manifestCount, portraitInfo, issues });
}

await browser.close();
console.log(`\n总计: ${files.length - totalFail}/${files.length} 通过`);
if (totalFail > 0) process.exit(1);
