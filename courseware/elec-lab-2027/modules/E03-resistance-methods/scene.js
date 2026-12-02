/* E03 scene.js — 测量电阻的拓展方法（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: { method: 'halfA' },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }

  function defaultState(method) {
    if (method === 'halfA') return { method: 'halfA', E: 3.0, r: 0.5, Rg: 120, R1: 2880, R2: 115.2, S1: true, S2: false };
    if (method === 'halfV') return { method: 'halfV', E: 6.0, r: 0.5, Rg: 3000, Rslide: 200, x: 0.51, R2: 3050, S1: true, S2: true };
    if (method === 'subst') return { method: 'subst', E: 3.0, r: 0.5, R0: 50, RA: 1.0, Rx: 125, Rbox: 125, pos: 1, refI: null };
    if (method === 'bridge') return { method: 'bridge', E: 3.0, r: 0.5, R1: 100, R2: 200, R3: 75, Rx: 150, Rg: 200 };
    return { method: 'vaext', sub: 'VV', E: 6.0, r: 0.5, r1: 3000, r2: 15000, R0: 50, Rx: 1500 };
  }

  function fmt(v, d) {
    return (v != null && isFinite(v)) ? Number(v).toFixed(d) : '—';
  }



  function solveCircuit(cfg) {
    var m = cfg.method || 'halfA';
    if (m === 'halfA') {
      var sa = ML.circuit.solveHalfBias({
        kind: 'ammeter', E: cfg.E != null ? cfg.E : 3.0, r: cfg.r != null ? cfg.r : 0.5,
        Rg: cfg.Rg != null ? cfg.Rg : 120, R1: cfg.R1 != null ? cfg.R1 : 2880,
        R2: cfg.R2 != null ? cfg.R2 : 115.2, S1: cfg.S1 !== false, S2: !!cfg.S2
      });
      var rMeasA = cfg.S2 ? cfg.R2 : NaN;
      var relA = isFinite(rMeasA) ? (rMeasA - sa.R_true) / sa.R_true : NaN;
      return { ok: sa.ok, Ig: sa.Ig, Itot: sa.Itot, U_meter: sa.U_meter, R_meas: rMeasA, R_true: sa.R_true, relErr: relA };
    }
    if (m === 'halfV') {
      var sv = ML.circuit.solveHalfBias({
        kind: 'voltmeter', E: cfg.E != null ? cfg.E : 6.0, r: cfg.r != null ? cfg.r : 0.5,
        Rg: cfg.Rg != null ? cfg.Rg : 3000, Rslide: cfg.Rslide != null ? cfg.Rslide : 200,
        x: cfg.x != null ? cfg.x : 0.504, R2: cfg.R2 != null ? cfg.R2 : 3050,
        S1: cfg.S1 !== false, S2: !!cfg.S2
      });
      var rMeasV = !cfg.S2 ? cfg.R2 : NaN;
      var relV = isFinite(rMeasV) ? (rMeasV - sv.R_true) / sv.R_true : NaN;
      return { ok: sv.ok, Ig: sv.Ig, Itot: sv.Itot, U_meter: sv.U_meter, U_div: sv.U_div || 0, R_meas: rMeasV, R_true: sv.R_true, relErr: relV };
    }
    if (m === 'subst') {
      var Rload = cfg.pos === 2 ? cfg.Rbox : cfg.Rx;
      var ss = ML.circuit.solve({
        nodes: 3, ground: 0,
        components: [
          { type: 'V', id: 'src', p: 1, n: 0, E: cfg.E || 3.0, r: cfg.r || 0.5 },
          { type: 'R', id: 'R0', a: 1, b: 2, R: (cfg.R0 || 50) + (cfg.RA || 1.0) },
          { type: 'R', id: 'load', a: 2, b: 0, R: Math.max(0.1, Rload) }
        ]
      });
      var I = ss.branchI.load;
      return { ok: ss.ok, I: I, R_meas: cfg.Rbox, R_true: cfg.Rx, relErr: (cfg.Rbox - cfg.Rx) / cfg.Rx };
    }
    if (m === 'bridge') {
      var sb = ML.circuit.solveBridge({
        E: cfg.E || 3.0, r: cfg.r || 0.5, R1: cfg.R1 || 100, R2: cfg.R2 || 200,
        R3: cfg.R3 || 75, Rx: cfg.Rx || 150, Rg: cfg.Rg || 200
      });
      var rMeasB = ((cfg.R2 || 200) / (cfg.R1 || 100)) * (cfg.R3 || 75);
      return { ok: sb.ok, VA: sb.VA, VB: sb.VB, Ig: sb.Ig, balanced: sb.balanced, R_meas: rMeasB, R_true: cfg.Rx || 150, relErr: (rMeasB - (cfg.Rx || 150)) / (cfg.Rx || 150) };
    }
    // vaext: 'VV' 或 'AA'
    if (cfg.sub === 'AA') {
      var rA1 = cfg.r1 || 20, rA2 = cfg.r2 || 1.0, R0a = cfg.R0 || 50, RxA = cfg.Rx || 40;
      var sa2 = ML.circuit.solve({
        nodes: 4, ground: 0,
        components: [
          { type: 'V', id: 'src', p: 1, n: 0, E: cfg.E || 3.0, r: cfg.r || 0.5 },
          { type: 'R', id: 'R0', a: 1, b: 2, R: R0a },
          { type: 'R', id: 'A2', a: 2, b: 3, R: rA2 },
          { type: 'R', id: 'A1', a: 3, b: 0, R: rA1 },
          { type: 'R', id: 'Rx', a: 3, b: 0, R: RxA }
        ]
      });
      var I1 = sa2.branchI.A1, I2 = sa2.branchI.A2;
      var rCalcA = (I1 * rA1) / Math.max(1e-9, I2 - I1);
      return { ok: sa2.ok, sub: 'AA', I1: I1, I2: I2, R_meas: rCalcA, R_true: RxA, relErr: (rCalcA - RxA) / RxA };
    } else {
      var rV1 = cfg.r1 || 3000, rV2 = cfg.r2 || 15000, RxV = cfg.Rx || 1500;
      var sv2 = ML.circuit.solve({
        nodes: 3, ground: 0,
        components: [
          { type: 'V', id: 'src', p: 1, n: 0, E: cfg.E || 6.0, r: cfg.r || 0.5 },
          { type: 'R', id: 'V2', a: 1, b: 0, R: rV2 },
          { type: 'R', id: 'V1', a: 1, b: 2, R: rV1 },
          { type: 'R', id: 'Rx', a: 2, b: 0, R: RxV }
        ]
      });
      var U1 = sv2.branchV.V1, U2 = sv2.branchV.V2;
      var rCalcV = ((U2 - U1) / Math.max(1e-9, U1)) * rV1;
      return { ok: sv2.ok, sub: 'VV', U1: U1, U2: U2, dU: U2 - U1, R_meas: rCalcV, R_true: RxV, relErr: (rCalcV - RxV) / RxV };
    }
  }

  var bench = null;

  /* =====================================================================
   *  ② 做·实验（5 种拓展方法同台切换 + 2.5D 仪器 + 实时曲线）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    var m0 = (S.bench && S.bench.method) || 'halfA';
    this.b = defaultState(m0);
    this.dragTarget = null;

    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由'));
    this.methodChips = h('div.seg',
      h('button.chip', { type: 'button', data: { m: 'halfA' }, onclick: function () { self.switchMethod('halfA'); } }, '流半偏'),
      h('button.chip', { type: 'button', data: { m: 'halfV' }, onclick: function () { self.switchMethod('halfV'); } }, '压半偏'),
      h('button.chip', { type: 'button', data: { m: 'subst' }, onclick: function () { self.switchMethod('subst'); } }, '替代法'),
      h('button.chip', { type: 'button', data: { m: 'bridge' }, onclick: function () { self.switchMethod('bridge'); } }, '电桥法'),
      h('button.chip', { type: 'button', data: { m: 'vaext' }, onclick: function () { self.switchMethod('vaext'); } }, '伏伏·安安'));
    this.autoBtn = h('button.btn.cyan', { type: 'button', onclick: function () { self.autoTune(); } }, '一键调准');
    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置');
    var topBar = h('div.bench-top', this.modeChips, this.methodChips, h('div.spacer'), this.autoBtn, this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    this.chartHead = h('div.bench-chart-head', h('span', '实时物理特性曲线'));
    this.chartMount = h('div');
    this.chartBox.append(this.chartHead, this.chartMount);
    this.chart = new ML.Chart(this.chartMount, { x: [0, 1], y: [0, 1], xLabel: 'x', yLabel: 'y', height: 148 });

    this.side = h('aside.bench-side');
    var leftCol = h('div.bench-left', this.stageWrap, this.chartBox);
    this.benchEl = h('div.bench', topBar, this.bannerEl, h('div.bench-row', leftCol, this.side));
    el.appendChild(this.benchEl);

    this.stage = new ML.stage.Stage(this.stageWrap, { layers: ['bg', 'fg'] });
    this.stage.on('bg', function (ctx, w, hh) { self.drawBg(ctx, w, hh); });
    this.stage.on('fg', function (ctx, w, hh) { self.drawFg(ctx, w, hh); });
    this.mag = new ML.stage.Magnifier(this.stageWrap, { zoom: 3, size: 146 });
    this.bindPointer();
    this.setMode(this.mode, true);
    this.syncMethodChips();
    this.renderSide();
    this.updateAll();
  }

  Bench.prototype.syncMethodChips = function () {
    var m = this.b.method;
    ML.$$('.chip', this.methodChips).forEach(function (c) { c.classList.toggle('on', c.dataset.m === m); });
  };

  Bench.prototype.saveBench = function () {
    ML.store.set({ bench: { method: this.b.method } });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      ML.toast(m === 'guided' ? '引导模式：按推荐步骤操作，误操作会提示原因' : '自由模式：任意调节参数，实时标出误差标签');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.switchMethod = function (m) {
    this.b = defaultState(m);
    this.lastSol = null;
    this.saveBench();
    this.syncMethodChips();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.reset = function () {
    this.b = defaultState(this.b.method);
    this.lastSol = null;
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已重置当前方法实验台', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    var def = defaultState(cfg.method || 'halfA');
    for (var k in cfg) {
      if (Object.prototype.hasOwnProperty.call(cfg, k)) def[k] = cfg[k];
    }
    this.b = def;
    this.lastSol = null;
    this.saveBench();
    this.syncMethodChips();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.autoTune = function () {
    var b = this.b;
    if (b.method === 'halfA') {
      b.S1 = true; b.S2 = true;
      var exactR2 = ((b.R1 + b.r) * b.Rg) / (b.R1 + b.r + b.Rg);
      b.R2 = Math.round(exactR2 * 10) / 10;
      ML.toast('已闭合 S2 并调电阻箱 R2 至表头半偏：' + b.R2.toFixed(1) + ' Ω', 'ok');
    } else if (b.method === 'halfV') {
      b.S1 = true; b.S2 = false;
      var targetU = solveCircuit(Object.assign({}, b, { S2: true })).U_meter / 2;
      var bestR2 = b.Rg, lo = 0, hi = 10000;
      for (var it = 0; it < 24; it++) {
        var mid = (lo + hi) / 2;
        var sm = solveCircuit({ method: 'halfV', E: b.E, r: b.r, Rg: b.Rg, Rslide: b.Rslide, x: b.x, R2: mid, S1: true, S2: false });
        if (sm.U_meter > targetU) lo = mid; else hi = mid;
        bestR2 = mid;
      }
      b.R2 = Math.round(bestR2);
      ML.toast('已断开 S2 并调 R2 至电压表半偏 (' + targetU.toFixed(3) + ' V)：R2 = ' + b.R2 + ' Ω', 'ok');
    } else if (b.method === 'subst') {
      b.pos = 2; b.Rbox = b.Rx;
      ML.toast('已切换至 2 端并调电阻箱 Rbox = ' + b.Rbox + ' Ω 复现原电流', 'ok');
    } else if (b.method === 'bridge') {
      b.R3 = Math.round((b.R1 / b.R2) * b.Rx * 10) / 10;
      ML.toast('已调电阻箱 R3 = ' + b.R3 + ' Ω 使灵敏电流计 IG = 0 平衡', 'ok');
    } else {
      b.sub = b.sub === 'VV' ? 'AA' : 'VV';
      if (b.sub === 'VV') { b.E = 6.0; b.r1 = 3000; b.r2 = 15000; b.Rx = 1500; }
      else { b.E = 3.0; b.r1 = 20; b.r2 = 1.0; b.R0 = 50; b.Rx = 40; }
      ML.toast('已切换至' + (b.sub === 'VV' ? '伏伏法 (V-V)' : '安安法 (A-A)'), 'ok');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.detectErrors = function () {
    var b = this.b, tags = [];
    if (b.method === 'halfA') {
      if (b.R1 < 500) tags.push('E1');
      if (b.S2 && b.R1 < 2500 && b.R1 >= 500) tags.push('E2');

    } else if (b.method === 'bridge') {
      var sol = solveCircuit(b);
      if (Math.abs(sol.Ig) > 2e-5) tags.push('E4');
    } else if (b.method === 'vaext' && b.sub === 'VV' && b.Rx <= 300) {
      tags.push('E5');
    }
    return tags;
  };

  Bench.prototype.updateAll = function () {
    var sol = solveCircuit(this.b);
    this.lastSol = sol;
    if (this.mode === 'free') {
      var errs = this.detectErrors();
      if (errs.length) {
        this.setBanner('<span><b>当前状态提示：</b>' + errs.map(function (id) { return ERR[id].name; }).join('、') + '</span>', '');
      } else {
        this.setBanner(null);
      }
    } else {
      this.setBanner(null);
    }
    this.updateReadout(sol);
    this.updateChart();
    this.stage.invalidate();
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.updateReadout = function (sol) {
    if (!this.readoutEl) return;
    var b = this.b;
    sol = sol || {};
    ML.clear(this.readoutEl);
    var halfMethod = b.method === 'halfA' || b.method === 'halfV';
    var isHalf = false;
    if (halfMethod && b.S1 && b.S2 === (b.method === 'halfA')) {
      var full = solveCircuit(Object.assign({}, b, { S2: !b.S2 }));
      isHalf = full.Ig > 0 && Math.abs(sol.Ig / full.Ig - 0.5) <= 0.001;
    }
    var errPct = (sol.relErr != null && isFinite(sol.relErr)) ? sol.relErr * 100 : NaN;
    if (halfMethod && !isHalf) errPct = NaN;
    var errStr = isFinite(errPct) ? ((errPct >= 0 ? '+' : '') + errPct.toFixed(2) + '%') : '—';
    var errGood = isFinite(errPct) && Math.abs(errPct) < 2.0;

    if (b.method === 'halfA') {
      this.readoutEl.append(
        h('div.readout-item', '表头 Ig：', h('b', fmt(sol.Ig != null ? sol.Ig * 1000 : NaN, 3) + ' mA')),
        h('div.readout-item', '干路 I总：', h('b', fmt(sol.Itot != null ? sol.Itot * 1000 : NaN, 3) + ' mA')),
        h('div.readout-item', '测得 R测：', h('b', isHalf ? fmt(sol.R_meas, 1) + ' Ω' : '待调至半偏')),
        h('div.readout-item', '真实 Rg：', h('b', b.Rg + ' Ω')),
        h('div.readout-err' + (isFinite(errPct) ? (errGood ? '.good' : '.bad') : ''), '系统误差：' + errStr + (isHalf && errPct < 0 ? '（偏小）' : ''))
      );
    } else if (b.method === 'halfV') {
      this.readoutEl.append(
        h('div.readout-item', '电压表 U：', h('b', fmt(sol.U_meter, 3) + ' V')),
        h('div.readout-item', '分压 Udiv：', h('b', fmt(sol.U_div, 3) + ' V')),
        h('div.readout-item', '测得 R测：', h('b', isHalf ? fmt(sol.R_meas, 0) + ' Ω' : '待调至半偏')),
        h('div.readout-item', '真实 RV：', h('b', b.Rg + ' Ω')),
        h('div.readout-err' + (isFinite(errPct) ? (errGood ? '.good' : '.bad') : ''), '系统误差：' + errStr + (isHalf && errPct > 0 ? '（偏大）' : ''))
      );
    } else if (b.method === 'subst') {
      var refStr = b.refI ? fmt(b.refI * 1000, 2) + ' mA' : '未记录';
      this.readoutEl.append(
        h('div.readout-item', '当前 I：', h('b', fmt(sol.I != null ? sol.I * 1000 : NaN, 2) + ' mA')),
        h('div.readout-item', '记录 I₁：', h('b', refStr)),
        h('div.readout-item', 'Rbox：', h('b', b.Rbox + ' Ω')),
        h('div.readout-item', '真实 Rx：', h('b', b.Rx + ' Ω')),
        h('div.readout-err' + (errGood ? '.good' : '.bad'), '偏差：' + errStr + (isFinite(errPct) && Math.abs(errPct) < 0.1 ? '（零系统误差）' : ''))
      );
    } else if (b.method === 'bridge') {
      var vDiff = (sol.VA != null && sol.VB != null) ? sol.VA - sol.VB : NaN;
      this.readoutEl.append(
        h('div.readout-item', '电流 IG：', h('b', fmt(sol.Ig != null ? sol.Ig * 1000 : NaN, 3) + ' mA')),
        h('div.readout-item', 'φA − φB：', h('b', fmt(vDiff, 3) + ' V')),
        h('div.readout-item', '算得 R测：', h('b', sol.balanced ? fmt(sol.R_meas, 1) + ' Ω' : '待调至零偏')),
        h('div.readout-item', '真实 Rx：', h('b', b.Rx + ' Ω')),
        h('div.readout-err' + (sol.balanced ? '.good' : '.bad'), sol.balanced ? '电桥已平衡（零系统误差）' : '未平衡，误差 ' + errStr)
      );
    } else if (sol.sub === 'VV') {
      this.readoutEl.append(
        h('div.readout-item', 'V₁ 示数：', h('b', fmt(sol.U1, 2) + ' V')),
        h('div.readout-item', 'V₂ 示数：', h('b', fmt(sol.U2, 2) + ' V')),
        h('div.readout-item', '差值 ΔU：', h('b', fmt(sol.dU, 2) + ' V')),
        h('div.readout-item', '算得 Rx：', h('b', fmt(sol.R_meas, 1) + ' Ω')),
        h('div.readout-err' + (sol.dU > 0.5 ? '.good' : '.bad'), sol.dU > 0.5 ? '双表示数差明显，无系统误差' : '警告：ΔU 过小，读数误差将被放大！')
      );
    } else {
      var dI = (sol.I1 != null && sol.I2 != null) ? (sol.I2 - sol.I1) * 1000 : NaN;
      this.readoutEl.append(
        h('div.readout-item', 'A₁ 示数：', h('b', fmt(sol.I1 != null ? sol.I1 * 1000 : NaN, 2) + ' mA')),
        h('div.readout-item', 'A₂ 示数：', h('b', fmt(sol.I2 != null ? sol.I2 * 1000 : NaN, 2) + ' mA')),
        h('div.readout-item', '差值 ΔI：', h('b', fmt(dI, 2) + ' mA')),
        h('div.readout-item', '算得 Rx：', h('b', fmt(sol.R_meas, 1) + ' Ω')),
        h('div.readout-err.good', '安安法理论零系统误差')
      );
    }
  };

  Bench.prototype.updateChart = function () {
    var b = this.b, pts = [], i;
    if (b.method === 'halfA') {
      for (i = 2; i <= 25; i++) {
        var r1 = i * b.Rg;
        var r2 = (r1 * b.Rg) / (r1 + b.Rg);
        pts.push([i, (r2 - b.Rg) / b.Rg * 100]);
      }
      this.chart.opts.x = [0, 26]; this.chart.opts.y = [-35, 2];
      this.chart.opts.xLabel = 'R₁ / Rg 倍数'; this.chart.opts.yLabel = '相对误差 / %';
      var curRatio = b.R1 / b.Rg;
      var curErr = ((b.R1 * b.Rg) / (b.R1 + b.Rg) - b.Rg) / b.Rg * 100;
      this.chart.set([
        { pts: pts, connect: true, color: '#1661FF', label: '电流表半偏误差曲线' },
        { pts: [[Math.min(25, curRatio), Math.max(-34, curErr)]], color: '#C7374B', label: '当前工作点' }
      ]);
    } else if (b.method === 'halfV') {
      for (i = 2000; i <= 4000; i += 200) {
        var s = solveCircuit({ method: 'halfV', E: b.E, r: b.r, Rg: b.Rg, Rslide: b.Rslide, x: b.x, R2: i, S1: true, S2: false });
        pts.push([i, s.U_meter]);
      }
      this.chart.opts.x = [2000, 4000]; this.chart.opts.y = [1.0, 2.0];
      this.chart.opts.xLabel = '串联电阻箱 R₂ / Ω'; this.chart.opts.yLabel = 'UV / V';
      var cur = solveCircuit(b);
      this.chart.set([
        { pts: pts, connect: true, color: '#C7374B', label: '电压表半偏调节曲线' },
        { pts: [[Math.max(2000, Math.min(4000, b.R2)), Math.max(1.0, Math.min(2.0, cur.U_meter))]], color: '#1661FF', label: '当前 R₂' }
      ]);
    } else if (b.method === 'subst') {
      for (i = 50; i <= 200; i += 15) {
        var ss = solveCircuit({ method: 'subst', E: b.E, r: b.r, R0: b.R0, RA: b.RA, Rx: b.Rx, Rbox: i, pos: 2 });
        pts.push([i, ss.I * 1000]);
      }
      var sRef = solveCircuit({ method: 'subst', E: b.E, r: b.r, R0: b.R0, RA: b.RA, Rx: b.Rx, Rbox: b.Rbox, pos: 1 });
      this.chart.opts.x = [50, 200]; this.chart.opts.y = [10, 35];
      this.chart.opts.xLabel = '电阻箱 Rbox / Ω'; this.chart.opts.yLabel = 'I / mA';
      this.chart.set([
        { pts: pts, connect: true, color: '#1661FF', label: 'Rbox 电流曲线' },
        { pts: [[50, sRef.I * 1000], [200, sRef.I * 1000]], connect: true, dash: true, color: '#25A870', label: '接 Rx 时电流 I₁' }
      ]);
    } else if (b.method === 'bridge') {
      for (i = 30; i <= 120; i += 10) {
        var sb = solveCircuit({ method: 'bridge', E: b.E, r: b.r, R1: b.R1, R2: b.R2, R3: i, Rx: b.Rx, Rg: b.Rg });
        pts.push([i, sb.Ig * 1000]);
      }
      this.chart.opts.x = [30, 120]; this.chart.opts.y = [-2.5, 2.5];
      this.chart.opts.xLabel = '桥臂 R₃ / Ω'; this.chart.opts.yLabel = 'IG / mA';
      var curB = solveCircuit(b);
      this.chart.set([
        { pts: pts, connect: true, color: '#12A9C4', label: '电桥失衡电流 IG-R₃' },
        { pts: [[b.R3, curB.Ig * 1000]], color: '#C7374B', label: '当前工作点' }
      ]);
    } else {
      var rxList = b.sub === 'VV' ? [300, 600, 1000, 1500, 2000] : [10, 20, 40, 60, 80];
      rxList.forEach(function (rxv) {
        var sv = solveCircuit({ method: 'vaext', sub: b.sub, E: b.E, r1: b.r1, r2: b.r2, R0: b.R0, Rx: rxv });
        pts.push([rxv, sv.R_meas]);
      });
      this.chart.opts.x = [0, b.sub === 'VV' ? 2200 : 90];
      this.chart.opts.y = [0, b.sub === 'VV' ? 2200 : 90];
      this.chart.opts.xLabel = '真实 Rx / Ω'; this.chart.opts.yLabel = '反推 R测 / Ω';
      this.chart.set([{ pts: pts, fit: true, color: '#25A870', label: 'R测 = R真（零系统误差）' }]);
    }
  };

  Bench.prototype.renderSide = function () {
    var self = this, b = this.b;
    ML.clear(this.side);
    function row(label, items) {
      var r = h('div.side-row', h('span.side-l', label));
      items.forEach(function (it) {
        r.appendChild(h('button.chip' + (it.on ? '.on' : ''), { type: 'button', onclick: it.fn }, it.t));
      });
      self.side.appendChild(r);
    }

    if (b.method === 'halfA') {
      this.side.appendChild(h('div.side-k', '电流表半偏法参数'));
      row('开关', [
        { t: b.S1 ? 'S₁:闭合' : 'S₁:断开', on: b.S1, fn: function () { b.S1 = !b.S1; self.renderSide(); self.updateAll(); } },
        { t: b.S2 ? 'S₂:闭合' : 'S₂:断开', on: b.S2, fn: function () { b.S2 = !b.S2; self.renderSide(); self.updateAll(); } }
      ]);
      row('R₁ 限流', [
        { t: '2880Ω(大)', on: b.R1 >= 2500, fn: function () { b.R1 = 2880; b.E = 3.0; self.renderSide(); self.updateAll(); } },
        { t: '180Ω(小)', on: b.R1 < 500, fn: function () {
          if (self.mode === 'guided') { ML.toast('R₁ 选太小会导致干路电流剧增！可切自由模式体验', 'warn'); return; }
          b.R1 = 180; b.E = 0.30; self.renderSide(); self.updateAll();
        } }
      ]);
      this.side.appendChild(h('div.side-row',
        h('span.side-l', 'R₂ 电阻箱'),
        h('button.btn', { type: 'button', onclick: function () { b.R2 = Math.max(10, Math.round((b.R2 - 5) * 10) / 10); self.renderSide(); self.updateAll(); } }, '−5'),
        h('span.side-v', b.R2.toFixed(1) + 'Ω'),
        h('button.btn', { type: 'button', onclick: function () { b.R2 = Math.round((b.R2 + 5) * 10) / 10; self.renderSide(); self.updateAll(); } }, '+5')
      ));
    } else if (b.method === 'halfV') {
      this.side.appendChild(h('div.side-k', '电压表半偏法参数'));
      row('开关', [
        { t: b.S1 ? 'S₁:闭合' : 'S₁:断开', on: b.S1, fn: function () { b.S1 = !b.S1; self.renderSide(); self.updateAll(); } },
        { t: b.S2 ? 'S₂:闭合（短接电阻箱）' : 'S₂:断开（串入电阻箱）', on: !b.S2, fn: function () { b.S2 = !b.S2; self.renderSide(); self.updateAll(); } }
      ]);
      this.side.appendChild(h('div.side-row',
        h('span.side-l', 'R₂ 串联'),
        h('button.btn', { type: 'button', onclick: function () { b.R2 = Math.max(500, b.R2 - 25); self.renderSide(); self.updateAll(); } }, '−25'),
        h('span.side-v', b.R2 + 'Ω'),
        h('button.btn', { type: 'button', onclick: function () { b.R2 = b.R2 + 25; self.renderSide(); self.updateAll(); } }, '+25')
      ));
    } else if (b.method === 'subst') {
      this.side.appendChild(h('div.side-k', '等效替代法参数'));
      row('单刀双掷', [
        { t: '1: 接 Rx', on: b.pos === 1, fn: function () { b.pos = 1; b.refI = solveCircuit(b).I; self.renderSide(); self.updateAll(); } },
        { t: '2: 接 Rbox', on: b.pos === 2, fn: function () { if (!b.refI) b.refI = solveCircuit({ method: 'subst', E: b.E, r: b.r, R0: b.R0, RA: b.RA, Rx: b.Rx, Rbox: b.Rbox, pos: 1 }).I; b.pos = 2; self.renderSide(); self.updateAll(); } }
      ]);
      this.side.appendChild(h('div.side-row',
        h('span.side-l', 'Rbox'),
        h('button.btn', { type: 'button', onclick: function () { b.Rbox = Math.max(5, b.Rbox - 10); self.renderSide(); self.updateAll(); } }, '−10'),
        h('span.side-v', b.Rbox + 'Ω'),
        h('button.btn', { type: 'button', onclick: function () { b.Rbox = b.Rbox + 10; self.renderSide(); self.updateAll(); } }, '+10')
      ));
    } else if (b.method === 'bridge') {
      this.side.appendChild(h('div.side-k', '惠斯通电桥参数'));
      row('比例臂', [
        { t: 'R₁=100, R₂=200', on: b.R2 === 200, fn: function () { b.R1 = 100; b.R2 = 200; self.renderSide(); self.updateAll(); } },
        { t: 'R₁=100, R₂=100', on: b.R2 === 100, fn: function () { b.R1 = 100; b.R2 = 100; self.renderSide(); self.updateAll(); } }
      ]);
      this.side.appendChild(h('div.side-row',
        h('span.side-l', 'R₃ 调节'),
        h('button.btn', { type: 'button', onclick: function () { b.R3 = Math.max(5, b.R3 - 5); self.renderSide(); self.updateAll(); } }, '−5'),
        h('span.side-v', b.R3 + 'Ω'),
        h('button.btn', { type: 'button', onclick: function () { b.R3 = b.R3 + 5; self.renderSide(); self.updateAll(); } }, '+5')
      ));
    } else {
      this.side.appendChild(h('div.side-k', '伏伏法 / 安安法参数'));
      row('测量方案', [
        { t: '伏伏法 (V-V)', on: b.sub === 'VV', fn: function () { b.sub = 'VV'; b.E = 6.0; b.r1 = 3000; b.r2 = 15000; b.Rx = 1500; self.renderSide(); self.updateAll(); } },
        { t: '安安法 (A-A)', on: b.sub === 'AA', fn: function () { b.sub = 'AA'; b.E = 3.0; b.r1 = 20; b.r2 = 1.0; b.R0 = 50; b.Rx = 40; self.renderSide(); self.updateAll(); } }
      ]);
      if (b.sub === 'VV') {
        row('待测 Rx', [
          { t: '1500 Ω(合适)', on: b.Rx === 1500, fn: function () { b.Rx = 1500; self.renderSide(); self.updateAll(); } },
          { t: '150 Ω(差值小)', on: b.Rx === 150, fn: function () { b.Rx = 150; self.renderSide(); self.updateAll(); } }
        ]);
      } else {
        row('待测 Rx', [
          { t: '40 Ω', on: b.Rx === 40, fn: function () { b.Rx = 40; self.renderSide(); self.updateAll(); } },
          { t: '10 Ω', on: b.Rx === 10, fn: function () { b.Rx = 10; self.renderSide(); self.updateAll(); } }
        ]);
      }
    }

    this.readoutEl = h('div.readout-box');
    this.side.appendChild(this.readoutEl);
    this.updateReadout(solveCircuit(b));

    if (this.mode === 'free') {
      var errs = this.detectErrors();
      if (errs.length) {
        this.side.appendChild(h('div.side-k', '当前纠错标签（点击诊断）'));
        var wrap = h('div.free-tags');
        errs.forEach(function (id) {
          wrap.appendChild(h('button.tag.err', { type: 'button', onclick: function () { ML.TryIt(ERR[id], tryAdapter, noteOf(ERR[id])); } }, ERR[id].name));
        });
        this.side.appendChild(wrap);
      }
    }
  };

  Bench.prototype.drawBg = function (ctx, w, hh) {
    ctx.fillStyle = '#EAF1F8';
    ctx.fillRect(0, 0, w, hh);
    D.rr(ctx, 10, 8, w - 20, hh - 16, 14);
    ctx.fillStyle = '#F4F8FD';
    ctx.fill();
    ctx.strokeStyle = '#DCE5F0';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };

  Bench.prototype.drawFg = function (ctx, w, hh) {
    if (w < 120 || hh < 80) return;
    var b = this.b, sol = this.lastSol || solveCircuit(b);
    this.meterBoxes = [];
    ML.board.drawBattery(ctx, 64, hh * 0.28, b.E || 3.0, '电源');

    if (b.method === 'halfA') {
      var m1 = { x: w * 0.26, y: 14, w: 170, h: 120 };
      var rbW = Math.max(120, Math.min(230, w * 0.36));
      var rbX = w * 0.58, rbY = hh * 0.42;
      var nodeLx = m1.x - 14, nodeRx = m1.x + m1.w + 14, nodeY = m1.y + 88;
      var sw2X = w * 0.36, sw2Y = hh * 0.72;
      // 主回路导线
      ctx.save();
      ctx.strokeStyle = '#10233F'; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(64, hh * 0.28); ctx.lineTo(64, nodeY); ctx.lineTo(m1.x, nodeY);
      ctx.moveTo(m1.x + m1.w, nodeY); ctx.lineTo(nodeRx + 8, nodeY); ctx.lineTo(nodeRx + 8, hh * 0.88);
      ctx.lineTo(64, hh * 0.88); ctx.lineTo(64, hh * 0.72);
      ctx.stroke();
      // S2 与 R2 并联到表头 G 两端的导线
      ctx.strokeStyle = b.S2 ? '#12A9C4' : '#8E99A6';
      ctx.lineWidth = 2;
      if (!b.S2) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(nodeLx, nodeY); ctx.lineTo(nodeLx, sw2Y); ctx.lineTo(sw2X, sw2Y);
      ctx.moveTo(sw2X, sw2Y); ctx.lineTo(rbX - 10, sw2Y); ctx.lineTo(rbX - 10, rbY + 58); ctx.lineTo(rbX, rbY + 58);
      ctx.moveTo(rbX + rbW, rbY + 58); ctx.lineTo(rbX + rbW + 10, rbY + 58); ctx.lineTo(rbX + rbW + 10, nodeY); ctx.lineTo(nodeRx, nodeY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#12A9C4';
      ctx.beginPath(); ctx.arc(nodeLx, nodeY, 4, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(nodeRx, nodeY, 4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();

      ML.board.drawBattery(ctx, 64, hh * 0.28, b.E || 3.0, '电源');
      ML.board.drawSwitch(ctx, 64, hh * 0.72, b.S1, b.S1 ? 'S₁(合)' : 'S₁(断)');
      ML.board.drawSwitch(ctx, sw2X, sw2Y, b.S2, b.S2 ? 'S₂(合)' : 'S₂(断)');
      // 模拟表头满偏比例用归一化显示在 50mA 刻度上（50 对应 1.0mA）
      ML.metersView.drawAnalogMeter(ctx, { x: m1.x, y: m1.y, w: m1.w, h: m1.h, value: ((sol.Ig || 0) / 0.001) * 50, rangeKey: 'mA50', label: 'G (' + fmt((sol.Ig || 0) * 1000, 2) + '/1.00 mA)' });
      this.meterBoxes.push(m1);
      ML.metersView.drawResBox(ctx, { x: rbX, y: rbY, w: rbW, h: 118, dials: ML.metersView.resistanceDials(b.R2, [1000, 100, 10, 1, 0.1]) });
      D.text(ctx, 'R₁ = ' + b.R1 + ' Ω | R₂ = ' + fmt(b.R2, 1) + ' Ω', w * 0.72, 28, { size: 13, weight: 700, align: 'center', color: '#10233F' });
    } else if (b.method === 'halfV') {
      ML.board.drawSwitch(ctx, 64, hh * 0.72, b.S2, b.S2 ? 'S₂(短路R₂)' : 'S₂(串入R₂)');
      var mv = { x: w * 0.28, y: 14, w: 175, h: 120 };
      ML.metersView.drawAnalogMeter(ctx, { x: mv.x, y: mv.y, w: mv.w, h: mv.h, value: sol.U_meter || 0, rangeKey: 'V3', label: 'V (0~3V)' });
      this.meterBoxes.push(mv);
      ML.board.drawRheostat(ctx, { x: w * 0.24, y: hh * 0.64, w: 170, h: 64, val: b.x });
      ML.metersView.drawResBox(ctx, { x: w * 0.60, y: hh * 0.40, w: Math.max(120, Math.min(230, w * 0.35)), h: 118, dials: ML.metersView.resistanceDials(b.R2, [1000, 100, 10, 1, 0.1]) });
      D.text(ctx, 'R₂ = ' + b.R2 + ' Ω', w * 0.74, 28, { size: 13, weight: 700, align: 'center', color: '#10233F' });
    } else if (b.method === 'subst') {
      ML.board.drawSwitch(ctx, 64, hh * 0.72, b.pos === 1, b.pos === 1 ? 'S→1(Rx)' : 'S→2(Rbox)');
      var ma = { x: w * 0.28, y: 14, w: 175, h: 120 };
      ML.metersView.drawAnalogMeter(ctx, { x: ma.x, y: ma.y, w: ma.w, h: ma.h, value: (sol.I || 0) * 1000, rangeKey: 'mA50', label: 'A (0~50mA)' });
      this.meterBoxes.push(ma);
      ML.metersView.drawResBox(ctx, { x: w * 0.60, y: hh * 0.40, w: Math.max(120, Math.min(230, w * 0.35)), h: 118, dials: ML.metersView.resistanceDials(b.Rbox, [1000, 100, 10, 1, 0.1]) });
      D.text(ctx, 'Rx = ' + b.Rx + ' Ω | Rbox = ' + b.Rbox + ' Ω', w * 0.74, 28, { size: 13, weight: 700, align: 'center', color: '#10233F' });
    } else if (b.method === 'bridge') {
      var mg = { x: w * 0.28, y: 14, w: 185, h: 126 };
      var gFrac = Math.max(-1, Math.min(1, (sol.Ig || 0) / 0.002));
      ML.metersView.drawGalvo(ctx, { x: mg.x, y: mg.y, w: mg.w, h: mg.h, frac: gFrac, label: '灵敏电流计 G (IG=' + fmt((sol.Ig || 0) * 1000, 2) + 'mA)' });
      this.meterBoxes.push(mg);
      ML.metersView.drawResBox(ctx, { x: w * 0.60, y: hh * 0.40, w: Math.max(120, Math.min(230, w * 0.35)), h: 118, dials: ML.metersView.resistanceDials(b.R3, [1000, 100, 10, 1, 0.1]) });
      D.text(ctx, 'R₁=' + b.R1 + 'Ω  R₂=' + b.R2 + 'Ω  R₃=' + b.R3 + 'Ω', w * 0.74, 28, { size: 13, weight: 700, align: 'center', color: '#10233F' });
    } else {
      var mL = { x: w * 0.24, y: 18, w: 170, h: 122 };
      var mR = { x: w * 0.60, y: 18, w: 170, h: 122 };
      if (b.sub === 'VV') {
        ML.metersView.drawAnalogMeter(ctx, { x: mL.x, y: mL.y, w: mL.w, h: mL.h, value: sol.U1 || 0, rangeKey: 'V3', label: 'V₁ (r₁=3000Ω)' });
        ML.metersView.drawAnalogMeter(ctx, { x: mR.x, y: mR.y, w: mR.w, h: mR.h, value: sol.U2 || 0, rangeKey: 'V15', label: 'V₂ (0~15V)' });
      } else {
        ML.metersView.drawAnalogMeter(ctx, { x: mL.x, y: mL.y, w: mL.w, h: mL.h, value: (sol.I1 || 0) * 1000, rangeKey: 'mA50', label: 'A₁ (r₁=20Ω)' });
        ML.metersView.drawAnalogMeter(ctx, { x: mR.x, y: mR.y, w: mR.w, h: mR.h, value: (sol.I2 || 0) * 1000, rangeKey: 'mA50', label: 'A₂ (干路)' });
      }
      this.meterBoxes.push(mL, mR);
      D.text(ctx, 'Rx = ' + b.Rx + ' Ω（反推无系统误差）', w * 0.56, hh * 0.75, { size: 14, weight: 700, align: 'center', color: '#10233F' });
    }
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    function getCanvases() { return [self.stage.layer('bg').canvas, self.stage.layer('fg').canvas]; }
    ML.stage.pointer(this.stage.el, {
      down: function (p) {
        var boxes = self.meterBoxes || [];
        for (var i = 0; i < boxes.length; i++) {
          var bx = boxes[i];
          if (p.x >= bx.x && p.x <= bx.x + bx.w && p.y >= bx.y && p.y <= bx.y + bx.h) {
            self.dragTarget = 'meter';
            return true;
          }
        }
        return false;
      },
      press: function (p) {
        if (self.dragTarget === 'meter') {
          self.mag.show(getCanvases(), p.x, p.y, self.stage.dpr, '3× 放大读数');
        }
      },
      up: function () {
        self.mag.hide();
        self.dragTarget = null;
      }
    });
  };

  /* =====================================================================
   *  ③ 诊·误差（四拍“试一试” + 结果反推，全部实时计算）
   * ===================================================================== */
  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var badCfg = err.config;
      var goodCfg = defaultState(badCfg.method);
      if (badCfg.method === 'halfA') { goodCfg.S1 = true; goodCfg.S2 = true; }
      if (badCfg.method === 'halfV') { goodCfg.S1 = true; goodCfg.S2 = false; }
      if (badCfg.method === 'vaext') { goodCfg.sub = 'VV'; goodCfg.Rx = 1500; }

      var sBad = solveCircuit(badCfg), sGood = solveCircuit(goodCfg);
      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table',
        h('tr', h('th', '对比组'), h('th', '关键示数'), h('th', '测得 R测 / Ω'), h('th', '真实值 / Ω'), h('th', '相对误差')),
        h('tr', h('td', '正确参考'), h('td', badCfg.method === 'bridge' ? 'IG=0.00mA' : (badCfg.method === 'vaext' ? 'ΔU=' + sGood.dU.toFixed(2) + 'V' : '正常')), h('td', sGood.R_meas.toFixed(1)), h('td', sGood.R_true.toFixed(1)), h('td', (sGood.relErr * 100).toFixed(2) + '%')),
        h('tr.hl', h('td', '错误/偏差组'), h('td', badCfg.method === 'bridge' ? 'IG=' + (sBad.Ig * 1000).toFixed(2) + 'mA' : (badCfg.method === 'vaext' ? 'ΔU=' + sBad.dU.toFixed(2) + 'V' : '偏离')), h('td', sBad.R_meas.toFixed(1)), h('td', sBad.R_true.toFixed(1)), h('td', (sBad.relErr * 100).toFixed(2) + '%'))
      );
      wrap.appendChild(tbl);
      area.appendChild(wrap);
      if (badCfg.method === 'bridge' || badCfg.method === 'halfA') {
        var chartDiv = h('div.cmp-chart');
        wrap.appendChild(chartDiv);
        var pts = [];
        if (badCfg.method === 'bridge') {
          for (var r3 = 40; r3 <= 110; r3 += 5) {
            var sol = solveCircuit(Object.assign({}, badCfg, { R3: r3 }));
            pts.push([r3, sol.Ig * 1000]);
          }
          new ML.Chart(chartDiv, { x: [40, 110], y: [-2, 2], xLabel: 'R₃ / Ω', yLabel: 'IG / mA', height: 190 })
            .set([{ pts: pts, connect: true, color: '#12A9C4', label: '调节桥臂，观察过零点' }]);
        } else {
          for (var k = 1; k <= 25; k++) {
            var seriesR = k * badCfg.Rg + (badCfg.r || 0.5);
            pts.push([k, -100 * badCfg.Rg / (seriesR + badCfg.Rg)]);
          }
          new ML.Chart(chartDiv, { x: [0, 26], y: [-50, 2], xLabel: 'R₁/Rg', yLabel: '误差/%', height: 190 })
            .set([{ pts: pts, connect: true, color: '#1661FF', label: '半偏时以 R₂ 估算 Rg 的误差' }]);
        }
      }
      done();
    },
    restore: function () {
      if (bench) { bench.setMode('guided'); bench.reset(); }
    },
    replay: function (errId) {
      shell.go('bench');
      if (bench && ERR[errId]) {
        bench.setMode('free', true);
        bench.applyConfig(ERR[errId].config);
      }
    }
  };

  var revAdapter = {
    show: function (c, vis) {
      if (c.replay && ERR[c.replay]) {
        var cfg = ERR[c.replay].config;
        var s = solveCircuit(cfg);
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '测得 R测：', h('b', s.R_meas.toFixed(1) + ' Ω')),
          h('div.readout-item', '真实值：', h('b', s.R_true.toFixed(1) + ' Ω')),
          h('div.readout-err.bad', '相对误差：' + (s.relErr * 100).toFixed(1) + '%')
        ));
      }
    },
    replay: function (errId) { tryAdapter.replay(errId); }
  };

  /* =====================================================================
   *  四区一卡装配
   * ===================================================================== */
  var shell = new ML.Shell({
    title: C.title,
    sub: C.sub,
    summary: C.summary,
    tabs: [
      {
        id: 'learn', label: '学·原理',
        mount: function (el) {
          ML.Learn(el, C.learn, C.equipment, { methods: C.methods, onFinish: function () { shell.go('bench'); } });
        }
      },
      {
        id: 'bench', label: '做·实验',
        mount: function (el) { bench = new Bench(el); }
      },
      {
        id: 'diag', label: '诊·误差',
        mount: function (el) {
          var wrap = h('div.diag', h('h2.diag-h', 'A. 错误操作实验室（实时电路求解对比）'));
          var grid = h('div.err-grid');
          C.errors.forEach(function (e) {
            var card = h('div.err-card' + ((S.done && S.done[e.id]) ? '.done' : ''),
              h('div.err-name', e.name),
              h('div.err-note', { html: M.tex(e.observe) }),
              h('button.btn.primary', { type: 'button', onclick: function () { ML.TryIt(e, tryAdapter, noteOf(e)); } }, '试一试'));
            grid.appendChild(card);
          });
          wrap.appendChild(grid);
          wrap.appendChild(h('h2.diag-h', 'B. 结果反推（看现象 → 找原因 → 去实验台复现）'));
          var revBox = h('div');
          wrap.appendChild(revBox);
          el.appendChild(wrap);
          ML.Reverse(revBox, C.reverse, revAdapter);
        }
      },
      {
        id: 'paper', label: '练·真题',
        mount: function (el) {
          var verifiedQ = Q.filter(function (q) { return q.verified !== false; });
          new ML.Paper(el, verifiedQ, {
            title: '练·真题（测量电阻的拓展方法专题）',
            onReplay: function (errId) { tryAdapter.replay(errId); }
          });
        }
      }
    ]
  });

  ML.bus.on('tab', function (id) {
    if (bench) {
      if (id !== 'bench' && bench.mag) bench.mag.hide();
      if (id === 'bench' && bench.stage) { bench.stage.resize(); bench.updateAll(); }
    }
  });

  shell.go(S.tab || 'learn');
})(window.ML);
