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

const { em, expr, phys } = ctx.ML;

// 1. 验证时间常数 τ = RC 及充放电解析精度
const E = 6.0, R = 1000, C = 2200e-6;
const tau = R * C;
const stChgTau = em.rcStepState({ E, R, C, mode: 'charge', u0: 0, t: tau });
const stDisTau = em.rcStepState({ E, R, C, mode: 'discharge', u0: E, t: tau });
assert.ok(Math.abs(stChgTau.tau - 2.2) < 1e-9, `时间常数应为 2.2 s，实测 ${stChgTau.tau}`);
assert.ok(Math.abs(stChgTau.uC - E * (1 - Math.exp(-1))) < 1e-6, 't=τ 时充电电压应为 (1 - e^-1)E');
assert.ok(Math.abs(stDisTau.uC - E * Math.exp(-1)) < 1e-6, 't=τ 时放电电压应为 e^-1 * E');
assert.ok(stChgTau.i > 0 && stDisTau.i < 0, '充电电流为正、放电电流为负（方向相反）');

// 2. 验证 Q = CE 积分守恒（梯形数值积分 ∫ I dt 与解析总电量比较误差 < 0.1%）
const tMax = 12 * tau;
const nSteps = 2000;
const curve = em.rcCurve({ E, R, C, mode: 'charge', u0: 0, tMax, n: nSteps });
let qIntegral = 0;
for (let k = 0; k < curve.ptsI.length - 1; k++) {
  const [t0, i0_mA] = curve.ptsI[k];
  const [t1, i1_mA] = curve.ptsI[k + 1];
  qIntegral += 0.5 * ((i0_mA + i1_mA) * 1e-3) * (t1 - t0);
}
const qTrue = C * E;
const relErrQ = Math.abs(qIntegral - qTrue) / qTrue;
assert.ok(relErrQ < 0.001, `Q = ∫I dt 与 Q = CE 相对误差应 < 0.1%，实测 ${(relErrQ * 100).toFixed(4)}%`);

// 3. 反例校验：充电未充满（u0 = 0.65 E）即切换放电，释放电荷量偏小
const partial = em.rcCurve({ E, R, C, mode: 'discharge', u0: 0.65 * E, tMax, n: 200 });
assert.ok(partial.qTrue < qTrue * 0.7 && Math.abs(partial.qTrue / qTrue - 0.65) < 1e-6, '未充满即放电，释放电荷量应按比例偏小');

// 4. 反例校验：电阻过小（R = 100 Ω）导致峰值电流超 15 mA 量程
const smallR = em.rcStepState({ E, R: 100, C, mode: 'discharge', u0: E, t: 0 });
assert.ok(Math.abs(smallR.i * 1000) > 15, `R=100Ω 峰值电流应超 15 mA，实测 ${Math.abs(smallR.i * 1000)} mA`);

// 5. questions.json 中的 plot（2025 泰州一模 U-Q 作图）与 expr 题校验
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 5, 'questions.json 至少 5 道真题');
for (const q of qs) {
  assert.equal(q.verified, true, `${q.id} 必须为 verified: true`);
  for (const pt of q.parts) {
    if (pt.type === 'expr') {
      const vars = Object.keys(pt.vars);
      assert.ok(expr.equal(pt.answer, 'R_2*E/(R_1+R_2)', vars), 'expr 题应与 R_2*E/(R_1+R_2) 等价');
      assert.ok(!expr.equal('R_1*E/(R_1+R_2)', pt.answer, vars), 'expr 题不应与错误分压比等价');
    }
    if (pt.type === 'plot') {
      assert.ok(pt.points.length >= 4, 'plot 题至少 4 个数据点');
      const xs = pt.points.map(p => p[0]);
      const ys = pt.points.map(p => p[1]);
      const fit = phys.linfit(xs, ys);
      assert.ok(Math.abs(fit.k - pt.slope) <= pt.tol, `plot 题拟合斜率 ${fit.k.toFixed(3)} 应在 ${pt.slope} ± ${pt.tol} 内`);
      const badInterceptOk = pt.points.every(p => Math.abs((1.2 + fit.k * p[0]) - p[1]) <= (pt.fitTol || pt.tol) + 1e-9);
      assert.ok(!badInterceptOk, 'plot 题错截距必须被判错');
    }
  }
}

console.log('E08 verify.mjs PASS: τ=RC、Q=CE 积分守恒、未充满/超量程反例及 expr/plot 判分全部通过');
