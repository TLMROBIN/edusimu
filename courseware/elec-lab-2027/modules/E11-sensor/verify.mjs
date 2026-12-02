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

const { em, expr } = ctx.ML;

// 1. NTC 热敏电阻阻温单调递减校验
const r10 = em.ntcResistance(10, 5000, 3450);
const r25 = em.ntcResistance(25, 5000, 3450);
const r60 = em.ntcResistance(60, 5000, 3450);
const r90 = em.ntcResistance(90, 5000, 3450);
assert.ok(Math.abs(r25 - 5000) < 1e-6, `25°C 时 NTC 阻值应为 5000 Ω, 实测 ${r25}`);
assert.ok(r10 > r25 && r25 > r60 && r60 > r90, `NTC 阻值应随温度升高严格单调递减: ${r10} > ${r25} > ${r60} > ${r90}`);

// 2. LDR 光敏电阻阻光单调递减校验
const l5 = em.ldrResistance(5);
const l10 = em.ldrResistance(10);
const l50 = em.ldrResistance(50);
const l200 = em.ldrResistance(200);
assert.ok(l5 > l10 && l10 > l50 && l50 > l200, `LDR 阻值应随照度增大严格单调递减: ${l5} > ${l10} > ${l50} > ${l200}`);

// 3. 上臂 vs 下臂分压单调性校验（NTC 温度升高）
const topLow = em.sensorDivider({ E: 6.0, Rs: r10, R0: 1500, pos: 'top', U_th: 3.0 });
const topHigh = em.sensorDivider({ E: 6.0, Rs: r90, R0: 1500, pos: 'top', U_th: 3.0 });
assert.ok(topHigh.U_out > topLow.U_out, `NTC 接上臂时，升温应使 Uout 增大 (${topLow.U_out.toFixed(2)} -> ${topHigh.U_out.toFixed(2)})`);
assert.ok(!topLow.triggered && topHigh.triggered, 'NTC 上臂应实现低温待机、高温报警');

const botLow = em.sensorDivider({ E: 6.0, Rs: r10, R0: 5000, pos: 'bottom', U_th: 3.0 });
const botHigh = em.sensorDivider({ E: 6.0, Rs: r90, R0: 5000, pos: 'bottom', U_th: 3.0 });
assert.ok(botLow.U_out > botHigh.U_out, `NTC 接下臂时，升温应使 Uout 减小 (${botLow.U_out.toFixed(2)} -> ${botHigh.U_out.toFixed(2)})`);

// 4. 阈值调节方向反例校验：光控路灯（下臂 LDR）欲“天更黑才亮灯”，R0 须调大
const ldrDarkBiggerR0 = em.sensorDivider({ E: 6.0, Rs: l5, R0: 22000, pos: 'bottom', U_th: 3.0 });
const ldrBrightBiggerR0 = em.sensorDivider({ E: 6.0, Rs: l10, R0: 22000, pos: 'bottom', U_th: 3.0 });
assert.ok(ldrDarkBiggerR0.triggered && !ldrBrightBiggerR0.triggered, '调大 R0 至 22kΩ 可使路灯在 10 lx 不亮、5 lx 更黑时才亮');

const ldrWrongSmallerR0 = em.sensorDivider({ E: 6.0, Rs: l50, R0: 3000, pos: 'bottom', U_th: 3.0 });
assert.ok(ldrWrongSmallerR0.triggered, `反例：把 R0 误调小至 3000 Ω 时，傍晚 50 lx 就会提前亮灯 (Uout=${ldrWrongSmallerR0.U_out.toFixed(2)}V)`);

// 5. 继电器线圈并联内阻负载效应校验（E3）
const r65 = em.ntcResistance(65, 5000, 3450);
const ideal65 = em.sensorDivider({ E: 6.0, Rs: r65, R0: 1500, Rcoil: Infinity, pos: 'top', U_th: 3.0 });
const loaded65 = em.sensorDivider({ E: 6.0, Rs: r65, R0: 1500, Rcoil: 2000, pos: 'top', U_th: 3.0 });
assert.ok(ideal65.triggered && !loaded65.triggered && loaded65.U_out < ideal65.U_out,
  `继电器线圈 2000 Ω 并联应拉低输出电压导致 65°C 不触发 (${ideal65.U_out.toFixed(2)}V -> ${loaded65.U_out.toFixed(2)}V)`);

// 6. questions.json 校验
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 5, `questions.json 至少包含 5 道真题，实测 ${qs.length}`);
for (const q of qs) {
  assert.strictEqual(q.verified, true, `题目 ${q.id} 必须为 verified: true`);
  for (const pt of q.parts) {
    if (pt.type === 'expr') {
      const vars = Object.keys(pt.vars);
      assert.ok(expr.equal(pt.answer, 'E*R_T/(R_T+R_0)', vars), 'Q4 expr 应与 E*R_T/(R_T+R_0) 等价');
      assert.ok(!expr.equal('R_0*E/(R_T+R_0)', pt.answer, vars), 'Q4 expr 不应与 R0 分压等价');
    }
  }
}

console.log('E11 verify.mjs PASS: NTC/LDR特性、上下臂单调性、阈值调节方向反例、继电器负载及真题全部通过');
