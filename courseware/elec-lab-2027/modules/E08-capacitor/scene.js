/* E08 scene.js — 实验：观察电容器的充放电现象（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: { E: 6, R: 1000, C_uF: 2200, sw: 'open', reversedCap: false },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }

  var bench = null;

  /* =====================================================================
   *  ② 做·实验（2.5D 充放电实验台 + 实时 I-t / Uc-t + 交互数方格）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    this.chartKind = 'it'; // 'it' | 'ut'
    this.b = {
      E: (S.bench && S.bench.E) || 6,
      R: (S.bench && S.bench.R) || 1000,
      C_uF: (S.bench && S.bench.C_uF) || 2200,
      sw: 'open', // 'charge' | 'open' | 'discharge'
      reversedCap: !!(S.bench && S.bench.reversedCap)
    };
    this.sim = {
      tSeg: 0,
      tTotal: 0,
      u0: 0,
      uC: 0,
      i_A: 0,
      q_C: 0,
      flowPhase: 0,
      paused: false,
      history: [] // { t, i_mA, uC }
    };
    this.charged = false;
    this.discharged = false;
    this.gridCols = 20;
    this.gridRows = 12;
    this.gridSel = {}; // "col,row" -> true
    this.lastCurve = null; // 供数方格参照的完整单次充/放电曲线

    // 顶栏（全部按钮 >= 44px）
    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));

    this.swSeg = h('div.seg',
      h('button.chip', { type: 'button', data: { s: 'charge' }, onclick: function () { self.setSwitch('charge'); } }, '接1(充电)'),
      h('button.chip.on', { type: 'button', data: { s: 'open' }, onclick: function () { self.setSwitch('open'); } }, '断开'),
      h('button.chip', { type: 'button', data: { s: 'discharge' }, onclick: function () { self.setSwitch('discharge'); } }, '接2(放电)'));

    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置实验台');
    var topBar = h('div.bench-top', this.modeChips, this.swSeg, h('div.spacer'), this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');

    // 波形与数方格区
    this.chartBox = h('div.bench-chart-wrap');
    this.chartHead = h('div.bench-chart-head',
      h('div.seg',
        h('button.chip.on', { type: 'button', data: { c: 'it' }, onclick: function () { self.setChartKind('it'); } }, 'I-t 与数方格'),
        h('button.chip', { type: 'button', data: { c: 'ut' }, onclick: function () { self.setChartKind('ut'); } }, 'Uc-t 波形')),
      h('div.side-row',
        h('button.btn.cyan', { type: 'button', onclick: function () { self.autoCountGrid(); } }, '自动数方格'),
        h('button.btn', { type: 'button', onclick: function () { self.clearGrid(); } }, '清空方格')));
    this.waveWrap = h('div.wave-stage');
    this.gridInfoEl = h('div.grid-bar');
    var zoomBtn = h('button.btn', { type: 'button', 'aria-expanded': 'false', onclick: function () {
      var expanded = self.benchEl.classList.toggle('wave-expanded');
      zoomBtn.setAttribute('aria-expanded', String(expanded));
      zoomBtn.textContent = expanded ? '恢复同屏' : '放大图表';
    } }, '放大图表');
    this.chartHead.appendChild(zoomBtn);
    this.chartBox.append(this.chartHead, this.waveWrap, this.gridInfoEl);

    this.side = h('aside.bench-side');
    var leftCol = h('div.bench-left', this.stageWrap, this.chartBox);
    this.benchEl = h('div.bench', topBar, this.bannerEl, h('div.bench-row', leftCol, this.side));
    el.appendChild(this.benchEl);

    this.stage = new ML.stage.Stage(this.stageWrap, { layers: ['bg', 'fg'] });
    this.stage.on('bg', function (ctx, w, hh) { self.drawBg(ctx, w, hh); });
    this.stage.on('fg', function (ctx, w, hh) { self.drawFg(ctx, w, hh); });
    this.mag = new ML.stage.Magnifier(this.stageWrap, { zoom: 3, size: 146 });

    this.waveStage = new ML.stage.Stage(this.waveWrap, { layers: ['w'] });
    this.waveStage.on('w', function (ctx, w, hh) { self.drawWave(ctx, w, hh); });

    this.bindPointer();
    this.bindWavePointer();

    this.loop = new ML.stage.Loop(function (dt) { self.tick(dt); });
    this.setMode(this.mode, true);
    this.syncSwitchUI();
    this.renderSide();
    this.updateGridInfo();
    this.stage.invalidate();
    this.waveStage.invalidate();
  }

  Bench.prototype.saveBench = function () {
    ML.store.set({ bench: { E: this.b.E, R: this.b.R, C_uF: this.b.C_uF, sw: this.b.sw, reversedCap: this.b.reversedCap } });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：先接 1 充电至电流接近零，再接 2 放电并数方格测电容' : '自由模式：可任意切换参数与反接极性，观察电流、电压和漏电现象');
    }
    this.renderSide();
  };

  Bench.prototype.setChartKind = function (k) {
    this.chartKind = k;
    this.gridInfoEl.hidden = k !== 'it';
    this.chartHead.querySelector('.side-row').hidden = k !== 'it';
    ML.$$('.chip', this.chartHead).forEach(function (c) { if (c.dataset.c) c.classList.toggle('on', c.dataset.c === k); });
    this.waveStage.invalidate();
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.reset = function () {
    this.loop.stop();
    this.b = { E: 6, R: 1000, C_uF: 2200, sw: 'open', reversedCap: false };
    this.sim = { tSeg: 0, tTotal: 0, u0: 0, uC: 0, i_A: 0, q_C: 0, flowPhase: 0, paused: false, history: [] };
    this.charged = false; this.discharged = false;
    this.gridSel = {};
    this.lastCurve = null;
    this.setBanner(null);
    this.saveBench();
    this.syncSwitchUI();
    this.renderSide();
    this.updateGridInfo();
    this.stage.invalidate();
    this.waveStage.invalidate();
    ML.toast('已重置实验台并断开开关', 'ok');
  };

  Bench.prototype.syncSwitchUI = function () {
    var sw = this.b.sw;
    ML.$$('.chip', this.swSeg).forEach(function (c) { c.classList.toggle('on', c.dataset.s === sw); });
  };

  Bench.prototype.setSwitch = function (nextSw) {
    if (this.b.sw === nextSw) return;
    if (this.mode === 'guided' && nextSw === 'discharge' && this.sim.uC < this.b.E * 0.99) {
      ML.toast('请先接 1，等电容电压达到电源电压的 99% 后再放电。', 'warn');
      return;
    }
    this.b.sw = nextSw;
    if (nextSw === 'open') {
      this.sim.i_A = 0;
      if (this.b.reversedCap && this.sim.uC > 0) this.loop.start();
      else this.loop.stop();
    } else {
      this.startSegment();
    }
    this.updateGridInfo();
    this.saveBench();
    this.syncSwitchUI();
    this.renderSide();
    this.stage.invalidate();
    this.waveStage.invalidate();
  };

  var METER_MA = 15;
  var LEAK_OHMS = 540;

  Bench.prototype.startSegment = function () {
    var b = this.b;
    var lc = { mode: b.sw, E: b.E, R: b.R, C: b.C_uF * 1e-6, u0: this.sim.uC,
      leakR: b.reversedCap ? LEAK_OHMS : Infinity };
    var initial = ML.em.rcStepState(lc);
    lc.tMax = 5 * initial.tau;
    lc.elapsed = 0;
    lc.peak = Math.abs(initial.i) * 1000;
    lc.axisMax = Math.max(1, Math.min(METER_MA, Math.ceil(lc.peak)));
    this.lastCurve = lc;
    this.gridSel = {};
    this.sim.tSeg = 0;
    this.sim.paused = false;
    this.sim.i_A = initial.i;
    this.sim.q_C = initial.q;
    if (b.sw === 'charge') { this.charged = false; this.discharged = false; }
    this.loop.start();
  };

  function currentAt(lc, t) {
    var st = ML.em.rcStepState(Object.assign({}, lc, { t: t }));
    return Math.min(METER_MA, Math.abs(st.i * 1000));
  }

  function countCells(lc, cols, rows, fullOnly) {
    var selected = {}, dt = lc.tMax / cols, di = lc.axisMax / rows;
    for (var col = 0; col < cols; col++) {
      var end = Math.min((col + 1) * dt, lc.elapsed);
      var start = col * dt;
      if (end <= start) break;
      var height = 0;
      for (var j = 0; j < 8; j++) height += currentAt(lc, start + (j + 0.5) / 8 * (end - start));
      height *= (end - start) / (8 * dt);
      var cells = fullOnly ? (end >= (col + 1) * dt ? Math.floor(currentAt(lc, end) / di) : 0) : Math.round(height / di);
      for (var row = 0; row < Math.min(rows, cells); row++) selected[col + ',' + row] = true;
    }
    return selected;
  }

  Bench.prototype.setParam = function (key, val) {
    if (this.b[key] === val) return;
    if (this.mode === 'guided' && this.b.sw !== 'open') {
      ML.toast('更换器材前请先断开开关', 'warn');
      return;
    }
    this.b[key] = val;
    if (key === 'C_uF' || key === 'reversedCap') {
      this.sim.uC = 0; this.sim.q_C = 0; // 换入未充电的电容器
    }
    this.charged = false; this.discharged = false;
    this.gridSel = {}; this.lastCurve = null;
    if (this.b.sw !== 'open') this.startSegment();
    this.saveBench();
    this.renderSide();
    this.updateGridInfo();
    this.stage.invalidate();
    this.waveStage.invalidate();
  };

  Bench.prototype.applyErrorConfig = function (errId) {
    var e = ERR[errId];
    if (!e) return;
    var cfg = e.config;
    this.loop.stop();
    this.b.E = cfg.E || 6;
    this.b.R = cfg.R || 1000;
    this.b.C_uF = Math.round((cfg.C || 2200e-6) * 1e6);
    this.b.reversedCap = !!cfg.reversedCap;
    this.gridSel = {};
    this.b.sw = 'open';
    this.charged = false; this.discharged = false;
    if (errId === 'E1' || errId === 'E3' || errId === 'E4' || errId === 'E5') {
      // 模拟未充满（u0 = 0.65 E）即拨向放电
      this.sim = { tSeg: 0, tTotal: 0, u0: this.b.E * (cfg.chargeStopFrac || 1), uC: this.b.E * (cfg.chargeStopFrac || 1), i_A: 0, q_C: (this.b.C_uF * 1e-6) * this.b.E * (cfg.chargeStopFrac || 1), flowPhase: 0, paused: false, history: [] };
      this.setSwitch('discharge');
    } else {
      this.sim = { tSeg: 0, tTotal: 0, u0: 0, uC: 0, i_A: 0, q_C: 0, flowPhase: 0, paused: false, history: [] };
      this.setSwitch('charge');
    }
    this.setBanner('<span><b>复现误操作：</b>' + e.name + '</span>', 'err');
  };

  Bench.prototype.tick = function (dt) {
    if (this.sim.paused) return;
    var step = Math.min(0.05, dt);
    if (this.b.sw === 'open') {
      var capacitance = this.b.C_uF * 1e-6;
      if (this.b.reversedCap) this.sim.uC *= Math.exp(-step / (LEAK_OHMS * capacitance));
      if (this.sim.uC < 0.0001) this.sim.uC = 0;
      this.sim.q_C = capacitance * this.sim.uC;
      this.updateReadouts();
      this.stage.invalidate();
      if (!this.b.reversedCap || !this.sim.uC) this.loop.stop();
      return;
    }
    this.sim.tSeg += step;
    this.sim.tTotal += step;
    var lc = this.lastCurve;
    if (!lc) return;
    var recording = lc.elapsed < lc.tMax;
    lc.elapsed = Math.min(lc.tMax, this.sim.tSeg);
    if (recording && lc.elapsed === lc.tMax) this.updateGridInfo();
    var st = ML.em.rcStepState(Object.assign({}, lc, { t: this.sim.tSeg }));
    this.sim.uC = st.uC;
    this.sim.i_A = st.i;
    this.sim.q_C = st.q;
    this.sim.flowPhase = (this.sim.flowPhase + step * Math.min(8, Math.abs(st.i) * 450)) % 1;

    var charged = this.charged, discharged = this.discharged;
    if (this.b.sw === 'charge' && st.uC >= 0.99 * this.b.E) this.charged = true;
    if (this.b.sw === 'discharge' && st.uC <= lc.u0 * 0.01) this.discharged = true;
    if (charged !== this.charged || discharged !== this.discharged) this.renderSide();
    this.updateReadouts();
    this.stage.invalidate();
    this.waveStage.invalidate();
    if (this.sim.tSeg >= 10 * st.tau && Math.abs(st.i) < 1e-5) this.loop.stop();
  };

  Bench.prototype.canCount = function () {
    var lc = this.lastCurve;
    return lc && lc.elapsed > 0 && (this.b.sw === 'open' || lc.elapsed >= lc.tMax);
  };

  Bench.prototype.autoCountGrid = function () {
    if (!this.canCount()) {
      ML.toast('等曲线记录完成，或先断开开关定格，再数方格。', 'warn');
      return;
    }
    var lc = this.lastCurve;
    this.gridSel = countCells(lc, this.gridCols, this.gridRows, false);
    var cnt = Object.keys(this.gridSel).length;
    this.renderSide();
    this.updateGridInfo();
    this.waveStage.invalidate();
    ML.toast('已按“大于半格算 1 格、小于半格舍弃”自动选中 ' + cnt + ' 格', 'ok');
  };

  Bench.prototype.clearGrid = function () {
    this.gridSel = {};
    this.renderSide();
    this.updateGridInfo();
    this.waveStage.invalidate();
  };

  Bench.prototype.updateGridInfo = function () {
    var cnt = Object.keys(this.gridSel).length;
    if (!this.lastCurve) {
      this.gridInfoEl.innerHTML = '<span>提示：接通 1 或 2 观察电流曲线后，点击网格或“自动数方格”估测 Q 与 C</span>';
      return;
    }
    var lc = this.lastCurve;
    var dq_mC = lc.tMax / this.gridCols * lc.axisMax / this.gridRows;
    var Q_mC = cnt * dq_mC;
    var voltageSpan = Math.abs(ML.em.rcStepState(Object.assign({}, lc, { t: lc.elapsed })).uC - lc.u0);
    var estimate = lc.leakR !== Infinity ? '有漏电，不能用回路电量直接计算电容' :
      'C ≈ <b>' + (cnt && voltageSpan > 0.001 ? Math.round(Q_mC * 1000 / voltageSpan) + ' μF' : '待数格') + '</b>';
    this.gridInfoEl.innerHTML =
      '<span>每格 <b>' + dq_mC.toFixed(3) + ' mC</b></span>' +
      '<span>已选 <b>' + cnt + '</b> 格，回路电量 ≈ ' + Q_mC.toFixed(2) + ' mC</span>' +
      (this.canCount() ? '<span>本段 |ΔU| = ' + voltageSpan.toFixed(2) + ' V，' + estimate + '</span>' :
        '<span>记录中，可断开定格</span>');
  };

  Bench.prototype.updateReadouts = function () {
    if (!this.readoutBox) return;
    var capacitance = this.b.C_uF * 1e-6;
    var leaking = this.b.reversedCap;
    var tau = leaking && this.b.sw === 'open' ? LEAK_OHMS * capacitance :
      ML.em.rcStepState({ R: this.b.R, C: capacitance, leakR: leaking ? LEAK_OHMS : Infinity }).tau;
    var i_mA = this.sim.i_A * 1000;
    this.readoutBox.innerHTML =
      '<div class="readout-item">电容电压 U<sub>C</sub>：<b>' + this.sim.uC.toFixed(2) + ' V</b></div>' +
      '<div class="readout-item">回路电流 I：<b>' + (i_mA >= 0 ? '+' : '') + i_mA.toFixed(2) + ' mA</b></div>' +
      '<div class="readout-item">极板电量 Q：<b>' + (this.sim.q_C * 1000).toFixed(2) + ' mC</b></div>' +
      '<div class="readout-item">时间常数 τ' + (this.b.sw === 'open' && !leaking ? '（接通后）' : '') + '：<b>' + tau.toFixed(2) + ' s</b></div>' +
      (Math.abs(i_mA) > METER_MA ? '<div class="readout-err bad">超过 ±15 mA 量程，曲线削顶</div>' : '') +
      (this.b.reversedCap ? '<div class="readout-err bad">⚠ 电解电容极性反接：并联漏电阻示意，极板电量随电容电压变化</div>' :
        '<div class="readout-err good">状态：' + (this.b.sw === 'open' ? '开关断开（保持电荷）' : (Math.abs(i_mA) < 0.01 ? '电流接近零' : (i_mA > 0 ? '电流流入上极板，指针右偏' : '电流流出上极板，指针左偏'))) + '</div>');
  };

  Bench.prototype.renderSide = function () {
    var self = this;
    ML.clear(this.side);
    function chips(title, key, arr, fmt) {
      self.side.appendChild(h('div.side-k', title));
      var row = h('div.side-row');
      arr.forEach(function (v) {
        row.appendChild(h('button.chip' + (self.b[key] === v ? '.on' : ''), {
          type: 'button',
          onclick: function () { self.setParam(key, v); }
        }, fmt(v)));
      });
      self.side.appendChild(row);
    }

    chips('电源电动势 E', 'E', [3, 6, 9], function (v) { return v + ' V'; });
    chips('串联电阻 R', 'R', [500, 1000, 2000], function (v) { return v + ' Ω'; });
    chips('电容器电容 C', 'C_uF', [1000, 2200, 4700], function (v) { return v + ' μF'; });

    if (this.mode === 'free') {
      this.side.appendChild(h('div.side-k', '电容极性设置（自由模式）'));
      this.side.appendChild(h('div.side-row',
        h('button.chip' + (!this.b.reversedCap ? '.on' : ''), { type: 'button', onclick: function () { self.setParam('reversedCap', false); } }, '正极接高电势'),
        h('button.chip' + (this.b.reversedCap ? '.on' : ''), { type: 'button', onclick: function () { self.setParam('reversedCap', true); } }, '极性反接')));
    }

    this.readoutBox = h('div.readout-box');
    this.side.appendChild(this.readoutBox);
    this.updateReadouts();

    if (this.mode === 'guided') {
      this.side.appendChild(h('div.side-k', '操作步骤引导'));
      var ol = h('ol.steps');
      var step1Done = this.charged;
      var step2Done = this.discharged;
      var step3Done = step2Done && this.lastCurve && this.lastCurve.mode === 'discharge' && Object.keys(this.gridSel).length > 0;
      var stList = [
        { t: '接 1，充至电流接近零', how: '观察电流表右偏后回零、极板积聚正负电荷', ok: step1Done, cur: !step1Done },
        { t: '开关接 2 观察反向放电', how: '观察电流表反向左偏、小灯泡闪亮后变暗', ok: step2Done, cur: step1Done && !step2Done },
        { t: '数方格法估算 Q 与 C', how: '点击下方网格或“自动数方格”，放电结束后用 C ≈ Q/U₀ 估算', ok: step3Done, cur: step2Done && !step3Done }
      ];
      stList.forEach(function (st) {
        ol.appendChild(h('li' + (st.ok ? '.ok' : st.cur ? '.cur' : ''),
          h('div.st-t', (st.ok ? '✓ ' : '') + st.t),
          h('div.st-how', st.how)));
      });
      this.side.appendChild(ol);
    } else {
      this.side.appendChild(h('div.side-k', '自由模式误操作检测'));
      var tags = h('div.free-tags');
      if (this.b.reversedCap) {
        tags.appendChild(h('span.tag.err', { onclick: function () { ML.TryIt(ERR.E2, tryAdapter, noteOf(ERR.E2)); } }, '⚠ 电容极性反接 (点此诊断)'));
      } else {
        tags.appendChild(h('span.tag.ok', '✓ 极性及参数正常'));
      }
      this.side.appendChild(tags);
    }
  };

  /* ---- 2.5D 电路与仪表绘制 ---- */
  Bench.prototype.drawBg = function (ctx, w, hh) {
    D.rr(ctx, 12, 10, w - 24, hh - 20, 14, '#F4F8FD', '#D2DFEE', 1.5);
    // 实验室木质底座装饰条
    D.rr(ctx, 22, hh - 30, w - 44, 14, 6, '#D9B98C', '#B99563', 1);
  };

  Bench.prototype.drawFg = function (ctx, w, hh) {
    var b = this.b, sim = this.sim;
    var cyTop = hh * 0.18, cyBot = hh * 0.86;
    var circuitW = w * 0.73;
    var xBat = circuitW * 0.09, xSw = circuitW * 0.29, xBulb = circuitW * 0.49;
    var xRes = circuitW * 0.68, xCap = circuitW * 0.92;

    // 主导线：充电上支路（红），放电回流支路（青），公共底线（黑）
    ctx.lineWidth = 3; ctx.lineCap = 'round';
    // 电源到开关触点1
    ctx.strokeStyle = '#D9383A';
    ctx.beginPath(); ctx.moveTo(xBat, cyTop); ctx.lineTo(xSw - 24, cyTop); ctx.stroke();
    // 公共底线
    ctx.strokeStyle = '#233044';
    ctx.beginPath(); ctx.moveTo(xBat, cyBot); ctx.lineTo(xCap, cyBot); ctx.stroke();
    // 开关触点2到底线
    ctx.strokeStyle = '#12A9C4';
    ctx.beginPath(); ctx.moveTo(xSw - 24, cyBot - 36); ctx.lineTo(xSw - 24, cyBot); ctx.stroke();
    // 开关动触点向右经灯泡、电阻到电容
    ctx.strokeStyle = '#10233F';
    ctx.beginPath(); ctx.moveTo(xSw + 18, (cyTop + cyBot - 36) / 2); ctx.lineTo(xCap, (cyTop + cyBot - 36) / 2); ctx.stroke();
    // 电容上下连线
    ctx.beginPath();
    ctx.moveTo(xCap, (cyTop + cyBot - 36) / 2); ctx.lineTo(xCap, (cyTop + cyBot) / 2 - 14);
    ctx.moveTo(xCap, (cyTop + cyBot) / 2 + 14); ctx.lineTo(xCap, cyBot);
    ctx.stroke();

    // 外回路电流表在公共支路，充、放电电流均经过它。
    var meterX = (xBulb + xRes) / 2;
    ctx.fillStyle = '#FFF'; ctx.strokeStyle = '#10233F'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(meterX, cyBot, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    D.text(ctx, 'G', meterX, cyBot + 4, { align: 'center', size: 11, weight: 700 });

    // 电源 E
    ctx.strokeStyle = '#D9383A'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(xBat, cyTop); ctx.lineTo(xBat, (cyTop + cyBot) / 2 - 12); ctx.stroke();
    ctx.strokeStyle = '#233044';
    ctx.beginPath(); ctx.moveTo(xBat, (cyTop + cyBot) / 2 + 12); ctx.lineTo(xBat, cyBot); ctx.stroke();
    ctx.strokeStyle = '#10233F'; ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.moveTo(xBat - 18, (cyTop + cyBot) / 2 - 10); ctx.lineTo(xBat + 18, (cyTop + cyBot) / 2 - 10); ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(xBat - 10, (cyTop + cyBot) / 2 + 10); ctx.lineTo(xBat + 10, (cyTop + cyBot) / 2 + 10); ctx.stroke();
    D.text(ctx, 'E=' + b.E + 'V', xBat, (cyTop + cyBot) / 2 + 30, { align: 'center', font: 'bold 12px system-ui', color: '#D9383A' });

    // 单刀双掷开关 S
    var swMidY = (cyTop + cyBot - 36) / 2;
    ctx.fillStyle = '#1661FF'; ctx.beginPath(); ctx.arc(xSw - 24, cyTop, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#12A9C4'; ctx.beginPath(); ctx.arc(xSw - 24, cyBot - 36, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#10233F'; ctx.beginPath(); ctx.arc(xSw + 18, swMidY, 5, 0, Math.PI * 2); ctx.fill();
    D.text(ctx, '1', xSw - 36, cyTop + 4, { font: 'bold 12px system-ui', color: '#1661FF' });
    D.text(ctx, '2', xSw - 36, cyBot - 32, { font: 'bold 12px system-ui', color: '#12A9C4' });
    var bladeY = b.sw === 'charge' ? cyTop : (b.sw === 'discharge' ? cyBot - 36 : swMidY - 12);
    var bladeX = b.sw === 'open' ? xSw - 12 : xSw - 24;
    ctx.strokeStyle = '#10233F'; ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.moveTo(xSw + 18, swMidY); ctx.lineTo(bladeX, bladeY); ctx.stroke();
    D.text(ctx, 'S(点击切换)', xSw, cyTop - 16, { align: 'center', font: 'bold 11px system-ui', color: '#4A5B73' });
    this.swHit = { x: xSw - 42, y: cyTop - 20, w: 72, h: (cyBot - 36) - cyTop + 36 };

    // 小灯泡 L（亮度随 |i| 变化）
    var glow = Math.min(1, Math.abs(sim.i_A) / 0.008);
    if (glow > 0.04) {
      ctx.fillStyle = 'rgba(255, 200, 40, ' + (0.18 + 0.55 * glow).toFixed(2) + ')';
      ctx.beginPath(); ctx.arc(xBulb, swMidY, 22 + 8 * glow, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = glow > 0.1 ? ('rgba(255, 224, 90, ' + (0.3 + 0.7 * glow).toFixed(2) + ')') : '#FFF';
    ctx.strokeStyle = '#10233F'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(xBulb, swMidY, 15, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(xBulb - 9, swMidY - 9); ctx.lineTo(xBulb + 9, swMidY + 9); ctx.moveTo(xBulb + 9, swMidY - 9); ctx.lineTo(xBulb - 9, swMidY + 9); ctx.stroke();
    D.text(ctx, '小灯泡', xBulb, swMidY + 28, { align: 'center', font: '11px system-ui', color: '#4A5B73' });

    // 保护/放电电阻 R
    D.rr(ctx, xRes - 26, swMidY - 12, 52, 24, 4, '#FFF8EC', '#10233F', 2);
    D.text(ctx, 'R', xRes, swMidY + 4, { align: 'center', size: 12, weight: 700, color: '#10233F' });
    D.text(ctx, b.R + 'Ω', xRes, swMidY - 18, { align: 'center', size: 11, weight: 700, color: '#10233F' });

    // 电容器 C（带正负电荷动画）
    var capMidY = (cyTop + cyBot) / 2;
    ctx.strokeStyle = b.reversedCap ? '#C7374B' : '#1661FF'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(xCap - 24, capMidY - 12); ctx.lineTo(xCap + 24, capMidY - 12); ctx.stroke();
    ctx.strokeStyle = '#233044';
    ctx.beginPath(); ctx.moveTo(xCap - 24, capMidY + 12); ctx.lineTo(xCap + 24, capMidY + 12); ctx.stroke();
    D.text(ctx, 'C=' + b.C_uF + 'μF', xCap - 10, capMidY + 38, { align: 'right', size: 11, weight: 700, color: b.reversedCap ? '#C7374B' : '#10233F' });

    D.text(ctx, '正极', xCap + 27, capMidY + (b.reversedCap ? 16 : -8), { size: 10, color: '#4A5B73' });
    var nCharges = Math.round((sim.uC / Math.max(1, b.E)) * 5);
    for (var k = 0; k < Math.min(6, nCharges); k++) {
      var cxp = xCap - 16 + k * 8;
      D.text(ctx, '+', cxp, capMidY - 19, { align: 'center', font: 'bold 12px system-ui', color: '#D9383A' });
      D.text(ctx, '−', cxp, capMidY + 24, { align: 'center', font: 'bold 12px system-ui', color: '#1661FF' });
    }

    // 电流流向箭头动画
    if (b.sw !== 'open' && Math.abs(sim.i_A) > 0.0001) {
      var dir = sim.i_A > 0 ? 1 : -1;
      var ax = xSw + 35 + ((dir > 0 ? sim.flowPhase : (1 - sim.flowPhase)) * (xCap - xSw - 70));
      ctx.fillStyle = dir > 0 ? '#D9383A' : '#12A9C4';
      ctx.beginPath();
      ctx.moveTo(ax + 7 * dir, swMidY);
      ctx.lineTo(ax - 5 * dir, swMidY - 6);
      ctx.lineTo(ax - 5 * dir, swMidY + 6);
      ctx.closePath();
      ctx.fill();
    }

    // 右侧双偏灵敏电流表 G（可按住呼出 3x 放大镜）
    var gx = Math.max(xCap + 32, w - 155);
    var gw = Math.min(144, w - gx - 8);
    if (gw >= 80) {
      var maxI_A = METER_MA * 1e-3;
      var frac = sim.i_A / Math.max(1e-6, maxI_A);
      ML.metersView.drawGalvo(ctx, {
        x: gx, y: Math.max(10, (hh - 150) / 2), w: gw, h: Math.min(150, hh - 20),
        frac: frac, stepLabel: METER_MA / 10,
        label: 'I / mA (±15)'
      });
    }
  };

  /* ---- 波形图 + 交互数方格绘制 ---- */
  Bench.prototype.drawWave = function (ctx, w, hh) {
    var pad = { l: 60, r: 16, t: 14, b: 24 };
    var pw = w - pad.l - pad.r, ph = hh - pad.t - pad.b;
    var lc = this.lastCurve;
    var maxT = lc ? lc.tMax : 10;
    var maxI = lc ? lc.axisMax : METER_MA;

    if (this.chartKind === 'it') {
      // 绘制数方格网格
      var cols = this.gridCols, rows = this.gridRows;
      var cw = pw / cols, ch = ph / rows;
      for (var c = 0; c < cols; c++) {
        for (var r = 0; r < rows; r++) {
          var gx = pad.l + c * cw;
          var gy = pad.t + ph - (r + 1) * ch;
          if (this.gridSel[c + ',' + r]) {
            ctx.fillStyle = 'rgba(22, 97, 255, 0.20)';
            ctx.fillRect(gx, gy, cw, ch);
          }
          ctx.strokeStyle = '#DCE6F2'; ctx.lineWidth = 1;
          ctx.strokeRect(gx, gy, cw, ch);
        }
      }
      this.wavePad = { l: pad.l, t: pad.t, pw: pw, ph: ph };

      // 坐标轴
      ctx.strokeStyle = '#10233F'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, pad.t + ph); ctx.lineTo(pad.l + pw, pad.t + ph); ctx.stroke();
      D.text(ctx, '|I|/mA', pad.l - 4, pad.t + 10, { align: 'right', font: '11px system-ui', color: '#4A5B73' });
      D.text(ctx, maxT.toFixed(1) + ' s', pad.l + pw, pad.t + ph + 16, { align: 'right', font: '11px system-ui', color: '#4A5B73' });
      D.text(ctx, '0', pad.l - 6, pad.t + ph + 12, { align: 'right', font: '11px system-ui', color: '#4A5B73' });

      D.text(ctx, String(maxI), pad.l - 5, pad.t + 23, { align: 'right', size: 10 });
      // 仅显示当前操作已经过的时间。
      if (lc) {
        ctx.strokeStyle = lc.mode === 'charge' ? '#1661FF' : '#12A9C4';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        for (var k = 0; k <= 80; k++) {
          var t = lc.elapsed * k / 80;
          var px = pad.l + t / maxT * pw;
          var py = pad.t + ph - currentAt(lc, t) / maxI * ph;
          if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    } else {
      // Uc-t 实时波形
      ctx.strokeStyle = '#E3EAF3'; ctx.lineWidth = 1;
      for (var k = 1; k <= 4; k++) {
        var yk = pad.t + ph * (k / 4);
        ctx.beginPath(); ctx.moveTo(pad.l, yk); ctx.lineTo(pad.l + pw, yk); ctx.stroke();
      }
      ctx.strokeStyle = '#10233F'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, pad.t + ph); ctx.lineTo(pad.l + pw, pad.t + ph); ctx.stroke();
      D.text(ctx, 'Uc/V', pad.l - 4, pad.t + 10, { align: 'right', font: '11px system-ui', color: '#4A5B73' });
      var maxU = Math.max(this.b.E, lc ? lc.u0 : 0);
      D.text(ctx, maxU + ' V', pad.l - 4, pad.t + 24, { align: 'right', size: 10, color: '#C7374B' });
      D.text(ctx, maxT.toFixed(1) + ' s', pad.l + pw, pad.t + ph + 16, { align: 'right', size: 11 });
      if (lc) {
        ctx.strokeStyle = '#12A9C4'; ctx.lineWidth = 2.4;
        ctx.beginPath();
        for (var j = 0; j <= 80; j++) {
          var time = lc.elapsed * j / 80;
          var voltage = ML.em.rcStepState(Object.assign({}, lc, { t: time })).uC;
          var x = pad.l + time / maxT * pw, y = pad.t + ph - voltage / maxU * ph;
          if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    ML.stage.pointer(this.stageWrap, {
      down: function (p) {
        if (self.swHit && p.x >= self.swHit.x && p.x <= self.swHit.x + self.swHit.w && p.y >= self.swHit.y && p.y <= self.swHit.y + self.swHit.h) {
          var order = { open: 'charge', charge: 'discharge', discharge: 'open' };
          self.setSwitch(order[self.b.sw] || 'charge');
          return false;
        }
        return true;
      },
      press: function (p) { self.mag.show(self.stageWrap.querySelectorAll('canvas'), p.x, p.y, self.stage.dpr, '3× 放大读数'); },
      move: function (p) { if (self.mag.c.style.display === 'block') self.mag.show(self.stageWrap.querySelectorAll('canvas'), p.x, p.y, self.stage.dpr); },
      up: function () { self.mag.hide(); }
    });
  };

  Bench.prototype.bindWavePointer = function () {
    var self = this;
    ML.stage.pointer(this.waveWrap, {
      down: function (p) {
        if (self.chartKind !== 'it' || !self.wavePad) return false;
        if (!self.canCount()) { ML.toast('曲线记录完成或断开定格后可以选格。'); return false; }
        var wp = self.wavePad;
        if (p.x < wp.l || p.x > wp.l + wp.pw || p.y < wp.t || p.y > wp.t + wp.ph) return;
        var col = Math.floor((p.x - wp.l) / (wp.pw / self.gridCols));
        var row = Math.floor((wp.t + wp.ph - p.y) / (wp.ph / self.gridRows));
        if (col >= 0 && col < self.gridCols && row >= 0 && row < self.gridRows) {
          var key = col + ',' + row;
          if (self.gridSel[key]) delete self.gridSel[key]; else self.gridSel[key] = true;
          self.renderSide();
          self.updateGridInfo();
          self.waveStage.invalidate();
        }
      }
    });
  };

  /* =====================================================================
   *  ③ 诊·误差（四拍“试一试” + 结果反推，全部由 ML.em 实时算出）
   * ===================================================================== */
  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var cfg = err.config;
      var E = cfg.E || 6.0, R = cfg.R || 1000, C_F = cfg.C || 2200e-6;
      var tau = R * C_F;
      var tMax = Math.max(4, 5 * tau);

      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table');
      var chartDiv = h('div.cmp-chart');

      if (err.id === 'E1') {
        var cvGood = ML.em.rcCurve({ E: E, R: R, C: C_F, mode: 'discharge', u0: E, tMax: tMax, n: 60 });
        var cvBad = ML.em.rcCurve({ E: E, R: R, C: C_F, mode: 'discharge', u0: E * cfg.chargeStopFrac, tMax: tMax, n: 60 });
        tbl.append(
          h('tr', h('th', '对比组'), h('th', '初始电压 U₀'), h('th', '释放电量 Q'), h('th', '按 Q/E 算得 C'), h('th', '相对误差')),
          h('tr', h('td', '充满后放电'), h('td', E.toFixed(2) + ' V'), h('td', (cvGood.qTrue * 1000).toFixed(2) + ' mC'), h('td', Math.round(C_F * 1e6) + ' μF'), h('td', '0.0%')),
          h('tr.hl', h('td', '未充满即放电'), h('td', (E * cfg.chargeStopFrac).toFixed(2) + ' V'), h('td', (cvBad.qTrue * 1000).toFixed(2) + ' mC'), h('td', Math.round((cvBad.qTrue / E) * 1e6) + ' μF'), h('td', ((cfg.chargeStopFrac - 1) * 100).toFixed(1) + '%'))
        );
        wrap.append(tbl, chartDiv);
        area.appendChild(wrap);
        new ML.Chart(chartDiv, { x: [0, tMax], y: [0, (E / R) * 1150], xLabel: 't / s', yLabel: '|I| / mA', height: 200 })
          .set([
            { pts: cvGood.ptsI.map(function (p) { return [p[0], Math.abs(p[1])]; }), connect: true, color: '#25A870', label: '充满放电 |I|-t' },
            { pts: cvBad.ptsI.map(function (p) { return [p[0], Math.abs(p[1])]; }), connect: true, color: '#C7374B', label: '未充满放电 |I|-t' }
          ]);
      } else if (err.id === 'E3') {
        var Rgood = 1000, tauG = Rgood * C_F;
        var cvG3 = ML.em.rcCurve({ E: E, R: Rgood, C: C_F, mode: 'discharge', u0: E, tMax: 5 * tauG, n: 60 });
        var cvB3 = ML.em.rcCurve({ E: E, R: R, C: C_F, mode: 'discharge', u0: E, tMax: 5 * tauG, n: 60 });
        var maxI = cfg.maxI_mA || 15;
        var ptsClip = cvB3.ptsI.map(function (p) { return [p[0], Math.min(maxI, Math.abs(p[1]))]; });
        tbl.append(
          h('tr', h('th', '对比组'), h('th', '电阻 R'), h('th', '峰值电流 I₀'), h('th', '是否超 15 mA 量程'), h('th', '面积影响')),
          h('tr', h('td', '合适电阻'), h('td', Rgood + ' Ω'), h('td', (E / Rgood * 1000).toFixed(1) + ' mA'), h('td', '未超量程'), h('td', '积分准确')),
          h('tr.hl', h('td', '过小电阻'), h('td', R + ' Ω'), h('td', (E / R * 1000).toFixed(1) + ' mA'), h('td', '严重超程截断'), h('td', '顶部面积丢失，C偏小'))
        );
        wrap.append(tbl, chartDiv);
        area.appendChild(wrap);
        new ML.Chart(chartDiv, { x: [0, 5], y: [0, maxI * 1.3], xLabel: 't / s', yLabel: '|I| / mA', height: 200 })
          .set([
            { pts: cvG3.ptsI.map(function (p) { return [p[0], Math.abs(p[1])]; }), connect: true, color: '#25A870', label: '1000 Ω 完整曲线' },
            { pts: ptsClip, connect: true, color: '#C7374B', label: '100 Ω 超量程削顶曲线' }
          ]);
      } else if (err.id === 'E5') {
        var cvChg = ML.em.rcCurve({ E: E, R: R, C: C_F, mode: 'charge', u0: 0, tMax: tMax, n: 50 });
        var cvDis = ML.em.rcCurve({ E: E, R: R, C: C_F, mode: 'discharge', u0: E, tMax: tMax, n: 50 });
        tbl.append(
          h('tr', h('th', '过程'), h('th', '开关位置'), h('th', '电流方向'), h('th', 't=0 电流'), h('th', '终态电流')),
          h('tr', h('td', '充电'), h('td', '接 1'), h('td', '流入正极板 (+)'), h('td', '+' + (E / R * 1000).toFixed(1) + ' mA'), h('td', '0 mA')),
          h('tr.hl', h('td', '放电'), h('td', '接 2'), h('td', '流出正极板 (−)'), h('td', '−' + (E / R * 1000).toFixed(1) + ' mA'), h('td', '0 mA'))
        );
        wrap.append(tbl, chartDiv);
        area.appendChild(wrap);
        new ML.Chart(chartDiv, { x: [0, tMax], y: [-(E / R * 1150), (E / R * 1150)], xLabel: 't / s', yLabel: 'I / mA', height: 200 })
          .set([
            { pts: cvChg.ptsI, connect: true, color: '#1661FF', label: '充电电流 (+)' },
            { pts: cvDis.ptsI, connect: true, color: '#C7374B', label: '放电电流 (−)' }
          ]);
      } else if (err.id === 'E2') {
        var normal = ML.em.rcCurve({ E: E, R: R, C: C_F, tMax: tMax });
        var leak = ML.em.rcCurve({ E: E, R: R, C: C_F, tMax: tMax, leakR: 540 });
        wrap.append(h('p', '用 540 Ω 并联支路示意反接后的漏电。稳态仍有回路电流，实际漏电大小取决于器件。'), chartDiv);
        area.appendChild(wrap);
        new ML.Chart(chartDiv, { x: [0, tMax], y: [0, E * 1.15], xLabel: 't / s', yLabel: 'Uc / V', height: 200 })
          .set([{ pts: normal.ptsU, connect: true, color: '#25A870', label: '正常充电' },
            { pts: leak.ptsU, connect: true, color: '#C7374B', label: '反接漏电示意' }]);
      } else {
        var lc = { E: E, R: R, C: C_F, u0: E, mode: 'discharge', axisMax: E / R * 1000, tMax: tMax, elapsed: tMax };
        var cell = tMax / 20 * lc.axisMax / 12;
        var rounded = Object.keys(countCells(lc, 20, 12, false)).length;
        var full = Object.keys(countCells(lc, 20, 12, true)).length;
        tbl.append(h('tr', h('th', '20 × 12 方格'), h('th', '格数'), h('th', '估算电量')),
          h('tr', h('td', '边缘按半格取舍'), h('td', String(rounded)), h('td', (rounded * cell).toFixed(2) + ' mC')),
          h('tr.hl', h('td', '只计整格'), h('td', String(full)), h('td', (full * cell).toFixed(2) + ' mC')));
        wrap.append(h('p', '两次计数使用同一条放电曲线，每格代表 ' + cell.toFixed(3) + ' mC。'), tbl);
        area.appendChild(wrap);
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
        bench.applyErrorConfig(errId);
      }
    }
  };

  var revAdapter = {
    show: function (c, vis) {
      if (c.replay && ERR[c.replay]) {
        var cfg = ERR[c.replay].config;
        var E = cfg.E || 6.0, R = cfg.R || 1000, C_F = cfg.C || 2200e-6;
        var qTrue_mC = C_F * E * 1000;
        var st0 = ML.em.rcStepState({ E: E, R: R, C: C_F, mode: 'discharge', u0: cfg.chargeStopFrac ? E * cfg.chargeStopFrac : E, t: 0 });
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '电源 E：', h('b', E.toFixed(1) + ' V')),
          h('div.readout-item', '标称电容 C：', h('b', Math.round(C_F * 1e6) + ' μF')),
          h('div.readout-item', '理论总电量：', h('b', qTrue_mC.toFixed(2) + ' mC')),
          h('div.readout-item', '峰值电流 |I₀|：', h('b', (Math.abs(st0.i) * 1000).toFixed(1) + ' mA'))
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
          var wrap = h('div.diag', h('h2.diag-h', 'A. 错误操作实验室（ML.em 实时模型对比）'));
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
            title: '练·真题（电容器充放电高考专题）',
            onReplay: function (errId) { tryAdapter.replay(errId); }
          });
        }
      }
    ]
  });

  ML.bus.on('tab', function (id) {
    if (bench) {
      if (id !== 'bench') {
        bench.sim.paused = true;
        if (bench.loop) bench.loop.stop();
        if (bench.mag) bench.mag.hide();
      } else {
        bench.sim.paused = false;
        if (bench.stage) bench.stage.resize();
        if (bench.waveStage) bench.waveStage.resize();
        if (bench.loop && ((bench.lastCurve && bench.b.sw !== 'open') || (bench.b.reversedCap && bench.sim.uC > 0))) bench.loop.start();
      }
    }
  });

  shell.go(S.tab || 'learn');
})(window.ML);
