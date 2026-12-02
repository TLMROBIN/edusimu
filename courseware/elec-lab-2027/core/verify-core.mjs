import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ctx = { window: {}, console, Math, Number, String, Array, Object, isFinite, isNaN, parseFloat, parseInt };
ctx.window = ctx;
vm.createContext(ctx);

for (const f of ['physics.js', 'instruments/circuit-solver.js', 'instruments/meters-model.js', 'instruments/em-model.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), ctx, { filename: f });
}
const { ML } = ctx;

// 1. circuit-solver: 伏安法内接 vs 外接偏差方向
const vaSmallOuter = ML.circuit.solveVA({ E: 3, r: 0.5, Rx: 5, RA: 0.5, RV: 3000, mode: 'outer', rheostat: { type: 'divider', Rmax: 20, x: 0.5 } });
const vaSmallInner = ML.circuit.solveVA({ E: 3, r: 0.5, Rx: 5, RA: 0.5, RV: 3000, mode: 'inner', rheostat: { type: 'divider', Rmax: 20, x: 0.5 } });
assert(vaSmallOuter.R_meas < 5 && Math.abs(vaSmallOuter.relErr) < 0.005, '外接测小电阻应略偏小且精度高');
assert(vaSmallInner.R_meas > 5 && Math.abs(vaSmallInner.R_meas - 5.5) < 1e-6, '内接测值应等于 Rx + RA');

// 2. 半偏法：闭合 S2 后干路电流增大，导致 R2 < Rg（测值偏小）
const hb1 = ML.circuit.solveHalfBias({ kind: 'ammeter', E: 3, r: 0.5, Rg: 100, R1: 14900, R2: 100, S1: true, S2: false });
const hb2 = ML.circuit.solveHalfBias({ kind: 'ammeter', E: 3, r: 0.5, Rg: 100, R1: 14900, R2: 100, S1: true, S2: true });
assert(hb2.Itot > hb1.Itot, '闭合 S2 总电阻减小，干路电流必然增大');
assert(hb2.Ig > hb1.Ig * 0.5, 'R2=Rg 时干路电流增大，故 Ig 仍略大于半偏值，需再调小 R2 才能半偏（R_测 < R_g）');

// 3. 惠斯通电桥平衡
const brBal = ML.circuit.solveBridge({ E: 3, R1: 100, R2: 200, R3: 150, Rx: 300, Rg: 200 });
assert(brBal.balanced && Math.abs(brBal.Ig) < 1e-9, 'R1/R2 = R3/Rx 时电桥应严格平衡');

// 4. 测电动势：图甲(outer) E_meas < E_true, 图丙(inner) E_meas = E_true 且 r_meas = r + RA
const emfOut1 = ML.circuit.solveEmf({ mode: 'outer', E: 1.5, r: 1.2, RA: 0.3, RV: 3000, Rload: 2 });
const emfOut2 = ML.circuit.solveEmf({ mode: 'outer', E: 1.5, r: 1.2, RA: 0.3, RV: 3000, Rload: 10 });
const kOut = (emfOut2.U_V - emfOut1.U_V) / (emfOut2.I_A - emfOut1.I_A);
const bOut = emfOut1.U_V - kOut * emfOut1.I_A;
assert(bOut < 1.5 && -kOut < 1.2, '图甲外接测得 E 与 r 均偏小');

const emfIn1 = ML.circuit.solveEmf({ mode: 'inner', E: 1.5, r: 1.2, RA: 0.3, RV: 3000, Rload: 2 });
const emfIn2 = ML.circuit.solveEmf({ mode: 'inner', E: 1.5, r: 1.2, RA: 0.3, RV: 3000, Rload: 10 });
const kIn = (emfIn2.U_V - emfIn1.U_V) / (emfIn2.I_A - emfIn1.I_A);
const bIn = emfIn1.U_V - kIn * emfIn1.I_A;
assert(Math.abs(bIn - 1.5) < 1e-6 && Math.abs(-kIn - 1.5) < 1e-6, '图丙内接测得 E 准确，r_meas = r + RA');

// 5. 欧姆表：电池电动势降低并重新调零后，测同一电阻读数偏大
const ohmFresh = ML.circuit.solveOhmmeter({ E0: 1.5, E: 1.5, Ig: 1e-3, autoZero: true, Rx: 1500 });
const ohmOld = ML.circuit.solveOhmmeter({ E0: 1.5, E: 1.2, Ig: 1e-3, autoZero: true, Rx: 1500 });
assert(Math.abs(ohmFresh.R_read - 1500) < 1e-6, '新电池中值电阻读数应准确');
assert(ohmOld.R_read > 1500, '旧电池重新调零后指针偏角变小，读数偏大');

// 6. 电表 1/2/5 估读诊断
assert(ML.meters.diagnosePointer('0.44', 0.44, 'A0.6').ok, '0.6A 挡保留 2 位小数应通过');
assert(ML.meters.diagnosePointer('0.440', 0.44, 'A0.6').code === 'E_ESTIMATE', '0.6A 挡多估读应提示错误');
assert(ML.meters.diagnosePointer('2.2', 0.44, 'A0.6').code === 'E_WRONG_RANGE', '看错 5 倍量程应识别');
assert(ML.meters.diagnosePointer('11.5', 11.5, 'V15').ok, '15V 挡保留 1 位小数应通过');

// 7. 电磁学模型
const rc = ML.em.rcCurve({ E: 6, R: 1000, C: 1000e-6, mode: 'charge', tMax: 5, n: 200 });
assert(Math.abs(rc.qTrue - 6e-3) < 1e-9, 'RC 总电荷量 Q=CE');
const txDC = ML.em.transformer({ U1: 6, n1: 400, n2: 800, isAC: false });
assert(txDC.U2 === 0, '直流接入变压器副线圈电压必为 0');
const txLoose = ML.em.transformer({ U1: 6, n1: 400, n2: 800, isAC: true, core: 'loose' });
assert(txLoose.U2 < txLoose.U2_ideal, '铁芯松动漏磁应使 U2 小于理想值');

const sHot = ML.em.sensorDivider({ E: 6, Rs: ML.em.ntcResistance(80), R0: 5000, pos: 'top', U_th: 3 });
const sCold = ML.em.sensorDivider({ E: 6, Rs: ML.em.ntcResistance(20), R0: 5000, pos: 'top', U_th: 3 });
assert(sHot.U_out > sCold.U_out && sHot.triggered && !sCold.triggered, 'NTC 在上臂时温度升高分压增大');

console.log('verify-core: ALL PASSED (10 assertions)');
