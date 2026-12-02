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
const E = 1.50, RA = 0.50, RV = 3000;

function fitEmf(mode, rEff) {
  const loads = [20, 12, 6, 3, 1.5];
  const is = [], us = [];
  for (const Rload of loads) {
    const sol = circuit.solveEmf({ mode, E, r: rEff, RA, RV, R0: 0, Rload });
    assert.ok(sol.ok, 'solveEmf 应正常求解');
    is.push(sol.I_A);
    us.push(sol.U_V);
  }
  const lf = phys.linfit(is, us);
  return { E_meas: lf.b, r_meas: -lf.k };
}

// 1. 图甲（外接法）：E_meas < E_true, r_meas < r_true
const rOld = 1.50;
const outerOld = fitEmf('outer', rOld);
const E_exp_outer = E * RV / (RV + rOld);
const r_exp_outer = rOld * RV / (rOld + RV);
assert.ok(outerOld.E_meas < E && Math.abs(outerOld.E_meas - E_exp_outer) < 1e-5,
  `图甲外接法 E测 应偏小且等于 RV/(RV+r)*E (${outerOld.E_meas} vs ${E_exp_outer})`);
assert.ok(outerOld.r_meas < rOld && Math.abs(outerOld.r_meas - r_exp_outer) < 1e-5,
  `图甲外接法 r测 应偏小且等于 r||RV (${outerOld.r_meas} vs ${r_exp_outer})`);

// 2. 图丙（内接法）：E_meas = E_true, r_meas = r_true + RA
const innerOld = fitEmf('inner', rOld);
assert.ok(Math.abs(innerOld.E_meas - E) < 1e-5,
  `图丙内接法 E测 应等于 E真 (${innerOld.E_meas} vs ${E})`);
assert.ok(innerOld.r_meas > rOld && Math.abs(innerOld.r_meas - (rOld + RA)) < 1e-5,
  `图丙内接法 r测 应等于 r + RA (${innerOld.r_meas} vs ${rOld + RA})`);

// 3. 保护电阻等效内阻计算：新电池 r = 0.15 Ω + R0 = 2.00 Ω -> r_eff = 2.15 Ω
const rNew = 0.15, R0 = 2.00;
const innerWithR0 = fitEmf('inner', rNew + R0);
const rRestored = innerWithR0.r_meas - RA - R0;
assert.ok(Math.abs(innerWithR0.r_meas - (rNew + R0 + RA)) < 1e-5,
  `串联 R0 后图丙斜率应等于 r + R0 + RA (${innerWithR0.r_meas})`);
assert.ok(Math.abs(rRestored - rNew) < 1e-5,
  `减去 RA 与 R0 后应还原新电池真实内阻 0.15 Ω (实测 ${rRestored})`);

// 4. content.json 校验
const content = JSON.parse(fs.readFileSync(path.join(__dirname, 'content.json'), 'utf8'));
assert.equal(content.slug, 'elec-lab-e05');
assert.ok(content.errors.length >= 5, 'errors 至少 5 项');
assert.ok(content.reverse.length >= 3, 'reverse 至少 3 项');

// 5. questions.json 校验（含 expr 与 plot）
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 5, 'questions.json 至少 5 题');
for (const q of qs) {
  assert.equal(q.verified, true, `${q.id} 必须为 verified: true`);
  for (const pt of q.parts) {
    if (pt.type === 'expr') {
      const vars = Object.keys(pt.vars);
      if (pt.quizId === 'E05_Q1_2') {
        assert.ok(expr.equal(pt.answer, 'I*r+I*R_A', vars), 'E05_Q1_2 应与 I*r+I*R_A 等价');
        assert.ok(!expr.equal('I*r', pt.answer, vars), 'E05_Q1_2 不应漏掉 R_A');
      }
      if (pt.quizId === 'E05_Q4_2') {
        assert.ok(expr.equal(pt.answer, 'r_meas-R_A', vars), 'E05_Q4_2 应与 r_meas-R_A 等价');
        assert.ok(!expr.equal('r_meas+R_A', pt.answer, vars), 'E05_Q4_2 不应加 R_A');
      }
    }
    if (pt.type === 'plot') {
      assert.ok(pt.points.length >= 5, 'plot 题至少 5 个数据点');
      const xs = pt.points.map(p => p[0]);
      const ys = pt.points.map(p => p[1]);
      const fit = phys.linfit(xs, ys);
      assert.ok(Math.abs(fit.k - pt.slope) <= pt.tol, `plot 题拟合斜率 ${fit.k} 应在 ${pt.slope} ± ${pt.tol} 内`);
      // 模拟错截距（斜率对但整体平移超过 fitTol）应被拒绝
      const badInterceptOk = pt.points.every(p => Math.abs((1.20 + fit.k * p[0]) - p[1]) <= (pt.fitTol || pt.tol) + 1e-9);
      assert.ok(!badInterceptOk, 'plot 题错截距必须被判错');
    }
  }
}

console.log('E05 verify.mjs PASS: 图甲/图丙误差方向、保护电阻等效内阻、content 与 questions(expr/plot) 全部通过');
