import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.resolve(__dirname, '../../core');

const ctx = { window: {}, console, Math, Number, String, Array, Object, isFinite, isNaN, parseFloat, parseInt };
ctx.window = ctx;
vm.createContext(ctx);
for (const f of ['math.js', 'physics.js', 'instruments/meters-model.js']) {
  vm.runInContext(fs.readFileSync(path.join(CORE, f), 'utf8'), ctx, { filename: f });
}
const { ML } = ctx;
const MT = ML.meters;

// 1. 1/2/5 估读规则正向校验
assert.equal(MT.diagnosePointer('0.27', 0.27, 'A0.6').ok, true, '0~0.6 A 读 0.27 应正确');
assert.equal(MT.diagnosePointer('1.35', 1.35, 'A3').ok, true, '0~3 A 读 1.35 应正确');
assert.equal(MT.diagnosePointer('2.20', 2.20, 'V3').ok, true, '0~3 V 对齐刻线补 0 读 2.20 应正确');
assert.equal(MT.diagnosePointer('11.0', 11.0, 'V15').ok, true, '0~15 V 5分度读 11.0 应正确');
assert.equal(MT.diagnosePointer('26.0', 26.0, 'mA50').ok, true, '0~50 mA 1分度读 26.0 应正确');
assert.equal(MT.diagnosePointer('1.30', 1.30, 'V2.5').ok, true, '0~2.5 V 5分度读 1.30 应正确');

// 2. 估读位数错误（多估读 / 少估读）反例校验
const rV3Under = MT.diagnosePointer('2.2', 2.20, 'V3');
assert.equal(rV3Under.ok, false);
assert.equal(rV3Under.code, 'E_ESTIMATE', '0~3 V 漏写末尾 0 应判 E_ESTIMATE');

const rV15Over = MT.diagnosePointer('11.00', 11.0, 'V15');
assert.equal(rV15Over.ok, false);
assert.equal(rV15Over.code, 'E_ESTIMATE', '0~15 V 多估读成 11.00 应判 E_ESTIMATE');

const rA06Under = MT.diagnosePointer('0.3', 0.30, 'A0.6');
assert.equal(rA06Under.ok, false);
assert.equal(rA06Under.code, 'E_ESTIMATE', '0~0.6 A 漏写末尾 0 应判 E_ESTIMATE');

// 3. 5 倍量程错读反例校验
const rWrongA06 = MT.diagnosePointer('1.35', 0.27, 'A0.6');
assert.equal(rWrongA06.ok, false);
assert.equal(rWrongA06.code, 'E_WRONG_RANGE', '0~0.6 A 错按 3 A 读成 1.35 应判 E_WRONG_RANGE');

const rWrongA3 = MT.diagnosePointer('0.27', 1.35, 'A3');
assert.equal(rWrongA3.ok, false);
assert.equal(rWrongA3.code, 'E_WRONG_RANGE', '0~3 A 错按 0.6 A 读成 0.27 应判 E_WRONG_RANGE');

const rWrongV3 = MT.diagnosePointer('11.0', 2.20, 'V3');
assert.equal(rWrongV3.ok, false);
assert.equal(rWrongV3.code, 'E_WRONG_RANGE', '0~3 V 错按 15 V 读成 11.0 应判 E_WRONG_RANGE');

const rWrongV15 = MT.diagnosePointer('2.20', 11.0, 'V15');
assert.equal(rWrongV15.ok, false);
assert.equal(rWrongV15.code, 'E_WRONG_RANGE', '0~15 V 错按 3 V 读成 2.20 应判 E_WRONG_RANGE');

// 4. 正负接线柱接反反偏校验
const rRev = MT.diagnosePointer('-0.32', 0.32, 'A0.6', { reversed: true });
assert.equal(rRev.ok, false);
assert.equal(rRev.code, 'E_REVERSED', '接反反偏应判 E_REVERSED');

// 5. 旋钮电阻箱求和与诊断校验
const dials = [
  { mult: 1000, digit: 3 },
  { mult: 100, digit: 6 },
  { mult: 10, digit: 0 },
  { mult: 1, digit: 8 }
];
assert.equal(MT.resBox.value(dials), 3608, '电阻箱求和应为 3608');
assert.equal(MT.resBox.diagnose('3608', dials).ok, true, '电阻箱 3608 应正确');
assert.equal(MT.resBox.diagnose('368', dials).code, 'E_RESBOX', '漏看 0 占位应判 E_RESBOX');

// 6. 欧姆表刻度映射与倍率漏乘诊断校验
assert(Math.abs(MT.ohmmeter.baseScaleToFrac(15, 15) - 0.5) < 1e-9, '中值电阻处偏转比例应为 0.5');
assert(Math.abs(MT.ohmmeter.fracToBaseScale(0.5, 15) - 15) < 1e-9, '0.5 偏转反算刻度应为 15');
assert.equal(MT.ohmmeter.diagnose('1500', 1500, 100).ok, true, '×100 挡读 1500 应正确');
assert.equal(MT.ohmmeter.diagnose('15', 1500, 100).code, 'E_MULT', '漏乘 ×100 应判 E_MULT');
assert.equal(MT.ohmmeter.diagnose('14', 140, 10).code, 'E_MULT', '漏乘 ×10 应判 E_MULT');

// 7. questions.json 与 content.json 一致性校验
const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
const content = JSON.parse(fs.readFileSync(path.join(__dirname, 'content.json'), 'utf8'));
const errIds = new Set(content.errors.map(e => e.id));
assert(qs.length >= 5, 'questions.json 至少应有 5 道题');
for (const q of qs) {
  assert.equal(q.verified, true, `题目 ${q.id} 必须 verified: true`);
  assert(q.source && q.source.length > 0, `题目 ${q.id} 必须有 source`);
  for (const p of q.parts) {
    assert(p.explain && p.explain.length > 0, `题目 ${q.id} 必须有解析`);
    if (p.replay) assert(errIds.has(p.replay), `题目 ${q.id} replay=${p.replay} 必须在 errors[] 中`);
    if (p.type === 'numeric' && p.show != null) {
      const v = ML.math.parseNum(p.show);
      assert(Math.abs(v - p.answer) <= (p.tol || 0.01) + 1e-9, `题目 ${q.id} show=${p.show} 与 answer=${p.answer} 冲突`);
    }
    if (p.type === 'choice' || p.type === 'text-choice') {
      assert(p.answer >= 0 && p.answer < p.options.length, `题目 ${q.id} answer 越界`);
    }
  }
}

console.log(`E00 verify passed: ${qs.length} questions, 1/2/5 rules, 5x range, reversed, resBox & ohmmeter checks OK.`);
