/* E05 scene.js — 测量电源的电动势和内阻（伏安法）（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: { mode: 'outer', batt: 'old', r0On: false, polarized: false, x: 0, closed: false, yMin: 0 },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }

  var E_NOM = 1.50, R_A = 0.50, R_V = 3000, R0_VAL = 2.00;

  function solveEmfModel(cfg) {
    var rBatt = (cfg.batt === 'new' ? 0.15 : 1.50) + (cfg.polarized ? 0.35 : 0);
    var r0 = cfg.r0On ? R0_VAL : 0;
    var rEff = rBatt + r0;
    var Rload = 0.5 + 19.5 * (1 - (typeof cfg.x === 'number' ? cfg.x : 0));
    var Eact = E_NOM;
    var res = ML.circuit.solveEmf({ mode: cfg.mode || 'outer', E: Eact, r: rEff, RA: R_A, RV: R_V, R0: 0, Rload: Rload });
    if (cfg.polarized) {
      // 大电流极化：电动势随电流非线性下降，迭代两次求自洽解
      for (var k = 0; k < 2; k++) {
        Eact = Math.max(1.10, E_NOM - 0.14 * res.I_src * res.I_src - 0.05 * res.I_src);
        res = ML.circuit.solveEmf({ mode: cfg.mode || 'outer', E: Eact, r: rEff, RA: R_A, RV: R_V, R0: 0, Rload: Rload });
      }
    }
    if (!cfg.closed) {
      return {
        ok: true, U_V: 0, I_A: 0, I_src: 0, E_true: E_NOM, r_batt: rBatt, r0: r0, r_eff: rEff, Rload: Rload
      };
    }
    return {
      ok: res.ok, U_V: res.U_V, I_A: res.I_A, I_src: res.I_src,
      E_true: E_NOM, E_act: Eact, r_batt: rBatt, r0: r0, r_eff: rEff, Rload: Rload,
      overloadA: res.I_A > 0.60
    };
  }

  function fitLineTheory(cfg) {
    var s1 = solveEmfModel({ mode: cfg.mode, batt: cfg.batt, r0On: cfg.r0On, polarized: cfg.polarized, x: 0.15, closed: true });
    var s2 = solveEmfModel({ mode: cfg.mode, batt: cfg.batt, r0On: cfg.r0On, polarized: cfg.polarized, x: 0.90, closed: true });
    var k = (s2.U_V - s1.U_V) / Math.max(1e-6, s2.I_A - s1.I_A);
    var E_meas = s1.U_V - k * s1.I_A;
    var r_meas = -k;
    return { E_meas: E_meas, r_meas: r_meas, E_true: s1.E_true, r_eff: s1.r_eff, r_batt: s1.r_batt, r0: s1.r0 };
  }

  var bench = null;

  /* =====================================================================
   *  ② 做·实验（2.5D 交互电路台 + U-I 叠画对比图）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    var sb = S.bench || {};
    this.b = {
      mode: sb.mode || 'outer',
      batt: sb.batt || 'old',
      r0On: !!sb.r0On,
      polarized: !!sb.polarized,
      x: typeof sb.x === 'number' ? sb.x : 0,
      closed: !!sb.closed,
      yMin: sb.yMin === 1 ? 1 : 0
    };
    this.samples = Array.isArray(sb.samples) ? sb.samples.slice() : [];
    this.dragTarget = null;

    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));
    this.swBtn = h('button.btn', { type: 'button', onclick: function () { self.toggleSwitch(); } }, '开关：断开');
    this.sampleBtn = h('button.btn.cyan', { type: 'button', onclick: function () { self.recordSample(); } }, '记录数据点');
    this.clearBtn = h('button.btn', { type: 'button', onclick: function () { self.clearSamples(); } }, '清空数据');
    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置实验台');
    var topBar = h('div.bench-top', this.modeChips, this.swBtn, this.sampleBtn, this.clearBtn, h('div.spacer'), this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    this.chartHead = h('div.bench-chart-head',
      h('span', 'U-I 真值线与测值线叠画对比'),
      h('div.seg',
        h('button.chip' + (this.b.yMin === 0 ? '.on' : ''), { type: 'button', data: { ym: '0' }, onclick: function () { self.setYMin(0); } }, '纵轴从 0 起步'),
        h('button.chip' + (this.b.yMin === 1 ? '.on' : ''), { type: 'button', data: { ym: '1' }, onclick: function () { self.setYMin(1); } }, '纵轴从 1.0 V 起步')));
    this.chartMount = h('div');
    this.chartBox.append(this.chartHead, this.chartMount);
    this.chart = new ML.Chart(this.chartMount, { x: [0, 1.0], y: [0, 1.85], xLabel: 'I / A', yLabel: 'U / V', height: 148 });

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
    this.renderSide();
    this.updateAll();
  }

  Bench.prototype.saveBench = function () {
    ML.store.set({
      bench: {
        mode: this.b.mode, batt: this.b.batt, r0On: this.b.r0On,
        polarized: this.b.polarized, x: this.b.x, closed: this.b.closed, yMin: this.b.yMin, samples: this.samples
      }
    });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      if (m === 'guided' && this.b.polarized) { this.b.polarized = false; this.samples = []; this.saveBench(); }
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：按推荐规范操作，避免误区' : '自由模式：可任意切换电路、纵轴起点与极化状态');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setYMin = function (ym) {
    this.b.yMin = ym;
    ML.$$('.chip', this.chartHead).forEach(function (c) { c.classList.toggle('on', Number(c.dataset.ym) === ym); });
    this.saveBench();
    this.updateAll();
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.clearSamples = function () {
    this.samples = [];
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已清空采集的数据点');
  };

  Bench.prototype.reset = function () {
    this.b = { mode: 'outer', batt: 'old', r0On: false, polarized: false, x: 0, closed: false, yMin: 0 };
    this.samples = [];
    ML.$$('.chip', this.chartHead).forEach(function (c) { c.classList.toggle('on', Number(c.dataset.ym) === 0); });
    this.setBanner(null);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已重置实验台并断开开关', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    this.b.mode = cfg.mode || 'outer';
    this.b.batt = cfg.batt || 'old';
    this.b.r0On = !!cfg.r0On;
    this.b.polarized = !!cfg.polarized;
    this.b.x = typeof cfg.x === 'number' ? cfg.x : 0.60;
    this.b.yMin = cfg.yMin === 1 || cfg.yMin === 1.0 ? 1 : 0;
    this.b.closed = true;
    this.samples = [];
    var xs = [0.15, 0.35, 0.55, 0.75, 0.90];
    for (var i = 0; i < xs.length; i++) {
      var s = solveEmfModel({ mode: this.b.mode, batt: this.b.batt, r0On: this.b.r0On, polarized: this.b.polarized, x: xs[i], closed: true });
      this.samples.push([s.I_A, s.U_V]);
    }
    ML.$$('.chip', this.chartHead).forEach(function (c) { c.classList.toggle('on', Number(c.dataset.ym) === this.b.yMin); }.bind(this));
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setParam = function (key, val) {
    if (this.mode === 'guided' && this.b.closed && key !== 'x') {
      ML.toast('改接电路或更换器材前请先断开开关！', 'warn');
      return;
    }
    if (this.mode === 'guided' && key === 'polarized' && val === true) {
      ML.toast('引导模式下请保持正常迅速测量，切自由模式可体验极化现象', 'warn');
      return;
    }
    if (this.b[key] === val) return;
    this.b[key] = val;
    this.samples = [];
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.toggleSwitch = function () {
    if (!this.b.closed && this.mode === 'guided' && this.b.x > 0.05) {
      ML.toast('闭合开关前请先把滑片移到最大阻值保护端 x = 0.00！', 'warn');
      return;
    }
    this.b.closed = !this.b.closed;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.stepX = function (dx) {
    this.b.x = Math.round(Math.max(0, Math.min(1, this.b.x + dx)) * 100) / 100;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.recordSample = function () {
    if (!this.b.closed) {
      ML.toast('请先闭合开关再采集数据点！', 'warn');
      return;
    }
    var sol = solveEmfModel(this.b);
    for (var i = 0; i < this.samples.length; i++) {
      if (Math.abs(this.samples[i][0] - sol.I_A) < 0.008) {
        ML.toast('当前位置已采集过，请拖动滑片换个位置再记录', 'warn');
        return;
      }
    }
    if (sol.overloadA) { ML.toast('电流表已超量程，请减小电流再记录', 'warn'); return; }
    this.samples.push([sol.I_A, sol.U_V]);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已记录第 ' + this.samples.length + ' 组 (I=' + sol.I_A.toFixed(3) + ' A, U=' + sol.U_V.toFixed(3) + ' V)', 'ok');
  };

  Bench.prototype.detectErrors = function () {
    var b = this.b, tags = [];
    if (b.batt === 'new' && !b.r0On && b.mode === 'inner') tags.push('E2');
    if (b.batt === 'new' && !b.r0On) tags.push('E3');
    if (b.yMin === 1) tags.push('E4');
    if (b.polarized) tags.push('E5');
    return tags;
  };

  Bench.prototype.updateAll = function () {
    var sol = solveEmfModel(this.b);
    this.lastSol = sol;
    this.swBtn.textContent = this.b.closed ? '开关：闭合' : '开关：断开';
    this.swBtn.classList.toggle('primary', this.b.closed);

    if (this.b.closed && sol.overloadA) {
      this.setBanner('<span><b>过载警告：</b>电流超过 0.6 A 量程，请立即断开开关或接入保护电阻 R₀！</span>', 'err');
    } else if (this.b.yMin === 1) {
      var th = fitLineTheory(this.b);
      var iAt1 = (th.E_meas - 1.0) / Math.max(1e-6, th.r_meas);
      var trapR = th.E_meas / Math.max(1e-6, iAt1);
      this.setBanner('<span><b>纵轴从 1.0 V 起步提示：</b>斜率放大更清晰，但横轴交点 I₀ ≈ <b>' + iAt1.toFixed(3) + ' A</b> 对应 U=1.0 V！若误算 E/I₀ 将得 <b>' + trapR.toFixed(2) + ' Ω</b>（真实等效内阻仅 ' + th.r_eff.toFixed(2) + ' Ω）。</span>', '');
    } else if (this.mode === 'free') {
      var errs = this.detectErrors();
      if (errs.length) {
        this.setBanner('<span><b>实验状态提示：</b>' + errs.map(function (id) { return ERR[id].name; }).join('、') + '</span>', '');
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

  Bench.prototype.updateReadout = function (sol) {
    if (!this.readoutEl) return;
    var b = this.b, th = fitLineTheory(b);
    var uStr = b.closed ? sol.U_V.toFixed(3) + ' V' : '0.000 V';
    var iStr = b.closed ? sol.I_A.toFixed(3) + ' A' : '0.000 A';

    var eFitStr = '待采两点', rFitStr = '待采两点', measuredR = NaN;
    if (this.samples.length >= 2) {
      var xs = this.samples.map(function (p) { return p[0]; });
      var ys = this.samples.map(function (p) { return p[1]; });
      var lf = ML.phys.linfit(xs, ys);
      measuredR = -lf.k;
      eFitStr = lf.b.toFixed(3) + ' V';
      rFitStr = (-lf.k).toFixed(3) + ' Ω';
    }
    var rCalc = (b.mode === 'inner' ? measuredR - R_A : measuredR / (1 - measuredR / R_V)) - (b.r0On ? R0_VAL : 0);
    var diffPct = ((measuredR - th.r_eff) / th.r_eff) * 100;
    var isGood = Math.abs(diffPct) < 5;

    ML.clear(this.readoutEl);
    this.readoutEl.append(
      h('div.readout-item', '电压表 U：', h('b', uStr)),
      h('div.readout-item', '电流表 I：', h('b', iStr)),
      h('div.readout-item', '截距 E测：', h('b', eFitStr)),
      h('div.readout-item', '斜率绝对值 r测：', h('b', rFitStr)),
      h('div.readout-item', '等效真值：', h('b', th.r_eff.toFixed(2) + ' Ω')),
      h('div.readout-item', '已采点数：', h('b', this.samples.length + ' 组')),
      h('div.readout-err' + (isGood ? '.good' : '.bad'),
        !isFinite(measuredR) ? '闭合开关，改变滑片位置，记录至少两组不同电流。' :
          (b.polarized ? '极化后曲线弯曲，此区间直线拟合仅作近似' :
          '斜率的绝对值与等效内阻相差 ' + diffPct.toFixed(2) + '%，扣除外接器材影响后 r ≈ ' + rCalc.toFixed(2) + ' Ω'))
    );
  };

  Bench.prototype.updateChart = function () {
    var b = this.b, truePts = [], measPts = [], i, xv, s;
    var maxI = 0.2;
    for (i = 0; i <= 10; i++) {
      xv = i / 10;
      s = solveEmfModel({ mode: b.mode, batt: b.batt, r0On: b.r0On, polarized: b.polarized, x: xv, closed: true });
      var uTrue = s.E_true - s.r_eff * s.I_A;
      truePts.push([s.I_A, uTrue]);
      measPts.push([s.I_A, s.U_V]);
      if (s.I_A > maxI) maxI = s.I_A;
    }
    var yLow = b.yMin === 1 ? 1.0 : 0;
    var yHigh = b.yMin === 1 ? 1.75 : 1.85;
    var xMax = b.yMin === 1 ? Math.max(0.45, maxI * 1.12) : Math.max(0.65, maxI * 1.15);
    this.chart.opts.x = [0, xMax];
    this.chart.opts.y = [yLow, yHigh];
    this.chart.opts.xLabel = 'I / A';
    this.chart.opts.yLabel = 'U / V';

    var series = [
      { pts: truePts, fit: true, dash: true, color: '#25A870', label: '真实 U-I 线' },
      { pts: measPts, fit: !b.polarized, color: '#1661FF', label: b.mode === 'outer' ? '图甲模型预测' : '图丙模型预测' }
    ];
    if (this.samples.length) {
      series.push({ pts: this.samples, fit: this.samples.length >= 2, color: '#C7374B', label: '采集点(' + this.samples.length + ')' });
    }
    this.chart.set(series);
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

    this.side.appendChild(h('div.side-k', '电路与电源配置'));
    row('接法', [
      { t: '图甲(外接)', on: b.mode === 'outer', fn: function () { self.setParam('mode', 'outer'); } },
      { t: '图丙(内接)', on: b.mode === 'inner', fn: function () { self.setParam('mode', 'inner'); } }
    ]);
    row('电池', [
      { t: '旧电池(1.5Ω)', on: b.batt === 'old', fn: function () { self.setParam('batt', 'old'); } },
      { t: '新电池(0.15Ω)', on: b.batt === 'new', fn: function () { self.setParam('batt', 'new'); } }
    ]);
    row('保护 R₀', [
      { t: '不接(0Ω)', on: !b.r0On, fn: function () { self.setParam('r0On', false); } },
      { t: '串联(2.0Ω)', on: b.r0On, fn: function () { self.setParam('r0On', true); } }
    ]);
    if (this.mode === 'free') {
      row('放电状态', [
        { t: '正常测量', on: !b.polarized, fn: function () { self.setParam('polarized', false); } },
        { t: '极化老化', on: b.polarized, fn: function () { self.setParam('polarized', true); } }
      ]);
    }

    var xRow = h('div.side-row',
      h('span.side-l', '滑片 x'),
      h('button.btn', { type: 'button', onclick: function () { self.stepX(-0.05); } }, '−'),
      h('span.side-v', b.x.toFixed(2)),
      h('button.btn', { type: 'button', onclick: function () { self.stepX(0.05); } }, '+')
    );
    this.side.appendChild(xRow);

    this.readoutEl = h('div.readout-box');
    this.side.appendChild(this.readoutEl);
    this.updateReadout(this.lastSol || solveEmfModel(b));

    if (this.mode === 'guided') {
      this.side.appendChild(h('div.side-k', '实验操作检查'));
      var checks = [
        { t: '新电池建议串联保护电阻 R₀', ok: b.batt === 'old' || b.r0On },
        { t: '闭合开关后采集 ≥ 3 组数据点', ok: this.samples.length >= 3 },
        { t: '切换纵轴起点对比斜率与横截距', ok: b.yMin === 1 || this.samples.length >= 4 }
      ];
      var ol = h('ol.steps');
      checks.forEach(function (ck) {
        ol.appendChild(h('li' + (ck.ok ? '.ok' : '.cur'), h('div.st-t', (ck.ok ? '✓ ' : '○ ') + ck.t)));
      });
      this.side.appendChild(ol);
    } else {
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

  /* ---------- 2.5D 画布绘制 ---------- */
  Bench.prototype.layout = function (w, hh) {
    return {
      batt: { x: 64, y: hh * 0.27 },
      r0: { x: 130, y: hh * 0.23, w: 62, h: 24 },
      sw: { x: 64, y: hh * 0.68 },
      rheo: { x: w * 0.27, y: hh * 0.63, w: Math.min(186, w * 0.28), h: 66 },
      ammeter: { x: w * 0.34, y: 12, w: Math.min(165, w * 0.24), h: 120 },
      voltmeter: { x: w * 0.65, y: 12, w: Math.min(165, w * 0.24), h: 120 }
    };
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
    var L = this.layout(w, hh), b = this.b, sol = this.lastSol || solveEmfModel(b);
    var active = b.closed;

    var pBattPos = [L.batt.x + 34, L.batt.y];
    var pBattNeg = [L.batt.x - 34, L.batt.y];
    var pR0L = [L.r0.x, L.r0.y + L.r0.h / 2];
    var pR0R = [L.r0.x + L.r0.w, L.r0.y + L.r0.h / 2];
    var pSwL = [L.sw.x - 14, L.sw.y + 4], pSwR = [L.sw.x + 14, L.sw.y + 4];
    var rhFixed = [L.rheo.x + L.rheo.w - 10, L.rheo.y + 54];
    var rhSlider = [L.rheo.x + 16 + b.x * (L.rheo.w - 32), L.rheo.y + 13];
    var amNeg = [L.ammeter.x + L.ammeter.w * 0.25, L.ammeter.y + L.ammeter.h - 16];
    var amPos = [L.ammeter.x + L.ammeter.w * 0.75, L.ammeter.y + L.ammeter.h - 16];
    var vmNeg = [L.voltmeter.x + L.voltmeter.w * 0.25, L.voltmeter.y + L.voltmeter.h - 16];
    var vmPos = [L.voltmeter.x + L.voltmeter.w * 0.75, L.voltmeter.y + L.voltmeter.h - 16];

    function drawRoutedWire(pts, color) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = active ? 3.5 : 2.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length - 1; i++) {
        var curr = pts[i], next = pts[i + 1];
        var mx = (curr[0] + next[0]) / 2, my = (curr[1] + next[1]) / 2;
        ctx.quadraticCurveTo(curr[0], curr[1], mx, my);
      }
      var last = pts[pts.length - 1];
      ctx.lineTo(last[0], last[1]);
      ctx.stroke();
      ctx.restore();
    }

    var meterClearY1 = L.ammeter.y + L.ammeter.h + 18;
    var meterClearY2 = L.ammeter.y + L.ammeter.h + 25;

    // 主干路：电池正极 -> (R0) -> 电流表 -> 滑变 -> 开关 -> 电池负极
    ML.board.drawWire(ctx, pBattPos, pR0L, '#D9383A', active);
    drawRoutedWire([pR0R, [pR0R[0] + 18, meterClearY1], [amPos[0], meterClearY1], amPos], '#D9383A');
    ML.board.drawWire(ctx, amNeg, rhSlider, '#1661FF', active);
    ML.board.drawWire(ctx, rhFixed, pSwR, '#233044', active);
    ML.board.drawWire(ctx, pSwL, pBattNeg, '#233044', active);

    // 电压表接法：图甲（接在电池+R0两端即 pR0R 与 pSwR/负极）vs 图丙（接在电流表外侧 amNeg 与 rhFixed）
    if (b.mode === 'outer') {
      drawRoutedWire([pR0R, [pR0R[0] + 14, meterClearY2], [vmPos[0], meterClearY2], vmPos], '#C7374B');
      ML.board.drawWire(ctx, pSwR, vmNeg, '#233044', active);
    } else {
      drawRoutedWire([amNeg, [amNeg[0], meterClearY2], [vmPos[0], meterClearY2], vmPos], '#C7374B');
      ML.board.drawWire(ctx, rhFixed, vmNeg, '#233044', active);
    }

    // 器件绘制
    var battLbl = (b.batt === 'new' ? '新电池 r=0.15Ω' : '旧电池 r=1.5Ω') + (b.polarized ? '(极化)' : '');
    ML.board.drawBattery(ctx, L.batt.x, L.batt.y, E_NOM, battLbl);

    // 保护电阻 R0
    D.rr(ctx, L.r0.x, L.r0.y, L.r0.w, L.r0.h, 6);
    ctx.fillStyle = b.r0On ? '#FFF8EC' : '#EEF2F7';
    ctx.fill();
    ctx.strokeStyle = b.r0On ? '#C87533' : '#9AA8B8';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    D.text(ctx, b.r0On ? 'R₀=2.0Ω' : 'R₀(短接)', L.r0.x + L.r0.w / 2, L.r0.y + L.r0.h / 2 + 4, {
      size: 11, weight: 700, align: 'center', color: b.r0On ? '#10233F' : '#64748B'
    });

    ML.board.drawSwitch(ctx, L.sw.x, L.sw.y, b.closed, b.closed ? 'S(闭合)' : 'S(断开)');
    this.rheoGeo = ML.board.drawRheostat(ctx, { x: L.rheo.x, y: L.rheo.y, w: L.rheo.w, h: L.rheo.h, val: b.x });
    D.text(ctx, '滑变 R=' + sol.Rload.toFixed(1) + 'Ω (x=0保护端)', L.rheo.x + L.rheo.w / 2, L.rheo.y + L.rheo.h + 14, {
      size: 12, weight: 700, align: 'center', color: '#10233F'
    });

    ML.metersView.drawAnalogMeter(ctx, {
      x: L.ammeter.x, y: L.ammeter.y, w: L.ammeter.w, h: L.ammeter.h,
      value: b.closed ? sol.I_A : 0, rangeKey: 'A0.6', label: 'A (0~0.6A)'
    });
    ML.metersView.drawAnalogMeter(ctx, {
      x: L.voltmeter.x, y: L.voltmeter.y, w: L.voltmeter.w, h: L.voltmeter.h,
      value: b.closed ? sol.U_V : 0, rangeKey: 'V3', label: 'V (0~3V)'
    });
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    function getCanvases() { return [self.stage.layer('bg').canvas, self.stage.layer('fg').canvas]; }
    ML.stage.pointer(this.stage.el, {
      down: function (p) {
        var L = self.layout(self.stage.w, self.stage.h);
        if (self.rheoGeo && Math.abs(p.x - self.rheoGeo.sliderX) < 30 && Math.abs(p.y - self.rheoGeo.sliderY) < 30) {
          self.dragTarget = 'slider';
          return true;
        }
        if (Math.abs(p.x - L.sw.x) < 34 && Math.abs(p.y - L.sw.y) < 28) {
          self.dragTarget = 'switch';
          return true;
        }
        if ((p.x >= L.ammeter.x && p.x <= L.ammeter.x + L.ammeter.w && p.y >= L.ammeter.y && p.y <= L.ammeter.y + L.ammeter.h) ||
            (p.x >= L.voltmeter.x && p.x <= L.voltmeter.x + L.voltmeter.w && p.y >= L.voltmeter.y && p.y <= L.voltmeter.y + L.voltmeter.h)) {
          self.dragTarget = 'meter';
          return true;
        }
        return false;
      },
      move: function (p) {
        if (self.dragTarget === 'slider' && self.rheoGeo) {
          var nx = (p.x - self.rheoGeo.minX) / Math.max(1, self.rheoGeo.maxX - self.rheoGeo.minX);
          self.b.x = Math.round(Math.max(0, Math.min(1, nx)) * 20) / 20;
          self.saveBench();
          self.renderSide();
          self.updateAll();
        }
      },
      press: function (p) {
        if (self.dragTarget === 'meter') {
          self.mag.show(getCanvases(), p.x, p.y, self.stage.dpr, '3× 放大读数');
        }
      },
      up: function (p, st) {
        self.mag.hide();
        if (self.dragTarget === 'switch' && !st.moved) self.toggleSwitch();
        self.dragTarget = null;
      }
    });
  };

  /* =====================================================================
   *  ③ 诊·误差（四拍“试一试” + 结果反推，全部由 solveEmf 实时产生）
   * ===================================================================== */
  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var cfgBad = err.config;
      var cfgGood = {
        mode: err.id === 'E1' ? 'outer' : (err.id === 'E2' ? 'inner' : cfgBad.mode),
        batt: cfgBad.batt,
        r0On: err.id === 'E3' ? true : cfgBad.r0On,
        polarized: false,
        x: cfgBad.x
      };
      var thBad = fitLineTheory(cfgBad), thGood = fitLineTheory(cfgGood);
      var rGoodDisplay = err.id === 'E2' ? (thGood.r_meas - R_A) : thGood.r_meas;

      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table',
        h('tr', h('th', '对比组'), h('th', 'E测 / V'), h('th', 'r测(或算得) / Ω'), h('th', '真实等效 r / Ω'), h('th', '偏差说明')),
        h('tr', h('td', '规范操作'), h('td', thGood.E_meas.toFixed(3)), h('td', rGoodDisplay.toFixed(3)), h('td', thGood.r_eff.toFixed(2)),
          h('td', err.id === 'E2' ? '已减 Rₐ=0.50Ω，无系统误差' : (err.id === 'E3' ? '串联 R₀=2.0Ω，斜率清晰' : '正常线性规律'))),
        h('tr.hl', h('td', '错误/异常组'), h('td', thBad.E_meas.toFixed(3)),
          h('td', err.id === 'E4' ? (thBad.E_meas / ((thBad.E_meas - 1.0) / thBad.r_meas)).toFixed(2) + ' (误用E/I₀)' : thBad.r_meas.toFixed(3)),
          h('td', thBad.r_eff.toFixed(2)),
          h('td', err.id === 'E1' ? 'E测<E真, r测<r真' : (err.id === 'E2' ? '未减 Rₐ，偏大 +333%' : (err.id === 'E3' ? 'ΔU 仅 0.07 V' : (err.id === 'E4' ? '把 U=1.0V 当短路' : '大电流极化向下弯')))))
      );
      wrap.appendChild(tbl);

      var chartDiv = h('div.cmp-chart');
      wrap.appendChild(chartDiv);
      area.appendChild(wrap);

      var ptsGood = [], ptsBad = [], maxI = 0.2;
      for (var i = 0; i <= 10; i++) {
        var xv = i / 10;
        var sg = solveEmfModel({ mode: cfgGood.mode, batt: cfgGood.batt, r0On: cfgGood.r0On, polarized: false, x: xv, closed: true });
        var sb = solveEmfModel({ mode: cfgBad.mode, batt: cfgBad.batt, r0On: cfgBad.r0On, polarized: !!cfgBad.polarized, x: xv, closed: true });
        var ug = sg.E_true - sg.r_eff * sg.I_A;
        if (sg.I_A > maxI) maxI = sg.I_A;
        if (sb.I_A > maxI) maxI = sb.I_A;
        ptsGood.push([sg.I_A, ug]);
        ptsBad.push([sb.I_A, sb.U_V]);
      }
      var yLow = cfgBad.yMin === 1 || cfgBad.yMin === 1.0 ? 1.0 : 0;
      new ML.Chart(chartDiv, { x: [0, maxI * 1.15], y: [yLow, yLow === 1 ? 1.75 : 1.85], xLabel: 'I / A', yLabel: 'U / V', height: 200 })
        .set([
          { pts: ptsGood, fit: true, dash: true, color: '#25A870', label: '真实/规范 U-I 线' },
          { pts: ptsBad, fit: !cfgBad.polarized, color: '#C7374B', label: '错误/异常 U-I 线' }
        ]);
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
        var th = fitLineTheory(cfg);
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '电路模式：', h('b', cfg.mode === 'outer' ? '图甲(外接)' : '图丙(内接)')),
          h('div.readout-item', '电池类型：', h('b', cfg.batt === 'new' ? '新电池(0.15Ω)' : '旧电池(1.50Ω)')),
          h('div.readout-item', '拟合 E测：', h('b', th.E_meas.toFixed(3) + ' V')),
          h('div.readout-item', '拟合 r测：', h('b', th.r_meas.toFixed(3) + ' Ω'))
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
            title: '练·真题（测量电源电动势与内阻专题）',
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
