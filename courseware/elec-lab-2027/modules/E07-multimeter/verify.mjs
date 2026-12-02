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
  'core/instruments/meters-model.js'
]) {
  const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  vm.runInContext(code, ctx, { filename: rel });
}

const { circuit, meters } = ctx.ML;

// 1. 欧姆表中值电阻校验：Rx = 15 * mult 时，frac = 0.5，R_read = Rx
for (const mult of [1, 10, 100, 1000]) {
  const Rmid = 15 * mult;
  const Ig = 1.5 / Rmid;
  const s = circuit.solveOhmmeter({ E0: 1.5, E: 1.5, Ig, Rg: 5, autoZero: true, Rx: Rmid });
  assert.ok(Math.abs(s.frac - 0.5) < 1e-6, `×${mult} 中值电阻处 frac 应为 0.5, 实测 ${s.frac}`);
  assert.ok(Math.abs(s.R_read - Rmid) < 1e-4, `×${mult} 中值电阻处读数应为 ${Rmid} Ω, 实测 ${s.R_read}`);
}

// 2. 换挡未重新欧姆调零反例：从 ×10 换至 ×100 未重新调零，测 1500 Ω 严重失真
const prevRint = 150; // ×10 挡内阻
const noRezero = circuit.solveOhmmeter({
  E0: 1.5, E: 1.5, Ig: 1.5 / 1500, Rg: 5, autoZero: false, RintActual: prevRint, Rx: 1500
});
assert.ok(noRezero.R_read < 200, `换挡未重调零测 1500 Ω 应严重失真偏小 (<200 Ω), 实测 ${noRezero.R_read.toFixed(1)} Ω`);

// 3. 电池电动势降低（1.50 V → 1.20 V）重新欧姆调零后测同一 150 Ω 电阻偏大 (+25%)
const aged = circuit.solveOhmmeter({
  E0: 1.5, E: 1.2, Ig: 1.5 / 150, Rg: 5, autoZero: true, Rx: 150
});
assert.ok(aged.frac < 0.5, `电池老化重调零后测中值电阻指针应偏左 (<0.5), 实测 ${aged.frac}`);
assert.ok(Math.abs(aged.R_read - 187.5) < 0.1, `1.20 V 电池重调零测 150 Ω 应偏大至 187.5 Ω, 实测 ${aged.R_read.toFixed(2)} Ω`);

// 4. 双手捏金属表笔并联人体电阻（10 kΩ）测 15 kΩ 电阻偏小至 6000 Ω
const RxBig = 15000;
const RxHuman = (RxBig * 10000) / (RxBig + 10000);
const humanRes = circuit.solveOhmmeter({
  E0: 1.5, E: 1.5, Ig: 1.5 / 15000, Rg: 5, autoZero: true, Rx: RxHuman
});
assert.ok(Math.abs(humanRes.R_read - 6000) < 1, `并联 10 kΩ 人体电阻测 15 kΩ 应偏小至 6000 Ω, 实测 ${humanRes.R_read.toFixed(1)} Ω`);

// 5. meters.ohmmeter 诊断校验
const dOk = meters.ohmmeter.diagnose('1500', 1500, 100);
const dNoMult = meters.ohmmeter.diagnose('15', 1500, 100);
assert.ok(dOk.ok, '欧姆表正确读数应判对');
assert.ok(!dNoMult.ok && dNoMult.code === 'E_MULT', '忘记乘倍率应准确诊断为 E_MULT');

// 6. questions.json 与 content.json 结构校验
const content = JSON.parse(fs.readFileSync(path.join(__dirname, 'content.json'), 'utf8'));
assert.equal(content.slug, 'elec-lab-e07');
assert.ok(Array.isArray(content.errors) && content.errors.length >= 5, 'errors 至少 5 项');
assert.ok(Array.isArray(content.reverse) && content.reverse.length >= 3, 'reverse 至少 3 项');

const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
assert.ok(qs.length >= 5, 'questions.json 至少 5 题');
for (const q of qs) {
  assert.equal(q.verified, true, `${q.id} 必须为 verified: true`);
  assert.ok(Array.isArray(q.parts) && q.parts.length >= 1, `${q.id} 至少包含 1 小问`);
}

console.log('E07 verify.mjs PASS: 欧姆表中值、换挡重调零、电池老化偏大、人体并联偏小及题库校验全部通过');
