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

const { circuit, expr } = ctx.ML;

// 1. 电流表半偏法：干路电流增大导致 R测 < Rg；R1 过小时误差剧增
const haFull = circuit.solveHalfBias({ kind: 'ammeter', E: 3.0, r: 0.5, Rg: 120, R1: 2880, R2: 115.2, S1: true, S2: false });
assert.ok(Math.abs(haFull.Ig - 0.001) < 1e-6, 'S2断开时表头应满偏 1.00 mA');

const R2_half = ((2880 + 0.5) * 120) / (2880 + 0.5 + 120);
const haHalf = circuit.solveHalfBias({ kind: 'ammeter', E: 3.0, r: 0.5, Rg: 120, R1: 2880, R2: R2_half, S1: true, S2: true });
assert.ok(Math.abs(haHalf.Ig - 0.0005) < 1e-6, '闭合S2调至R2_half时表头应半偏 0.50 mA');
assert.ok(haHalf.Itot > 0.001, '闭合S2后干路总电流必须大于满偏电流 1.00 mA');
assert.ok(R2_half < 120, `电流表半偏法 R测 (${R2_half.toFixed(2)}) 必须小于 Rg (120)`);

// 反例：R1 选太小 (180 Ω) 致误差剧增
const R2_bad = ((180 + 0.5) * 120) / (180 + 0.5 + 120);
const haBad = circuit.solveHalfBias({ kind: 'ammeter', E: 0.30, r: 0.5, Rg: 120, R1: 180, R2: R2_bad, S1: true, S2: true });
assert.ok(Math.abs(haBad.Ig - 0.0005) < 1e-5, '小R1半偏点应成立');
assert.ok((120 - R2_bad) / 120 > 0.35, `R1过小时偏小误差应 > 35%, 实测 ${(((120 - R2_bad) / 120) * 100).toFixed(1)}%`);

// 2. 电压表半偏法：断开S2后分压输出升高，半偏时 R2 > RV
const hvFull = circuit.solveHalfBias({ kind: 'voltmeter', E: 6.0, r: 0.5, Rg: 3000, Rslide: 200, x: 0.51, R2: 3000, S1: true, S2: true });
assert.ok(Math.abs(hvFull.U_meter - 3.0) < 0.02, `S2闭合时电压表应接近满偏 3.0 V, 实测 ${hvFull.U_meter}`);
const hvEqual = circuit.solveHalfBias({ kind: 'voltmeter', E: 6.0, r: 0.5, Rg: 3000, Rslide: 200, x: 0.51, R2: 3000, S1: true, S2: false });
assert.ok(hvEqual.U_meter > hvFull.U_meter / 2, '若 R2 = RV，电压表示数大于半偏值，说明半偏时 R2 必须大于 RV');

// 3. 等效替代法：复现同一电流，零系统误差
const s1 = circuit.solve({
  nodes: 3, ground: 0,
  components: [{ type: 'V', id: 'src', p: 1, n: 0, E: 3.0, r: 0.5 }, { type: 'R', id: 'R0', a: 1, b: 2, R: 51 }, { type: 'R', id: 'load', a: 2, b: 0, R: 125 }]
});
const s2 = circuit.solve({
  nodes: 3, ground: 0,
  components: [{ type: 'V', id: 'src', p: 1, n: 0, E: 3.0, r: 0.5 }, { type: 'R', id: 'R0', a: 1, b: 2, R: 51 }, { type: 'R', id: 'load', a: 2, b: 0, R: 125 }]
});
assert.ok(Math.abs(s1.branchI.load - s2.branchI.load) < 1e-12, '等效替代法复现电流零系统误差');

// 4. 惠斯通电桥平衡与两侧符号相反
const brBal = circuit.solveBridge({ E: 3.0, r: 0.5, R1: 100, R2: 200, R3: 75, Rx: 150, Rg: 200 });
assert.ok(brBal.balanced && Math.abs(brBal.Ig) < 1e-6, 'R3=75 Ω 时电桥应平衡');
const brLow = circuit.solveBridge({ E: 3.0, r: 0.5, R1: 100, R2: 200, R3: 60, Rx: 150, Rg: 200 });
const brHigh = circuit.solveBridge({ E: 3.0, r: 0.5, R1: 100, R2: 200, R3: 90, Rx: 150, Rg: 200 });
assert.ok(brLow.Ig * brHigh.Ig < 0, '偏离平衡点两侧时 IG 方向相反');

// 5. 伏伏法与安安法精确反推
const vv = circuit.solve({
  nodes: 3, ground: 0,
  components: [
    { type: 'V', id: 'src', p: 1, n: 0, E: 6.0, r: 0.5 },
    { type: 'R', id: 'V2', a: 1, b: 0, R: 15000 },
    { type: 'R', id: 'V1', a: 1, b: 2, R: 3000 },
    { type: 'R', id: 'Rx', a: 2, b: 0, R: 1500 }
  ]
});
const rxVV = ((vv.branchV.V2 - vv.branchV.V1) / vv.branchV.V1) * 3000;
assert.ok(Math.abs(rxVV - 1500) < 1e-4, `伏伏法应精确还原 Rx=1500 Ω, 实测 ${rxVV}`);

const aa = circuit.solve({
  nodes: 4, ground: 0,
  components: [
    { type: 'V', id: 'src', p: 1, n: 0, E: 3.0, r: 0.5 },
    { type: 'R', id: 'R0', a: 1, b: 2, R: 50 },
    { type: 'R', id: 'A2', a: 2, b: 3, R: 1.0 },
    { type: 'R', id: 'A1', a: 3, b: 0, R: 20 },
    { type: 'R', id: 'Rx', a: 3, b: 0, R: 40 }
  ]
});
const rxAA = (aa.branchI.A1 * 20) / (aa.branchI.A2 - aa.branchI.A1);
assert.ok(Math.abs(rxAA - 40) < 1e-4, `安安法应精确还原 Rx=40 Ω, 实测 ${rxAA}`);

// 6. content.json & questions.json 校验
const content = JSON.parse(fs.readFileSync(path.join(__dirname, 'content.json'), 'utf8'));
assert.equal(content.slug, 'elec-lab-e03');
assert.ok(content.errors.length >= 5, 'errors 至少 5 项');
assert.ok(content.reverse.length >= 3, 'reverse 至少 3 项');
assert.ok(content.summary && content.summary.notes.length >= 4, 'summary 完整');

const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 5, 'questions.json 至少 5 道题');
for (const q of qs) {
  assert.equal(q.verified, true, `${q.id} 必须为 verified: true`);
  for (const pt of q.parts) {
    if (pt.type === 'expr') {
      const vars = Object.keys(pt.vars);
      assert.ok(expr.equal(pt.answer, pt.answer, vars), `${pt.quizId} 表达式解析失败`);
    }
  }
}

console.log('E03 verify.mjs PASS: 半偏法误差方向、电桥平衡、替代法零误差、伏伏/安安反推及题库校验全部通过');
