#!/usr/bin/env node
/**
 * 课件触控可用性巡检脚本（验收工具）。
 *
 * 用途：在真实平板视口下打开课件，检查"操作控件是否可见/可操作"，并输出可归档的 JSON 验收证据。
 * 典型场景：验证《水獭的视锥》在 1143×614 触屏设备上是否真的有虚拟摇杆、角色是否真的能移动。
 *
 * 用法：
 *   node scripts/courseware_touch_check.mjs --url http://10.50.159.62:3003/uploads/4/pkg_x/questionscope-snell-window.html \
 *        --width 1143 --height 614 --touch --out tmp/feedback-inspection/touch-check.json --screenshot tmp/x.png
 *
 * 关键开关：
 *   --touch            模拟带触摸屏的设备（navigator.maxTouchPoints > 0）
 *   --mobile           模拟移动设备（主指针为粗指针，(pointer: coarse) 命中）
 *   --fine-pointer     模拟"有触摸屏但主指针被判定为 fine"的设备（Windows 触屏本 / 桌面模式平板），
 *                      这是学生反馈"没有摇杆"的真实触发条件
 *
 * 退出码：0 = 控件可见且角色可移动；2 = 控件缺失或角色动不了（复现了学生反馈的问题）；1 = 运行异常
 */

import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    try {
      const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
      return require(path.join(root, 'playwright'));
    } catch (err) {
      console.error('未找到 playwright，请先安装：npm i -g playwright');
      process.exit(1);
    }
  }
}

function parseArgs(argv) {
  const args = {
    width: 1143, height: 614, touch: false, mobile: false, finePointer: false,
    out: '', screenshot: '', url: '', wait: 2500,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--touch') { args.touch = true; continue; }
    if (key === '--no-touch') { args.touch = false; continue; }
    if (key === '--mobile') { args.mobile = true; continue; }
    if (key === '--fine-pointer') { args.finePointer = true; continue; }
    if (key.startsWith('--')) {
      const name = key.slice(2);
      const value = argv[i + 1];
      i += 1;
      if (name === 'width' || name === 'height' || name === 'wait') args[name] = Number(value);
      else args[name] = value;
    }
  }
  return args;
}

const args = parseArgs(process.argv);
if (!args.url) {
  console.error('缺少 --url');
  process.exit(1);
}

const { chromium } = loadPlaywright();

async function main() {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({
    viewport: { width: args.width, height: args.height },
    hasTouch: args.touch,
    isMobile: args.mobile,
    deviceScaleFactor: 1,
    userAgent: args.touch
      ? 'Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
      : undefined,
  });

  if (args.finePointer) {
    // 模拟"支持触摸但主指针为 fine"的设备：pointer:coarse 不命中，any-pointer:coarse 命中
    await context.addInitScript(() => {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query) => {
        const result = original(query);
        if (typeof query === 'string' && query.includes('pointer: coarse') && !query.includes('any-pointer')) {
          return {
            matches: false, media: query, onchange: null,
            addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
          };
        }
        return result;
      };
    });
  }

  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200)); });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${String(err).slice(0, 200)}`));

  const report = {
    url: args.url,
    viewport: `${args.width}x${args.height}`,
    profile: args.finePointer ? 'touch-capable / primary pointer fine' : (args.mobile ? 'mobile' : (args.touch ? 'touch' : 'desktop')),
  };

  try {
    await page.goto(args.url, { waitUntil: 'load', timeout: 45000 });
    await page.waitForTimeout(args.wait);

    report.environment = await page.evaluate(() => ({
      pointerCoarse: window.matchMedia('(pointer: coarse)').matches,
      anyPointerCoarse: window.matchMedia('(any-pointer: coarse)').matches,
      maxTouchPoints: navigator.maxTouchPoints || 0,
      hasOnTouchStart: 'ontouchstart' in window,
    }));

    report.ui = await page.evaluate(() => {
      const style = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return { found: false, visible: false };
        const cs = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const sized = rect.width > 0 && rect.height > 0;
        return {
          found: true, display: cs.display, visibility: cs.visibility,
          width: Math.round(rect.width), height: Math.round(rect.height),
          // 祖先 display:none 时元素没有布局盒，必须靠尺寸判定，否则会把"被藏起来"误判成"可见"
          visible: cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0 && sized,
        };
      };
      return {
        bodyClass: document.body.className,
        hasTouchClass: document.body.classList.contains('touch'),
        touchUi: style('.touch-ui'),
        joy: style('.joy'),
        joyKnob: style('.joy-knob'),
        keys: style('.keys'),
      };
    });

    const start = page.locator('[data-action="start"]');
    if (await start.count()) {
      await start.first().click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(1200);
    }

    const probe = () => page.evaluate(() => {
      const qs = window.__qs;
      const knob = document.querySelector('.joy-knob');
      return {
        started: qs?.S?.started ?? null,
        x: qs?.otter?.root?.position?.x ?? null,
        y: qs?.otter?.root?.position?.y ?? null,
        z: qs?.otter?.root?.position?.z ?? null,
        knobTransform: knob ? knob.style.transform : null,
      };
    });

    const before = await probe();

    // 用 CDP 派发真实触摸事件拖动摇杆（合成 PointerEvent 不会触发 setPointerCapture）
    const cdp = await context.newCDPSession(page);
    const box = await page.locator('.joy').boundingBox();
    let during = null;
    if (box) {
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy, id: 1 }] });
      await page.waitForTimeout(80);
      for (let i = 1; i <= 10; i += 1) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx + i * 5, y: cy - i * 1.5, id: 1 }] });
        await page.waitForTimeout(30);
      }
      during = await probe();
      await page.waitForTimeout(1200);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    const after = await probe();

    const moved = Boolean(
      before && after && before.x !== null && after.x !== null &&
      (Math.abs(after.x - before.x) > 0.001 || Math.abs(after.z - before.z) > 0.001)
    );

    report.motion = { before, during, after, moved };
    const knobMoved = Boolean(during?.knobTransform) && during.knobTransform !== (before?.knobTransform || '');
    report.drag = {
      joystickFound: Boolean(box),
      knobTransformBefore: before?.knobTransform || null,
      knobTransformDuringDrag: during?.knobTransform || null,
      knobFollowedTouch: knobMoved,
    };

    if (args.screenshot) {
      fs.mkdirSync(path.dirname(args.screenshot), { recursive: true });
      await page.screenshot({ path: args.screenshot });
      report.screenshot = args.screenshot;
    }

    report.consoleErrors = consoleErrors;
    report.verdict = {
      joystickVisible: Boolean(report.ui.joy?.visible),
      keyboardHintsVisible: Boolean(report.ui.keys?.visible),
      anyControlVisible: Boolean(report.ui.joy?.visible || report.ui.keys?.visible),
      touchInputRegistered: knobMoved,
      characterMoved: moved,
    };
    report.verdict.pass = report.verdict.anyControlVisible && report.verdict.touchInputRegistered && report.verdict.characterMoved;
    if (!report.verdict.pass && !report.environment.maxTouchPoints && !report.environment.hasOnTouchStart) {
      // 纯桌面设备本来就没有触屏控件，键盘才是操作方式，不作为失败判据
      report.verdict.pass = 'not-applicable';
      report.verdict.note = '桌面设备画像：无触控能力，触屏控件不适用';
    }
  } catch (err) {
    report.error = String(err).slice(0, 400);
    report.verdict = { pass: false, error: true };
  } finally {
    await browser.close();
  }

  const text = JSON.stringify(report, null, 2);
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, text, 'utf8');
  }
  console.log(text);
  if (report.error) process.exit(1);
  process.exit(report.verdict.pass ? 0 : 2);
}

main();
