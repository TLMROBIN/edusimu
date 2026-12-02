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

// 1. 交流闭合铁芯：理想模型与真实模型对比
const idealStepUp = em.transformer({ U1: 6.0, n1: 400, n2: 800, isAC: true, core: 'closed', ideal: true });
assert.ok(Math.abs(idealStepUp.U2 - 12.0) < 1e-9, `理想升压应为 12.0 V, 实测 ${idealStepUp.U2}`);

const realStepUp = em.transformer({ U1: 6.0, n1: 400, n2: 800, isAC: true, core: 'closed', ideal: false });
assert.ok(realStepUp.U2 < idealStepUp.U2 && realStepUp.U2 > 0.94 * idealStepUp.U2,
  `真实闭合铁芯 U2 应略小于理想值 12.0 V, 实测 ${realStepUp.U2.toFixed(3)} V`);

const realStepDown = em.transformer({ U1: 8.0, n1: 800, n2: 200, isAC: true, core: 'closed', ideal: false });
assert.ok(realStepDown.U2 < 2.0 && realStepDown.U2 > 1.85,
  `真实降压 U2 应略小于 2.0 V, 实测 ${realStepDown.U2.toFixed(3)} V`);

// 2. 直流输入反例：副线圈输出严格为 0
const dcOut = em.transformer({ U1: 6.0, n1: 400, n2: 800, isAC: false, core: 'closed', ideal: false });
assert.strictEqual(dcOut.U2, 0, `直流输入副线圈输出应为 0 V, 实测 ${dcOut.U2}`);

// 3. 可拆铁芯漏磁反例：闭合 > 松动留缝 > 拔出铁芯 > 0
const looseOut = em.transformer({ U1: 6.0, n1: 400, n2: 800, isAC: true, core: 'loose', ideal: false });
const noneOut = em.transformer({ U1: 6.0, n1: 400, n2: 800, isAC: true, core: 'none', ideal: false });
assert.ok(realStepUp.U2 > looseOut.U2 && looseOut.U2 > noneOut.U2 && noneOut.U2 > 0,
  `漏磁排序应满足 closed(${realStepUp.U2.toFixed(2)}) > loose(${looseOut.U2.toFixed(2)}) > none(${noneOut.U2.toFixed(2)}) > 0`);

// 4. questions.json 中的 expr 与 plot 题校验
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 4, `至少 4 道题, 实测 ${qs.length}`);
let hasExpr = false, hasPlot = false;
for (const q of qs) {
  assert.strictEqual(q.verified, true, `题目 ${q.id} 必须为 verified: true`);
  for (const pt of q.parts) {
    if (pt.type === 'expr') {
      hasExpr = true;
      const vars = Object.keys(pt.vars);
      assert.ok(expr.equal(pt.answer, 'U_1/(n_1/n_2)', vars), 'expr 题应与 U_1/(n_1/n_2) 等价');
      assert.ok(!expr.equal('U_1*n_1/n_2', pt.answer, vars), 'expr 题不应与反向匝数比 U_1*n_1/n_2 等价');
    }
    if (pt.type === 'plot') {
      hasPlot = true;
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
assert.ok(hasExpr && hasPlot, 'questions.json 应同时包含 expr 与 plot 题');

console.log('E10 verify.mjs PASS: 交流变压比、直流零输出、铁芯漏磁及 expr/plot 判分全部通过');
