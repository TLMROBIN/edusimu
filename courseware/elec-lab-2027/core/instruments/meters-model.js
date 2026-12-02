/* ML.meters — 电学常用仪表读数规则、刻度映射与错因诊断模型（无 DOM，Node 与浏览器通用，ES2019）。 */
(function (ML) {
  'use strict';

  function parseNum(str) {
    if (ML.math && ML.math.parseNum) return ML.math.parseNum(str);
    var s = String(str).trim().replace(/−/g, '-').replace(/\s/g, '');
    var m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:[×x]10\^?([+-]?\d+))?$/);
    return m ? parseFloat(m[1]) * (m[2] ? Math.pow(10, parseInt(m[2], 10)) : 1) : NaN;
  }

  function decPlaces(str) {
    var s = String(str).trim().replace(/^[+−-]/, '').replace(/[×x]10\^?.*$/, '').replace(/\s/g, '');
    var dot = s.indexOf('.');
    return dot < 0 ? 0 : s.length - dot - 1;
  }

  function badInput(inputStr) {
    var t = String(inputStr == null ? '' : inputStr).trim();
    if (!t) return { ok: false, okVal: false, okSig: false, code: 'E_EMPTY', msg: '请输入读数' };
    return { ok: false, okVal: false, okSig: false, code: 'E_FORMAT', msg: '输入格式有误，请检查数字或小数点' };
  }

  var RANGES = {
    'A0.6': { max: 0.6, div: 0.02, unit: 'A', dec: 2, tol: 0.015, rule: '2', majorStep: 0.2, ticks: 30, name: '电流表 0~0.6 A' },
    'A3':   { max: 3.0, div: 0.1,  unit: 'A', dec: 2, tol: 0.025, rule: '1', majorStep: 1.0, ticks: 30, name: '电流表 0~3 A' },
    'V3':   { max: 3.0, div: 0.1,  unit: 'V', dec: 2, tol: 0.025, rule: '1', majorStep: 1.0, ticks: 30, name: '电压表 0~3 V' },
    'V15':  { max: 15.0, div: 0.5, unit: 'V', dec: 1, tol: 0.15,  rule: '5', majorStep: 5.0, ticks: 30, name: '电压表 0~15 V' },
    'mA5': { max: 5.0, div: 0.1, unit: 'mA', dec: 2, tol: 0.025, rule: '1', majorStep: 1.0, ticks: 50, name: '毫安挡 0~5 mA' },
    'mA50': { max: 50.0, div: 1.0, unit: 'mA', dec: 1, tol: 0.25, rule: '1', majorStep: 10.0, ticks: 50, name: '毫安挡 0~50 mA' },
    'V10':  { max: 10.0, div: 0.2, unit: 'V', dec: 1, tol: 0.15, rule: '2', majorStep: 2.0, ticks: 50, name: '电压挡 0~10 V' },
    'V2.5': { max: 2.5, div: 0.05, unit: 'V', dec: 2, tol: 0.015, rule: '5', majorStep: 0.5, ticks: 50, name: '电压挡 0~2.5 V' }
  };

  function getSpec(rangeKey) {
    return RANGES[rangeKey] || RANGES.V3;
  }

  function formatReading(val, rangeKey, zeroOffset) {
    var sp = getSpec(rangeKey);
    var disp = val + (zeroOffset || 0);
    return disp.toFixed(sp.dec);
  }

  /**
   * 指针电表读数诊断：
   * 检测量程看错（如 0.6A 与 3A 相差 5 倍，3V 与 15V 相差 5 倍）、估读位数错误、未机械调零、正负反接
   */
  function diagnosePointer(inputStr, trueVal, rangeKey, opts) {
    opts = opts || {};
    var sp = getSpec(rangeKey);
    var zeroOffset = opts.zeroOffset || 0;
    var reversed = !!opts.reversed;
    if (reversed) {
      return { ok: false, okVal: false, okSig: false, code: 'E_REVERSED', msg: '指针反偏！正、负接线柱接反，应立即断开调换接线柱。' };
    }
    var v = parseNum(inputStr);
    if (!isFinite(v)) return badInput(inputStr);
    var dec = decPlaces(inputStr);
    var dispVal = trueVal + zeroOffset;

    if (Math.abs(zeroOffset) > sp.tol && Math.abs(v - trueVal) <= sp.tol) {
      return {
        ok: false, okVal: false, okSig: dec === sp.dec, code: 'E_ZERO_OFFSET',
        msg: '表盘未机械调零（零点偏移 ' + (zeroOffset > 0 ? '+' : '') + zeroOffset.toFixed(sp.dec) + ' ' + sp.unit + '），你直接按理论值读数了，未按实际指针位置读数或未修正零误差。'
      };
    }
    // 检查是否看错 5 倍量程
    var altKey = { A0_6: 'A3', 'A0.6': 'A3', A3: 'A0.6', V3: 'V15', V15: 'V3' }[rangeKey];
    if (altKey) {
      var altVal = rangeKey === 'A0.6' || rangeKey === 'V3' ? dispVal * 5 : dispVal / 5;
      if (Math.abs(v - altVal) <= getSpec(altKey).tol * 1.5 && Math.abs(v - dispVal) > sp.tol) {
        return {
          ok: false, okVal: false, okSig: false, code: 'E_WRONG_RANGE',
          msg: '量程看错了！当前接入的是 ' + sp.name + '，你按另一个量程（5 倍关系）读数了。'
        };
      }
    }

    var okVal = Math.abs(v - dispVal) <= sp.tol + 1e-9;
    var nearVal = Math.abs(v - dispVal) <= sp.div * 1.5 + 1e-9;
    if (nearVal && dec !== sp.dec) {
      var ruleHint = sp.rule === '1'
        ? '最小分度为 ' + sp.div + ' ' + sp.unit + '（1 分度），需估读到下一位（保留 ' + sp.dec + ' 位小数）。'
        : '最小分度为 ' + sp.div + ' ' + sp.unit + '（' + sp.rule + ' 分度），只需估读到本位（保留 ' + sp.dec + ' 位小数）。';
      return { ok: false, okVal: okVal, okSig: false, code: 'E_ESTIMATE', msg: '有效数字/估读位数不对：' + ruleHint };
    }
    if (okVal) return { ok: true, okVal: true, okSig: true, code: 'OK', msg: '读数正确！' };
    return { ok: false, okVal: false, okSig: dec === sp.dec, code: 'E_VALUE', msg: '读数偏差较大，参考示数约为 ' + dispVal.toFixed(sp.dec) + ' ' + sp.unit + '。' };
  }

  /* 旋钮电阻箱（默认 4 档：×1000, ×100, ×10, ×1；可选 ×0.1） */
  var resBox = {
    value: function (dials) {
      var sum = 0;
      for (var i = 0; i < dials.length; i++) sum += (dials[i].digit || 0) * dials[i].mult;
      return Math.round(sum * 1000) / 1000;
    },
    diagnose: function (inputStr, dials) {
      var target = resBox.value(dials);
      var v = parseNum(inputStr);
      if (!isFinite(v)) return badInput(inputStr);
      if (Math.abs(v - target) <= 0.05) return { ok: true, okVal: true, okSig: true, code: 'OK', msg: '电阻箱读数正确！' };
      return { ok: false, okVal: false, okSig: false, code: 'E_RESBOX', msg: '请将各旋钮示数乘对应倍率后相加（参考值 ' + target + ' Ω）。' };
    }
  };

  /* 欧姆表盘刻度映射（标准中值刻度 15 Ω 或通用归一化刻度） */
  var ohmmeter = {
    // 已知指针偏转比例 frac ∈ (0, 1] 与标称中值 Rmid，返回表盘刻度示数（未乘倍率）
    fracToBaseScale: function (frac, baseMid) {
      baseMid = baseMid || 15;
      if (frac <= 1e-5) return Infinity;
      return baseMid * (1 / frac - 1);
    },
    baseScaleToFrac: function (scaleVal, baseMid) {
      baseMid = baseMid || 15;
      if (!isFinite(scaleVal) || scaleVal < 0) return 0;
      return baseMid / (baseMid + scaleVal);
    },
    diagnose: function (inputStr, trueOhm, mult) {
      var v = parseNum(inputStr);
      if (!isFinite(v)) return badInput(inputStr);
      var rel = Math.abs(v - trueOhm) / Math.max(1, trueOhm);
      if (rel <= 0.06) return { ok: true, okVal: true, okSig: true, code: 'OK', msg: '欧姆表读数正确！' };
      if (Math.abs(v - trueOhm / mult) / Math.max(1, trueOhm / mult) <= 0.08) {
        return { ok: false, okVal: false, okSig: false, code: 'E_MULT', msg: '忘记乘以倍率“×' + mult + '”了！' };
      }
      return { ok: false, okVal: false, okSig: false, code: 'E_OHM', msg: '请从右向左读最上方Ω刻度线，再乘当前倍率 ×' + mult + '。' };
    }
  };

  ML.meters = {
    RANGES: RANGES,
    getSpec: getSpec,
    formatReading: formatReading,
    diagnosePointer: diagnosePointer,
    resBox: resBox,
    ohmmeter: ohmmeter
  };
})(window.ML = window.ML || {});
