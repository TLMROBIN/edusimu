/* E06 scene.js — 测电源电动势与内阻拓展方法（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: { cellType: 'dry', mode: 'AR', R0: 2.0, RV: 3000, Rbox: 4.0, chartKind: 'ar_1i_r', subRA0: true, closed: false },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }

  var R_A = 0.50;
  function cellParams(cellType) {
    return cellType === 'fruit' ? { E: 1.00, r: 3000 } : { E: 1.50, r: 1.20 };
  }

  function solveCfg(cfg) {
    var cp = cellParams(cfg.cellType);
    if (!cfg.closed) {
      return { ok: true, U_V: 0, I_A: 0, I_src: 0, shortCircuit: false, E: cp.E, r: cp.r };
    }
    var res = ML.circuit.solveEmf({
      mode: cfg.mode || 'AR',
      E: cp.E,
      r: cp.r,
      RA: R_A,
      RV: cfg.RV || 3000,
      R0: cfg.R0 != null ? cfg.R0 : 2.0,
      Rload: cfg.Rbox != null ? cfg.Rbox : 4.0
    });
    res.E = cp.E;
    res.r = cp.r;
    return res;
  }

  /* 用多组 R 采样并做最小二乘线性拟合，真实反映系统误差 */
  function sampleAndFit(cfg, samples) {
    var cp = cellParams(cfg.cellType);
    var mode = cfg.mode || 'AR';
    var R0 = cfg.R0 != null ? cfg.R0 : 2.0;
    var RV = cfg.RV || 3000;
    var rList = cfg.cellType === 'fruit'
      ? [1000, 1500, 2000, 3000, 5000, 8000]
      : [2.0, 3.0, 4.0, 6.0, 8.0, 12.0];

    if (samples) rList = samples.map(function (p) { return p.R; });
    var xs = [], ys = [], ptsMeas = [], ptsIdeal = [];
    var i, R, s, sIdeal;
    if (mode === 'AR') {
      for (i = 0; i < rList.length; i++) {
        R = rList[i];
        s = samples ? samples[i] : ML.circuit.solveEmf({ mode: 'AR', E: cp.E, r: cp.r, RA: R_A, RV: RV, R0: R0, Rload: R });
        var invI = 1 / Math.max(1e-9, s.I_A);
        if (cfg.chartKind === 'ar_r_1i') {
          xs.push(invI); ys.push(R);
          ptsMeas.push([invI, R]);
        } else {
          xs.push(R); ys.push(invI);
          ptsMeas.push([R, invI]);
        }
      }
      var fitAR = ML.phys.linfit(xs, ys);
      var E_meas, r_tot, r_meas;
      if (cfg.chartKind === 'ar_r_1i') {
        E_meas = fitAR.k;
        r_tot = -fitAR.b;
      } else {
        E_meas = 1 / fitAR.k;
        r_tot = fitAR.b * E_meas;
      }
      r_meas = cfg.subRA0 === false ? r_tot : (r_tot - R_A - R0);
      return {
        fit: fitAR,
        E_meas: E_meas,
        r_tot: r_tot,
        r_meas: r_meas,
        E_true: cp.E,
        r_true: cp.r,
        ptsMeas: ptsMeas,
        ptsIdeal: ptsMeas
      };
    } else {
      for (i = 0; i < rList.length; i++) {
        R = rList[i];
        s = samples ? samples[i] : ML.circuit.solveEmf({ mode: 'VR', E: cp.E, r: cp.r, RA: R_A, RV: RV, R0: R0, Rload: R });
        sIdeal = ML.circuit.solveEmf({ mode: 'VR', E: cp.E, r: cp.r, RA: R_A, RV: 1e12, R0: R0, Rload: R });
        var invR = 1 / R;
        if (cfg.chartKind === 'vr_u_r') {
          ptsMeas.push([R, s.U_V]);
          ptsIdeal.push([R, sIdeal.U_V]);
        } else {
          var invU = 1 / Math.max(1e-9, s.U_V);
          var invUIdeal = 1 / Math.max(1e-9, sIdeal.U_V);
          xs.push(invR); ys.push(invU);
          ptsMeas.push([invR, invU]);
          ptsIdeal.push([invR, invUIdeal]);
        }
      }
      if (cfg.chartKind === 'vr_u_r') {
        return { fit: null, E_meas: NaN, r_meas: NaN, E_true: cp.E, r_true: cp.r, ptsMeas: ptsMeas, ptsIdeal: ptsIdeal };
      }
      var fitVR = ML.phys.linfit(xs, ys);
      var E_v = 1 / fitVR.b;
      var r_v = (fitVR.k / fitVR.b) - R0;
      return {
        fit: fitVR,
        E_meas: E_v,
        r_meas: r_v,
        E_true: cp.E,
        r_true: cp.r,
        ptsMeas: ptsMeas,
        ptsIdeal: ptsIdeal
      };
    }
  }



  var bench = null;

  /* =====================================================================
   *  ② 做·实验（2.5D 交互电路台 + 实时线性图像对比）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    var sb = S.bench || {};
    this.b = {
      cellType: sb.cellType || 'dry',
      mode: sb.mode || 'AR',
      R0: sb.R0 != null ? sb.R0 : 2.0,
      RV: sb.RV || 3000,
      Rbox: sb.Rbox != null ? sb.Rbox : 4.0,
      chartKind: sb.chartKind || 'ar_1i_r',
      subRA0: sb.subRA0 !== false,
      closed: !!sb.closed
    };
    this.samples = Array.isArray(sb.samples) ? sb.samples : [];
    this.dragTarget = null;

    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));
    this.swBtn = h('button.btn', { type: 'button', onclick: function () { self.toggleSwitch(); } }, '开关：断开');
    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置实验台');
    var topBar = h('div.bench-top', this.modeChips, this.swBtn,
      h('button.btn.cyan', { type: 'button', onclick: function () { self.recordPoint(); } }, '记录本组数据'),
      h('button.btn', { type: 'button', onclick: function () { self.samples = []; self.saveBench(); self.updateAll(); } }, '清空数据'),
      h('div.spacer'), this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    this.chartSeg = h('div.seg');
    this.chartHead = h('div.bench-chart-head', h('span', '实时线性化图像'), this.chartSeg);
    this.chartMount = h('div');
    this.fitNoteEl = h('div.fit-note');
    this.chartBox.append(this.chartHead, this.chartMount, this.fitNoteEl);
    this.chart = new ML.Chart(this.chartMount, { x: [0, 14], y: [0, 12], xLabel: 'R / Ω', yLabel: '1/I / A⁻¹', height: 136 });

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
    ML.store.set({ bench: {
      cellType: this.b.cellType, mode: this.b.mode, R0: this.b.R0,
      RV: this.b.RV, Rbox: this.b.Rbox, chartKind: this.b.chartKind,
      subRA0: this.b.subRA0, closed: this.b.closed, samples: this.samples
    } });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：按推荐步骤操作，误操作会提示原因' : '自由模式：任意配置，实时计算系统误差并标出纠错标签');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setChartKind = function (k) {
    this.b.chartKind = k;
    this.saveBench();
    this.updateAll();
  };

  Bench.prototype.renderChartTabs = function () {
    var self = this;
    ML.clear(this.chartSeg);
    var opts = this.b.mode === 'AR'
      ? [{ k: 'ar_1i_r', t: '1/I - R 直线' }, { k: 'ar_r_1i', t: 'R - 1/I 直线' }]
      : [{ k: 'vr_1u_1r', t: '1/U - 1/R 直线' }, { k: 'vr_u_r', t: 'U - R 曲线(对比)' }];
    opts.forEach(function (o) {
      self.chartSeg.appendChild(h('button.chip' + (self.b.chartKind === o.k ? '.on' : ''), {
        type: 'button', onclick: function () { self.setChartKind(o.k); }
      }, o.t));
    });
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.reset = function () {
    this.samples = [];
    this.b = { cellType: 'dry', mode: 'AR', R0: 2.0, RV: 3000, Rbox: 4.0, chartKind: 'ar_1i_r', subRA0: true, closed: false };
    this.setBanner(null);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已重置实验台并断开开关', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    this.samples = [];
    this.b.cellType = cfg.cellType || 'dry';
    this.b.mode = cfg.mode || 'AR';
    this.b.R0 = cfg.R0 != null ? cfg.R0 : 2.0;
    this.b.RV = cfg.RV || 3000;
    this.b.Rbox = cfg.Rbox != null ? cfg.Rbox : (this.b.cellType === 'fruit' ? 3000 : 4.0);
    this.b.chartKind = cfg.chartKind || (this.b.mode === 'AR' ? 'ar_1i_r' : 'vr_1u_1r');
    this.b.subRA0 = cfg.subRA0 !== false;
    this.b.closed = cfg.closed !== false;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setParam = function (key, val) {
    if (this.mode === 'guided' && this.b.closed && key !== 'Rbox' && key !== 'subRA0') {
      ML.toast('改接电路或更换器材前请先断开开关！', 'warn');
      return;
    }
    if (this.b[key] === val) return;
    if (key === 'cellType') {
      this.b.cellType = val;
      if (val === 'fruit') {
        this.b.mode = 'VR';
        this.b.R0 = 0.0;
        this.b.RV = 1e7;
        this.b.Rbox = 3000;
        this.b.chartKind = 'vr_1u_1r';
      } else {
        this.b.R0 = 2.0;
        this.b.RV = 3000;
        this.b.Rbox = 4.0;
      }
    } else if (key === 'mode') {
      if (this.mode === 'guided' && this.b.cellType === 'fruit' && val === 'AR') {
        ML.toast('水果电池内阻达 3 kΩ，电流仅约 0.2 mA，普通安阻法电流表无法准确测量（可切自由模式查看）', 'warn');
        return;
      }
      this.b.mode = val;
      this.b.chartKind = val === 'AR' ? 'ar_1i_r' : 'vr_1u_1r';
    } else {
      if (this.mode === 'guided' && key === 'R0' && val === 0 && this.b.cellType === 'dry' && this.b.mode === 'AR') {
        ML.toast('引导模式：干电池安阻法须保留 R₀ 防止短路（可切自由模式体验）', 'warn');
        return;
      }
      if (this.mode === 'guided' && key === 'RV' && val <= 3000 && this.b.cellType === 'fruit') {
        ML.toast('水果电池内阻达 3 kΩ，用普通 3 kΩ 电压表会产生 50% 分流误差！请用数字高阻表（或切自由模式体验）', 'warn');
        return;
      }
      this.b[key] = val;
    }
    if (key !== 'subRA0' && key !== 'Rbox') this.samples = [];
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.recordPoint = function () {
    var b = this.b, sol = solveCfg(b);
    if (!b.closed) { ML.toast('请先闭合开关，再读取仪表。', 'warn'); return; }
    if ((b.mode === 'VR' && b.Rbox <= 0) || (b.mode === 'AR' && sol.I_A > 0.6)) {
      ML.toast('请调大电阻箱阻值，再记录有效读数。', 'warn'); return;
    }
    if (this.samples.some(function (p) { return p.R === b.Rbox; })) {
      ML.toast('这一阻值已记录，请调节电阻箱。', 'warn'); return;
    }
    this.samples.push({ R: b.Rbox, I_A: sol.I_A, U_V: sol.U_V });
    this.saveBench(); this.updateAll();
  };

  Bench.prototype.stepRbox = function (delta) {
    var minR = (this.mode === 'guided' && this.b.R0 === 0 && this.b.cellType === 'dry') ? 1.0 : 0.0;
    var maxR = this.b.cellType === 'fruit' ? 10000 : 20.0;
    var next = Math.round((this.b.Rbox + delta) * 10) / 10;
    if (next < minR) next = minR;
    if (next > maxR) next = maxR;
    if (this.mode === 'guided' && this.b.cellType === 'dry' && this.b.mode === 'AR' && this.b.R0 === 0 && next < 1.0) {
      ML.toast('无保护电阻时禁止将电阻箱调至 0 Ω！', 'warn');
      return;
    }
    this.b.Rbox = next;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.toggleSwitch = function () {
    if (!this.b.closed && this.mode === 'guided' && this.b.cellType === 'dry' && this.b.mode === 'AR' && this.b.R0 === 0 && this.b.Rbox < 1.0) {
      ML.toast('未接保护电阻且电阻箱接近 0 Ω，闭合将导致短路打表！', 'warn');
      return;
    }
    this.b.closed = !this.b.closed;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.detectErrors = function () {
    var b = this.b, out = [];
    if (b.mode === 'AR' && !b.subRA0) out.push('E1');
    if (b.mode === 'VR' && b.cellType === 'dry' && b.RV < 500) out.push('E2');
    if (b.mode === 'VR' && b.chartKind === 'vr_u_r') out.push('E3');
    if (b.mode === 'AR' && b.cellType === 'dry' && b.R0 === 0 && b.Rbox <= 0.5) out.push('E4');
    if (b.mode === 'VR' && b.cellType === 'fruit' && b.RV <= 3000) out.push('E5');
    return out;
  };

  Bench.prototype.updateAll = function () {
    var b = this.b;
    var sol = solveCfg(b);
    this.lastSol = sol;

    this.swBtn.textContent = b.closed ? '开关：闭合' : '开关：断开';
    this.swBtn.classList.toggle('primary', b.closed);

    var errs = this.detectErrors();
    if (b.closed && b.mode === 'AR' && sol.I_A > 0.60) {
      this.setBanner('⚠️ 警告：电流 I = ' + sol.I_A.toFixed(2) + ' A 已超过 0.60 A 量程！请立即接入保护电阻 R₀ 或调大电阻箱！', 'err');
    } else if (errs.length && this.mode === 'free') {
      this.setBanner('⚠️ 检测到典型错误：<b>' + ERR[errs[0]].name + '</b>（可在右侧点击标签进入诊断）', 'err');
    } else if (b.closed && this.mode === 'guided') {
      this.setBanner('✓ 闭合电路正常工作，可调节电阻箱并对比下方线性图像斜率与截距。', 'ok');
    } else {
      this.setBanner(null);
    }

    this.updateReadout(sol);
    this.renderChartTabs();
    this.updateChart();
    if (this.stage) this.stage.invalidate();
  };

  Bench.prototype.updateReadout = function (sol) {
    if (!this.readoutEl) return;
    var b = this.b, fitRes = sampleAndFit(b, this.samples);
    var meterTxt = b.mode === 'AR'
      ? (b.cellType === 'fruit' ? (sol.I_A * 1000).toFixed(3) + ' mA' : sol.I_A.toFixed(3) + ' A')
      : sol.U_V.toFixed(3) + ' V';
    var meterLabel = b.mode === 'AR' ? '电流 I：' : '电压 U：';
    var E_str = isFinite(fitRes.E_meas) ? fitRes.E_meas.toFixed(2) + ' V' : (b.chartKind === 'vr_u_r' ? '改作倒数图' : '待采两点');
    var r_str = isFinite(fitRes.r_meas)
      ? (b.cellType === 'fruit' ? (fitRes.r_meas / 1000).toFixed(2) + ' kΩ' : fitRes.r_meas.toFixed(2) + ' Ω')
      : '—';
    var errPct = isFinite(fitRes.E_meas)
      ? ((fitRes.r_meas - fitRes.r_true) / fitRes.r_true * 100)
      : NaN;
    var good = isFinite(errPct) && Math.abs(errPct) < 5 && !(b.closed && b.mode === 'AR' && sol.I_A > 0.6);

    ML.clear(this.readoutEl);
    this.readoutEl.append(
      h('div.readout-item', meterLabel, h('b', b.closed ? meterTxt : '断开 (0)')),
      h('div.readout-item', '真实 (E, r)：', h('b', fitRes.E_true.toFixed(2) + 'V, ' + (b.cellType === 'fruit' ? '3.0kΩ' : '1.20Ω'))),
      h('div.readout-item', '拟合 E测：', h('b', E_str)),
      h('div.readout-item', '拟合 r测：', h('b', r_str)),
      h('div.readout-err' + (good ? '.good' : '.bad'),
        b.closed && b.mode === 'AR' && sol.I_A > 0.6
          ? '电流超 0.6 A 量程（短路风险）！'
          : (isFinite(errPct) ? ('内阻相对误差：' + (errPct >= 0 ? '+' : '') + errPct.toFixed(1) + '%') : (b.chartKind === 'vr_u_r' ? 'U-R 为非线性曲线，切换倒数图可沿用数据。' : '改变电阻箱阻值，至少记录两组。')))
    );
  };

  Bench.prototype.updateChart = function () {
    var b = this.b;
    var data = sampleAndFit(b, this.samples);
    var ref = sampleAndFit(b);
    var ar = b.mode === 'AR', swapped = b.chartKind === 'ar_r_1i', curve = b.chartKind === 'vr_u_r';
    var all = ref.ptsMeas.concat(ref.ptsIdeal, data.ptsMeas);
    this.chart.opts.x = [0, Math.max.apply(null, all.map(function (p) { return p[0]; })) * 1.15];
    this.chart.opts.y = [swapped ? -ref.r_tot * 1.35 : 0, Math.max.apply(null, all.map(function (p) { return p[1]; })) * 1.2];
    this.chart.opts.xLabel = ar ? (swapped ? '1/I / A⁻¹' : 'R / Ω') : (curve ? 'R / Ω' : '1/R / Ω⁻¹');
    this.chart.opts.yLabel = ar ? (swapped ? 'R / Ω' : '1/I / A⁻¹') : (curve ? 'U / V' : '1/U / V⁻¹');
    var series = [{ pts: ref.ptsIdeal, connect: curve, fit: !curve, dash: true, color: '#25A870', label: ar ? '电路模型参考' : '理想电压表参考' }];
    if (data.ptsMeas.length) series.push({ pts: data.ptsMeas, fit: !curve && data.ptsMeas.length >= 2, color: '#1661FF', label: '实测 ' + data.ptsMeas.length + ' 组' });
    this.chart.set(series);
    this.fitNoteEl.textContent = '已记录 ' + data.ptsMeas.length + ' 组。' + (curve ? '用同一组记录切换到倒数图，可求 E 与 r。' :
      (ar ? (swapped ? '斜率为 E，纵截距为 −(r + Rₐ + R₀)。' : '斜率为 1/E，纵截距为 (r + Rₐ + R₀)/E。') :
      '由截距求等效电动势，由斜率与截距之比求等效内阻。'));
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
    row('电源', [
      { t: '干电池(1.5V)', on: b.cellType === 'dry', fn: function () { self.setParam('cellType', 'dry'); } },
      { t: '水果电池(3kΩ)', on: b.cellType === 'fruit', fn: function () { self.setParam('cellType', 'fruit'); } }
    ]);
    row('方法', [
      { t: '安阻法(AR)', on: b.mode === 'AR', fn: function () { self.setParam('mode', 'AR'); } },
      { t: '伏阻法(VR)', on: b.mode === 'VR', fn: function () { self.setParam('mode', 'VR'); } }
    ]);
    row('保护 R₀', [
      { t: '2.0 Ω', on: b.R0 === 2.0, fn: function () { self.setParam('R0', 2.0); } },
      { t: '0 Ω(无)', on: b.R0 === 0.0, fn: function () { self.setParam('R0', 0.0); } }
    ]);
    if (b.mode === 'VR') {
      row('表内阻', [
        { t: '3 kΩ(指针)', on: b.RV === 3000, fn: function () { self.setParam('RV', 3000); } },
        { t: '10 MΩ(数字)', on: b.RV >= 1e6, fn: function () { self.setParam('RV', 1e7); } }
      ]);
    } else {
      row('内阻扣减', [
        { t: '减去 Rₐ+R₀', on: b.subRA0, fn: function () { self.setParam('subRA0', true); } },
        { t: '未减 Rₐ+R₀', on: !b.subRA0, fn: function () { self.setParam('subRA0', false); } }
      ]);
    }

    var stepVal = b.cellType === 'fruit' ? 500 : 1.0;
    var rRow = h('div.side-row',
      h('span.side-l', '电阻箱 R'),
      h('button.btn', { type: 'button', onclick: function () { self.stepRbox(-stepVal); } }, '−'),
      h('span.side-v', b.Rbox.toFixed(b.cellType === 'fruit' ? 0 : 1) + ' Ω'),
      h('button.btn', { type: 'button', onclick: function () { self.stepRbox(stepVal); } }, '+')
    );
    this.side.appendChild(rRow);

    this.readoutEl = h('div.readout-box');
    this.side.appendChild(this.readoutEl);
    this.updateReadout(this.lastSol || solveCfg(b));

    if (this.mode === 'guided') {
      this.side.appendChild(h('div.side-k', '实验操作检查'));
      var checks = [
        { t: b.cellType === 'fruit' ? '水果电池选用数字高阻电压表' : '干电池保留保护电阻 R₀ = 2.0 Ω', ok: b.cellType === 'fruit' ? (b.mode === 'VR' && b.RV >= 1e6) : b.R0 > 0 },
        { t: '闭合开关并调节电阻箱读数', ok: b.closed },
        { t: b.mode === 'AR' ? '计算 r 时减去 Rₐ + R₀' : '作 1/U - 1/R 直线求 E 与 r', ok: b.mode === 'AR' ? b.subRA0 : b.chartKind === 'vr_1u_1r' }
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
      batt: { x: 66, y: hh * 0.28 },
      sw: { x: 66, y: hh * 0.72 },
      r0: { x: w * 0.27, y: hh * 0.26, w: 66, h: 28 },
      rbox: { x: w * 0.56, y: hh * 0.58, w: Math.min(200, w * 0.31), h: Math.min(92, hh * 0.36) },
      meter: { x: w * 0.48, y: 12, w: Math.min(180, w * 0.28), h: Math.min(126, hh * 0.46) }
    };
  };

  Bench.prototype.drawBg = function (ctx, w, hh) {
    if (w < 60 || hh < 60) return;
    ctx.fillStyle = '#EAF1F8';
    ctx.fillRect(0, 0, w, hh);
    D.rr(ctx, 10, 8, w - 20, hh - 16, 14, '#F4F8FD', '#DCE5F0', 1.5);
  };

  Bench.prototype.drawFg = function (ctx, w, hh) {
    if (w < 60 || hh < 60) return;
    var L = this.layout(w, hh), b = this.b, sol = this.lastSol || solveCfg(b);
    var active = b.closed;

    var pBattPos = [L.batt.x + 34, L.batt.y];
    var pBattNeg = [L.batt.x - 34, L.batt.y];
    var pSwL = [L.sw.x - 14, L.sw.y + 4], pSwR = [L.sw.x + 14, L.sw.y + 4];
    var r0L = [L.r0.x, L.r0.y + L.r0.h / 2], r0R = [L.r0.x + L.r0.w, L.r0.y + L.r0.h / 2];
    var rbL = [L.rbox.x + 10, L.rbox.y + 18], rbR = [L.rbox.x + L.rbox.w - 10, L.rbox.y + 18];
    var mNeg = [L.meter.x + L.meter.w * 0.25, L.meter.y + L.meter.h - 16];
    var mPos = [L.meter.x + L.meter.w * 0.75, L.meter.y + L.meter.h - 16];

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

    var underBoxY = L.rbox.y + L.rbox.h + 18;
    var leftMeterX = L.meter.x - 16;
    var rightBoxX = L.rbox.x + L.rbox.w + 18;
    var midGapY = Math.min(L.rbox.y - 10, Math.max(L.meter.y + L.meter.h + 22, (L.meter.y + L.meter.h + 12 + L.rbox.y) / 2));

    ML.board.drawWire(ctx, pBattNeg, pSwL, '#233044', active);
    ML.board.drawWire(ctx, pBattPos, r0L, '#D9383A', active);
    if (b.mode === 'AR') {
      ML.board.drawWire(ctx, r0R, mPos, '#D9383A', active);
      drawRoutedWire([mNeg, [leftMeterX, mNeg[1] + 10], [leftMeterX, rbL[1]], rbL], '#1661FF');
      drawRoutedWire([rbR, [rightBoxX, rbR[1]], [rightBoxX, underBoxY], [pSwR[0] + 24, underBoxY], pSwR], '#233044');
    } else {
      ML.board.drawWire(ctx, r0R, rbL, '#D9383A', active);
      drawRoutedWire([rbR, [rightBoxX, rbR[1]], [rightBoxX, underBoxY], [pSwR[0] + 24, underBoxY], pSwR], '#233044');
      ML.board.drawWire(ctx, rbL, mPos, '#C7374B', active);
      drawRoutedWire([rbR, [rightBoxX, rbR[1]], [rightBoxX, midGapY], [leftMeterX, midGapY], [leftMeterX, mNeg[1] + 8], mNeg], '#233044');
    }

    var cp = cellParams(b.cellType);
    ML.board.drawBattery(ctx, L.batt.x, L.batt.y, cp.E, b.cellType === 'fruit' ? '水果电池' : '干电池');
    ML.board.drawSwitch(ctx, L.sw.x, L.sw.y, b.closed, '开关 S');

    // 保护电阻 R0
    D.rr(ctx, L.r0.x, L.r0.y, L.r0.w, L.r0.h, 6, b.R0 > 0 ? '#EEF9F4' : '#FFF4F5', b.R0 > 0 ? '#2E9E5B' : '#C7374B', 1.8);
    D.text(ctx, b.R0 > 0 ? 'R₀=' + b.R0.toFixed(1) + 'Ω' : 'R₀=0(短接)', L.r0.x + L.r0.w / 2, L.r0.y + L.r0.h / 2, {
      font: 'bold 11px system-ui', color: b.R0 > 0 ? '#17784F' : '#C7374B', align: 'center', baseline: 'middle'
    });

    // 旋钮电阻箱
    ML.metersView.drawResBox(ctx, { x: L.rbox.x, y: L.rbox.y, w: L.rbox.w, h: L.rbox.h, dials: ML.metersView.resistanceDials(b.Rbox, b.cellType === 'fruit' ? [10000, 1000, 100, 10, 1] : [10, 1, 0.1]) });
    ML.board.drawTerminal(ctx, rbL[0], rbL[1], '', '+');
    ML.board.drawTerminal(ctx, rbR[0], rbR[1], '', '-');

    // 电表（AR 电流表 / VR 电压表）
    if (b.mode === 'AR') {
      ML.metersView.drawAnalogMeter(ctx, {
        x: L.meter.x, y: L.meter.y, w: L.meter.w, h: L.meter.h,
        rangeKey: 'A0.6', value: b.closed ? sol.I_A : 0, label: 'A (Rₐ=0.5Ω)'
      });
    } else {
      ML.metersView.drawAnalogMeter(ctx, {
        x: L.meter.x, y: L.meter.y, w: L.meter.w, h: L.meter.h,
        rangeKey: 'V3', value: b.closed ? sol.U_V : 0, label: b.RV >= 1e6 ? '数字 V (10MΩ)' : 'V (' + (b.RV >= 1000 ? (b.RV / 1000) + 'kΩ' : b.RV + 'Ω') + ')'
      });
    }
    D.text(ctx, '长按表盘 3× 放大', L.meter.x + L.meter.w / 2, L.meter.y + L.meter.h + 11, {
      font: '11px system-ui', color: '#4A5B73', align: 'center'
    });
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    function getCanvases() { return [self.stage.layer('bg').canvas, self.stage.layer('fg').canvas]; }
    ML.stage.pointer(this.stageWrap, {
      down: function (p) {
        var L = self.layout(self.stage.w, self.stage.h);
        if (Math.abs(p.x - L.sw.x) < 34 && Math.abs(p.y - L.sw.y) < 28) {
          self.dragTarget = 'switch';
          return true;
        }
        if (p.x >= L.meter.x && p.x <= L.meter.x + L.meter.w && p.y >= L.meter.y && p.y <= L.meter.y + L.meter.h) {
          self.dragTarget = 'meter';
          return true;
        }
        return false;
      },
      press: function () {
        if (self.dragTarget === 'meter') {
          var L = self.layout(self.stage.w, self.stage.h);
          self.mag.show(getCanvases(), L.meter.x + L.meter.w / 2, L.meter.y + L.meter.h * 0.5, self.stage.dpr, '3× 放大读数');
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
   *  ③ 诊·误差（四拍“试一试” + 结果反推，全部由 solveEmf 实时计算）
   * ===================================================================== */
  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var badCfg = {
        cellType: err.config.cellType, mode: err.config.mode,
        R0: err.config.R0, RV: err.config.RV, Rbox: err.config.Rbox,
        chartKind: err.config.chartKind, subRA0: err.id !== 'E1', closed: true
      };
      var goodCfg = {
        cellType: err.config.cellType, mode: err.config.mode,
        R0: err.config.cellType === 'fruit' ? 0.0 : 2.0,
        RV: err.config.cellType === 'fruit' ? 1e7 : 3000,
        Rbox: err.config.cellType === 'fruit' ? 3000 : (err.id === 'E4' ? 2.0 : err.config.Rbox),
        chartKind: err.config.mode === 'AR' ? 'ar_1i_r' : 'vr_1u_1r',
        subRA0: true, closed: true
      };
      var fitBad = sampleAndFit(badCfg), fitGood = sampleAndFit(goodCfg);
      var sBad = solveCfg(badCfg), sGood = solveCfg(goodCfg);

      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table',
        h('tr', h('th', '对比组'), h('th', '工作读数'), h('th', '测得 E测 / V'), h('th', '测得 r测'), h('th', '结论')),
        h('tr',
          h('td', '正确操作'),
          h('td', goodCfg.mode === 'AR' ? sGood.I_A.toFixed(3) + ' A' : sGood.U_V.toFixed(3) + ' V'),
          h('td', fitGood.E_meas.toFixed(2)),
          h('td', goodCfg.cellType === 'fruit' ? (fitGood.r_meas / 1000).toFixed(2) + ' kΩ' : fitGood.r_meas.toFixed(2) + ' Ω'),
          h('td', '符合真实值')
        ),
        h('tr.hl',
          h('td', '错误操作'),
          h('td', badCfg.mode === 'AR' ? sBad.I_A.toFixed(3) + ' A' : sBad.U_V.toFixed(3) + ' V'),
          h('td', isFinite(fitBad.E_meas) ? fitBad.E_meas.toFixed(2) : '无法拟合'),
          h('td', isFinite(fitBad.r_meas) ? (badCfg.cellType === 'fruit' ? (fitBad.r_meas / 1000).toFixed(2) + ' kΩ' : fitBad.r_meas.toFixed(2) + ' Ω') : '—'),
          h('td', err.id === 'E4' ? '超 0.6 A 量程！' : (err.id === 'E3' ? '非线性曲线' : '系统偏差显著'))
        )
      );
      wrap.appendChild(tbl);

      var chartDiv = h('div.cmp-chart');
      wrap.appendChild(chartDiv);
      area.appendChild(wrap);

      if (err.id === 'E3') {
        new ML.Chart(chartDiv, { x: [0, 14], y: [0, 1.8], xLabel: 'R / Ω', yLabel: 'U / V', height: 200 })
          .set([{ pts: fitBad.ptsMeas, color: '#C7374B', label: '错误：U - R 曲线（非线性）' }]);
      } else if (err.id === 'E1' || err.id === 'E4') {
        var maxX = Math.max.apply(null, fitGood.ptsMeas.concat(fitBad.ptsMeas).map(function (p) { return p[0]; })) * 1.1;
        var maxY = Math.max.apply(null, fitGood.ptsMeas.concat(fitBad.ptsMeas).map(function (p) { return p[1]; })) * 1.15;
        new ML.Chart(chartDiv, { x: [0, maxX], y: [0, maxY], xLabel: 'R / Ω', yLabel: '1/I / A⁻¹', height: 200 })
          .set([
            { pts: fitGood.ptsMeas, fit: true, color: '#25A870', label: '正确操作 1/I - R' },
            { pts: fitBad.ptsMeas, fit: true, color: '#C7374B', label: '当前配置 1/I - R' }
          ]);
      } else {
        var mx = Math.max.apply(null, fitGood.ptsMeas.concat(fitBad.ptsMeas).map(function (p) { return p[0]; })) * 1.15;
        var my = Math.max.apply(null, fitGood.ptsMeas.concat(fitBad.ptsMeas).map(function (p) { return p[1]; })) * 1.15;
        new ML.Chart(chartDiv, { x: [0, mx], y: [0, my], xLabel: '1/R / Ω⁻¹', yLabel: '1/U / V⁻¹', height: 200 })
          .set([
            { pts: fitGood.ptsMeas, fit: true, color: '#25A870', label: '正确操作 1/U - 1/R' },
            { pts: fitBad.ptsMeas, fit: true, color: '#C7374B', label: '分流偏小 1/U - 1/R' }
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
        var e = ERR[c.replay];
        var cfg = {
          cellType: e.config.cellType, mode: e.config.mode, R0: e.config.R0,
          RV: e.config.RV, Rbox: e.config.Rbox, chartKind: e.config.chartKind,
          subRA0: e.id !== 'E1', closed: true
        };
        var fitRes = sampleAndFit(cfg);
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '实验方法：', h('b', cfg.mode === 'AR' ? '安阻法' : '伏阻法')),
          h('div.readout-item', '真实 (E, r)：', h('b', fitRes.E_true.toFixed(2) + 'V, ' + (cfg.cellType === 'fruit' ? '3.0kΩ' : '1.20Ω'))),
          h('div.readout-item', '异常 E测：', h('b', isFinite(fitRes.E_meas) ? fitRes.E_meas.toFixed(2) + ' V' : '非线性曲线')),
          h('div.readout-item', '异常 r测：', h('b', isFinite(fitRes.r_meas) ? (cfg.cellType === 'fruit' ? (fitRes.r_meas / 1000).toFixed(2) + ' kΩ' : fitRes.r_meas.toFixed(2) + ' Ω') : '无法拟合'))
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
            title: '练·真题（安阻法与伏阻法专题）',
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
