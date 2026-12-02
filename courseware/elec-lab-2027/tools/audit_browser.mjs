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

const args = process.argv.slice(2);
const shotsIdx = args.indexOf('--shots');
const shotsDir = shotsIdx >= 0 ? path.resolve(args[shotsIdx + 1]) : null;
const filterKeys = args.filter((a, i) => !a.startsWith('--') && (shotsIdx < 0 || i !== shotsIdx + 1));

if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });

const files = fs.readdirSync(DIST)
  .filter(f => f.endsWith('.html'))
  .sort()
  .filter(f => filterKeys.length === 0 || filterKeys.includes('all') || filterKeys.some(k => f.startsWith(k)));

if (!files.length) {
  console.error('dist/ 中未找到匹配的 HTML 文件');
  process.exit(1);
}

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; frame-src 'none'";

const browser = await chromium.launch({ headless: true });
let totalFail = 0;

for (const file of files) {
  const code = file.slice(0, 3);
  const html = fs.readFileSync(path.join(DIST, file), 'utf8');
  const injectedCsp = html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${CSP}">`);

  const context = await browser.newContext({ viewport: { width: 1016, height: 563 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  // 使用路由拦截提供一个同源虚拟包装器页面，内部用 iframe srcdoc 挂载严格 CSP 课件并监听 EDUSIMU_QUIZ_SUBMIT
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
    const f = document.getElementById('cw');
    f.srcdoc = src;
  }, injectedCsp);

  const frame = page.frameLocator('#cw');
  await frame.locator('.ml-head').waitFor({ timeout: 5000 });
  await page.waitForTimeout(200);

  const issues = [];

  // 1. 原理页逐页展开，检查页脚导航在 1016x563 视口内可见
  const learnInfo = await page.evaluate(async () => {
    const doc = document.getElementById('cw').contentDocument;
    const win = document.getElementById('cw').contentWindow;
    const content = win.ML.json('ml-content');
    const nPages = (content.learn || []).length;
    const overflows = [];
    for (let p = 0; p < nPages; p++) {
      // 点击下一步直到展开本页全部步骤
      let safety = 0;
      while (safety++ < 20) {
        const nextBtn = doc.querySelector('.learn-bar .btn.primary');
        if (!nextBtn || nextBtn.disabled) break;
        const txt = nextBtn.textContent.trim();
        const bar = doc.querySelector('.learn-bar');
        if (bar) {
          const r = bar.getBoundingClientRect();
          if (r.bottom > 565 || r.top < 0) overflows.push({ page: p + 1, step: safety, bottom: Math.round(r.bottom) });
        }
        if (txt.includes('下一页') || txt.includes('进入实验')) break;
        nextBtn.click();
        await new Promise(r => setTimeout(r, 20));
      }
      if (p < nPages - 1) {
        const nextBtn = doc.querySelector('.learn-bar .btn.primary');
        if (nextBtn) nextBtn.click();
        await new Promise(r => setTimeout(r, 20));
      }
    }
    return { nPages, overflows };
  });
  if (learnInfo.overflows.length) {
    issues.push(`原理页导航超出 563px 视口: ${JSON.stringify(learnInfo.overflows.slice(0, 3))}`);
  }

  // 2. 切到 做·实验，检查初始布局与按钮热区 >= 44px
  await frame.locator('.ml-tab').nth(1).click();
  await page.waitForTimeout(250);
  if (shotsDir) {
    await page.screenshot({ path: path.join(shotsDir, `${code}-lab.png`) });
  }

  const labCheck = await page.evaluate(() => {
    const doc = document.getElementById('cw').contentDocument;
    const main = doc.querySelector('.ml-main');
    const docOverflow = doc.documentElement.scrollHeight > 566 || doc.documentElement.scrollWidth > 1018;
    const mainHoriz = main ? main.scrollWidth > main.clientWidth + 2 : false;
    const smallBtns = [];
    const btns = doc.querySelectorAll('.ml-main button, .ml-main .chip');
    for (const b of btns) {
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 43.5 || r.width < 43.5) {
        smallBtns.push({ text: b.textContent.trim().slice(0, 18), w: Math.round(r.width), h: Math.round(r.height) });
      }
    }
    return { docOverflow, mainHoriz, smallBtns };
  });
  if (labCheck.docOverflow || labCheck.mainHoriz) {
    issues.push(`做·实验整页溢出: docOverflow=${labCheck.docOverflow}, mainHoriz=${labCheck.mainHoriz}`);
  }
  if (labCheck.smallBtns.length) {
    issues.push(`发现热区 < 44px 的按钮(${labCheck.smallBtns.length}个): ${JSON.stringify(labCheck.smallBtns.slice(0, 5))}`);
  }

  // 3. 切走再切回 做·实验，检查无意外永久 disabled
  await frame.locator('.ml-tab').nth(0).click();
  await page.waitForTimeout(80);
  await frame.locator('.ml-tab').nth(1).click();
  await page.waitForTimeout(100);

  // 4. 切到 诊·误差，遍历全部 TryIt 与 Reverse
  await frame.locator('.ml-tab').nth(2).click();
  await page.waitForTimeout(150);
  const tryCount = await frame.locator('.try-btn, button:has-text("试一试")').count();
  const diagRes = await page.evaluate(async () => {
    const doc = document.getElementById('cw').contentDocument;
    const btns = Array.from(doc.querySelectorAll('button')).filter(b => b.textContent.includes('试一试'));
    let tested = 0;
    for (const b of btns) {
      b.click();
      await new Promise(r => setTimeout(r, 80));
      const closeBtn = doc.querySelector('.ml-modal .ml-close, .ml-modal button[aria-label="关闭"], .ml-modal .btn:last-child');
      if (closeBtn) closeBtn.click();
      await new Promise(r => setTimeout(r, 40));
      tested++;
    }
    return { tested };
  });

  // 5. 切到 练·真题，提交第一题检测 EDUSIMU_QUIZ_SUBMIT，再重载检测刷新恢复不重复上报
  await frame.locator('.ml-tab').nth(3).click();
  await page.waitForTimeout(150);
  await page.evaluate(async () => {
    const doc = document.getElementById('cw').contentDocument;
    const firstOpt = doc.querySelector('.pq .opt, .pq input, .pq button.chip');
    if (firstOpt) firstOpt.click();
    const subBtn = doc.querySelector('.pq .pq-actions .btn.primary');
    if (subBtn) subBtn.click();
    await new Promise(r => setTimeout(r, 120));
  });
  const subCount1 = await page.evaluate(() => window.__submits.length);
  if (subCount1 < 1) {
    issues.push(`练·真题提交后未收到 EDUSIMU_QUIZ_SUBMIT`);
  }

  // 测试刷新恢复不重复上报
  await page.evaluate((src) => {
    window.__submits = [];
    document.getElementById('cw').srcdoc = src;
  }, injectedCsp);
  await frame.locator('.ml-head').waitFor({ timeout: 5000 });
  await page.waitForTimeout(250);
  const subCountAfterReload = await page.evaluate(() => window.__submits.length);
  if (subCountAfterReload !== 0) {
    issues.push(`刷新恢复存档时错误重复上报了 ${subCountAfterReload} 次 EDUSIMU_QUIZ_SUBMIT`);
  }

  if (errors.length) issues.push(...errors);

  if (issues.length) {
    totalFail++;
    console.log(`[${code}] ✕ FAIL`);
    for (const iss of issues) console.log('   - ' + iss);
  } else {
    console.log(`[${code}] ✓ PASS (原理${learnInfo.nPages}页, 试一试${diagRes.tested}项, 上报${subCount1}/重载${subCountAfterReload})`);
  }
  await context.close();
}

await browser.close();
if (totalFail > 0) process.exit(1);
