/* E01 scene.js — 伏安法测电阻与滑动变阻器接法（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: { Rx: 5, mode: 'outer', rhType: 'divider', Rmax: 10, x: 0, closed: false },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }

  var E_SRC = 3.0, R_SRC = 0.5, R_A = 0.5, R_V = 3000;
  function solveCircuit(cfg) {
    return ML.circuit.solveVA({
      E: E_SRC, r: R_SRC,
      Rx: cfg.Rx, RA: R_A, RV: R_V,
      mode: cfg.mode,
      rheostat: { type: cfg.rhType, Rmax: cfg.Rmax, x: cfg.x },
      switchClosed: cfg.closed,
      maxA: cfg.Rx < 100 ? 0.6 : 0.005,
      maxV: 3.0
    });
  }

  var bench = null;

  /* =====================================================================
   *  ② 做·实验（2.5D 交互电路台 + 实时图表 + 试触法）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    this.chartKind = 'ux'; // 'ux' | 'ui'
    this.b = {
      Rx: (S.bench && S.bench.Rx) || 5,
      mode: (S.bench && S.bench.mode) || 'outer',
      rhType: (S.bench && S.bench.rhType) || 'divider',
      Rmax: (S.bench && S.bench.Rmax) || 10,
      x: (S.bench && typeof S.bench.x === 'number') ? S.bench.x : 0,
      closed: !!(S.bench && S.bench.closed)
    };
    this.trialInfo = null;
    this.dragTarget = null;

    // 顶栏（全部按钮/芯片 >= 44px）
    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));
    this.swBtn = h('button.btn', { type: 'button', onclick: function () { self.toggleSwitch(); } }, '开关：断开');
    this.trialBtn = h('button.btn.cyan', { type: 'button', onclick: function () { self.runTrialTouch(); } }, '试触法对比');
    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置实验台');
    var topBar = h('div.bench-top', this.modeChips, this.swBtn, this.trialBtn, h('div.spacer'), this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    var chartHead = h('div.bench-chart-head',
      h('span', '实时特性曲线'),
      h('div.seg',
        h('button.chip.on', { type: 'button', data: { c: 'ux' }, onclick: function () { self.setChartKind('ux'); } }, 'U-x 调节曲线'),
        h('button.chip', { type: 'button', data: { c: 'ui' }, onclick: function () { self.setChartKind('ui'); } }, 'U-I 测/真对比')));
    this.chartHead = chartHead;
    this.chartMount = h('div');
    this.chartBox.append(chartHead, this.chartMount);
    this.chart = new ML.Chart(this.chartMount, { x: [0, 1], y: [0, 3.2], xLabel: '滑片位置 x', yLabel: 'U / V', height: 148 });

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
    ML.store.set({ bench: { Rx: this.b.Rx, mode: this.b.mode, rhType: this.b.rhType, Rmax: this.b.Rmax, x: this.b.x, closed: this.b.closed } });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.trialInfo = null;
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：按推荐步骤操作，误操作会提示原因' : '自由模式：任意配置，实时计算误差并标出纠错标签');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setChartKind = function (k) {
    this.chartKind = k;
    ML.$$('.chip', this.chartHead).forEach(function (c) { c.classList.toggle('on', c.dataset.c === k); });
    this.updateChart();
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.reset = function () {
    this.b = { Rx: 5, mode: 'outer', rhType: 'divider', Rmax: 10, x: 0, closed: false };
    this.trialInfo = null;
    this.setBanner(null);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已重置实验台并断开开关', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    this.b.Rx = cfg.Rx != null ? cfg.Rx : 5;
    this.b.mode = cfg.mode || 'outer';
    this.b.rhType = (cfg.rheostat && cfg.rheostat.type) || 'divider';
    this.b.Rmax = (cfg.rheostat && cfg.rheostat.Rmax) || 10;
    this.b.x = (cfg.rheostat && typeof cfg.rheostat.x === 'number') ? cfg.rheostat.x : 0.5;
    this.b.closed = cfg.switchClosed !== false;
    this.trialInfo = null;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setParam = function (key, val) {
    if (this.mode === 'guided' && this.b.closed && key !== 'x') {
      ML.toast('改接电路或更换器材前请先断开开关！', 'warn');
      return;
    }
    if (this.mode === 'guided') {
      if (key === 'mode' && this.b.Rx > 40 && val === 'outer') {
        ML.toast('大电阻用外接法误差达 40%，请用内接法（或切自由模式体验）', 'warn');
        return;
      }
      if (key === 'mode' && this.b.Rx < 40 && val === 'inner') {
        ML.toast('小电阻用内接法误差达 10%，请用外接法（或切自由模式体验）', 'warn');
        return;
      }
    }
    this.b[key] = val;
    this.trialInfo = null;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.toggleSwitch = function () {
    if (!this.b.closed && this.mode === 'guided' && this.b.x > 0) {
      ML.toast('闭合开关前请先把滑片移到安全保护端 x = 0.00！', 'warn');
      return;
    }
    this.trialInfo = null;
    this.b.closed = !this.b.closed;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.stepX = function (dx) {
    this.trialInfo = null;
    this.b.x = Math.round(Math.max(0, Math.min(1, this.b.x + dx)) * 100) / 100;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.runTrialTouch = function () {
    if (!this.b.closed) { ML.toast('请先闭合开关，然后调节滑片至两表均有读数。', 'warn'); return; }
    var xTest = this.b.x;
    if (this.b.rhType === 'divider' && xTest === 0) { ML.toast('当前为零输出端，请移动滑片后试触。', 'warn'); return; }
    var rIn = solveCircuit({ Rx: this.b.Rx, mode: 'inner', rhType: this.b.rhType, Rmax: this.b.Rmax, x: xTest, closed: true });
    var rOut = solveCircuit({ Rx: this.b.Rx, mode: 'outer', rhType: this.b.rhType, Rmax: this.b.Rmax, x: xTest, closed: true });
    var dI = Math.abs(rOut.I_A - rIn.I_A) / Math.max(1e-9, rIn.I_A) * 100;
    var dU = Math.abs(rIn.U_V - rOut.U_V) / Math.max(1e-9, rOut.U_V) * 100;
    var rec = dI > dU ? '内接法（电压表分流显著）' : '外接法（电流表分压显著）';
    this.trialInfo = { dI: dI, dU: dU, rec: rec };
    this.setBanner(
      '<span><b>试触法结果（Rₓ=' + this.b.Rx + ' Ω）：</b>ΔI/I = <b>' + dI.toFixed(2) + '%</b>，ΔU/U = <b>' + dU.toFixed(2) + '%</b> → ' +
      (dI > dU ? 'ΔI/I &gt; ΔU/U' : 'ΔU/U &gt; ΔI/I') + '，推荐采用<b>' + rec + '</b></span>',
      'ok'
    );
  };

  Bench.prototype.detectErrors = function () {
    var b = this.b, tags = [];
    if (b.Rx >= 1000 && b.mode === 'outer') tags.push('E1');
    if (b.Rx <= 10 && b.mode === 'inner') tags.push('E2');
    if (b.Rx >= 1000 && b.rhType === 'limiter' && b.Rmax <= 20) tags.push('E3');
    if (b.Rx <= 10 && b.rhType === 'divider' && b.Rmax >= 200) tags.push('E4');
    if (b.closed && b.x >= 0.95 && b.Rx <= 10) tags.push('E5');
    return tags;
  };

  Bench.prototype.updateAll = function () {
    var sol = solveCircuit(this.b);
    this.lastSol = sol;
    this.swBtn.textContent = this.b.closed ? '开关：闭合' : '开关：断开';
    this.swBtn.classList.toggle('primary', this.b.closed);

    if (!this.trialInfo) {
      if (this.b.closed && sol.overloadA) {
        this.setBanner('<span><b>过载警告：</b>电流超过电表量程，请立即断开开关并检查滑片位置！</span>', 'err');
      } else if (this.mode === 'free') {
        var errs = this.detectErrors();
        if (errs.length) {
          this.setBanner('<span><b>当前电路存在问题：</b>' + errs.map(function (id) { return ERR[id].name; }).join('、') + '（点击右侧标签可“试一试”对比）</span>', '');
        } else {
          this.setBanner(null);
        }
      } else {
        this.setBanner(null);
      }
    }
    this.updateReadout(sol);
    this.updateChart();
    this.stage.invalidate();
  };

  Bench.prototype.updateReadout = function (sol) {
    if (!this.readoutEl) return;
    var b = this.b;
    var iStr = b.closed ? (b.Rx >= 100 ? (sol.I_A * 1000).toFixed(2) + ' mA' : sol.I_A.toFixed(3) + ' A') : '0.00';
    var uStr = b.closed ? sol.U_V.toFixed(2) + ' V' : '0.00 V';
    var rStr = (b.closed && isFinite(sol.R_meas)) ? sol.R_meas.toFixed(2) + ' Ω' : '—';
    var errPct = (b.closed && isFinite(sol.relErr)) ? (sol.relErr * 100) : NaN;
    var errStr = isFinite(errPct) ? ((errPct >= 0 ? '+' : '') + errPct.toFixed(2) + '%') : '—';
    var errGood = isFinite(errPct) && Math.abs(errPct) < 1.0;

    ML.clear(this.readoutEl);
    this.readoutEl.append(
      h('div.readout-item', '电压表 U：', h('b', uStr)),
      h('div.readout-item', '电流表 I：', h('b', iStr)),
      h('div.readout-item', '测量值 R测：', h('b', rStr)),
      h('div.readout-item', '真实值 Rₓ：', h('b', b.Rx + ' Ω')),
      h('div.readout-err' + (isFinite(errPct) ? (errGood ? '.good' : '.bad') : ''), '系统相对误差：' + errStr)
    );
  };

  Bench.prototype.updateChart = function () {
    var b = this.b, pts = [], i, x, s;
    if (this.chartKind === 'ux') {
      for (i = 0; i <= 20; i++) {
        x = i / 20;
        s = solveCircuit({ Rx: b.Rx, mode: b.mode, rhType: b.rhType, Rmax: b.Rmax, x: x, closed: true });
        pts.push([x, s.U_V]);
      }
      var cur = solveCircuit({ Rx: b.Rx, mode: b.mode, rhType: b.rhType, Rmax: b.Rmax, x: b.x, closed: b.closed });
      this.chart.opts.x = [0, 1];
      this.chart.opts.y = [0, 3.2];
      this.chart.opts.xLabel = '滑片位置 x';
      this.chart.opts.yLabel = 'U / V';
      this.chart.set([
        { pts: pts, connect: true, color: '#1661FF', label: (b.rhType === 'divider' ? '分压' : '限流') + ' U-x 曲线' },
        { pts: [[b.x, cur.U_V]], color: '#C7374B', label: '当前工作点' }
      ]);
    } else {
      var ptsTrue = [];
      var maxI = 0.01;
      for (i = 0; i <= 10; i++) {
        x = i / 10;
        s = solveCircuit({ Rx: b.Rx, mode: b.mode, rhType: b.rhType, Rmax: b.Rmax, x: x, closed: true });
        var ix = b.Rx >= 100 ? s.I_A * 1000 : s.I_A;
        var it = b.Rx >= 100 ? s.I_true * 1000 : s.I_true;
        if (ix > maxI) maxI = ix;
        if (it > maxI) maxI = it;
        pts.push([ix, s.U_V]);
        ptsTrue.push([it, s.U_true]);
      }
      this.chart.opts.x = [0, maxI * 1.15];
      this.chart.opts.y = [0, 3.2];
      this.chart.opts.xLabel = b.Rx >= 100 ? 'I / mA' : 'I / A';
      this.chart.opts.yLabel = 'U / V';
      this.chart.set([
        { pts: pts, fit: true, color: '#1661FF', label: '测量 U-I 线' },
        { pts: ptsTrue, fit: true, dash: true, color: '#25A870', label: '真实 U-I 线' }
      ]);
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

    this.side.appendChild(h('div.side-k', '电路参数配置'));
    row('待测 Rₓ', [
      { t: '5 Ω (小)', on: b.Rx === 5, fn: function () { self.setParam('Rx', 5); } },
      { t: '2000 Ω (大)', on: b.Rx === 2000, fn: function () { self.setParam('Rx', 2000); } }
    ]);
    row('接法', [
      { t: '外接法', on: b.mode === 'outer', fn: function () { self.setParam('mode', 'outer'); } },
      { t: '内接法', on: b.mode === 'inner', fn: function () { self.setParam('mode', 'inner'); } }
    ]);
    row('滑变', [
      { t: '分压式', on: b.rhType === 'divider', fn: function () { self.setParam('rhType', 'divider'); } },
      { t: '限流式', on: b.rhType === 'limiter', fn: function () { self.setParam('rhType', 'limiter'); } }
    ]);
    row('Rₘₐₓ', [
      { t: '10 Ω', on: b.Rmax === 10, fn: function () { self.setParam('Rmax', 10); } },
      { t: '500 Ω', on: b.Rmax === 500, fn: function () { self.setParam('Rmax', 500); } }
    ]);

    var xRow = h('div.side-row',
      h('span.side-l', '滑片 x'),
      h('button.btn', { type: 'button', onclick: function () { self.stepX(-0.05); } }, '−'),
      h('span.side-v', b.x.toFixed(2)),
      h('button.btn', { type: 'button', onclick: function () { self.stepX(0.05); } }, '+')
    );
    this.side.appendChild(xRow);

    this.readoutEl = h('div.readout-box');
    this.side.appendChild(this.readoutEl);
    this.updateReadout(this.lastSol || solveCircuit(b));

    if (this.mode === 'guided') {
      this.side.appendChild(h('div.side-k', '实验操作检查'));
      var checks = [
        { t: '选择匹配的内/外接法', ok: (b.Rx > 40 && b.mode === 'inner') || (b.Rx < 40 && b.mode === 'outer') },
        { t: '选择匹配的滑变接法与阻值', ok: !(b.Rx >= 1000 && b.rhType === 'limiter' && b.Rmax <= 20) && !(b.Rx <= 10 && b.rhType === 'divider' && b.Rmax >= 200) },
        { t: '安全闭合开关并调节滑片采样', ok: b.closed && b.x > 0 }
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
      batt: { x: 64, y: hh * 0.28 },
      sw: { x: 64, y: hh * 0.68 },
      rheo: { x: w * 0.24, y: hh * 0.64, w: Math.min(180, w * 0.26), h: 66 },
      ammeter: { x: w * 0.28, y: 12, w: Math.min(165, w * 0.24), h: 120 },
      voltmeter: { x: w * 0.62, y: 12, w: Math.min(165, w * 0.24), h: 120 },
      rx: { x: w * 0.68, y: hh * 0.66, w: 92, h: 36 }
    };
  };

  Bench.prototype.drawBg = function (ctx, w, hh) {
    ctx.fillStyle = '#EAF1F8';
    ctx.fillRect(0, 0, w, hh);
    // 木质实验台面
    D.rr(ctx, 10, 8, w - 20, hh - 16, 14);
    ctx.fillStyle = '#F4F8FD';
    ctx.fill();
    ctx.strokeStyle = '#DCE5F0';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };

  Bench.prototype.drawFg = function (ctx, w, hh) {
    var L = this.layout(w, hh), b = this.b, sol = this.lastSol || solveCircuit(b);
    var active = b.closed;

    // 导线（随限流/分压与内/外接动态变化）
    var pBattPos = [L.batt.x + 34, L.batt.y];
    var pBattNeg = [L.batt.x - 34, L.batt.y];
    var pSwL = [L.sw.x - 14, L.sw.y + 4], pSwR = [L.sw.x + 14, L.sw.y + 4];
    var rhLeft = [L.rheo.x + 10, L.rheo.y + 54];
    var rhRight = [L.rheo.x + L.rheo.w - 10, L.rheo.y + 54];
    var rhSlider = [L.rheo.x + 16 + b.x * (L.rheo.w - 32), L.rheo.y + 13];
    var amNeg = [L.ammeter.x + L.ammeter.w * 0.25, L.ammeter.y + L.ammeter.h - 16];
    var amPos = [L.ammeter.x + L.ammeter.w * 0.75, L.ammeter.y + L.ammeter.h - 16];
    var vmNeg = [L.voltmeter.x + L.voltmeter.w * 0.25, L.voltmeter.y + L.voltmeter.h - 16];
    var vmPos = [L.voltmeter.x + L.voltmeter.w * 0.75, L.voltmeter.y + L.voltmeter.h - 16];
    var rxL = [L.rx.x, L.rx.y + L.rx.h / 2], rxR = [L.rx.x + L.rx.w, L.rx.y + L.rx.h / 2];

    ML.board.drawWire(ctx, pBattNeg, pSwL, '#233044', active);
    if (b.rhType === 'divider') {
      ML.board.drawWire(ctx, pSwR, rhLeft, '#233044', active);
      ML.board.drawWire(ctx, pBattPos, rhRight, '#D9383A', active);
      ML.board.drawWire(ctx, rhSlider, amPos, '#D9383A', active);
      ML.board.drawWire(ctx, rxR, rhLeft, '#233044', active);
    } else {
      ML.board.drawWire(ctx, pSwR, rhRight, '#233044', active);
      ML.board.drawWire(ctx, pBattPos, amPos, '#D9383A', active);
      ML.board.drawWire(ctx, rxR, rhSlider, '#233044', active);
    }
    ML.board.drawWire(ctx, amNeg, rxL, '#1661FF', active);

    if (b.mode === 'inner') {
      ML.board.drawWire(ctx, amPos, vmPos, '#C7374B', active);
      ML.board.drawWire(ctx, rxR, vmNeg, '#1661FF', active);
    } else {
      ML.board.drawWire(ctx, rxL, vmPos, '#C7374B', active);
      ML.board.drawWire(ctx, rxR, vmNeg, '#1661FF', active);
    }

    // 器件绘制
    ML.board.drawBattery(ctx, L.batt.x, L.batt.y, E_SRC, '电源 3.0V');
    ML.board.drawSwitch(ctx, L.sw.x, L.sw.y, b.closed, b.closed ? 'S(闭合)' : 'S(断开)');
    this.rheoGeo = ML.board.drawRheostat(ctx, { x: L.rheo.x, y: L.rheo.y, w: L.rheo.w, h: L.rheo.h, val: b.x });
    D.text(ctx, (b.rhType === 'divider' ? '分压 ' : '限流 ') + b.Rmax + 'Ω', L.rheo.x + L.rheo.w / 2, L.rheo.y + L.rheo.h + 14, { size: 12, weight: 700, align: 'center', color: '#10233F' });

    // 待测电阻 Rx
    D.rr(ctx, L.rx.x, L.rx.y, L.rx.w, L.rx.h, 8);
    ctx.fillStyle = '#FFF8EC'; ctx.fill();
    ctx.strokeStyle = '#8E7351'; ctx.lineWidth = 2; ctx.stroke();
    D.text(ctx, 'Rₓ = ' + b.Rx + 'Ω', L.rx.x + L.rx.w / 2, L.rx.y + L.rx.h / 2 + 4, { size: 13, weight: 700, align: 'center', color: '#10233F' });

    // 电流表与电压表（长按可出放大镜）
    var aRange = b.Rx >= 100 ? 'mA5' : 'A0.6';
    var aVal = b.closed ? (b.Rx >= 100 ? sol.I_A * 1000 : sol.I_A) : 0;
    ML.metersView.drawAnalogMeter(ctx, {
      x: L.ammeter.x, y: L.ammeter.y, w: L.ammeter.w, h: L.ammeter.h,
      value: aVal, rangeKey: aRange,
      label: b.Rx >= 100 ? 'mA (0~5mA)' : 'A (0~0.6A)'
    });
    ML.metersView.drawAnalogMeter(ctx, {
      x: L.voltmeter.x, y: L.voltmeter.y, w: L.voltmeter.w, h: L.voltmeter.h,
      value: b.closed ? sol.U_V : 0, rangeKey: 'V3',
      label: 'V (0~3V)'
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
          self.trialInfo = null;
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
   *  ③ 诊·误差（四拍“试一试” + 结果反推，数据全部由 solveVA 实时计算）
   * ===================================================================== */
  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var errCfg = {
        Rx: err.config.Rx, mode: err.config.mode,
        rhType: err.config.rheostat.type, Rmax: err.config.rheostat.Rmax,
        x: err.config.rheostat.x, closed: true
      };
      var goodCfg = {
        Rx: err.config.Rx,
        mode: err.config.Rx > 40 ? 'inner' : 'outer',
        rhType: err.config.Rx > 40 ? 'divider' : (err.id === 'E4' ? 'divider' : 'divider'),
        Rmax: 10,
        x: err.id === 'E5' ? 0.0 : err.config.rheostat.x,
        closed: true
      };
      var sBad = solveCircuit(errCfg), sGood = solveCircuit(goodCfg);

      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table',
        h('tr', h('th', '对比组'), h('th', '电压 U / V'), h('th', '电流 I'), h('th', '测得 R测 / Ω'), h('th', '相对误差')),
        h('tr', h('td', '正确操作'), h('td', sGood.U_V.toFixed(2)), h('td', goodCfg.Rx >= 100 ? (sGood.I_A * 1000).toFixed(2) + ' mA' : sGood.I_A.toFixed(3) + ' A'), h('td', isFinite(sGood.R_meas) ? sGood.R_meas.toFixed(2) : '0 (保护)'), h('td', isFinite(sGood.relErr) ? (sGood.relErr * 100).toFixed(2) + '%' : '安全')),
        h('tr.hl', h('td', '错误操作'), h('td', sBad.U_V.toFixed(2)), h('td', errCfg.Rx >= 100 ? (sBad.I_A * 1000).toFixed(2) + ' mA' : sBad.I_A.toFixed(3) + ' A'), h('td', sBad.R_meas.toFixed(2)), h('td', (sBad.relErr * 100).toFixed(2) + '%'))
      );
      wrap.appendChild(tbl);

      var chartDiv = h('div.cmp-chart');
      wrap.appendChild(chartDiv);
      area.appendChild(wrap);

      if (err.id === 'E3' || err.id === 'E4') {
        var ptsGood = [], ptsBad = [];
        for (var i = 0; i <= 20; i++) {
          var xv = i / 20;
          ptsGood.push([xv, solveCircuit({ Rx: goodCfg.Rx, mode: goodCfg.mode, rhType: goodCfg.rhType, Rmax: goodCfg.Rmax, x: xv, closed: true }).U_V]);
          ptsBad.push([xv, solveCircuit({ Rx: errCfg.Rx, mode: errCfg.mode, rhType: errCfg.rhType, Rmax: errCfg.Rmax, x: xv, closed: true }).U_V]);
        }
        new ML.Chart(chartDiv, { x: [0, 1], y: [0, 3.2], xLabel: '滑片位置 x', yLabel: 'U / V', height: 200 })
          .set([
            { pts: ptsGood, color: '#25A870', label: '正确配置 U-x 曲线' },
            { pts: ptsBad, color: '#C7374B', label: '错误配置 U-x 曲线' }
          ]);
      } else {
        var uiGood = [], uiBad = [], maxI = 0.01;
        for (var j = 1; j <= 10; j++) {
          var x2 = j / 10;
          var sg = solveCircuit({ Rx: goodCfg.Rx, mode: goodCfg.mode, rhType: goodCfg.rhType, Rmax: goodCfg.Rmax, x: x2, closed: true });
          var sb = solveCircuit({ Rx: errCfg.Rx, mode: errCfg.mode, rhType: errCfg.rhType, Rmax: errCfg.Rmax, x: x2, closed: true });
          var ig = errCfg.Rx >= 100 ? sg.I_A * 1000 : sg.I_A;
          var ib = errCfg.Rx >= 100 ? sb.I_A * 1000 : sb.I_A;
          if (ig > maxI) maxI = ig;
          if (ib > maxI) maxI = ib;
          uiGood.push([ig, sg.U_V]);
          uiBad.push([ib, sb.U_V]);
        }
        new ML.Chart(chartDiv, { x: [0, maxI * 1.15], y: [0, 3.2], xLabel: errCfg.Rx >= 100 ? 'I / mA' : 'I / A', yLabel: 'U / V', height: 200 })
          .set([
            { pts: uiGood, fit: true, color: '#25A870', label: '正确 U-I 线' },
            { pts: uiBad, fit: true, color: '#C7374B', label: '错误 U-I 线' }
          ]);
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
        var s = solveCircuit({ Rx: cfg.Rx, mode: cfg.mode, rhType: cfg.rheostat.type, Rmax: cfg.rheostat.Rmax, x: cfg.rheostat.x, closed: true });
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '电压 U：', h('b', s.U_V.toFixed(2) + ' V')),
          h('div.readout-item', '电流 I：', h('b', cfg.Rx >= 100 ? (s.I_A * 1000).toFixed(2) + ' mA' : s.I_A.toFixed(3) + ' A')),
          h('div.readout-item', '测得 R测：', h('b', s.R_meas.toFixed(1) + ' Ω')),
          h('div.readout-item', '标称 Rₓ：', h('b', cfg.Rx + ' Ω'))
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
            title: '练·真题（伏安法与滑动变阻器专题）',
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
