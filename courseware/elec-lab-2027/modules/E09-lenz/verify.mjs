import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const ctx = { window: undefined, globalThis: undefined };
ctx.globalThis = ctx;
ctx.window = ctx;
ctx.ML = {};
vm.createContext(ctx);

for (const rel of [
  'core/physics.js',
  'core/math.js',
  'core/instruments/em-model.js',
  'core/paper.js'
]) {
  const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  vm.runInContext(code, ctx, { filename: rel });
}

const { em } = ctx.ML;

// 1. N 极插入 vs N 极拔出：感应电流符号必须翻转
const nInsert = em.lenzStep({ z: -0.04, v: 0.45, polarity: 'N', N: 200, Rcoil: 1000 });
const nPull = em.lenzStep({ z: -0.04, v: -0.45, polarity: 'N', N: 200, Rcoil: 1000 });
assert.ok(nInsert.I !== 0 && nPull.I !== 0, '插拔过程感应电流不得为 0');
assert.ok(nInsert.I * nPull.I < 0, `N 极插入与拔出电流符号应相反 (${nInsert.I} vs ${nPull.I})`);
assert.ok(Math.abs(nInsert.I + nPull.I) < 1e-12, '等速插拔同一位置电流大小应相等、方向相反');

// 2. N 极插入 vs S 极插入：感应电流符号必须翻转
const sInsert = em.lenzStep({ z: -0.04, v: 0.45, polarity: 'S', N: 200, Rcoil: 1000 });
assert.ok(nInsert.I * sInsert.I < 0, `N 极插入与 S 极插入电流符号应相反 (${nInsert.I} vs ${sInsert.I})`);

// 3. 静止时（无论在螺线管中心 z=0 还是外部 z=-0.04）感应电流严格为 0
const stillCenter = em.lenzStep({ z: 0, v: 0, polarity: 'N', N: 200, Rcoil: 1000 });
const stillOutside = em.lenzStep({ z: -0.04, v: 0, polarity: 'S', N: 200, Rcoil: 1000 });
assert.strictEqual(stillCenter.I, 0, '磁铁静止在螺线管中心时感应电流必须严格为 0');
assert.strictEqual(stillCenter.emf, 0, '磁铁静止在螺线管中心时感应电动势必须严格为 0');
assert.strictEqual(stillOutside.I, 0, '磁铁静止在螺线管外时感应电流必须严格为 0');

// 4. 试触保护电阻反例校验（1.5 V, 100 μA 表头，Rg = 100 Ω）
const E = 1.5, Ig = 100e-6, Rg = 100;
const iSafe = E / (20000 + Rg);
const iNoProtect = E / (0 + Rg);
assert.ok(iSafe < Ig, `串联 20 kΩ 保护电阻试触电流应小于满偏 100 μA (${(iSafe * 1e6).toFixed(1)} μA)`);
assert.ok(iNoProtect > Ig * 100, `不接保护电阻电流应严重超程 (${(iNoProtect * 1e3).toFixed(1)} mA)`);

// 5. questions.json 校验
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 5, `真题数量应 ≥ 5，当前 ${qs.length}`);
for (const q of qs) {
  assert.strictEqual(q.verified, true, `题目 ${q.id} 必须为 verified: true`);
  assert.ok(q.source && q.source.length > 0, `题目 ${q.id} 必须标注真实来源`);
  assert.ok(Array.isArray(q.parts) && q.parts.length > 0, `题目 ${q.id} 必须包含 parts`);
  for (const pt of q.parts) {
    assert.ok(['choice', 'multi', 'numeric', 'expr', 'text-choice', 'plot'].includes(pt.type), `未知题型 ${pt.type}`);
    if (pt.type === 'choice' || pt.type === 'text-choice') {
      assert.ok(pt.answer >= 0 && pt.answer < pt.options.length, `${q.id} answer 越界`);
    }
    if (pt.type === 'multi') {
      assert.ok(Array.isArray(pt.answer) && pt.answer.length > 0, `${q.id} multi answer 为空`);
    }
  }
}

console.log('E09 verify.mjs PASS: lenzStep 符号翻转/静止归零、保护电阻反例及 questions.json 校验全部通过');
