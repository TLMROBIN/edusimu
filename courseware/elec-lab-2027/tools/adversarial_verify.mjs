import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CORE = path.join(ROOT, 'core');
const MODULES = path.join(ROOT, 'modules');

/* ---------- 1. 沙盒加载 core 模块（Node 无依赖） ---------- */
const noop = () => {};
const fakeEl = () => ({
  classList: { toggle: noop, add: noop, remove: noop, contains: () => false },
  setAttribute: noop,
  appendChild: noop,
  append: noop,
  addEventListener: noop,
  style: {},
  closest: () => null,
  getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
});
const ctx = {
  window: {},
  console,
  Math, Number, String, Array, Object, Boolean, RegExp, Error,
  isFinite, isNaN, parseFloat, parseInt,
  document: {
    body: fakeEl(),
    documentElement: { clientWidth: 1024, clientHeight: 768 },
    addEventListener: noop,
    createElement: fakeEl
  }
};
ctx.window = ctx;
ctx.globalThis = ctx;
vm.createContext(ctx);

for (const f of [
  'math.js',
  'physics.js',
  'paper.js',
  'instruments/circuit-solver.js',
  'instruments/meters-model.js',
  'instruments/em-model.js'
]) {
  const code = fs.readFileSync(path.join(CORE, f), 'utf8');
  vm.runInContext(code, ctx, { filename: f });
}

const { ML } = ctx;
const findings = [];
function recordFinding(severity, moduleId, file, line, detail) {
  findings.push({ severity, moduleId, file, line, detail });
}

/* ---------- Helper: 复刻 core/paper.js 坐标纸判分逻辑 ---------- */
function matchPlotPoints(points, reference, tolerance) {
  const assigned = [];
  function assign(i, visited) {
    return points.some((p, j) => {
      const target = reference[i];
      if (visited[j] || Math.abs(p[0] - target[0]) > tolerance[0] + 1e-9 ||
          Math.abs(p[1] - target[1]) > tolerance[1] + 1e-9) return false;
      visited[j] = true;
      if (assigned[j] !== undefined && !assign(assigned[j], visited)) return false;
      assigned[j] = i;
      return true;
    });
  }
  return points.length === reference.length && reference.every((_, i) => assign(i, []));
}

function gradePlot(pt, userPts, lineP1, lineP2) {
  const tolP = pt.ptTol || pt.snap;
  const okPoints = matchPlotPoints(userPts, pt.points, tolP);
  const k = (lineP2[1] - lineP1[1]) / (lineP2[0] - lineP1[0]);
  const okK = Math.abs(k - pt.slope) <= pt.tol;
  const fitTol = pt.fitTol || tolP[1];
  const okFit = okK && pt.points.every(p =>
    Math.abs(lineP1[1] + k * (p[0] - lineP1[0]) - p[1]) <= fitTol + 1e-9
  );
  return { ok: okPoints && okFit, okPoints, okK, okFit, k };
}

/* ---------- Helper: 加载所有模块的 questions.json ---------- */
const moduleDirs = fs.readdirSync(MODULES).filter(d => /^E\d\d-/.test(d)).sort();
const allQuestions = {};
for (const dir of moduleDirs) {
  const qp = path.join(MODULES, dir, 'questions.json');
  allQuestions[dir] = JSON.parse(fs.readFileSync(qp, 'utf8'));
}

function findPart(dir, qid, pi) {
  const q = allQuestions[dir].find(x => x.id === qid);
  assert(q, `Missing ${dir} ${qid}`);
  const pt = q.parts[pi];
  assert(pt, `Missing ${dir} ${qid} part ${pi}`);
  return pt;
}

/* =====================================================================
 *  PART A: 全部 expr 题对抗测试（标准答案 + ≥2 等价变形 + ≥2 错式 + 拼块检查）
 * ===================================================================== */
const EXPR_CASES = [
  {
    dir: 'E01-va-rheostat', qid: 'Q4', pi: 0,
    equiv: ['U*R_V/(I*R_V-U)', '1/(I/U-1/R_V)'],
    wrong: ['U/I', 'U/(I+U/R_V)', 'I/(U-I/R_V)']
  },
  {
    dir: 'E02-resistivity', qid: 'Q1', pi: 1,
    equiv: ['d*h*k', 'h*k*d', '2*k*d*h/2'],
    wrong: ['k*d/h', 'k*h/d', '2*k*d*h']
  },
  {
    dir: 'E02-resistivity', qid: 'Q4', pi: 2,
    equiv: ['R_1*L*L/(4*n*n*n*d)', '(L^2*R_1)/(4*d*n^3)', 'L^2*R_1/(2*2*n*n^2*d)'],
    wrong: ['R_1*L^2/(4*n^2*d)', 'R_1*L/(4*n^3*d)', 'R_1*L^2/(2*n^3*d)']
  },
  {
    dir: 'E02-resistivity', qid: 'Q6', pi: 1,
    equiv: ['k*pi*d^2/(4*L)', 'pi*d*d*k/(4*L)', '(pi*d^2/4)*(k/L)'],
    wrong: ['pi*d^2*k/(2*L)', 'pi*d*k/(4*L)', '4*L/(pi*d^2*k)']
  },
  {
    dir: 'E03-resistance-methods', qid: 'Q1', pi: 3,
    equiv: ['R_M*R_N/(R_N-R_M)', '1/(1/R_M-1/R_N)'],
    wrong: ['R_N*R_M/(R_N+R_M)', 'R_N*R_M/(R_M-R_N)', 'R_N-R_M']
  },
  {
    dir: 'E03-resistance-methods', qid: 'Q2', pi: 2,
    equiv: ['-(R_2-R_1)', 'R_1+(-1)*R_2'],
    wrong: ['R_2-R_1', 'R_1+R_2', 'R_1*R_2']
  },
  {
    dir: 'E03-resistance-methods', qid: 'Q4', pi: 0,
    equiv: ['R_0*U_1/(U_2-U_1)', 'R_0/(U_2/U_1-1)'],
    wrong: ['U_2*R_0/(U_2-U_1)', 'U_1*R_0/(U_2+U_1)', 'U_1*R_0/(U_1-U_2)']
  },
  {
    dir: 'E03-resistance-methods', qid: 'Q4', pi: 1,
    equiv: ['r_1*I_1/(I_2-I_1)', 'r_1/(I_2/I_1-1)'],
    wrong: ['I_2*r_1/(I_2-I_1)', 'I_1*r_1/(I_2+I_1)', 'I_1*r_1/(I_1-I_2)']
  },
  {
    dir: 'E03-resistance-methods', qid: 'Q5', pi: 1,
    equiv: ['R_3*R_2/R_1', '(R_2/R_1)*R_3'],
    wrong: ['R_1*R_3/R_2', 'R_1*R_2/R_3', 'R_2*R_3+R_1']
  },
  {
    dir: 'E05-emf-va', qid: 'Q1', pi: 1,
    equiv: ['I*r+I*R_A', '(R_A+r)*I'],
    wrong: ['I*(r-R_A)', 'I*r+R_A', '(r+R_A)/I']
  },
  {
    dir: 'E05-emf-va', qid: 'Q4', pi: 1,
    equiv: ['-R_A+r_meas', 'r_meas+(-1)*R_A'],
    wrong: ['r_meas+R_A', 'R_A-r_meas', 'r_meas*R_A']
  },
  {
    dir: 'E06-emf-ext', qid: 'Q3', pi: 0,
    equiv: ['(r+r_A+R)/E', 'R/E+(r+r_A)/E'],
    wrong: ['(R+r-r_A)/E', 'E/(R+r+r_A)', '(R+r)/E']
  },
  {
    dir: 'E06-emf-ext', qid: 'Q3', pi: 1,
    equiv: ['E/I-r-r_A', '(E-I*(r+r_A))/I'],
    wrong: ['E/I+r+r_A', 'E/I-r', 'I/E-(r+r_A)']
  },
  {
    dir: 'E06-emf-ext', qid: 'Q4', pi: 0,
    equiv: ['1/E+r/(E*R)', '(r/R+1)/E'],
    wrong: ['r/(E*R)-1/E', 'E*R/r+E', '(R+r)/E']
  },
  {
    dir: 'E08-capacitor', qid: 'Q6', pi: 0,
    equiv: ['R_2*E/(R_2+R_1)', 'E/(1+R_1/R_2)'],
    wrong: ['E*R_1/(R_1+R_2)', 'E*R_2/(R_1-R_2)', 'E*(R_1+R_2)/R_2']
  },
  {
    dir: 'E10-transformer', qid: 'Q4', pi: 1,
    equiv: ['n_2*U_1/n_1', 'U_1*(n_2/n_1)'],
    wrong: ['U_1*n_1/n_2', 'n_1*n_2/U_1', 'U_1+n_2/n_1']
  },
  {
    dir: 'E11-sensor', qid: 'Q4', pi: 0,
    equiv: ['E*R_T/(R_0+R_T)', 'E/(1+R_0/R_T)'],
    wrong: ['R_0*E/(R_T+R_0)', 'R_T*E/(R_T-R_0)', 'E*(R_T+R_0)/R_T']
  }
];

let exprTested = 0;
for (const dir of moduleDirs) {
  for (const q of allQuestions[dir]) {
    (q.parts || []).forEach((pt, pi) => {
      if (pt.type === 'expr') {
        const found = EXPR_CASES.find(c => c.dir === dir && c.qid === q.id && c.pi === pi);
        assert(found, `Uncovered expr question: ${dir} ${q.id} part ${pi}`);
      }
    });
  }
}

for (const c of EXPR_CASES) {
  const pt = findPart(c.dir, c.qid, c.pi);
  const vars = Object.keys(pt.vars);
  assert(ML.expr.equal(pt.answer, pt.answer, vars), `Self-equality failed: ${c.dir} ${c.qid}`);
  for (const eq of c.equiv) {
    assert(ML.expr.equal(eq, pt.answer, vars), `Equivalence failed: ${c.dir} ${c.qid} (${eq} vs ${pt.answer})`);
  }
  for (const wr of c.wrong) {
    assert(!ML.expr.equal(wr, pt.answer, vars), `Wrong expr accepted: ${c.dir} ${c.qid} (${wr} vs ${pt.answer})`);
  }
  // 检查拼式块是否能拼出答案（无 ^3 时检查能否用连乘）
  const allowedIds = new Set([...vars, ...(pt.extra || [])]);
  if (pt.answer.includes('^3') && !(pt.extra || []).includes('^3')) {
    // 若使用 n*n*n 替代，验证 n*n*n 确实等价于答案
    assert(ML.expr.equal(c.equiv[0], pt.answer, vars));
  }
  // 检查是否有未知符号不在 vars 或 extra 中
  const tokens = pt.answer.match(/[A-Za-z][A-Za-z0-9_]*/g) || [];
  for (const tk of tokens) {
    if (tk !== 'sqrt' && !allowedIds.has(tk)) {
      recordFinding('P0', c.dir, 'questions.json', 0, `${c.qid} part ${c.pi} expr 答案含未知块 "${tk}"`);
    }
  }
  exprTested++;
}
console.log(`[PASS] expr 对抗测试: ${exprTested} 题全部通过（标准式 + 等价变形 + 错式拒绝 + 符号块核查）`);

/* =====================================================================
 *  PART B: 全部 plot 题对抗测试（linfit 自洽性 + 网格对齐 + 平移截距拒绝）
 * ===================================================================== */
let plotTested = 0;
for (const dir of moduleDirs) {
  for (const q of allQuestions[dir]) {
    (q.parts || []).forEach((pt, pi) => {
      if (pt.type !== 'plot') return;
      plotTested++;
      const xs = pt.points.map(p => p[0]);
      const ys = pt.points.map(p => p[1]);
      const fit = ML.phys.linfit(xs, ys);
      const tolP = pt.ptTol || pt.snap;
      const fitTol = pt.fitTol || tolP[1];

      // 1. 坐标范围检查
      for (const p of pt.points) {
        assert(p[0] >= pt.x[0] && p[0] <= pt.x[1] && p[1] >= pt.y[0] && p[1] <= pt.y[1],
          `${dir} ${q.id} point out of range: ${p}`);
      }

      // 2. 最小二乘斜率必须在 [slope - tol, slope + tol] 内
      assert(Math.abs(fit.k - pt.slope) <= pt.tol,
        `${dir} ${q.id} linfit slope ${fit.k} outside ${pt.slope} ± ${pt.tol}`);

      // 3. 最小二乘直线本身必须能通过 gradePlot
      const p1 = [pt.x[0], fit.b + fit.k * pt.x[0]];
      const p2 = [pt.x[1], fit.b + fit.k * pt.x[1]];
      const gFit = gradePlot(pt, pt.points, p1, p2);
      assert(gFit.ok, `${dir} ${q.id} linfit failed own gradePlot: ${JSON.stringify(gFit)}`);

      // 4. 网格吸附点集必须能通过 matchPlotPoints
      const snappedPts = pt.points.map(p => [
        ML.phys.roundTo(p[0], pt.snap[0]),
        ML.phys.roundTo(p[1], pt.snap[1])
      ]);
      assert(matchPlotPoints(snappedPts, pt.points, tolP),
        `${dir} ${q.id} snapped points failed matchPlotPoints`);

      // 5. 对抗：正确斜率但平移错误截距（必须拒绝）
      const maxRes = Math.max(...pt.points.map(p => Math.abs(fit.b + pt.slope * p[0] - p[1])));
      const badShift = fitTol + maxRes + 0.05;
      const gShiftUp = gradePlot(pt, pt.points, [0, fit.b + badShift], [1, fit.b + badShift + pt.slope]);
      const gShiftDn = gradePlot(pt, pt.points, [0, fit.b - badShift], [1, fit.b - badShift + pt.slope]);
      assert(!gShiftUp.ok && !gShiftDn.ok, `${dir} ${q.id} accepted shifted intercept!`);

      // 6. 对抗：缺一点或斜率超差（必须拒绝）
      const gMiss = gradePlot(pt, pt.points.slice(0, -1), p1, p2);
      assert(!gMiss.ok, `${dir} ${q.id} accepted missing point!`);
      const badK = pt.slope + pt.tol + 0.05;
      const gBadK = gradePlot(pt, pt.points, [0, fit.b], [1, fit.b + badK]);
      assert(!gBadK.ok, `${dir} ${q.id} accepted out-of-tol slope!`);
    });
  }
}
console.log(`[PASS] plot 对抗测试: ${plotTested} 题全部通过（linfit 自洽、snap 网格对齐、截距平移拒绝）`);

/* =====================================================================
 *  PART C: numeric 题有效数字与参考显示值对抗检查
 * ===================================================================== */
let numTested = 0;
let numFailures = 0;
for (const dir of moduleDirs) {
  for (const q of allQuestions[dir]) {
    (q.parts || []).forEach((pt, pi) => {
      if (pt.type !== 'numeric') return;
      numTested++;
      if (!pt.sig) return;
      const refShow = pt.show != null ? String(pt.show) : ML.math.sig(pt.answer, pt.sig);
      // 跳过带括号说明的参考展示（如 E08 Q5 part 3 "5.0（4.8~5.2 均可）"）
      const pureShow = refShow.replace(/（.*$/, '').trim();
      const v = ML.math.parseNum(pureShow);
      const tol = pt.tol != null ? pt.tol : Math.abs(pt.answer) * 0.01;
      const okV = isFinite(v) && Math.abs(v - pt.answer) <= tol + 1e-12;
      const sigCnt = ML.math.countSig(pureShow);
      if (!okV || sigCnt !== pt.sig) {
        numFailures++;
        recordFinding(
          'P0',
          dir,
          'questions.json',
          0,
          `${q.id} part ${pi} (${pt.quizId}): answer=${pt.answer}, sig=${pt.sig}, refShow="${pureShow}", countSig("${pureShow}")=${sigCnt} !== ${pt.sig}（用户按参考值输入会被判有效数字错误！）`
        );
      }
    });
  }
}
console.log(`[INFO] numeric 有效数字对抗检查: 共 ${numTested} 题，发现 ${numFailures} 处参考值与 countSig 冲突`);

/* =====================================================================
 *  PART D: E00–E11 物理边界与文案一致性对抗验证
 * ===================================================================== */
// E00: 电表 1/2/5 估读、5倍量程、反偏、电阻箱、欧姆表
assert(ML.meters.diagnosePointer('0.27', 0.27, 'A0.6').ok);
assert(ML.meters.diagnosePointer('1.35', 0.27, 'A0.6').code === 'E_WRONG_RANGE');
assert(ML.meters.diagnosePointer('11.0', 11.0, 'V15').ok);
assert(ML.meters.diagnosePointer('11.00', 11.0, 'V15').code === 'E_ESTIMATE');
assert(ML.meters.diagnosePointer('1.00', 1.0, 'A0.6', { reversed: true }).code === 'E_REVERSED');
assert(ML.meters.resBox.value([{ mult: 1000, digit: 3 }, { mult: 100, digit: 6 }, { mult: 10, digit: 0 }, { mult: 1, digit: 8 }]) === 3608);
assert(ML.meters.ohmmeter.diagnose('14', 140, 10).code === 'E_MULT');

// E01: 伏安法临界阻值、外接/内接偏差、限流调压、分压死区
assert(Math.abs(Math.sqrt(0.5 * 3000) - 38.73) < 0.01);
const e01_err1 = ML.circuit.solveVA({ E: 3, r: 0.5, Rx: 2000, RA: 0.5, RV: 3000, mode: 'outer', rheostat: { type: 'divider', Rmax: 10, x: 0.6 } });
assert(Math.abs(e01_err1.R_meas - 1200) < 1e-4 && Math.abs(e01_err1.relErr + 0.40) < 1e-4);
const e01_err2 = ML.circuit.solveVA({ E: 3, r: 0.5, Rx: 5, RA: 0.5, RV: 3000, mode: 'inner', rheostat: { type: 'limiter', Rmax: 10, x: 0.6 } });
assert(Math.abs(e01_err2.R_meas - 5.5) < 1e-6 && Math.abs(e01_err2.relErr - 0.10) < 1e-6);
const e01_err3 = ML.circuit.solveVA({ E: 3, r: 0.5, Rx: 2000, RA: 0.5, RV: 3000, mode: 'inner', rheostat: { type: 'limiter', Rmax: 10, x: 0 } });
assert(e01_err3.U_V > 2.97 && e01_err3.U_V < 3.00);
const e01_err4 = ML.circuit.solveVA({ E: 3, r: 0.5, Rx: 5, RA: 0.5, RV: 3000, mode: 'outer', rheostat: { type: 'divider', Rmax: 500, x: 0.8 } });
assert(e01_err4.U_V < 0.16);
const e01_err5 = ML.circuit.solveVA({ E: 3, r: 0.5, Rx: 5, RA: 0.5, RV: 3000, mode: 'outer', rheostat: { type: 'divider', Rmax: 10, x: 1.0 } });
assert(Math.abs(e01_err5.I_A - 0.48) < 0.02);

// E02: 金属丝电阻率与温度/长度/内接误差
const dM = 0.400e-3, lM = 0.500, rho0 = 1.10e-6;
const R0_wire = rho0 * lM / (Math.PI * dM * dM / 4);
assert(Math.abs(R0_wire - 4.3768) < 0.01);
const e02_in = ML.circuit.solveVA({ E: 3, r: 0.5, Rx: R0_wire, RA: 0.5, RV: 3000, mode: 'inner', rheostat: { type: 'divider', Rmax: 10, x: 0.6 } });
const rho_in = Math.PI * dM * dM * e02_in.R_meas / (4 * lM);
assert(Math.abs(rho_in - 1.226e-6) < 0.01e-6);
const e02_hot = R0_wire * (1 + 0.004 * 50);
assert(Math.abs(e02_hot - 5.252) < 0.01);

// E03: 半偏法、电桥、伏伏法
const e03_ha = ML.circuit.solveHalfBias({ kind: 'ammeter', E: 0.3, r: 0.5, Rg: 120, R1: 180, R2: 72.1, S1: true, S2: true });
assert(Math.abs(e03_ha.Ig * 1e3 - 0.5) < 0.01);
const e03_hv0 = ML.circuit.solveHalfBias({ kind: 'voltmeter', E: 6, r: 0.5, Rg: 3000, Rslide: 200, x: 0.504, R2: 3025, S1: true, S2: true });
const e03_hv1 = ML.circuit.solveHalfBias({ kind: 'voltmeter', E: 6, r: 0.5, Rg: 3000, Rslide: 200, x: 0.504, R2: 3025, S1: true, S2: false });
assert(e03_hv1.U_meter / e03_hv0.U_meter > 0.5 && e03_hv1.U_div > e03_hv0.U_div);
const e03_br = ML.circuit.solveBridge({ E: 3, r: 0.5, R1: 100, R2: 200, R3: 75, Rx: 150, Rg: 200 });
assert(e03_br.balanced);
const e03_brBad = ML.circuit.solveBridge({ E: 3, r: 0.5, R1: 100, R2: 200, R3: 90, Rx: 150, Rg: 200 });
assert(!e03_brBad.balanced && Math.abs(e03_brBad.Ig) > 1e-4);

// E04: 表头改装与校准 MNA 网络
const e04_s1 = ML.circuit.solve({ nodes: 3, ground: 0, components: [{ type: 'V', id: 'v', p: 1, n: 0, E: 3.0, r: 0.1 }, { type: 'R', id: 'G', a: 1, b: 2, R: 180 }, { type: 'R', id: 'R', a: 2, b: 0, R: 3000 }] });
const e04_conv1 = (e04_s1.branchI.G / 1e-3) * 3.0;
assert(Math.abs(e04_conv1 - 2.83) < 0.02);
const rPar = (2620 * 10000) / (2620 + 10000);
assert(Math.abs(rPar - 2076.07) < 0.5);
const e04_s2 = ML.circuit.solve({ nodes: 3, ground: 0, components: [{ type: 'V', id: 'v', p: 1, n: 0, E: 2.5, r: 0.01 }, { type: 'R', id: 'G', a: 1, b: 2, R: 180 }, { type: 'R', id: 'R', a: 2, b: 0, R: rPar }] });
assert(Math.abs((e04_s2.branchI.G / 1e-3) * 3.0 - 3.32) < 0.02);

// E05: 测电源电动势与内阻（图甲外接 vs 图丙内接）
const e05_out1 = ML.circuit.solveEmf({ mode: 'outer', E: 1.5, r: 1.5, RA: 0.5, RV: 3000, Rload: 2 });
const e05_out2 = ML.circuit.solveEmf({ mode: 'outer', E: 1.5, r: 1.5, RA: 0.5, RV: 3000, Rload: 18 });
const kOut = (e05_out2.U_V - e05_out1.U_V) / (e05_out2.I_A - e05_out1.I_A);
const EOut = e05_out1.U_V - kOut * e05_out1.I_A;
assert(EOut < 1.5 && -kOut < 1.5);
const e05_in1 = ML.circuit.solveEmf({ mode: 'inner', E: 1.5, r: 0.15, RA: 0.5, RV: 3000, Rload: 2 });
const e05_in2 = ML.circuit.solveEmf({ mode: 'inner', E: 1.5, r: 0.15, RA: 0.5, RV: 3000, Rload: 18 });
const kIn = (e05_in2.U_V - e05_in1.U_V) / (e05_in2.I_A - e05_in1.I_A);
const EIn = e05_in1.U_V - kIn * e05_in1.I_A;
assert(Math.abs(EIn - 1.5) < 1e-5 && Math.abs(-kIn - 0.65) < 1e-5);

// E06: 安阻法/伏阻法/水果电池
const e06_sc = ML.circuit.solveEmf({ mode: 'AR', E: 1.5, r: 1.2, RA: 0.5, R0: 0, Rload: 0 });
assert(Math.abs(e06_sc.I_A - 0.882) < 0.01);
const xsFruit = [], ysFruit = [];
for (const R of [1000, 2000, 3000, 5000]) {
  const sf = ML.circuit.solveEmf({ mode: 'VR', E: 1.0, r: 3000, RV: 3000, R0: 0, Rload: R });
  xsFruit.push(1 / R); ysFruit.push(1 / sf.U_V);
}
const fitFruit = ML.phys.linfit(xsFruit, ysFruit);
assert(Math.abs(1 / fitFruit.b - 0.5) < 1e-4);

// E07: 欧姆表老化与换挡不调零
const e07_old = ML.circuit.solveOhmmeter({ E0: 1.5, E: 1.2, Ig: 1.5 / 150, Rg: 5, autoZero: true, Rx: 150 });
assert(Math.abs(e07_old.R_read - 187.5) < 1e-6);
const e07_noZero = ML.circuit.solveOhmmeter({ E0: 1.5, E: 1.5, Ig: 1.5 / 1500, Rg: 5, autoZero: false, RintActual: 150, Rx: 1500 });
assert(Math.abs(e07_noZero.R_read - 150) < 1e-6);

// E08: RC 充放电
const e08_cv = ML.em.rcCurve({ E: 6, R: 1000, C: 2200e-6, mode: 'discharge', u0: 6, tMax: 15, n: 200 });
assert(Math.abs(e08_cv.tau - 2.2) < 1e-9 && Math.abs(e08_cv.qTrue - 0.0132) < 1e-9);
const e08_half = ML.em.rcCurve({ E: 6, R: 1000, C: 2200e-6, mode: 'discharge', u0: 6 * 0.65, tMax: 15, n: 200 });
assert(Math.abs(e08_half.qTrue - 0.00858) < 1e-6);

// E09: 楞次定律
const e09_stop = ML.em.lenzStep({ z: 0, v: 0, polarity: 'N', N: 200, Rcoil: 1000 });
assert(e09_stop.I === 0);
const e09_in = ML.em.lenzStep({ z: -0.04, v: 0.3, polarity: 'N', N: 200, Rcoil: 1000 });
const e09_out = ML.em.lenzStep({ z: -0.04, v: -0.3, polarity: 'N', N: 200, Rcoil: 1000 });
assert(e09_in.I * e09_out.I < 0);

// E10: 变压器
assert(ML.em.transformer({ U1: 6, n1: 400, n2: 800, isAC: false }).U2 === 0);
assert(Math.abs(ML.em.transformer({ U1: 6, n1: 400, n2: 800, isAC: true, core: 'closed' }).U2 - 11.52) < 1e-6);
assert(Math.abs(ML.em.transformer({ U1: 6, n1: 400, n2: 800, isAC: true, core: 'loose' }).U2 - 7.44) < 1e-6);
assert(Math.abs(ML.em.transformer({ U1: 6, n1: 400, n2: 800, isAC: true, core: 'none' }).U2 - 0.96) < 1e-6);
assert(Math.abs(ML.em.transformer({ U1: 16, n1: 400, n2: 800, isAC: true, core: 'closed' }).U2 - 30.72) < 1e-6);

// E11: 传感器
const e11_err0 = ML.em.sensorDivider({ E: 6, Rs: ML.em.ldrResistance(100), R0: 5000, pos: 'top', U_th: 3 });
assert(e11_err0.triggered && Math.abs(e11_err0.U_out - 3.68) < 0.02);
const e11_err1 = ML.em.sensorDivider({ E: 6, Rs: ML.em.ldrResistance(50), R0: 3000, pos: 'bottom', U_th: 3 });
assert(e11_err1.triggered && Math.abs(e11_err1.U_out - 3.84) < 0.02);
const e11_ideal = ML.em.sensorDivider({ E: 6, Rs: ML.em.ntcResistance(65, 5000, 3450), R0: 1500, pos: 'top', U_th: 3 });
const e11_coil = ML.em.sensorDivider({ E: 6, Rs: ML.em.ntcResistance(65, 5000, 3450), R0: 1500, Rcoil: 2000, pos: 'top', U_th: 3 });
assert(e11_ideal.triggered && !e11_coil.triggered);

console.log('[PASS] E00–E11 物理边界与文案一致性对抗检查全部通过');
console.log('\n=== 发现的缺陷汇总 ===');
if (findings.length === 0) {
  console.log('未发现缺陷');
} else {
  for (const f of findings) {
    console.log(`[${f.severity}] ${f.moduleId} (${f.file}): ${f.detail}`);
  }
}
