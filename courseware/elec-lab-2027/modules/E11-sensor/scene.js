/* E11 scene.js — 利用传感器制作简单的自动控制装置（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: {
      scene: 'ntc', pos: 'top', temp: 25, lux: 10,
      R0: 1500, Rcoil: null, calMode: 'sensor', Rcal: 1500, forgotDisconnect: false
    },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }
  function rrBox(ctx, x, y, w, hh, r, fill, stroke, lw) {
    D.rr(ctx, x, y, w, hh, r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1.4; ctx.stroke(); }
  }

  var E_SRC = 6.0, U_TH = 3.0;
  var LUX_STEPS = [2, 5, 10, 20, 35, 50, 80, 100, 150, 200];

  function solveSensor(cfg) {
    var sc = cfg.scene || 'ntc';
    var Rs_sensor = sc === 'ntc'
      ? ML.em.ntcResistance(cfg.temp != null ? cfg.temp : 25, 5000, 3450)
      : ML.em.ldrResistance(cfg.lux != null ? cfg.lux : 10);
    var Rs_eff = Rs_sensor;
    if (cfg.calMode === 'cal') {
      var rcal = Math.max(10, cfg.Rcal != null ? cfg.Rcal : 1500);
      Rs_eff = cfg.forgotDisconnect ? (Rs_sensor * rcal) / (Rs_sensor + rcal) : rcal;
    }
    var rcoil = (cfg.Rcoil != null && isFinite(cfg.Rcoil)) ? cfg.Rcoil : Infinity;
    var res = ML.em.sensorDivider({
      E: E_SRC,
      Rs: Rs_eff,
      R0: cfg.R0 != null ? cfg.R0 : 1500,
      Rcoil: rcoil,
      pos: cfg.pos || 'top',
      U_th: U_TH
    });
    return {
      Rs_sensor: Rs_sensor,
      Rs_eff: Rs_eff,
      R0: res.R0,
      U_out: res.U_out,
      triggered: res.triggered,
      Rcoil: rcoil
    };
  }



  var bench = null;

  /* =====================================================================
   *  ② 做·实验（双场景传感器分压 + 等效替代标定台）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    this.chartKind = 'uout'; // 'uout' | 'rs'
    var sb = S.bench || {};
    this.b = {
      scene: sb.scene || 'ntc',
      pos: sb.pos || 'top',
      temp: sb.temp != null ? sb.temp : 25,
      lux: sb.lux != null ? sb.lux : 10,
      R0: sb.R0 != null ? sb.R0 : 1500,
      Rcoil: sb.Rcoil != null ? sb.Rcoil : null,
      calMode: sb.calMode || 'sensor',
      Rcal: sb.Rcal != null ? sb.Rcal : 1500,
      forgotDisconnect: !!sb.forgotDisconnect
    };
    this.dragTarget = null;

    // 顶栏（全部按钮/芯片 >= 44px）
    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));
    this.sceneChips = h('div.seg',
      h('button.chip', { type: 'button', data: { s: 'ntc' }, onclick: function () { self.setScene('ntc'); } }, '温控 (NTC)'),
      h('button.chip', { type: 'button', data: { s: 'ldr' }, onclick: function () { self.setScene('ldr'); } }, '光控路灯 (LDR)'));
    this.calChips = h('div.seg',
      h('button.chip', { type: 'button', data: { c: 'sensor' }, onclick: function () { self.setCalMode('sensor'); } }, '传感器接入'),
      h('button.chip', { type: 'button', data: { c: 'cal' }, onclick: function () { self.setCalMode('cal'); } }, '等效替代标定'));
    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置');
    var topBar = h('div.bench-top', this.modeChips, this.sceneChips, this.calChips, h('div.spacer'), this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    this.chartHead = h('div.bench-chart-head',
      h('span', '实时特性与控制曲线'),
      h('div.seg',
        h('button.chip.on', { type: 'button', data: { k: 'uout' }, onclick: function () { self.setChartKind('uout'); } }, '输出 Uout 曲线'),
        h('button.chip', { type: 'button', data: { k: 'rs' }, onclick: function () { self.setChartKind('rs'); } }, '传感器 Rₛ 曲线')));
    this.chartMount = h('div');
    this.chartBox.append(this.chartHead, this.chartMount);
    this.chart = new ML.Chart(this.chartMount, { x: [10, 90], y: [0, 6.2], xLabel: '温度 T / ℃', yLabel: 'Uout / V', height: 148 });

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
    this.syncTopChips();
    this.renderSide();
    this.updateAll();
  }

  Bench.prototype.saveBench = function () {
    ML.store.set({
      bench: {
        scene: this.b.scene, pos: this.b.pos, temp: this.b.temp, lux: this.b.lux,
        R0: this.b.R0, Rcoil: this.b.Rcoil, calMode: this.b.calMode,
        Rcal: this.b.Rcal, forgotDisconnect: this.b.forgotDisconnect
      }
    });
  };

  Bench.prototype.syncTopChips = function () {
    var b = this.b;
    ML.$$('.chip', this.sceneChips).forEach(function (c) { c.classList.toggle('on', c.dataset.s === b.scene); });
    ML.$$('.chip', this.calChips).forEach(function (c) { c.classList.toggle('on', c.dataset.c === b.calMode); });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：按实验逻辑提示并检查常见误区' : '自由模式：任意接法与阻值，实时标出纠错标签');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setScene = function (sc) {
    this.b.scene = sc;
    if (sc === 'ntc') {
      this.b.pos = 'top';
      this.b.R0 = 1500;
      this.b.Rcal = 1500;
    } else {
      this.b.pos = 'bottom';
      this.b.R0 = 15000;
      this.b.Rcal = 17800;
    }
    this.b.forgotDisconnect = false;
    this.syncTopChips();
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setCalMode = function (cm) {
    this.b.calMode = cm;
    if (cm === 'sensor') this.b.forgotDisconnect = false;
    this.syncTopChips();
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setChartKind = function (k) {
    this.chartKind = k;
    ML.$$('.chip', this.chartHead).forEach(function (c) { c.classList.toggle('on', c.dataset.k === k); });
    this.updateChart();
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.reset = function () {
    this.b = {
      scene: 'ntc', pos: 'top', temp: 25, lux: 10,
      R0: 1500, Rcoil: null, calMode: 'sensor', Rcal: 1500, forgotDisconnect: false
    };
    this.syncTopChips();
    this.setBanner(null);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已重置传感器控制实验台', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    this.b.scene = cfg.scene || 'ntc';
    this.b.pos = cfg.pos || 'top';
    this.b.temp = cfg.temp != null ? cfg.temp : 25;
    this.b.lux = cfg.lux != null ? cfg.lux : 10;
    this.b.R0 = cfg.R0 != null ? cfg.R0 : 1500;
    this.b.Rcoil = cfg.Rcoil != null ? cfg.Rcoil : null;
    this.b.calMode = cfg.calMode || 'sensor';
    this.b.Rcal = cfg.Rcal != null ? cfg.Rcal : 1500;
    this.b.forgotDisconnect = !!cfg.forgotDisconnect;
    this.syncTopChips();
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.stepTemp = function (dT) {
    this.b.temp = Math.max(10, Math.min(90, this.b.temp + dT));
    this.saveBench(); this.renderSide(); this.updateAll();
  };

  Bench.prototype.stepLux = function (dir) {
    var idx = 0, best = Infinity, i;
    for (i = 0; i < LUX_STEPS.length; i++) {
      var d = Math.abs(LUX_STEPS[i] - this.b.lux);
      if (d < best) { best = d; idx = i; }
    }
    var next = Math.max(0, Math.min(LUX_STEPS.length - 1, idx + dir));
    this.b.lux = LUX_STEPS[next];
    this.saveBench(); this.renderSide(); this.updateAll();
  };

  Bench.prototype.stepR0 = function (dR) {
    this.b.R0 = Math.max(500, Math.min(40000, this.b.R0 + dR));
    this.saveBench(); this.renderSide(); this.updateAll();
  };

  Bench.prototype.stepRcal = function (dR) {
    this.b.Rcal = Math.max(500, Math.min(40000, this.b.Rcal + dR));
    this.saveBench(); this.renderSide(); this.updateAll();
  };

  Bench.prototype.detectErrors = function () {
    var b = this.b, tags = [];
    if (b.scene === 'ldr' && b.pos === 'top') tags.push('E1');
    if (b.scene === 'ldr' && b.pos === 'bottom' && b.R0 <= 4000 && b.lux >= 35) tags.push('E2');
    if (b.Rcoil != null && isFinite(b.Rcoil)) tags.push('E3');
    if (b.calMode === 'cal' && b.forgotDisconnect) tags.push('E4');
    if (b.scene === 'ntc' && b.pos === 'bottom' && b.temp >= 65) tags.push('E5');
    return tags;
  };

  Bench.prototype.updateAll = function () {
    var sol = solveSensor(this.b);
    this.lastSol = sol;
    if (this.mode === 'free') {
      var errs = this.detectErrors();
      if (errs.length) {
        this.setBanner('<span><b>当前装置存在问题：</b>' + errs.map(function (id) { return ERR[id].name; }).join('、') + '（点击右侧标签可“试一试”对比）</span>', '');
      } else {
        this.setBanner(null);
      }
    } else if (this.b.calMode === 'cal' && this.b.forgotDisconnect) {
      this.setBanner('<span><b>标定警告：</b>忘记断开原传感器！电阻箱与传感器并联，等效阻值偏小！</span>', 'err');
    } else {
      this.setBanner(null);
    }
    this.updateReadout(sol);
    this.updateChart();
    this.stage.invalidate();
  };

  Bench.prototype.updateReadout = function (sol) {
    if (!this.readoutEl) return;
    var b = this.b;
    var trigText = sol.triggered
      ? (b.scene === 'ldr' ? '已吸合 · 路灯亮起' : (b.pos === 'top' ? '已吸合 · 高温报警' : '已吸合 · 加热开启'))
      : '未触发 · 待机';
    ML.clear(this.readoutEl);
    this.readoutEl.append(
      h('div.readout-item', '传感器 Rₛ：', h('b', Math.round(sol.Rs_sensor) + ' Ω')),
      h('div.readout-item', b.calMode === 'cal' ? h('span', '等效 R', h('sub', 'eff'), '：') : '门槛 R₀：', h('b', Math.round(b.calMode === 'cal' ? sol.Rs_eff : sol.R0) + ' Ω')),
      h('div.readout-item', h('span', '输出 U', h('sub', 'out'), '：'), h('b', sol.U_out.toFixed(2) + ' V')),
      h('div.readout-item', '触发阈值：', h('b', '≥ ' + U_TH.toFixed(2) + ' V')),
      h('div.readout-err' + (sol.triggered ? '.good' : ''), '继电器状态：' + trigText)
    );
  };

  Bench.prototype.updateChart = function () {
    var b = this.b, pts = [], ptsIdeal = [], i, x, s;
    if (b.scene === 'ntc') {
      this.chart.opts.x = [10, 90];
      this.chart.opts.xLabel = '温度 T / ℃';
      if (this.chartKind === 'uout') {
        for (i = 0; i <= 16; i++) {
          x = 10 + i * 5;
          s = solveSensor(Object.assign({}, b, { temp: x }));
          pts.push([x, s.U_out]);
          if (b.Rcoil != null) {
            var si = solveSensor(Object.assign({}, b, { temp: x, Rcoil: null }));
            ptsIdeal.push([x, si.U_out]);
          }
        }
        var cur = this.lastSol || solveSensor(b);
        this.chart.opts.y = [0, 6.2];
        this.chart.opts.yLabel = 'Uout / V';
        var series = [
          { pts: pts, connect: true, color: '#1661FF', label: 'Uout-T 曲线' },
          { pts: [[10, U_TH], [90, U_TH]], connect: true, dash: true, color: '#E69B2D', label: '阈值 3.0V' },
          { pts: [[b.temp, cur.U_out]], color: '#C7374B', label: '当前工作点' }
        ];
        if (ptsIdeal.length) series.push({ pts: ptsIdeal, connect: true, dash: true, color: '#25A870', label: '理想空载' });
        this.chart.set(series);
      } else {
        for (i = 0; i <= 16; i++) {
          x = 10 + i * 5;
          pts.push([x, ML.em.ntcResistance(x, 5000, 3450) / 1000]);
        }
        this.chart.opts.y = [0, 10];
        this.chart.opts.yLabel = 'Rₜ / kΩ';
        this.chart.set([
          { pts: pts, connect: true, color: '#C7374B', label: 'NTC 阻温曲线 Rₜ-T' },
          { pts: [[b.temp, ML.em.ntcResistance(b.temp, 5000, 3450) / 1000]], color: '#1661FF', label: '当前温度' }
        ]);
      }
    } else {
      this.chart.opts.x = [0, 200];
      this.chart.opts.xLabel = '照度 Eᵥ / lx';
      if (this.chartKind === 'uout') {
        for (i = 0; i < LUX_STEPS.length; i++) {
          x = LUX_STEPS[i];
          s = solveSensor(Object.assign({}, b, { lux: x }));
          pts.push([x, s.U_out]);
        }
        var curL = this.lastSol || solveSensor(b);
        this.chart.opts.y = [0, 6.2];
        this.chart.opts.yLabel = 'Uout / V';
        this.chart.set([
          { pts: pts, connect: true, color: '#1661FF', label: 'Uout-Eᵥ 曲线' },
          { pts: [[0, U_TH], [200, U_TH]], connect: true, dash: true, color: '#E69B2D', label: '阈值 3.0V' },
          { pts: [[b.lux, curL.U_out]], color: '#C7374B', label: '当前照度' }
        ]);
      } else {
        for (i = 0; i < LUX_STEPS.length; i++) {
          x = LUX_STEPS[i];
          pts.push([x, ML.em.ldrResistance(x) / 1000]);
        }
        this.chart.opts.y = [0, 65];
        this.chart.opts.yLabel = 'R(LDR) / kΩ';
        this.chart.set([
          { pts: pts, connect: true, color: '#1661FF', label: 'LDR 阻光曲线' },
          { pts: [[b.lux, ML.em.ldrResistance(b.lux) / 1000]], color: '#C7374B', label: '当前照度' }
        ]);
      }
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

    this.side.appendChild(h('div.side-k', '环境量与分压电路控制'));
    if (b.scene === 'ntc') {
      this.side.appendChild(h('div.side-row',
        h('span.side-l', '水温 T'),
        h('button.btn', { type: 'button', onclick: function () { self.stepTemp(-5); } }, '−5℃'),
        h('span.side-v', b.temp + ' ℃'),
        h('button.btn', { type: 'button', onclick: function () { self.stepTemp(5); } }, '+5℃')
      ));
    } else {
      this.side.appendChild(h('div.side-row',
        h('span.side-l', '照度 Eᵥ'),
        h('button.btn', { type: 'button', onclick: function () { self.stepLux(-1); } }, '更暗'),
        h('span.side-v', b.lux + ' lx'),
        h('button.btn', { type: 'button', onclick: function () { self.stepLux(1); } }, '更亮')
      ));
    }

    row('传感器臂', [
      { t: '上臂 (Rₛ上)', on: b.pos === 'top', fn: function () { b.pos = 'top'; self.saveBench(); self.renderSide(); self.updateAll(); } },
      { t: '下臂 (Rₛ下)', on: b.pos === 'bottom', fn: function () { b.pos = 'bottom'; self.saveBench(); self.renderSide(); self.updateAll(); } }
    ]);

    var stepR = b.scene === 'ntc' ? 500 : 2000;
    this.side.appendChild(h('div.side-row',
      h('span.side-l', '门槛 R₀'),
      h('button.btn', { type: 'button', onclick: function () { self.stepR0(-stepR); } }, '调小'),
      h('span.side-v', b.R0 + ' Ω'),
      h('button.btn', { type: 'button', onclick: function () { self.stepR0(stepR); } }, '调大')
    ));

    if (b.calMode === 'cal') {
      this.side.appendChild(h('div.side-row',
        h('span.side-l', '替代 R', h('sub', 'cal')),
        h('button.btn', { type: 'button', onclick: function () { self.stepRcal(-stepR); } }, '−'),
        h('span.side-v', b.Rcal + ' Ω'),
        h('button.btn', { type: 'button', onclick: function () { self.stepRcal(stepR); } }, '+')
      ));
      row('断开原件', [
        { t: '已断开传感器', on: !b.forgotDisconnect, fn: function () { b.forgotDisconnect = false; self.saveBench(); self.renderSide(); self.updateAll(); } },
        { t: '未断开(并联)', on: b.forgotDisconnect, fn: function () { b.forgotDisconnect = true; self.saveBench(); self.renderSide(); self.updateAll(); } }
      ]);
    }

    row('继电器', [
      { t: '理想高阻(∞)', on: b.Rcoil == null, fn: function () { b.Rcoil = null; self.saveBench(); self.renderSide(); self.updateAll(); } },
      { t: '真实(2000Ω)', on: b.Rcoil === 2000, fn: function () { b.Rcoil = 2000; self.saveBench(); self.renderSide(); self.updateAll(); } }
    ]);

    this.readoutEl = h('div.readout-box');
    this.side.appendChild(this.readoutEl);
    this.updateReadout(this.lastSol || solveSensor(b));

    if (this.mode === 'guided') {
      this.side.appendChild(h('div.side-k', '实验操作检查'));
      var checks = b.scene === 'ntc'
        ? [
            { t: '高温报警接上臂 / 低温加热接下臂', ok: b.pos === 'top' || b.pos === 'bottom' },
            { t: '调门槛电阻 R₀ 使目标温度达到 3.0 V', ok: (this.lastSol && this.lastSol.triggered) },
            { t: '尝试切换等效替代标定（先断开传感器）', ok: b.calMode === 'cal' && !b.forgotDisconnect }
          ]
        : [
            { t: '天黑亮灯：将光敏电阻 LDR 接在下臂', ok: b.pos === 'bottom' },
            { t: '想“天更黑才亮”，调大门槛电阻 R₀', ok: b.pos === 'bottom' && b.R0 >= 15000 },
            { t: '验证弱光（≤10 lx）时继电器吸合亮灯', ok: b.pos === 'bottom' && b.lux <= 10 && this.lastSol && this.lastSol.triggered }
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
      env: { x: 18, y: 18, w: Math.max(120, Math.min(155, w * 0.22)), h: Math.max(140, hh - 36) },
      resBox: { x: w * 0.27, y: Math.max(114, hh * 0.50), w: Math.max(150, Math.min(205, w * 0.28)), h: Math.max(82, hh * 0.42) },
      voltmeter: { x: w * 0.56, y: 16, w: Math.max(130, Math.min(170, w * 0.24)), h: 122 },
      relay: { x: w * 0.62, y: Math.max(142, hh * 0.58), w: Math.max(140, Math.min(185, w * 0.25)), h: Math.max(66, hh * 0.34) }
    };
  };

  Bench.prototype.drawBg = function (ctx, w, hh) {
    if (w < 40 || hh < 40) return;
    ctx.fillStyle = '#EAF1F8';
    ctx.fillRect(0, 0, w, hh);
    rrBox(ctx, 10, 8, w - 20, hh - 16, 14, '#F4F8FD', '#DCE5F0', 1.5);
  };

  Bench.prototype.drawFg = function (ctx, w, hh) {
    if (w < 40 || hh < 40) return;
    var L = this.layout(w, hh), b = this.b, sol = this.lastSol || solveSensor(b);

    // 0. 回路连接导线（在箱体底层之间连接，清晰展示传感器↔分压回路↔电阻箱↔电压表↔继电器）
    var ex = L.env.x, ey = L.env.y, ew = L.env.w, eh = L.env.h;
    var cx = L.resBox.x + L.resBox.w * 0.5, topY = 22;
    var rx = L.relay.x, ry = L.relay.y, rw = L.relay.w, rh = L.relay.h;
    ctx.save();
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    // 传感器箱 <-> 分压电路盒（红色/深蓝双线）
    ctx.strokeStyle = b.calMode === 'cal' && !b.forgotDisconnect ? '#94A3B8' : '#D9383A';
    if (b.calMode === 'cal' && !b.forgotDisconnect) ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(ex + ew, ey + eh * 0.34);
    ctx.lineTo(L.resBox.x, topY + 26);
    ctx.moveTo(ex + ew, ey + eh * 0.52);
    ctx.lineTo(L.resBox.x, topY + 56);
    ctx.stroke();
    ctx.setLineDash([]);
    // 分压电路盒 <-> 旋钮电阻箱
    ctx.strokeStyle = '#10233F';
    ctx.beginPath();
    ctx.moveTo(cx - 26, topY + 86);
    ctx.lineTo(cx - 26, L.resBox.y);
    ctx.moveTo(cx + 26, topY + 86);
    ctx.lineTo(cx + 26, L.resBox.y);
    ctx.stroke();
    // 分压电路盒 -> 输出电压表
    ctx.strokeStyle = '#1661FF';
    ctx.beginPath();
    ctx.moveTo(L.resBox.x + L.resBox.w, topY + 34);
    ctx.lineTo(L.voltmeter.x, L.voltmeter.y + 42);
    ctx.moveTo(L.resBox.x + L.resBox.w, topY + 62);
    ctx.lineTo(L.voltmeter.x, L.voltmeter.y + 78);
    ctx.stroke();
    // 输出电压表/分压输出 -> 继电器模块
    ctx.strokeStyle = sol.triggered ? '#25A870' : '#455A75';
    ctx.beginPath();
    ctx.moveTo(L.voltmeter.x + L.voltmeter.w * 0.35, L.voltmeter.y + L.voltmeter.h);
    ctx.lineTo(rx + rw * 0.25, ry);
    ctx.moveTo(L.voltmeter.x + L.voltmeter.w * 0.65, L.voltmeter.y + L.voltmeter.h);
    ctx.lineTo(rx + rw * 0.55, ry);
    ctx.stroke();
    ctx.restore();

    // 1. 左侧环境刺激区（水浴烧杯或光控照度箱）
    if (b.scene === 'ntc') {
      rrBox(ctx, ex, ey, ew, eh, 12, '#FFFFFF', '#BCCAD9', 1.5);
      D.text(ctx, '恒温水浴槽', ex + ew / 2, ey + 18, { size: 12.5, weight: 700, align: 'center', color: '#10233F' });
      var fracT = (b.temp - 10) / 80;
      var waterCol = fracT > 0.65 ? '#FDE2E4' : (fracT > 0.35 ? '#FFF3D6' : '#DCEEFF');
      rrBox(ctx, ex + 16, ey + 48, ew - 32, eh - 74, 10, waterCol, '#7B9AB8', 1.6);
      // 热敏电阻探头
      rrBox(ctx, ex + ew / 2 - 14, ey + eh * 0.48, 28, 36, 8, '#FFF8EC', '#C7374B', 2);
      D.text(ctx, 'NTC', ex + ew / 2, ey + eh * 0.48 + 18, { size: 11, weight: 700, align: 'center', base: 'middle', color: '#C7374B' });
      D.text(ctx, b.temp + ' ℃', ex + ew / 2, ey + 38, { size: 14, weight: 700, align: 'center', color: '#C7374B' });
      D.text(ctx, 'Rₜ = ' + Math.round(sol.Rs_sensor) + ' Ω', ex + ew / 2, ey + eh - 10, { size: 11.5, weight: 700, align: 'center', color: '#10233F' });
    } else {
      var darkFrac = 1 - Math.min(1, Math.log10(Math.max(1, b.lux)) / 2.3);
      var skyCol = darkFrac > 0.55 ? '#1B2A4A' : (darkFrac > 0.3 ? '#6E88B2' : '#D9ECFF');
      var txtCol = darkFrac > 0.45 ? '#FFFFFF' : '#10233F';
      rrBox(ctx, ex, ey, ew, eh, 12, skyCol, '#8CA0BA', 1.5);
      D.text(ctx, '环境光照度', ex + ew / 2, ey + 18, { size: 12.5, weight: 700, align: 'center', color: txtCol });
      // 太阳/月亮图标
      ctx.save();
      ctx.fillStyle = darkFrac > 0.55 ? '#FDE68A' : '#F59E0B';
      ctx.beginPath(); ctx.arc(ex + ew / 2, ey + 58, 16, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      // 光敏电阻符号
      rrBox(ctx, ex + ew / 2 - 18, ey + eh * 0.55, 36, 32, 8, '#FFF8EC', '#1661FF', 2);
      D.text(ctx, 'LDR', ex + ew / 2, ey + eh * 0.55 + 16, { size: 11, weight: 700, align: 'center', base: 'middle', color: '#1661FF' });
      D.text(ctx, b.lux + ' lx', ex + ew / 2, ey + 92, { size: 14, weight: 700, align: 'center', color: txtCol });
      D.text(ctx, 'R = ' + Math.round(sol.Rs_sensor) + ' Ω', ex + ew / 2, ey + eh - 10, { size: 11.5, weight: 700, align: 'center', color: txtCol });
    }

    // 2. 中上分压回路示意图（上臂/下臂清晰标注）
    rrBox(ctx, L.resBox.x, topY, L.resBox.w, 86, 12, '#FFFFFF', '#CBD8E8', 1.5);
    D.text(ctx, 'E = 6.0 V · ' + (b.pos === 'top' ? '传感器在上臂' : '传感器在下臂'), cx, topY + 16, { size: 12, weight: 700, align: 'center', color: '#10233F', maxW: L.resBox.w - 16 });
    var topLabel = b.pos === 'top' ? (b.calMode === 'cal' ? '替代电阻箱' : '传感器 Rₛ') : '门槛 R₀';
    var botLabel = b.pos === 'top' ? '门槛 R₀' : (b.calMode === 'cal' ? '替代电阻箱' : '传感器 Rₛ');
    rrBox(ctx, L.resBox.x + 14, topY + 28, L.resBox.w * 0.4, 24, 6, b.pos === 'top' ? '#FFF8EC' : '#EEF4FF', '#1661FF', 1.4);
    D.text(ctx, '上:' + topLabel, L.resBox.x + 14 + L.resBox.w * 0.2, topY + 40, { size: 11, weight: 700, align: 'center', base: 'middle', color: '#10233F', maxW: L.resBox.w * 0.38 });
    rrBox(ctx, L.resBox.x + L.resBox.w * 0.52, topY + 28, L.resBox.w * 0.4, 24, 6, b.pos === 'bottom' ? '#FFF8EC' : '#EEF4FF', '#25A870', 1.4);
    D.text(ctx, '下:' + botLabel, L.resBox.x + L.resBox.w * 0.72, topY + 40, { size: 11, weight: 700, align: 'center', base: 'middle', color: '#10233F', maxW: L.resBox.w * 0.38 });
    D.text(ctx, b.calMode === 'cal' ? (b.forgotDisconnect ? '⚠ 未断开并联!' : '✓ 已断开传感器') : '输出取自下臂两端', cx, topY + 70, { size: 11, weight: 700, align: 'center', color: b.forgotDisconnect ? '#C7374B' : '#455A75', maxW: L.resBox.w - 16 });

    // 3. 旋钮电阻箱 (使用 ML.metersView.drawResBox)
    var boxVal = b.calMode === 'cal' ? b.Rcal : b.R0;
    ML.metersView.drawResBox(ctx, {
      x: L.resBox.x, y: L.resBox.y, w: L.resBox.w, h: L.resBox.h,
      dials: ML.metersView.resistanceDials(boxVal, [10000, 1000, 100, 10, 1])
    });


    // 4. 输出电压表 (使用 ML.metersView.drawAnalogMeter, 长按可 3x 放大)
    ML.metersView.drawAnalogMeter(ctx, {
      x: L.voltmeter.x, y: L.voltmeter.y, w: L.voltmeter.w, h: L.voltmeter.h,
      value: sol.U_out, rangeKey: 'V10',
      label: 'Uout (0~10V)'
    });

    // 5. 继电器与执行器状态卡
    var actCol = sol.triggered ? '#EEF9F4' : '#FFFFFF';
    var actStroke = sol.triggered ? '#25A870' : '#9AA9BE';
    rrBox(ctx, rx, ry, rw, rh, 12, actCol, actStroke, 2);
    var relayTitle = isFinite(sol.Rcoil) ? '继电器 (内阻 ' + sol.Rcoil + ' Ω)' : '继电器 (高阻)';
    D.text(ctx, relayTitle, rx + rw / 2, ry + 18, { size: 11.5, weight: 700, align: 'center', color: '#10233F', maxW: rw - 12 });
    // 指示灯/灯泡
    ctx.save();
    ctx.fillStyle = sol.triggered ? '#F59E0B' : '#CBD5E1';
    ctx.beginPath(); ctx.arc(rx + 28, ry + rh * 0.62, 13, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = sol.triggered ? '#B45309' : '#64748B'; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.restore();
    var actMsg = sol.triggered
      ? (b.scene === 'ldr' ? '路灯点亮!' : (b.pos === 'top' ? '高温报警!' : '加热开启!'))
      : '未触发 (待机)';
    D.text(ctx, actMsg, rx + 50, ry + rh * 0.64, { size: 13.5, weight: 700, color: sol.triggered ? '#17784F' : '#455A75', maxW: rw - 58 });
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    function getCanvases() { return [self.stage.layer('bg').canvas, self.stage.layer('fg').canvas]; }
    ML.stage.pointer(this.stage.el, {
      down: function (p) {
        var L = self.layout(self.stage.w, self.stage.h);
        if (p.x >= L.voltmeter.x && p.x <= L.voltmeter.x + L.voltmeter.w && p.y >= L.voltmeter.y && p.y <= L.voltmeter.y + L.voltmeter.h) {
          self.dragTarget = 'meter';
          return true;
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
   *  ③ 诊·误差（四拍“试一试” + 结果反推，全部由 ML.em 实时求解）
   * ===================================================================== */
  function goodConfigFor(err) {
    var c = err.config;
    if (err.id === 'E1') return { scene: 'ldr', pos: 'bottom', lux: c.lux, R0: 15000, Rcoil: null, calMode: 'sensor', forgotDisconnect: false };
    if (err.id === 'E2') return { scene: 'ldr', pos: 'bottom', lux: c.lux, R0: 15000, Rcoil: null, calMode: 'sensor', forgotDisconnect: false };
    if (err.id === 'E3') return { scene: 'ntc', pos: 'top', temp: c.temp, R0: c.R0, Rcoil: null, calMode: 'sensor', forgotDisconnect: false };
    if (err.id === 'E4') return { scene: 'ntc', pos: 'top', temp: 60, R0: 1500, Rcoil: null, calMode: 'cal', Rcal: 1500, forgotDisconnect: false };
    return { scene: 'ntc', pos: 'top', temp: c.temp, R0: c.R0, Rcoil: null, calMode: 'sensor', forgotDisconnect: false };
  }

  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var badCfg = err.config;
      var goodCfg = goodConfigFor(err);
      var sBad = solveSensor(badCfg), sGood = solveSensor(goodCfg);

      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table',
        h('tr', h('th', '对比组'), h('th', '传感器 R', h('sub', 'eff'), ' / Ω'), h('th', '门槛 R₀ / Ω'), h('th', '输出 U', h('sub', 'out'), ' / V'), h('th', '触发状态')),
        h('tr', h('td', '正确操作'), h('td', Math.round(sGood.Rs_eff)), h('td', Math.round(sGood.R0)), h('td', sGood.U_out.toFixed(2)), h('td', sGood.triggered ? '触发' : '待机')),
        h('tr.hl', h('td', '错误操作'), h('td', Math.round(sBad.Rs_eff)), h('td', Math.round(sBad.R0)), h('td', sBad.U_out.toFixed(2)), h('td', sBad.triggered ? '触发' : '待机'))
      );
      wrap.appendChild(tbl);

      var chartDiv = h('div.cmp-chart');
      wrap.appendChild(chartDiv);
      area.appendChild(wrap);

      var ptsGood = [], ptsBad = [], i, x;
      if (badCfg.scene === 'ntc') {
        for (i = 0; i <= 16; i++) {
          x = 10 + i * 5;
          ptsGood.push([x, solveSensor({ scene: 'ntc', pos: goodCfg.pos, temp: x, R0: goodCfg.R0, Rcoil: goodCfg.Rcoil, calMode: 'sensor' }).U_out]);
          ptsBad.push([x, solveSensor({ scene: 'ntc', pos: badCfg.pos, temp: x, R0: badCfg.R0, Rcoil: badCfg.Rcoil, calMode: 'sensor' }).U_out]);
        }
        new ML.Chart(chartDiv, { x: [10, 90], y: [0, 6.2], xLabel: '温度 T / ℃', yLabel: 'Uout / V', height: 200 })
          .set([
            { pts: ptsGood, color: '#25A870', label: '正确配置 Uout-T' },
            { pts: ptsBad, color: '#C7374B', label: '错误配置 Uout-T' },
            { pts: [[10, U_TH], [90, U_TH]], connect: true, dash: true, color: '#E69B2D', label: '触发阈值 3.0V' }
          ]);
      } else {
        for (i = 0; i < LUX_STEPS.length; i++) {
          x = LUX_STEPS[i];
          ptsGood.push([x, solveSensor({ scene: 'ldr', pos: goodCfg.pos, lux: x, R0: goodCfg.R0, Rcoil: goodCfg.Rcoil, calMode: 'sensor' }).U_out]);
          ptsBad.push([x, solveSensor({ scene: 'ldr', pos: badCfg.pos, lux: x, R0: badCfg.R0, Rcoil: badCfg.Rcoil, calMode: 'sensor' }).U_out]);
        }
        new ML.Chart(chartDiv, { x: [0, 200], y: [0, 6.2], xLabel: '照度 Eᵥ / lx', yLabel: 'Uout / V', height: 200 })
          .set([
            { pts: ptsGood, color: '#25A870', label: '正确配置 Uout-Eᵥ' },
            { pts: ptsBad, color: '#C7374B', label: '错误配置 Uout-Eᵥ' },
            { pts: [[0, U_TH], [200, U_TH]], connect: true, dash: true, color: '#E69B2D', label: '触发阈值 3.0V' }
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
        var s = solveSensor(cfg);
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '传感器 Rₛ：', h('b', Math.round(s.Rs_sensor) + ' Ω')),
          h('div.readout-item', '门槛 R₀：', h('b', Math.round(s.R0) + ' Ω')),
          h('div.readout-item', '输出 Uout：', h('b', s.U_out.toFixed(2) + ' V')),
          h('div.readout-item', '继电器：', h('b', s.triggered ? '吸合触发' : '未触发'))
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
          var wrap = h('div.diag', h('h2.diag-h', 'A. 错误操作实验室（传感器分压与标定对比）'));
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
            title: '练·真题（传感器与自动控制专题）',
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
