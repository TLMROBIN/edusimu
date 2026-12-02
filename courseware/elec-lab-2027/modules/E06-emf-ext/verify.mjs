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

const { circuit, phys, expr } = ctx.ML;

// 1. 安阻法（AR）线性拟合验证：1/I-R 与 R-1/I
const dry = { E: 1.50, r: 1.20, RA: 0.50, RV: 3000, R0: 2.0 };
const rList = [2, 3, 4, 6, 8, 12];
const arPts1 = rList.map(R => {
  const s = circuit.solveEmf({ ...dry, mode: 'AR', Rload: R });
  return [R, 1 / s.I_A];
});
const fit1 = phys.linfit(arPts1.map(p => p[0]), arPts1.map(p => p[1]));
const E_ar1 = 1 / fit1.k;
const r_tot1 = fit1.b * E_ar1;
const r_ar1 = r_tot1 - dry.RA - dry.R0;
assert.ok(Math.abs(E_ar1 - dry.E) < 1e-3, `安阻法 1/I-R 测得 E 应为 1.50V, 实测 ${E_ar1}`);
assert.ok(r_tot1 > dry.r + 2.4, `安阻法未减 RA+R0 时总内阻应约 3.70Ω, 实测 ${r_tot1}`);
assert.ok(Math.abs(r_ar1 - dry.r) < 1e-3, `安阻法减去 RA+R0 后 r 应为 1.20Ω, 实测 ${r_ar1}`);

const arPts2 = arPts1.map(([R, invI]) => [invI, R]);
const fit2 = phys.linfit(arPts2.map(p => p[0]), arPts2.map(p => p[1]));
assert.ok(Math.abs(fit2.k - dry.E) < 1e-3, `安阻法 R-1/I 斜率应等于 E=1.50V, 实测 ${fit2.k}`);
assert.ok(Math.abs(-fit2.b - (dry.r + dry.RA + dry.R0)) < 1e-3, `安阻法 R-1/I 负截距绝对值应等于 r+RA+R0=3.70Ω, 实测 ${-fit2.b}`);

// 2. 伏阻法（VR）系统误差方向验证：E测 < E真 且 r测 < r真
function fitVR(params, loads) {
  const xs = [], ys = [];
  for (const R of loads) {
    const s = circuit.solveEmf({ ...params, mode: 'VR', Rload: R });
    xs.push(1 / R);
    ys.push(1 / s.U_V);
  }
  const f = phys.linfit(xs, ys);
  const Em = 1 / f.b;
  const rm = (f.k / f.b) - params.R0;
  return { Em, rm };
}
const vrDry = fitVR({ E: 1.50, r: 1.20, RA: 0.50, RV: 3000, R0: 2.0 }, rList);
assert.ok(vrDry.Em < dry.E && vrDry.rm < dry.r, `伏阻法干电池应满足 E测<E真 且 r测<r真, 实测 E=${vrDry.Em}, r=${vrDry.rm}`);
const vrLowRV = fitVR({ E: 1.50, r: 1.20, RA: 0.50, RV: 50, R0: 2.0 }, rList);
assert.ok(vrLowRV.Em < 1.45 && vrLowRV.rm < 1.05, `低阻电压表放大分流应使 E、r 明显偏小, 实测 E=${vrLowRV.Em}, r=${vrLowRV.rm}`);

// 3. 拆掉保护电阻短路风险反例：R0=0, R=0 时 I > 0.6 A
const shortRun = circuit.solveEmf({ E: 1.50, r: 1.20, RA: 0.50, RV: 3000, R0: 0, Rload: 0, mode: 'AR' });
assert.ok(shortRun.I_A > 0.60, `拆除 R0 且 R=0 时电流应超 0.6A 量程, 实测 ${shortRun.I_A}A`);

// 4. 水果电池高内阻场景：普通表 (3kΩ) vs 数字表 (10MΩ)
const fruitLoads = [1000, 1500, 2000, 3000, 5000, 8000];
const fruitBad = fitVR({ E: 1.00, r: 3000, RA: 0.50, RV: 3000, R0: 0 }, fruitLoads);
assert.ok(Math.abs(fruitBad.Em - 0.50) < 0.02 && Math.abs(fruitBad.rm - 1500) < 50,
  `水果电池误用 3kΩ 普通电压表应偏小约 50%, 实测 E=${fruitBad.Em}, r=${fruitBad.rm}`);
const fruitGood = fitVR({ E: 1.00, r: 3000, RA: 0.50, RV: 1e7, R0: 0 }, fruitLoads);
assert.ok(Math.abs(fruitGood.Em - 1.00) < 0.002 && Math.abs(fruitGood.rm - 3000) < 5,
  `水果电池改用 10MΩ 数字电压表误差应 <0.1%, 实测 E=${fruitGood.Em}, r=${fruitGood.rm}`);

// 5. questions.json 校验
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 4, '至少 4 道真题');
for (const q of qs) {
  assert.equal(q.verified, true, `${q.id} 必须 verified: true`);
  for (const pt of q.parts) {
    if (pt.type === 'expr') {
      const vars = Object.keys(pt.vars);
      assert.ok(expr.equal(pt.answer, pt.answer, vars), `${pt.quizId} 表达式自等价`);
      if (pt.quizId === 'E06_Q3_1') {
        assert.ok(expr.equal(pt.answer, 'R/E+(r+r_A)/E', vars), 'E06_Q3_1 应与 R/E+(r+r_A)/E 等价');
        assert.ok(!expr.equal('R/E', pt.answer, vars), 'E06_Q3_1 不应漏掉内阻项');
      }
      if (pt.quizId === 'E06_Q3_2') {
        assert.ok(expr.equal(pt.answer, 'E/I-r-r_A', vars), 'E06_Q3_2 应与 E/I-r-r_A 等价');
      }
      if (pt.quizId === 'E06_Q4_1') {
        assert.ok(expr.equal(pt.answer, '(r/R+1)/E', vars), 'E06_Q4_1 应与 (r/R+1)/E 等价');
      }
    }
    if (pt.type === 'plot') {
      assert.ok(pt.points.length >= 4, 'plot 题至少 4 个数据点');
      const xs = pt.points.map(p => p[0]);
      const ys = pt.points.map(p => p[1]);
      const fit = phys.linfit(xs, ys);
      assert.ok(Math.abs(fit.k - pt.slope) <= pt.tol, `plot 题拟合斜率 ${fit.k} 应在 ${pt.slope} ± ${pt.tol} 内`);
      const badInterceptOk = pt.points.every(p => Math.abs((0.5 + fit.k * p[0]) - p[1]) <= (pt.fitTol || pt.tol) + 1e-9);
      assert.ok(!badInterceptOk, 'plot 题错截距必须被判错');
    }
  }
}

console.log('E06 verify.mjs PASS: 安阻法/伏阻法线性拟合、系统误差方向、短路与水果电池反例及 questions.json 全部通过');
