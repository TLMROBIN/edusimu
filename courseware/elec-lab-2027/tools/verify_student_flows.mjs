// Run against the built offline lessons with Playwright available (locally or via NODE_PATH).
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const dist = new URL('../dist/', import.meta.url);
const files = await readdir(dist);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1016, height: 563 } });
page.setDefaultTimeout(4000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const button = name => page.getByRole('button', { name, exact: true });
const click = name => button(name).click();
const read = () => page.locator('.bench-side').innerText();
const chart = () => page.evaluate(() => window.observedSeries);
async function open(code) {
  const file = files.find(name => name.startsWith(code + '-'));
  await page.goto(new URL(file, dist).href);
  await page.evaluate(() => {
    const set = ML.Chart.prototype.set;
    ML.Chart.prototype.set = function (series, notes) {
      window.observedSeries = series;
      return set.call(this, series, notes);
    };
  });
  await page.getByRole('tab', { name: /做·实验/ }).click();
}
async function metersAndCircuits() {
  await open('E00'); await click('电阻箱'); await click('3608 Ω');
  for (const digit of '3608') await click(digit);
  await click('判分'); await click('判分');
  assert.match(await read(), /连对 1 次/);

  await open('E01'); await click('2000 Ω (大)'); await click('内接法');
  const banner = page.locator('.bench-banner');
  await click('试触法对比'); assert.equal(await banner.isVisible(), false);
  await click('开关：断开'); await click('试触法对比');
  assert.equal(await banner.isVisible(), false);
  await click('+'); await click('试触法对比');
  assert.match(await banner.innerText(), /推荐采用内接法/);
  assert.match(await read(), /电流表 I：0\.\d+ mA/);
  await click('+'); assert.equal(await banner.isVisible(), false);

  await open('E03'); await click('压半偏');
  assert.match(await read(), /待调至半偏/);
  await click('一键调准'); assert.match(await read(), /测得 R测：3050 Ω/);
  await click('+25'); assert.match(await read(), /待调至半偏/);
  await click('伏伏·安安'); assert.match(await read(), /算得 Rx：1500.0 Ω/);
  await click('安安法 (A-A)'); assert.match(await read(), /算得 Rx：40.0 Ω/);

  await open('E04'); await click('② 校准台'); await click('开关：断开');
  await page.locator('.side-row').filter({ hasText: '滑片 x' }).getByRole('button', { name: '+', exact: true }).click();
  const state = await read();
  const ref = Number(state.match(/标准表：([\d.]+) V/)[1]);
  const converted = Number(state.match(/改装示数：([\d.]+) V/)[1]);
  assert.ok(ref > 0); assert.equal(converted, ref);
  assert.ok((await chart()).some(s => s.label.includes('预测线') && s.connect));

  await open('E07'); await click('短接欧姆调零'); await click('2. 测二极管');
  await click('黑→A 红→B'); assert.match(await read(), /未欧姆调零/);
  await click('短接欧姆调零'); await click('黑→A 红→B');
  assert.match(await read(), /正向导通/);
  await click('黑→B 红→A'); assert.match(await read(), /反向截止/);
}
async function wire() {
  await open('E02');
  assert.match(await read(), /长度 L：待测/);
  await click('+0.012 mm');
  const d = page.getByRole('textbox');
  await d.fill('0.412');
  await click('记录当前位置直径');
  assert.match(await read(), /均值 d：待测/);
  for (const diameter of ['0.401', '0.402', '0.398']) {
    await d.fill(diameter); await click('记录当前位置直径');
  }
  assert.match(await read(), /处1\(0.401\)/);
  await click('下一步：测长度'); await click('2.00 cm');
  await d.fill('52.00'); await click('记录长度 L');
  assert.match(await read(), /长度 L：待测/);
  await d.fill('50.00'); await click('记录长度 L');
  await click('下一步：伏安法'); await click('查看当前接线图');
  assert.equal(await button('返回仪表台').getAttribute('aria-pressed'), 'true');
  assert.match(await read(), /长度 L：50.00 cm/);
  await click('返回仪表台'); await click('开关：断开');
  await page.evaluate(() => {
    const draw = ML.metersView.drawAnalogMeter;
    window.drawnMeters = {};
    ML.metersView.drawAnalogMeter = function (ctx, options) {
      window.drawnMeters[options.rangeKey] = options.value;
      draw(ctx, options);
    };
  });
  for (let i = 0; i < 4; i++) {
    await click('+'); await click('采集 (I, U)');
    if (i === 0) await click('采集 (I, U)');
  }
  const pts = (await chart()).find(s => s.label.includes('实测')).pts;
  assert.equal(pts.length, 4);
  const meters = await page.evaluate(() => window.drawnMeters);
  assert.ok(meters.V3 > 0 && meters['A0.6'] > 0);
  assert.match(await read(), /ρ测 = 1\.\d+×10⁻⁶/);
  await click('开关：闭合'); await click('限流式');
  assert.doesNotMatch(await read(), /ρ测 = [0-9]/);
}
async function emf() {
  await open('E05');
  assert.match(await read(), /截距 E测：待采两点/);
  await click('开关：断开'); await click('记录数据点'); await click('记录数据点');
  assert.match(await read(), /已采点数：1 组/);
  for (let i = 0; i < 4; i++) await click('+');
  await click('记录数据点');
  assert.match(await read(), /截距 E测：1\.499 V/);
  await page.reload();
  assert.match(await read(), /已采点数：2 组/);
  await click('清空数据');
  assert.match(await read(), /截距 E测：待采两点/);

  await open('E06');
  await click('记录本组数据');
  assert.match(await read(), /拟合 E测：待采两点/);
  await click('开关：断开'); await click('记录本组数据'); await click('记录本组数据');
  await click('+'); await click('记录本组数据');
  assert.match(await read(), /拟合 E测：1\.50 V/);
  assert.match(await read(), /拟合 r测：1\.20 Ω/);
  await click('R - 1/I 直线');
  assert.match(await read(), /拟合 r测：1\.20 Ω/);
  assert.equal((await chart()).find(s => s.label.includes('实测')).pts.length, 2);
}
async function rc() {
  await open('E08');
  const fits = () => page.locator('.grid-bar').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight);
  assert.ok(await fits(), '横屏须能看到方格估算结果');
  await click('500 Ω'); await click('1000 μF'); await click('接2(放电)');
  assert.ok(await page.locator('[data-s=open]').evaluate(el => el.classList.contains('on')));
  await click('接1(充电)');
  await page.waitForFunction(() => /接 1/.test(document.querySelector('.steps .ok')?.innerText || ''));
  await click('接2(放电)');
  assert.match(await read(), /回路电流 I：−|-\d+\.\d+ mA/);
  await page.waitForFunction(() => document.querySelectorAll('.steps li.ok').length >= 2);
  await page.waitForFunction(() => !document.querySelector('.grid-bar').innerText.includes('记录中'));
  await click('自动数方格');
  const stats = await page.locator('.grid-bar').innerText();
  const estimate = Number(stats.match(/C ≈\s*(\d+)/)[1]);
  assert.ok(Math.abs(estimate - 1000) < 120, stats);
  await click('放大图表'); assert.ok(await fits()); await click('恢复同屏');
  await click('断开'); await click('4700 μF');
  assert.match(await read(), /极板电量 Q：0\.00 mC/);
  assert.doesNotMatch(await page.locator('.grid-bar').innerText(), /已选/);
  const stage = await page.locator('.bench-stage').boundingBox();
  await page.mouse.move(stage.x + stage.width * 0.85, stage.y + stage.height / 2);
  await page.mouse.down(); await page.locator('.ml-mag:visible').waitFor(); await page.mouse.up();
  await click('自由模式'); await click('1000 μF'); await click('极性反接'); await click('接1(充电)');
  const voltage = () => Number(document.querySelector('.readout-box b').textContent.split(' ')[0]);
  await page.waitForFunction(() => parseFloat(document.querySelector('.readout-box b').textContent) > 1);
  assert.match(await read(), /时间常数 τ：0.26 s/);
  await click('断开');
  const held = await page.evaluate(voltage);
  await page.waitForFunction(v => parseFloat(document.querySelector('.readout-box b').textContent) < v / 2, held);
  assert.match(await read(), /回路电流 I：\+0.00 mA/);
  await click('自动数方格');
  assert.match(await page.locator('.grid-bar').innerText(), /不能用回路电量直接计算电容/);
}
async function induction() {
  await open('E09');
  await click('试触左(+)柱'); await click('2.条形磁铁'); await click('快速插入');
  await page.waitForFunction(() => document.querySelector('.bench-side').innerText.includes('上次运动峰值'));
  assert.match(await read(), /上次运动峰值 -[\d.]+ μA，磁通量大小增加.*感应磁场向上/);
  await click('快速拔出');
  await page.waitForFunction(() => /上次运动峰值 [\d.]+ μA，磁通量大小减少/.test(document.querySelector('.bench-side').innerText));
  await click('3.原副线圈'); await click('闭合开关 S'); await click('滑片左移(R↓)'); await click('滑片左移(R↓)');
  await page.waitForFunction(() => document.querySelector('.bench-side').innerText.includes('瞬态电流：0.0 μA'));
  await click('滑片左移(R↓)'); assert.match(await read(), /瞬态电流：0\.0 μA/);
}
async function transformerAndSensor() {
  await open('E10');
  assert.match(await read(), /原线圈 U₁：0\.0 V/);
  await click('电源：断开'); await click('记录本组数据'); await click('记录本组数据');
  assert.match(await read(), /已记录数据（1 组）/);
  await click('电源：闭合'); await click('理想(k=1)'); await click('电源：断开');
  assert.match(await read(), /多用电表 U₂：12\.00 V/);
  assert.equal((await chart())[0].connect, true);
  await open('E11');
  await click('光控路灯 (LDR)'); await click('等效替代标定');
  const out = () => page.locator('.readout-item').filter({ hasText: '输出 U' }).innerText();
  const before = await out();
  await click('更亮'); assert.equal(await out(), before);
  const curve = (await chart())[0];
  assert.equal(curve.connect, true);
  assert.ok(curve.pts.every(p => p[1] === curve.pts[0][1]));
}
try {
  for (const test of [metersAndCircuits, wire, emf, rc, induction, transformerAndSensor]) {
    await test();
    assert.deepEqual(errors, []);
    console.log('PASS', test.name);
  }
} finally {
  await browser.close();
}
