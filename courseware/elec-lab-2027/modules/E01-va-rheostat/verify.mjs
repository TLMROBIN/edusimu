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
const base = { E: 3.0, r: 0.5, RA: 0.5, RV: 3000 };

// 1. 小电阻 (Rx = 5 Ω)：外接法精度高，内接法偏大 +10%
const smallOut = circuit.solveVA({ ...base, Rx: 5, mode: 'outer', rheostat: { type: 'divider', Rmax: 10, x: 0.6 }, switchClosed: true });
const smallIn = circuit.solveVA({ ...base, Rx: 5, mode: 'inner', rheostat: { type: 'divider', Rmax: 10, x: 0.6 }, switchClosed: true });
assert.ok(smallOut.ok && Math.abs(smallOut.relErr) < 0.002, `小电阻外接法相对误差应 < 0.2%, 实测 ${(smallOut.relErr * 100).toFixed(3)}%`);
assert.ok(smallIn.ok && smallIn.relErr > 0.095 && smallIn.relErr < 0.105, `小电阻内接法应偏大约 +10%, 实测 ${(smallIn.relErr * 100).toFixed(3)}%`);

// 2. 大电阻 (Rx = 2000 Ω)：内接法精度高，外接法偏小 -40%
const bigIn = circuit.solveVA({ ...base, Rx: 2000, mode: 'inner', rheostat: { type: 'divider', Rmax: 10, x: 0.6 }, switchClosed: true });
const bigOut = circuit.solveVA({ ...base, Rx: 2000, mode: 'outer', rheostat: { type: 'divider', Rmax: 10, x: 0.6 }, switchClosed: true });
assert.ok(bigIn.ok && Math.abs(bigIn.relErr) < 0.001, `大电阻内接法相对误差应 < 0.1%, 实测 ${(bigIn.relErr * 100).toFixed(3)}%`);
assert.ok(bigOut.ok && bigOut.relErr < -0.39 && bigOut.relErr > -0.41, `大电阻外接法应偏小约 -40%, 实测 ${(bigOut.relErr * 100).toFixed(3)}%`);

// 3. 限流死区：Rmax = 10 Ω 限流测 Rx = 2000 Ω
const lim0 = circuit.solveVA({ ...base, Rx: 2000, mode: 'inner', rheostat: { type: 'limiter', Rmax: 10, x: 0 }, switchClosed: true });
assert.ok(lim0.U_V > 2.95, `小滑变限流测大电阻最小电压应 > 2.95V, 实测 ${lim0.U_V.toFixed(3)}V`);

// 4. 分压死区：Rmax = 500 Ω 分压测 Rx = 5 Ω，x = 0.5 时 U < 0.05 E
const divDead = circuit.solveVA({ ...base, Rx: 5, mode: 'outer', rheostat: { type: 'divider', Rmax: 500, x: 0.5 }, switchClosed: true });
assert.ok(divDead.U_V < 0.05 * base.E, `大滑变分压测小电阻在 x=0.5 应处于死区 (<0.15V), 实测 ${divDead.U_V.toFixed(3)}V`);

// 5. 试触法变化率对比
function trialDelta(Rx) {
  const sIn = circuit.solveVA({ ...base, Rx, mode: 'inner', rheostat: { type: 'divider', Rmax: 10, x: 0.6 }, switchClosed: true });
  const sOut = circuit.solveVA({ ...base, Rx, mode: 'outer', rheostat: { type: 'divider', Rmax: 10, x: 0.6 }, switchClosed: true });
  return {
    dI: Math.abs(sOut.I_A - sIn.I_A) / sIn.I_A,
    dU: Math.abs(sIn.U_V - sOut.U_V) / sOut.U_V
  };
}
const tBig = trialDelta(2000);
const tSmall = trialDelta(5);
assert.ok(tBig.dI > tBig.dU, `大电阻试触法应满足 ΔI/I > ΔU/U (${tBig.dI.toFixed(4)} vs ${tBig.dU.toFixed(4)})`);
assert.ok(tSmall.dU > tSmall.dI, `小电阻试触法应满足 ΔU/U > ΔI/I (${tSmall.dU.toFixed(4)} vs ${tSmall.dI.toFixed(4)})`);

// 6. questions.json 中的 expr 与 plot 题校验
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
for (const q of qs) {
  for (const pt of q.parts) {
    if (pt.type === 'expr') {
      const vars = Object.keys(pt.vars);
      assert.ok(expr.equal(pt.answer, 'U*R_V/(I*R_V-U)', vars), 'expr 题应与 U*R_V/(I*R_V-U) 等价');
      assert.ok(!expr.equal('U/I', pt.answer, vars), 'expr 题不应与未修正的 U/I 等价');
    }
    if (pt.type === 'plot') {
      assert.ok(pt.points.length >= 4, 'plot 题至少 4 个数据点');
      const xs = pt.points.map(p => p[0]);
      const ys = pt.points.map(p => p[1]);
      const fit = ctx.ML.phys.linfit(xs, ys);
      assert.ok(Math.abs(fit.k - pt.slope) <= pt.tol, `plot 题拟合斜率 ${fit.k} 应在 ${pt.slope} ± ${pt.tol} 内`);
      // 模拟错截距（斜率对但整体平移超过 fitTol）应被拒绝
      const badInterceptOk = pt.points.every(p => Math.abs((0.5 + fit.k * (p[0] - 0)) - p[1]) <= (pt.fitTol || pt.tol) + 1e-9);
      assert.ok(!badInterceptOk, 'plot 题错截距必须被判错');
    }
  }
}

console.log('E01 verify.mjs PASS: 物理求解器、试触法、死区反例及 expr/plot 判分全部通过');
