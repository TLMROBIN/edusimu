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
  'core/instruments/circuit-solver.js',
  'core/paper.js'
]) {
  const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  vm.runInContext(code, ctx, { filename: rel });
}

const { circuit } = ctx.ML;

// 1. 改装电压表公式与 MNA 求解校验
// 1 mA, 180 Ω -> 3 V: R = 3 / 0.001 - 180 = 2820 Ω
const R_v3 = 3.0 / 0.001 - 180;
assert.equal(R_v3, 2820);
const sV3 = circuit.solve({
  nodes: 3, ground: 0,
  components: [
    { type: 'V', id: 'E', p: 1, n: 0, E: 3.0, r: 0 },
    { type: 'R', id: 'G', a: 1, b: 2, R: 180 },
    { type: 'R', id: 'R', a: 2, b: 0, R: R_v3 }
  ]
});
assert.ok(sV3.ok && Math.abs(sV3.branchI.G - 0.001) < 1e-9, '3V 改装电压表满偏电流应为 1.000 mA');

// 海南真题参数：100 μA, 1998 Ω -> 2 V: R = 18002 Ω
const R_v2 = 2.0 / 0.0001 - 1998;
assert.equal(R_v2, 18002);

// 2. 改装电流表公式与 MNA 求解校验
// 济南模拟：1 mA, 180 Ω -> 10 mA: R = (0.001 * 180) / (0.01 - 0.001) = 20 Ω
const R_a10 = (0.001 * 180) / (0.01 - 0.001);
assert.ok(Math.abs(R_a10 - 20) < 1e-9);
const sA10 = circuit.solve({
  nodes: 2, ground: 0,
  components: [
    { type: 'V', id: 'Isrc', p: 1, n: 0, E: 0.01 * 1e6, r: 1e6 },
    { type: 'R', id: 'G', a: 1, b: 0, R: 180 },
    { type: 'R', id: 'R', a: 1, b: 0, R: R_a10 }
  ]
});
assert.ok(sA10.ok && Math.abs(sA10.branchI.G - 0.001) < 1e-5, '10mA 改装电流表满偏时表头电流应为 1 mA');

// 酒精检测仪：6 mA, 9 Ω 并联 13.5 Ω -> 10 mA
const sAlc = circuit.solve({
  nodes: 2, ground: 0,
  components: [
    { type: 'V', id: 'Isrc', p: 1, n: 0, E: 0.01 * 1e6, r: 1e6 },
    { type: 'R', id: 'G', a: 1, b: 0, R: 9.0 },
    { type: 'R', id: 'R1', a: 1, b: 0, R: 13.5 }
  ]
});
assert.ok(sAlc.ok && Math.abs(sAlc.branchI.G - 0.006) < 1e-5, '酒精检测仪改装表 10 mA 时表头应满偏 6 mA');

// 3. 错误操作反例校验
// E1: 改电压表误并联导致表头严重过载
const sE1 = circuit.solve({
  nodes: 2, ground: 0,
  components: [
    { type: 'V', id: 'E', p: 1, n: 0, E: 3.0, r: 0.1 },
    { type: 'R', id: 'G', a: 1, b: 0, R: 180 },
    { type: 'R', id: 'R', a: 1, b: 0, R: 2820 }
  ]
});
assert.ok(sE1.branchI.G > 0.015, `E1 误并联应导致表头电流 > 15 mA, 实测 ${(sE1.branchI.G * 1e3).toFixed(2)} mA`);

// E2: 忘记减去 Rg (R = 3000 Ω) 导致满偏不足、示数偏小 ~ -5.66%
const sE2 = circuit.solve({
  nodes: 3, ground: 0,
  components: [
    { type: 'V', id: 'E', p: 1, n: 0, E: 3.0, r: 0 },
    { type: 'R', id: 'G', a: 1, b: 2, R: 180 },
    { type: 'R', id: 'R', a: 2, b: 0, R: 3000 }
  ]
});
const readE2 = (sE2.branchI.G / 0.001) * 3.0;
assert.ok(readE2 < 2.85 && readE2 > 2.80, `E2 忘减 Rg 读数应约为 2.83 V, 实测 ${readE2.toFixed(3)} V`);

// E3: 电压表偏大（R = 2620 Ω）时误给分压电阻并联 10 kΩ 导致偏大加剧
const R_bad_before = 2620;
const R_bad_after = (2620 * 10000) / (2620 + 10000);
const sE3_before = circuit.solve({
  nodes: 3, ground: 0,
  components: [
    { type: 'V', id: 'E', p: 1, n: 0, E: 2.5, r: 0 },
    { type: 'R', id: 'G', a: 1, b: 2, R: 180 },
    { type: 'R', id: 'R', a: 2, b: 0, R: R_bad_before }
  ]
});
const sE3_after = circuit.solve({
  nodes: 3, ground: 0,
  components: [
    { type: 'V', id: 'E', p: 1, n: 0, E: 2.5, r: 0 },
    { type: 'R', id: 'G', a: 1, b: 2, R: 180 },
    { type: 'R', id: 'R', a: 2, b: 0, R: R_bad_after }
  ]
});
assert.ok(sE3_after.branchI.G > sE3_before.branchI.G, 'E3 偏大时误并联电阻应使偏大误差进一步恶化');

// E4: 限流式接法 x=0 时无法从 0 开始校准
const sE4 = circuit.solve({
  nodes: 4, ground: 0,
  components: [
    { type: 'V', id: 'E', p: 1, n: 0, E: 4.5, r: 0.5 },
    { type: 'R', id: 'Rh', a: 1, b: 2, R: 20 },
    { type: 'R', id: 'G', a: 2, b: 3, R: 180 },
    { type: 'R', id: 'R', a: 3, b: 0, R: 2820 }
  ]
});
assert.ok(sE4.nodeV[2] > 4.4, `E4 限流接法最小电压应 > 4.4 V 无法从零校准, 实测 ${sE4.nodeV[2].toFixed(2)} V`);

// 4. questions.json 结构校验
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 4, 'questions.json 应至少包含 4 道题');
for (const q of qs) {
  assert.equal(q.verified, true, `题目 ${q.id} 必须为 verified: true`);
  assert.ok(q.stem.includes('<svg'), `题目 ${q.id} 应包含内联 SVG 插图`);
  assert.ok(Array.isArray(q.parts) && q.parts.length >= 1, `题目 ${q.id} 至少包含 1 小问`);
}

console.log('E04 verify.mjs PASS: 改装公式、MNA 求解、校准微调反例及真题结构全部通过');
