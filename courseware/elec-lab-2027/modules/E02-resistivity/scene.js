/* E02 scene.js — 实验：测量金属丝的电阻率（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: {
      view: 'mic', spot: 0, zeroErr: 0, dRec: [null, null, null],
      startMm: 0, useTotalLen: false, lRecCm: null,
      mode: 'outer', rhType: 'divider', x: 0, closed: false, tempRise: 0,
      pts: []
    },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }

  /* ---------- 物理常量与实时模型 ---------- */
  var RHO_0 = 1.10e-6;   // 教学模型金属丝的基准电阻率 (Ω·m)
  var ALPHA = 0.004;     // 电阻温度系数 (K^-1)
  var DIAMS_NORM = [0.400, 0.402, 0.398];
  var L_EFF_MM = 500.0;  // 接入电路有效长度 (mm)
  var L_TOT_MM = 540.0;  // 金属丝总长 (mm)
  var E_SRC = 3.0, R_SRC = 0.5, R_A = 0.5, R_V = 3000, R_MAX = 10;

  function calcR0(dMm, lMm) {
    var dM = dMm * 1e-3, lM = lMm * 1e-3;
    var S_area = Math.PI * dM * dM / 4;
    return RHO_0 * lM / S_area;
  }

  function calcRho(dMm, lMm, R_ohm) {
    var dM = dMm * 1e-3, lM = lMm * 1e-3;
    return Math.PI * dM * dM * R_ohm / (4 * lM);
  }

  function solveWire(opts) {
    opts = opts || {};
    var dTrue = opts.dTrueMm || 0.400;
    var lTrue = opts.lTrueMm || L_EFF_MM;
    var dT = opts.tempRise || 0;
    var R0 = calcR0(dTrue, lTrue);
    var Rx = R0 * (1 + ALPHA * dT);
    var res = ML.circuit.solveVA({
      E: E_SRC, r: R_SRC, Rx: Rx, RA: R_A, RV: R_V,
      mode: opts.mode || 'outer',
      rheostat: { type: opts.rhType || 'divider', Rmax: R_MAX, x: opts.x != null ? opts.x : 0.6 },
      switchClosed: opts.closed !== false,
      maxA: 0.6, maxV: 3.0
    });
    res.R0 = R0;
    res.RxActual = Rx;
    return res;
  }

  var bench = null;

  /* =====================================================================
   *  ② 做·实验（三步实操一体：螺旋测微器 + 刻度尺 + 伏安法电路台）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    var sb = S.bench || {};
    this.b = {
      view: sb.view || 'mic',
      spot: sb.spot || 0,
      zeroErr: sb.zeroErr || 0,
      dRec: Array.isArray(sb.dRec) && sb.dRec.length === 3 ? sb.dRec.slice() : [null, null, null],
      startMm: sb.startMm || 0,
      useTotalLen: !!sb.useTotalLen,
      lRecCm: sb.lRecCm != null ? sb.lRecCm : null,
      mode: sb.mode || 'outer',
      rhType: sb.rhType || 'divider',
      x: typeof sb.x === 'number' ? sb.x : 0,
      closed: !!sb.closed,
      tempRise: sb.tempRise || 0,
      missHalf: !!sb.missHalf,
      singleSpot: !!sb.singleSpot,
      pts: Array.isArray(sb.pts) ? sb.pts.slice() : []
    };
    this.dragTarget = null;

    // 顶栏（全部按钮/芯片 >= 44px）
    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));

    this.viewChips = h('div.seg',
      h('button.chip', { type: 'button', data: { w: 'mic' }, onclick: function () { self.setView('mic'); } }, '① 测直径'),
      h('button.chip', { type: 'button', data: { w: 'ruler' }, onclick: function () { self.setView('ruler'); } }, '② 测长度'),
      h('button.chip', { type: 'button', data: { w: 'circuit' }, onclick: function () { self.setView('circuit'); } }, '③ 伏安法'));

    this.swBtn = h('button.btn', { type: 'button', onclick: function () { self.toggleSwitch(); } }, '开关：断开');
    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置实验台');
    var topBar = h('div.bench-top', this.modeChips, this.viewChips, this.swBtn, h('div.spacer'), this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    this.chartHead = h('div.bench-chart-head',
      h('span', 'U-I 图像与电阻率实时计算'),
      h('span', { style: 'font-weight:600;color:#1661FF' }, '基准 ρ₀ = 1.10×10⁻⁶ Ω·m'));
    this.chartMount = h('div');
    this.chartBox.append(this.chartHead, this.chartMount);
    this.chart = new ML.Chart(this.chartMount, { x: [0, 0.65], y: [0, 3.0], xLabel: 'I / A', yLabel: 'U / V', height: 146 });

    this.side = h('aside.bench-side');
    var leftCol = h('div.bench-left', this.stageWrap, this.chartBox);
    this.benchEl = h('div.bench', topBar, this.bannerEl, h('div.bench-row', leftCol, this.side));
    el.appendChild(this.benchEl);

    this.stage = new ML.stage.Stage(this.stageWrap, { layers: ['bg', 'fg'] });
    this.stage.on('bg', function (ctx, w, hh) { self.drawBg(ctx, w, hh); });
    this.stage.on('fg', function (ctx, w, hh) { self.drawFg(ctx, w, hh); });
    this.mag = new ML.stage.Magnifier(this.stageWrap, { zoom: 3, size: 146 });
    this.bindPointer();

    // 实时通电温升循环（切走分区时自动暂停）
    this.heatLoop = new ML.stage.Loop(function (dt) {
      if (!self.b.closed) return false;
      var s = self.solve();
      var P = s.I_true * s.I_true * s.RxActual;
      var nextT = Math.min(80, Math.max(0, self.b.tempRise + (1.2 * P - 0.03 * self.b.tempRise) * dt));
      self.b.tempRise = nextT;
      if (Math.abs(nextT - (self.drawnTemp || 0)) >= 0.05) {
        self.drawnTemp = nextT;
        self.stage.invalidate();
        self.updateReadouts();
      }
    });

    this.setMode(this.mode, true);
    this.setView(this.b.view, true);
    this.renderSide();
    this.updateAll();
  }

  Bench.prototype.saveBench = function () {
    ML.store.set({ bench: this.b });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：按三步规范操作，误操作会提示原因' : '自由模式：可自由体验各种误差操作并查看纠错标签');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setView = function (v, silent) {
    this.b.view = v;
    ML.$$('.chip', this.viewChips).forEach(function (c) { c.classList.toggle('on', c.dataset.w === v); });
    if (!silent) this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.reset = function () {
    this.heatLoop.stop();
    this.showSchematic = false;
    this.b = {
      view: 'mic', spot: 0, zeroErr: 0, dRec: [null, null, null],
      startMm: 0, useTotalLen: false, lRecCm: null,
      mode: 'outer', rhType: 'divider', x: 0, closed: false, tempRise: 0,
      missHalf: false, singleSpot: false, pts: []
    };
    this.setBanner(null);
    this.saveBench();
    this.setView('mic', true);
    this.renderSide();
    this.updateAll();
    ML.toast('已重置实验台（直径/长度/电路已清零）', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    this.b.pts = [];
    this.b.mode = cfg.mode || 'outer';
    this.b.rhType = cfg.rhType || 'divider';
    this.b.x = typeof cfg.x === 'number' ? cfg.x : 0.6;
    this.b.closed = cfg.closed !== false;
    this.b.tempRise = cfg.tempRise || 0;
    this.b.useTotalLen = !!cfg.useTotalLen;
    this.b.missHalf = !!cfg.missHalf;
    this.b.singleSpot = !!cfg.singleSpot;
    this.b.dRec = cfg.missHalf ? [0.150, 0.150, 0.150] : (cfg.singleSpot ? [0.360, null, null] : [0.400, 0.402, 0.398]);
    this.b.lRecCm = cfg.useTotalLen ? 54.00 : 50.00;
    this.b.view = (cfg.missHalf || cfg.singleSpot) ? 'mic' : (cfg.useTotalLen ? 'ruler' : 'circuit');
    this.setView(this.b.view, true);
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.currentMicMm = function () {
    if (this.b.missHalf) return 0.650;
    if (this.b.singleSpot && this.b.spot === 0) return 0.360;
    return DIAMS_NORM[this.b.spot] || 0.400;
  };

  Bench.prototype.meanDiameterMm = function () {
    var vals = this.b.dRec.filter(function (v) { return v != null && isFinite(v); });
    if (!vals.length) return NaN;
    var sum = 0; vals.forEach(function (v) { sum += v; });
    return sum / vals.length;
  };

  Bench.prototype.usedLengthMm = function () {
    if (this.b.lRecCm != null) return this.b.lRecCm * 10;
    return NaN;
  };

  Bench.prototype.solve = function () {
    var dTrue = this.b.missHalf ? 0.650 : 0.400;
    return solveWire({
      dTrueMm: dTrue,
      lTrueMm: L_EFF_MM,
      tempRise: this.b.tempRise,
      mode: this.b.mode,
      rhType: this.b.rhType,
      x: this.b.x,
      closed: this.b.closed
    });
  };

  Bench.prototype.toggleSwitch = function () {
    if (!this.b.closed && this.mode === 'guided' && this.b.x > 0.05) {
      ML.toast('闭合开关前，请先将滑片置于安全保护端 x = 0.00！', 'warn');
      return;
    }
    this.b.closed = !this.b.closed;
    if (this.b.closed) this.heatLoop.start(); else this.heatLoop.stop();
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.recordMic = function () {
    var raw = this.readingInput.value.trim();
    var check = ML.gauges.micrometer.diagnose(raw, this.currentMicMm(), { zeroErrMm: this.b.zeroErr });
    if (!check.ok) { ML.toast(check.msg, 'warn'); return; }
    var val = M.parseNum(raw);
    this.b.dRec[this.b.spot] = val;
    if (this.b.spot < 2 && !this.b.singleSpot) this.b.spot += 1;
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已记录该处直径：' + val.toFixed(3) + ' mm', 'ok');
  };

  Bench.prototype.recordRuler = function () {
    var raw = this.readingInput.value.trim();
    var length = this.b.useTotalLen ? L_TOT_MM : L_EFF_MM;
    var check = ML.gauges.ruler.diagnose(raw, length, { startMm: this.b.startMm, unit: 'cm' });
    if (!check.ok) { ML.toast(check.msg, 'warn'); return; }
    var lenCm = M.parseNum(raw);
    if (this.mode === 'guided' && this.b.useTotalLen) {
      ML.toast('引导模式：请测量两接线柱内侧间的有效长度（50.00 cm）！', 'warn');
      return;
    }
    this.b.lRecCm = lenCm;
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已记录长度 L = ' + lenCm.toFixed(2) + ' cm', 'ok');
  };

  Bench.prototype.collectPoint = function () {
    if (!this.b.closed) {
      ML.toast('请先闭合开关再采集数据！', 'warn');
      return;
    }
    var s = this.solve();
    if (s.I_A < 0.02) {
      ML.toast('电流过小，请向右调节滑片增大电流后再采点！', 'warn');
      return;
    }
    var point = [+s.I_A.toFixed(3), +s.U_V.toFixed(2)];
    if (s.overloadA || this.b.pts.some(function (p) { return Math.abs(p[0] - point[0]) < 0.005; })) {
      ML.toast(s.overloadA ? '电流超量程，请减小电流后采点' : '已记录相近电流，请调节滑片再采点', 'warn');
      return;
    }
    this.b.pts.push(point);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已采集第 ' + this.b.pts.length + ' 组数据 (' + s.I_A.toFixed(2) + ' A, ' + s.U_V.toFixed(2) + ' V)', 'ok');
  };

  function withSafeArc(ctx, fn) {
    var origArc = ctx.arc;
    ctx.arc = function (x, y, r, s, e, ccw) {
      return origArc.call(this, x, y, Math.max(0, r), s, e, ccw);
    };
    try { fn(); } finally { ctx.arc = origArc; }
  }

  function drawMicSleeveLocal(ctx, x, y, w, hh, dispMm, opts) {
    opts = opts || {};
    var pxPerMm = opts.pxPerMm || 28;
    var datumY = y + hh * 0.52;
    var zeroX = x + 30;
    var thimbleX = Math.min(x + w - 74, zeroX + dispMm * pxPerMm);

    ctx.save();
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(x, y, w, hh);
    D.rr(ctx, x, y, w, hh, 8); ctx.clip();

    ctx.fillStyle = D.grad(ctx, 0, datumY - 34, 0, datumY + 34, ['#DCE3EC', '#F8FAFC', '#C7D1DC']);
    ctx.fillRect(x, datumY - 34, Math.max(0, thimbleX - x), 68);
    ctx.strokeStyle = '#8E99A6'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, datumY - 34); ctx.lineTo(thimbleX, datumY - 34);
    ctx.moveTo(x, datumY + 34); ctx.lineTo(thimbleX, datumY + 34); ctx.stroke();
    ctx.strokeStyle = '#10233F'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(Math.min(x, zeroX - 4), datumY); ctx.lineTo(thimbleX, datumY); ctx.stroke();

    var maxM = Math.max(0, Math.floor(dispMm + 1e-9));
    var halfExp = (Math.floor((dispMm + 1e-9) / 0.5) % 2) === 1;
    for (var m = 0; m <= maxM; m++) {
      var mx = zeroX + m * pxPerMm;
      if (m <= dispMm + 1e-9 && mx >= x + 4 && mx <= thimbleX + 0.05) {
        ctx.strokeStyle = '#10233F'; ctx.lineWidth = m % 5 === 0 ? 1.5 : 1.1;
        ctx.beginPath(); ctx.moveTo(mx, datumY); ctx.lineTo(mx, datumY - (m % 5 === 0 ? 16 : 11)); ctx.stroke();
        if (m % 5 === 0) D.text(ctx, String(m), mx, datumY - 20, { align: 'center', size: 11, weight: 700 });
      }
      var hx = zeroX + (m + 0.5) * pxPerMm;
      if (m + 0.5 <= dispMm + 1e-9 && hx >= x + 4 && hx <= thimbleX + 0.05) {
        var isHalfMark = opts.markHalf && halfExp && Math.abs(m - Math.floor(dispMm)) < 0.01;
        ctx.strokeStyle = isHalfMark ? '#C7374B' : '#10233F'; ctx.lineWidth = isHalfMark ? 2 : 1.1;
        ctx.beginPath(); ctx.moveTo(hx, datumY); ctx.lineTo(hx, datumY + 12); ctx.stroke();
        if (isHalfMark) D.ring(ctx, hx, datumY + 6, 12, '#C7374B');
      }
    }
    if (opts.markHalf && !halfExp && dispMm > 0) {
      D.ring(ctx, thimbleX - 6, datumY + 8, 12, '#C7374B');
      D.text(ctx, '半mm未露', Math.max(x + 62, thimbleX - 14), datumY + 26, { align: 'right', size: 10.5, weight: 700, color: '#C7374B' });
    }

    var bevelW = 30, bodyW = x + w - thimbleX - bevelW;
    ctx.fillStyle = D.grad(ctx, 0, datumY - 44, 0, datumY + 44, ['#B8C3CF', '#F5F8FB', '#9AA7B5']);
    ctx.beginPath();
    ctx.moveTo(thimbleX, datumY - 34); ctx.lineTo(thimbleX + bevelW, datumY - 44);
    ctx.lineTo(thimbleX + bevelW, datumY + 44); ctx.lineTo(thimbleX, datumY + 34);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#596574'; ctx.lineWidth = 1; ctx.stroke();

    ctx.fillStyle = D.grad(ctx, 0, datumY - 44, 0, datumY + 44, ['#9FAAB7', '#E6ECF3', '#7E8A98']);
    ctx.fillRect(thimbleX + bevelW, datumY - 44, Math.max(20, bodyW), 88);
    ctx.strokeRect(thimbleX + bevelW, datumY - 44, Math.max(20, bodyW), 88);

    var thVal = +((dispMm - Math.floor((dispMm + 1e-9) / 0.5) * 0.5) * 100).toFixed(2);
    var sp = 5.6;
    for (var t = 0; t < 50; t++) {
      var diff = ((t - thVal + 75) % 50) - 25;
      var ty = datumY - diff * sp;
      if (ty < datumY - 40 || ty > datumY + 40) continue;
      var is5 = t % 5 === 0;
      ctx.strokeStyle = '#10233F'; ctx.lineWidth = is5 ? 1.4 : 1;
      ctx.beginPath(); ctx.moveTo(thimbleX + 3, ty); ctx.lineTo(thimbleX + (is5 ? 18 : 11), ty); ctx.stroke();
      if (is5) D.text(ctx, String(t), thimbleX + 21, ty + 4, { size: 10.5, weight: 700 });
    }
    ctx.restore();
    ctx.strokeStyle = '#B9C8DA'; ctx.lineWidth = 1.2;
    D.rr(ctx, x, y, w, hh, 8); ctx.stroke();
  }

  function drawMicView(ctx, w, hh, st) {
    var trueMm = st.trueMm != null ? st.trueMm : 0.400, zeroErr = st.zeroErrMm || 0;
    var d = ML.gauges.micrometer.decompose(trueMm, zeroErr);
    ctx.fillStyle = '#F6F9FD'; ctx.fillRect(0, 0, w, hh);

    // 上部左侧：紧凑 C 型尺架与测砧（底部最高 y ≈ 114，不与下方放大框重叠）
    var uLeft = 24, axisY = 48, anvilX = 56, gapW = Math.max(12, Math.min(54, d.trueMm * 4.5));
    var spinX = anvilX + gapW;
    ctx.strokeStyle = '#596574'; ctx.lineWidth = 12; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(uLeft + 44, axisY + 26, 36, Math.PI * 0.12, Math.PI * 1.12); ctx.stroke();
    ctx.strokeStyle = '#9AA7B5'; ctx.lineWidth = 6; ctx.stroke(); ctx.lineCap = 'butt'; ctx.lineWidth = 1;

    ctx.fillStyle = '#8E99A6'; ctx.fillRect(anvilX - 10, axisY - 6, 10, 12);
    ctx.fillStyle = D.grad(ctx, 0, axisY - 10, 0, axisY + 10, ['#D9B98C', '#C49F6B']);
    ctx.beginPath(); ctx.arc((anvilX + spinX) / 2, axisY, Math.max(4, gapW / 2), 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#8E6B38'; ctx.stroke();

    var sleeveFixedX = anvilX + 66;
    ctx.fillStyle = '#C9D1D9'; ctx.fillRect(spinX, axisY - 5, Math.max(12, sleeveFixedX - spinX + 16), 10);
    ctx.strokeStyle = '#6E7B8A'; ctx.strokeRect(spinX, axisY - 5, Math.max(12, sleeveFixedX - spinX + 16), 10);
    ctx.fillStyle = D.grad(ctx, 0, axisY - 12, 0, axisY + 12, ['#E6ECF2', '#B8C3CF']);
    ctx.fillRect(sleeveFixedX, axisY - 12, 40, 24); ctx.strokeRect(sleeveFixedX, axisY - 12, 40, 24);
    var thimbleMoveX = sleeveFixedX + Math.max(10, Math.min(30, d.trueMm * 2.2));
    ctx.fillStyle = D.grad(ctx, 0, axisY - 14, 0, axisY + 14, ['#DCE4EC', '#9AA7B5']);
    ctx.fillRect(thimbleMoveX, axisY - 14, 42, 28); ctx.strokeRect(thimbleMoveX, axisY - 14, 42, 28);

    if (Math.abs(zeroErr) > 1e-6) {
      var zx = Math.max(thimbleMoveX + 54, w - 208), zy = 8;
      D.text(ctx, '空载零误差：' + (zeroErr >= 0 ? '+' : '') + zeroErr.toFixed(3) + ' mm', zx + 2, zy + 11, { size: 11, weight: 700, color: '#C7374B' });
      drawMicSleeveLocal(ctx, zx, zy + 16, Math.max(110, w - zx - 16), 88, zeroErr, { pxPerMm: 22 });
    } else {
      D.text(ctx, '螺距 0.5 mm · 50 格（0.01 mm/格）· 估读到 0.001 mm', w - 16, axisY - 10, { align: 'right', size: 11.5, weight: 600, color: '#10233F' });
    }

    // 下部：套筒放大读数框（位于 y >= 124，完全避开 C 型架与测砧）
    var my = Math.max(124, Math.round(hh * 0.44));
    var mh = Math.max(96, hh - my - 24);
    drawMicSleeveLocal(ctx, 18, my, Math.max(120, w - 36), mh, d.dispMm, {
      pxPerMm: Math.min(34, Math.max(16, (w - 160) / Math.max(6, d.dispMm + 2))),
      markHalf: st.marks && st.marks.indexOf('half') >= 0
    });
    D.text(ctx, '读数 = 固定刻度（注意下排 0.5 mm 刻线）+ 可动刻度格数 × 0.01 mm', 18, hh - 8, { size: 12, color: '#4A5B73' });
  }

  function drawMeasurementCircuit(ctx, w, hh, b) {
    var scale = Math.min((w - 18) / 450, (hh - 12) / 196);
    ctx.save();
    ctx.translate((w - 450 * scale) / 2, (hh - 196 * scale) / 2);
    ctx.scale(scale, scale);
    ctx.strokeStyle = '#233044'; ctx.lineWidth = 2;
    function wire(points) {
      ctx.beginPath();
      points.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); });
      ctx.stroke();
    }
    function label(text, x, y) {
      D.text(ctx, text, x, y, { align: 'center', size: 13, weight: 600 });
    }
    function node(x, y) {
      ctx.fillStyle = '#233044'; ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
    }
    function meter(x, y, name) {
      ctx.fillStyle = '#FFF'; ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); label(name, x, y + 5);
    }
    // 左侧电源与开关，右侧测量支路共用底端回线。
    wire([[25, 175], [25, 28], [57, 28]]);
    wire([[57, 21], [57, 35]]); wire([[64, 16], [64, 40]]);
    label('−', 48, 19); label('+', 74, 18);
    wire([[64, 28], [91, 28], [118, b.closed ? 28 : 15]]);
    wire([[118, 28], [157, 28], [157, 58]]);
    label('S', 104, 46);
    D.rr(ctx, 150, 58, 14, 83, 1, '#FFF8EC', '#233044', 2);
    var y = 141 - 83 * b.x;
    wire([[164, y], [198, y], [198, 114], [426, 114], [426, 175], [25, 175]]);
    wire([[172, y - 4], [165, y], [172, y + 4]]);
    if (b.rhType === 'divider') { wire([[157, 141], [157, 175]]); node(157, 175); }
    else wire([[157, 141], [157, 149]]);
    label('滑片 P', 116, y + 4);
    var tap = b.mode === 'outer' ? 298 : 226;
    wire([[tap, 114], [tap, 59], [413, 59], [413, 114]]);
    node(tap, 114); node(413, 114);
    meter(262, 114, 'A'); meter((tap + 413) / 2, 59, 'V');
    D.rr(ctx, 325, 106, 60, 16, 1, '#FFF8EC', '#233044', 2);
    label('金属丝', 355, 142);
    ctx.restore();
  }

  Bench.prototype.drawBg = function (ctx, w, hh) {
    if (w < 80 || hh < 80) return;
    var self = this;
    withSafeArc(ctx, function () {
      if (self.b.view === 'mic') {
        drawMicView(ctx, w, hh, {
          trueMm: self.currentMicMm(),
          zeroErrMm: self.b.zeroErr,
          marks: self.b.missHalf ? ['half'] : []
        });
        D.text(ctx, '测量位置 ' + (self.b.spot + 1) + ' / 3', 14, 18, { size: 12, weight: 700, color: '#1661FF' });
        return;
      }
      if (self.b.view === 'ruler') {
        var lenDisplay = self.b.useTotalLen ? L_TOT_MM : L_EFF_MM;
        ML.gaugesView.drawRuler(ctx, w, hh, {
          startMm: self.b.startMm,
          lengthMm: lenDisplay, wire: true,
          marks: self.b.startMm > 0 ? ['nonzero'] : []
        });
        D.text(ctx, self.b.useTotalLen ? '测量整段金属丝，包含接线柱外的余量' : '读取两接线柱内侧的位置并做差', 14, 18, { size: 12, weight: 700, color: self.b.useTotalLen ? '#C7374B' : '#25A870' });
        return;
      }

      // ③ 伏安法电路台
      ctx.fillStyle = '#EAF1F8'; ctx.fillRect(0, 0, w, hh);
      ctx.fillStyle = '#F7FAFE'; D.rr(ctx, 10, 10, w - 20, hh - 20, 14); ctx.fill();
      ctx.strokeStyle = '#D1DFEE'; ctx.lineWidth = 1.2; ctx.stroke();

      if (self.showSchematic) {
        self.rhGeom = null;
        drawMeasurementCircuit(ctx, w, hh, self.b);
        return;
      }
      var s = self.solve();
      var mW = Math.max(100, Math.min(182, (w - 60) * 0.28)), mH = Math.max(80, Math.min(144, hh * 0.52));
      var vX = 24, aX = vX + mW + 14, mY = 20;

      ML.metersView.drawAnalogMeter(ctx, { x: vX, y: mY, w: mW, h: mH, rangeKey: 'V3', value: s.U_V, label: '电压表 V (0~3V)' });
      ML.metersView.drawAnalogMeter(ctx, { x: aX, y: mY, w: mW, h: mH, rangeKey: 'A0.6', value: s.I_A, label: '电流表 A (0~0.6A)' });

      // 右侧：电源、金属丝接线板、开关、滑变
      var rx0 = aX + mW + 24, rw = Math.max(180, w - rx0 - 24);
      ML.board.drawBattery(ctx, rx0 + 46, 52, E_SRC, '电源 3.0 V');
      ML.board.drawSwitch(ctx, rx0 + rw - 48, 52, self.b.closed, '开关 S');

      // 金属丝木板底座
      var wy = 112, wx = rx0 + 18, ww = rw - 36;
      ctx.fillStyle = '#D9B98C'; D.rr(ctx, wx, wy - 14, ww, 30, 6); ctx.fill();
      ctx.strokeStyle = '#9F7C49'; ctx.lineWidth = 1.2; ctx.stroke();
      var wireCol = self.b.tempRise > 20 ? '#D9383A' : '#C87533';
      ctx.strokeStyle = wireCol; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(wx + 16, wy); ctx.lineTo(wx + ww - 16, wy); ctx.stroke();
      ML.board.drawTerminal(ctx, wx + 16, wy, 'M', '', true);
      ML.board.drawTerminal(ctx, wx + ww - 16, wy, 'N', '', true);
      D.text(ctx, '金属丝 (L=50.0cm, ΔT=+' + self.b.tempRise.toFixed(0) + '°C)', wx + ww / 2, wy - 20, { align: 'center', size: 11.5, weight: 700, color: self.b.tempRise > 20 ? '#C7374B' : '#10233F' });

      // 滑动变阻器
      self.rhGeom = { x: rx0 + 16, y: hh - 74, w: rw - 32, h: 46 };
      ML.board.drawRheostat(ctx, {
        x: self.rhGeom.x, y: self.rhGeom.y, w: self.rhGeom.w, h: self.rhGeom.h,
        val: self.b.x
      });

      // 回路标注
      var modeTxt = (self.b.mode === 'outer' ? '电流表外接法' : '电流表内接法') + ' · ' + (self.b.rhType === 'divider' ? '分压式' : '限流式');
      D.text(ctx, modeTxt, 24, hh - 22, { size: 13, weight: 700, color: self.b.mode === 'outer' ? '#1661FF' : '#C7374B' });
    });
  };

  Bench.prototype.drawFg = function (ctx, w, hh) {
    if (w < 80 || hh < 80 || this.b.view !== 'circuit') return;
    var s = this.solve();
    if (s.overloadA) {
      D.text(ctx, '⚠ 电流过载！请调小滑片', w / 2, 16, { align: 'center', size: 13, weight: 700, color: '#C7374B' });
    }
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    function getCanvases() { return [self.stage.layer('bg').canvas, self.stage.layer('fg').canvas]; }
    ML.stage.pointer(this.stage.el, {
      down: function (p) {
        if (self.b.view === 'circuit' && self.rhGeom && p.y >= self.rhGeom.y - 16 && p.y <= self.rhGeom.y + self.rhGeom.h + 16 && p.x >= self.rhGeom.x - 10 && p.x <= self.rhGeom.x + self.rhGeom.w + 10) {
          self.dragTarget = 'rh';
          self.updateRhFromX(p.x);
          return true;
        }
        self.dragTarget = 'mag';
        return true;
      },
      move: function (p) {
        if (self.dragTarget === 'rh') { self.updateRhFromX(p.x); return; }
        if (self.mag.c && self.mag.c.style.display === 'block') {
          self.mag.show(getCanvases(), p.x, p.y, self.stage.dpr, '3× 放大读数');
        }
      },
      press: function (p) {
        if (self.dragTarget === 'mag') {
          self.mag.show(getCanvases(), p.x, p.y, self.stage.dpr, '3× 放大读数');
        }
      },
      up: function () {
        self.dragTarget = null;
        self.mag.hide();
      }
    });
  };

  Bench.prototype.updateRhFromX = function (px) {
    if (!this.rhGeom) return;
    var nx = Math.max(0, Math.min(1, (px - this.rhGeom.x) / this.rhGeom.w));
    this.b.x = Math.round(nx * 20) / 20;
    this.saveBench();
    this.updateAll();
  };

  Bench.prototype.renderSide = function () {
    var self = this;
    var side = this.side;
    ML.clear(side);

    if (this.b.view !== 'circuit') {
      var isMic = this.b.view === 'mic';
      this.readingInput = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': isMic ? '校正后直径（mm）' : '两端读数之差（cm）' });
      this.readingInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { if (isMic) self.recordMic(); else self.recordRuler(); }
      });
    }
    if (this.b.view === 'mic') {
      side.appendChild(h('div.side-k', '① 螺旋测微器测直径（3 个不同位置）'));
      var spotRow = h('div.side-row');
      [0, 1, 2].forEach(function (idx) {
        var rec = self.b.dRec[idx];
        var lbl = '处' + (idx + 1) + (rec != null ? '(' + rec.toFixed(3) + ')' : '');
        spotRow.appendChild(h('button.chip' + (self.b.spot === idx ? '.on' : ''), {
          type: 'button', onclick: function () { self.b.spot = idx; self.saveBench(); self.renderSide(); self.updateAll(); }
        }, lbl));
      });
      side.appendChild(spotRow);

      var zRow = h('div.side-row',
        h('span.side-l', '零误差'),
        h('button.chip' + (self.b.zeroErr === 0 ? '.on' : ''), { type: 'button', onclick: function () { self.b.zeroErr = 0; self.saveBench(); self.renderSide(); self.updateAll(); } }, '0.000'),
        h('button.chip' + (self.b.zeroErr !== 0 ? '.on' : ''), { type: 'button', onclick: function () { self.b.zeroErr = 0.012; self.saveBench(); self.renderSide(); self.updateAll(); } }, '+0.012 mm'));
      side.appendChild(zRow);
      side.appendChild(h('label.side-row', '校正后直径 / mm', this.readingInput));

      side.appendChild(h('div.side-row',
        h('button.btn.primary', { type: 'button', onclick: function () { self.recordMic(); } }, '记录当前位置直径'),
        h('button.btn', { type: 'button', onclick: function () { self.setView('ruler'); } }, '下一步：测长度')));
    } else if (this.b.view === 'ruler') {
      side.appendChild(h('div.side-k', '② 毫米刻度尺测有效长度 L'));
      side.appendChild(h('div.side-row',
        h('span.side-l', '测量对象'),
        h('button.chip' + (!self.b.useTotalLen ? '.on' : ''), { type: 'button', onclick: function () { if (self.b.useTotalLen) self.b.lRecCm = null; self.b.useTotalLen = false; self.saveBench(); self.renderSide(); self.updateAll(); } }, '两接线柱之间'),
        h('button.chip' + (self.b.useTotalLen ? '.on' : ''), { type: 'button', onclick: function () { if (!self.b.useTotalLen) self.b.lRecCm = null; self.b.useTotalLen = true; self.saveBench(); self.renderSide(); self.updateAll(); } }, '整段金属丝')));
      side.appendChild(h('div.side-row',
        h('span.side-l', '起点刻度'),
        h('button.chip' + (self.b.startMm === 0 ? '.on' : ''), { type: 'button', onclick: function () { self.b.startMm = 0; self.saveBench(); self.renderSide(); self.updateAll(); } }, '0.00 cm'),
        h('button.chip' + (self.b.startMm > 0 ? '.on' : ''), { type: 'button', onclick: function () { self.b.startMm = 20; self.saveBench(); self.renderSide(); self.updateAll(); } }, '2.00 cm')));
      side.appendChild(h('label.side-row', '两端读数之差 / cm', this.readingInput));
      side.appendChild(h('div.side-row',
        h('button.btn.primary', { type: 'button', onclick: function () { self.recordRuler(); } }, '记录长度 L'),
        h('button.btn', { type: 'button', onclick: function () { self.setView('circuit'); } }, '下一步：伏安法')));
    } else {
      side.appendChild(h('div.side-k', '③ 伏安法电路参数与采集'));
      side.appendChild(h('div.side-row',
        h('span.side-l', '电流表'),
        h('button.chip' + (self.b.mode === 'outer' ? '.on' : ''), { type: 'button', onclick: function () { self.setModeParam('mode', 'outer'); } }, '外接法'),
        h('button.chip' + (self.b.mode === 'inner' ? '.on' : ''), { type: 'button', onclick: function () { self.setModeParam('mode', 'inner'); } }, '内接法')));
      side.appendChild(h('div.side-row', h('button.btn', { type: 'button',
        'aria-pressed': String(!!self.showSchematic), onclick: function () {
          self.showSchematic = !self.showSchematic; self.renderSide(); self.updateAll();
        } }, self.showSchematic ? '返回仪表台' : '查看当前接线图')));
      side.appendChild(h('div.side-row',
        h('span.side-l', '滑变接法'),
        h('button.chip' + (self.b.rhType === 'divider' ? '.on' : ''), { type: 'button', onclick: function () { self.setModeParam('rhType', 'divider'); } }, '分压式'),
        h('button.chip' + (self.b.rhType === 'limiter' ? '.on' : ''), { type: 'button', onclick: function () { self.setModeParam('rhType', 'limiter'); } }, '限流式')));
      side.appendChild(h('div.side-row',
        h('span.side-l', '滑片 x'),
        h('button.btn', { type: 'button', onclick: function () { self.stepX(-0.1); } }, '−'),
        h('span.side-v', { data: { role: 'xval' } }, self.b.x.toFixed(2)),
        h('button.btn', { type: 'button', onclick: function () { self.stepX(0.1); } }, '+'),
        h('button.btn.primary', { type: 'button', onclick: function () { self.collectPoint(); } }, '采集 (I, U)')));
      side.appendChild(h('div.side-row',
        h('button.btn', { type: 'button', onclick: function () { self.b.tempRise = Math.min(60, self.b.tempRise + 25); self.saveBench(); self.updateAll(); } }, '模拟升温 +25°C'),
        h('button.btn', { type: 'button', onclick: function () { self.b.tempRise = 0; self.b.pts = []; self.saveBench(); self.renderSide(); self.updateAll(); } }, '冷却并清空点')));
    }

    this.readoutBox = h('div.readout-box');
    side.appendChild(this.readoutBox);

    if (this.mode === 'guided') {
      var stepIdx = this.b.dRec.filter(function (v) { return v != null; }).length < 3 ? 0 : (this.b.lRecCm == null ? 1 : (this.b.pts.length < 4 ? 2 : 3));
      var ul = h('ol.steps',
        h('li' + (stepIdx > 0 ? '.ok' : '.cur'), h('div.st-t', '1. 测直径 d̄'), h('div.st-how', '在 3 个位置测直径并记录')),
        h('li' + (stepIdx > 1 ? '.ok' : (stepIdx === 1 ? '.cur' : '')), h('div.st-t', '2. 测有效长度 L'), h('div.st-how', '读出两接线柱内侧的位置并做差')),
        h('li' + (stepIdx > 2 ? '.ok' : (stepIdx === 2 ? '.cur' : '')), h('div.st-t', '3. 外接法采 4+ 组 (I,U)'), h('div.st-how', '防升温并作 U-I 图求 ρ')));
      side.appendChild(ul);
    } else {
      this.freeTagsBox = h('div.free-tags');
      side.appendChild(this.freeTagsBox);
    }
  };

  Bench.prototype.setModeParam = function (k, v) {
    if (this.mode === 'guided' && this.b.closed) {
      ML.toast('改接电路前请先断开开关！', 'warn');
      return;
    }
    if (this.mode === 'guided' && k === 'mode' && v === 'inner') {
      ML.toast('金属丝阻值约 4.4 Ω，误用内接法误差 >11%，请用外接法（或切自由模式体验）', 'warn');
      return;
    }
    if (this.b[k] !== v) this.b.pts = [];
    this.b[k] = v;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.stepX = function (dx) {
    this.b.x = Math.round(Math.max(0, Math.min(1, this.b.x + dx)) * 20) / 20;
    this.saveBench();
    this.updateAll();
  };

  Bench.prototype.updateReadouts = function () {
    var s = this.solve();
    var dMean = this.meanDiameterMm();
    var lUsed = this.usedLengthMm();
    var R_calc = NaN;
    if (this.b.pts.length >= 2) {
      var xs = this.b.pts.map(function (p) { return p[0]; });
      var ys = this.b.pts.map(function (p) { return p[1]; });
      var fit = ML.phys.linfit(xs, ys);
      if (isFinite(fit.k) && fit.k > 0) R_calc = fit.k;
    }
    var enough = this.mode === 'free' || (this.b.pts.length >= 4 && this.b.dRec.every(function (d) { return d != null; }));
    var rhoCalc = enough && isFinite(R_calc) ? calcRho(dMean, lUsed, R_calc) : NaN;
    var relErr = isFinite(rhoCalc) ? (rhoCalc - RHO_0) / RHO_0 : NaN;

    this.swBtn.textContent = this.b.closed ? '开关：闭合' : '开关：断开';
    this.swBtn.className = 'btn' + (this.b.closed ? ' primary' : '');
    var xv = ML.$('[data-role="xval"]', this.side);
    if (xv) xv.textContent = this.b.x.toFixed(2);

    if (this.readoutBox) {
      ML.clear(this.readoutBox);
      this.readoutBox.append(
        h('div.readout-item', h('span', { html: '均值 <span style="text-decoration:overline">d</span>：' }), h('b', isFinite(dMean) ? dMean.toFixed(3) + ' mm' : '待测')),
        h('div.readout-item', '长度 L：', h('b', isFinite(lUsed) ? (lUsed / 10).toFixed(2) + ' cm' : '待测')),
        h('div.readout-item', 'U / I：', h('b', s.U_V.toFixed(2) + 'V / ' + s.I_A.toFixed(2) + 'A')),
        h('div.readout-item', '拟合 R测：', h('b', isFinite(R_calc) ? R_calc.toFixed(2) + ' Ω' : '—')),
        h('div.readout-err.' + (isFinite(relErr) && Math.abs(relErr) < 0.05 ? 'good' : 'bad'),
          'ρ测 = ' + (isFinite(rhoCalc) ? (rhoCalc * 1e6).toFixed(2) + '×10⁻⁶ Ω·m（误差 ' + (relErr >= 0 ? '+' : '') + (relErr * 100).toFixed(1) + '%）' : '待记录直径、长度并采集不同电流的数据'))
      );
    }

    if (this.freeTagsBox) {
      var self = this;
      ML.clear(this.freeTagsBox);
      var tags = [];
      if (this.b.mode === 'inner') tags.push('E1');
      if (this.b.tempRise >= 15) tags.push('E2');
      if (this.b.useTotalLen) tags.push('E3');
      if (this.b.missHalf) tags.push('E4');
      if (this.b.singleSpot) tags.push('E5');
      tags.forEach(function (eid) {
        if (!ERR[eid]) return;
        self.freeTagsBox.appendChild(h('button.tag.err', {
          type: 'button', onclick: function () { ML.TryIt(ERR[eid], tryAdapter, noteOf(ERR[eid])); }
        }, eid + ' ' + ERR[eid].name));
      });
    }
  };

  Bench.prototype.updateChart = function () {
    var basePts = [];
    for (var i = 0; i <= 10; i++) {
      var I = i * 0.06;
      basePts.push([I, I * calcR0(0.400, L_EFF_MM)]);
    }
    var series = [{ pts: basePts, connect: true, color: '#9AA8B8', label: '常温理论线 (4.38 Ω)' }];
    if (this.b.pts.length) {
      series.push({ pts: this.b.pts, fit: this.b.pts.length >= 2, color: '#1661FF', label: '实测数据点 (' + this.b.pts.length + '组)' });
    }
    this.chart.set(series);
  };

  Bench.prototype.updateAll = function () {
    this.stage.invalidate();
    this.updateReadouts();
    this.updateChart();
  };

  /* =====================================================================
   *  ③ 诊·误差（四拍试一试 + 反推适配器，实时物理模型对比）
   * ===================================================================== */
  var tryAdapter = {
    run: function (err, area, done) {
      ML.clear(area);
      var cfg = err.config || {};
      var dGood = cfg.missHalf ? 0.650 : 0.400;
      var dBad = cfg.missHalf ? 0.150 : (cfg.singleSpot ? 0.360 : dGood);
      var lGood = L_EFF_MM;
      var lBad = cfg.useTotalLen ? L_TOT_MM : L_EFF_MM;

      var sGood = solveWire({ dTrueMm: dGood, lTrueMm: lGood, tempRise: 0, mode: 'outer', rhType: 'divider', x: 0.6, closed: true });
      var sBad = solveWire({ dTrueMm: dGood, lTrueMm: lGood, tempRise: cfg.tempRise || 0, mode: cfg.mode || 'outer', rhType: cfg.rhType || 'divider', x: cfg.x != null ? cfg.x : 0.6, closed: true });

      var rhoGood = calcRho(dGood, lGood, sGood.R_meas);
      var rhoBad = calcRho(dBad, lBad, sBad.R_meas);
      var errPct = (rhoBad - RHO_0) / RHO_0 * 100;

      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table',
        h('tr', h('th', '对比组'), h('th', '记录直径 d / mm'), h('th', '记录长度 L / cm'), h('th', '测得 R测 / Ω'), h('th', '算得 ρ测 / ×10⁻⁶ Ω·m'), h('th', '偏差')),
        h('tr', h('td', '正确操作'), h('td', dGood.toFixed(3)), h('td', (lGood / 10).toFixed(2)), h('td', sGood.R_meas.toFixed(2)), h('td', (rhoGood * 1e6).toFixed(2)), h('td', ((rhoGood - RHO_0) / RHO_0 * 100).toFixed(1) + '%')),
        h('tr.hl', h('td', '错误操作'), h('td', dBad.toFixed(3)), h('td', (lBad / 10).toFixed(2)), h('td', sBad.R_meas.toFixed(2)), h('td', (rhoBad * 1e6).toFixed(2)), h('td', (errPct >= 0 ? '+' : '') + errPct.toFixed(1) + '%'))
      );
      wrap.appendChild(tbl);

      var chartDiv = h('div.cmp-chart');
      wrap.appendChild(chartDiv);
      area.appendChild(wrap);

      var uiGood = [], uiBad = [];
      for (var j = 1; j <= 8; j++) {
        var xv = j / 8;
        var sg = solveWire({ dTrueMm: dGood, lTrueMm: lGood, tempRise: 0, mode: 'outer', rhType: 'divider', x: xv, closed: true });
        var sb = solveWire({ dTrueMm: dGood, lTrueMm: lGood, tempRise: (cfg.tempRise || 0) * (xv / 0.85), mode: cfg.mode || 'outer', rhType: 'divider', x: xv, closed: true });
        uiGood.push([sg.I_A, sg.U_V]);
        uiBad.push([sb.I_A, sb.U_V]);
      }
      new ML.Chart(chartDiv, { x: [0, 0.62], y: [0, 2.8], xLabel: 'I / A', yLabel: 'U / V', height: 200 })
        .set([
          { pts: uiGood, fit: true, color: '#25A870', label: '正确操作 U-I 线' },
          { pts: uiBad, fit: true, color: '#C7374B', label: '错误操作 U-I 线' }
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
        var dBad = cfg.singleSpot ? 0.360 : (cfg.missHalf ? 0.150 : 0.400);
        var lBad = cfg.useTotalLen ? L_TOT_MM : L_EFF_MM;
        var s = solveWire({ dTrueMm: cfg.missHalf ? 0.650 : 0.400, lTrueMm: L_EFF_MM, tempRise: cfg.tempRise || 0, mode: cfg.mode || 'outer', rhType: 'divider', x: cfg.x || 0.6, closed: true });
        var rho = calcRho(dBad, lBad, s.R_meas);
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '测得 R测：', h('b', s.R_meas.toFixed(2) + ' Ω')),
          h('div.readout-item', '记录 L：', h('b', (lBad / 10).toFixed(2) + ' cm')),
          h('div.readout-item', '算得 ρ测：', h('b', (rho * 1e6).toFixed(2) + '×10⁻⁶ Ω·m')),
          h('div.readout-item', '基准 ρ₀：', h('b', '1.10×10⁻⁶ Ω·m'))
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
          var wrap = h('div.diag', h('h2.diag-h', 'A. 错误操作实验室（实时物理模型对比）'));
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
            title: '练·真题（测量金属丝及液体电阻率专题）',
            onReplay: function (errId) { tryAdapter.replay(errId); }
          });
        }
      }
    ]
  });

  ML.bus.on('tab', function (id) {
    if (bench) {
      if (id !== 'bench') {
        if (bench.mag) bench.mag.hide();
        if (bench.heatLoop) bench.heatLoop.stop();
      } else {
        if (bench.stage) { bench.stage.resize(); bench.updateAll(); }
        if (bench.b.closed && bench.heatLoop) bench.heatLoop.start();
      }
    }
  });

  shell.go(S.tab || 'learn');
})(window.ML);
