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
  'core/instruments/gauges-model.js',
  'core/instruments/circuit-solver.js',
  'core/paper.js'
]) {
  const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  vm.runInContext(code, ctx, { filename: rel });
}

const { gauges, circuit, expr, phys } = ctx.ML;

// 1. 螺旋测微器：半毫米刻线与零误差校验
const dHalf = gauges.micrometer.decompose(0.650, 0);
assert.equal(dHalf.halfExposed, true, '0.650 mm 应露出 0.5 mm 刻线');
const missHalfDiag = gauges.micrometer.diagnose('0.150', 0.650);
assert.ok(!missHalfDiag.ok && missHalfDiag.code === 'E_MIC_HALF', '漏读 0.5 mm 应被判为 E_MIC_HALF');

const zeroNoFix = gauges.micrometer.diagnose('0.412', 0.400, { zeroErrMm: 0.012 });
assert.ok(!zeroNoFix.ok && zeroNoFix.code === 'E_MIC_ZERO', '未修正正零误差应被判为 E_MIC_ZERO');
const zeroFixed = gauges.micrometer.diagnose('0.400', 0.400, { zeroErrMm: 0.012 });
assert.ok(zeroFixed.ok, '正确减去零误差 0.412 - 0.012 = 0.400 应判对');

// 2. 毫米刻度尺：非零起点做差校验
const rulerNoSub = gauges.ruler.diagnose('52.00', 500, { startMm: 20, unit: 'cm' });
assert.ok(!rulerNoSub.ok && rulerNoSub.code === 'E_RULER_ZERO', '未减去 2.00 cm 起点应判错');
const rulerOk = gauges.ruler.diagnose('50.00', 500, { startMm: 20, unit: 'cm' });
assert.ok(rulerOk.ok, '正确做差 50.00 cm 应判对');

// 3. 金属丝电阻率正算 & 外接 vs 内接对比
const RHO_0 = 1.10e-6;
const dM = 0.400e-3, lEffM = 0.500, lTotM = 0.540;
const R0 = RHO_0 * lEffM / (Math.PI * dM * dM / 4);
const base = { E: 3.0, r: 0.5, RA: 0.5, RV: 3000, rheostat: { type: 'divider', Rmax: 10, x: 0.6 }, switchClosed: true };

const outSol = circuit.solveVA({ ...base, Rx: R0, mode: 'outer' });
const inSol = circuit.solveVA({ ...base, Rx: R0, mode: 'inner' });
assert.ok(outSol.ok && Math.abs(outSol.relErr) < 0.002, `金属丝外接法误差应 < 0.2%, 实测 ${(outSol.relErr * 100).toFixed(3)}%`);
assert.ok(inSol.ok && inSol.relErr > 0.10, `金属丝误用内接法应偏大 > 10%, 实测 ${(inSol.relErr * 100).toFixed(2)}%`);

// 4. 通电升温效应反例（ΔT = 50 K, α = 0.004 K^-1）
const RxHot = R0 * (1 + 0.004 * 50);
const hotSol = circuit.solveVA({ ...base, Rx: RxHot, mode: 'outer' });
const rhoHot = Math.PI * dM * dM * hotSol.R_meas / (4 * lEffM);
assert.ok((rhoHot - RHO_0) / RHO_0 > 0.18, '通电升温 50°C 后测得电阻率应偏大 > 18%');

// 5. 误测金属丝总长 (54.00 cm) 反例
const rhoTotLen = Math.PI * dM * dM * outSol.R_meas / (4 * lTotM);
const lenErr = (rhoTotLen - RHO_0) / RHO_0;
assert.ok(lenErr < -0.07 && lenErr > -0.08, `误测总长应导致电阻率偏小约 -7.4%, 实测 ${(lenErr * 100).toFixed(2)}%`);

// 6. questions.json 中的 expr 与 plot 题校验
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 5, 'questions.json 至少 5 道真题');
for (const q of qs) {
  assert.equal(q.verified, true, `${q.id} 必须为 verified: true`);
  for (const pt of q.parts) {
    if (pt.type === 'expr') {
      const vars = Object.keys(pt.vars);
      assert.ok(expr.equal(pt.answer, pt.answer, vars), `${pt.quizId} 表达式自洽`);
      if (pt.quizId === 'E02_Q1_2') {
        assert.ok(expr.equal(pt.answer, 'd*h*k', vars));
        assert.ok(!expr.equal(pt.answer, 'k/(d*h)', vars));
      } else if (pt.quizId === 'E02_Q4_3') {
        assert.ok(expr.equal(pt.answer, 'L^2*R_1/(4*d*n^3)', vars));
        assert.ok(!expr.equal(pt.answer, 'pi*R_1*L^2/(4*n^3*d)', vars));
      } else if (pt.quizId === 'E02_Q6_2') {
        assert.ok(expr.equal(pt.answer, 'k*pi*d^2/(4*L)', vars));
        assert.ok(!expr.equal(pt.answer, 'pi*d^2*k/L', vars));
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

console.log('E02 verify.mjs PASS: 螺旋测微器、刻度尺、外接/内接、升温效应、长度误差及 expr/plot 校验全部通过');
