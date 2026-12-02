/* E07 scene.js — 实验：用多用电表测量电学中的物理量（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: {
      scene: 'ohm', mult: 10, Rx: 150, E: 1.5, autoZero: false, prevMult: 10,
      conn: 'open', diodeConn: 'open', boxId: 'R150', boxConn: 'open',
      meterMode: 'ohm', human: false, liveCircuit: false, mechZeroOffset: 0
    },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }

  var E0 = 1.50;
  var BASE_MID = 15;
  var HUMAN_R = 10000;

  function multLabel(m) {
    return m >= 1000 ? '×1k' : ('×' + m);
  }

  /**
   * 统一物理求解器：调用 ML.circuit.solveOhmmeter 计算欧姆表/二极管/黑箱读数
   */
  function solveState(cfg) {
    var scene = cfg.scene || 'ohm';
    var mult = cfg.mult || 10;
    var E = cfg.E != null ? cfg.E : E0;
    var RmidNom = BASE_MID * mult;
    var Ig = E0 / RmidNom;
    var Rg = Math.min(10, RmidNom * 0.08);
    var prevMult = cfg.prevMult || mult;
    var prevRint = E / (E0 / (BASE_MID * prevMult));
    var autoZero = !!cfg.autoZero;

    if (scene === 'blackbox' && cfg.meterMode === 'dcv') {
      var boxId = cfg.boxId || 'R150';
      var bConn = cfg.boxConn || 'open';
      var uVal = 0;
      if (boxId === 'V1.5' && (bConn === 'fwd' || bConn === 'rev')) {
        uVal = bConn === 'fwd' ? -1.50 : 1.50; // fwd: 黑->A(+), 红->B(-) => U_red - U_black = -1.50V
      }
      var fracV = uVal / 2.5;
      return {
        mode: 'dcv', rangeLabel: 'DC 2.5V', frac: fracV, U_meas: uVal,
        R_read: NaN, R_true: NaN, overload: false, needsZero: false
      };
    }

    var RxEff = Infinity;
    var Rtrue = Infinity;
    var overload = false;

    if (scene === 'ohm') {
      if (cfg.conn === 'short') {
        RxEff = 0; Rtrue = 0;
      } else if (cfg.conn === 'rx') {
        Rtrue = cfg.Rx || 150;
        RxEff = cfg.human ? (Rtrue * HUMAN_R) / (Rtrue + HUMAN_R) : Rtrue;
        if (cfg.liveCircuit) overload = true;
      }
    } else if (scene === 'diode') {
      if (cfg.diodeConn === 'short') {
        RxEff = 0; Rtrue = 0;
      } else if (cfg.diodeConn === 'fwd') {
        RxEff = 19; Rtrue = 19;
      } else if (cfg.diodeConn === 'rev') {
        RxEff = 500000; Rtrue = 500000;
      }
    } else if (scene === 'blackbox') {
      var bx = cfg.boxId || 'R150';
      if (cfg.boxConn === 'short') {
        RxEff = 0; Rtrue = 0;
      } else if (cfg.boxConn !== 'open') {
        if (bx === 'R150') { RxEff = 150; Rtrue = 150; }
        else if (bx === 'D19') { RxEff = cfg.boxConn === 'fwd' ? 19 : 500000; Rtrue = RxEff; }
        else if (bx === 'V1.5') { overload = true; RxEff = 1; Rtrue = NaN; }
      }
    }

    if (overload) {
      return {
        mode: 'ohm', rangeLabel: multLabel(mult) + ' Ω', frac: 1.08,
        R_read: 0, R_true: Rtrue, RmidNom: RmidNom, overload: true, needsZero: !autoZero
      };
    }

    var sol = ML.circuit.solveOhmmeter({
      E0: E0, E: E, r: 1.0, Ig: Ig, Rg: Rg,
      autoZero: autoZero, RintActual: prevRint, Rx: RxEff
    });

    return {
      mode: 'ohm',
      rangeLabel: multLabel(mult) + ' Ω',
      frac: sol.frac,
      I: sol.I,
      Ig: Ig,
      RmidNom: sol.RmidNom,
      RintActual: sol.RintActual,
      R_read: sol.R_read,
      R_true: Rtrue,
      overload: false,
      needsZero: !autoZero
    };
  }

  function fmtOhm(val) {
    if (!isFinite(val)) return '∞';
    if (val >= 1000) return (val / 1000).toFixed(2) + ' kΩ';
    if (val >= 100) return val.toFixed(1) + ' Ω';
    return val.toFixed(1) + ' Ω';
  }

  var bench = null;

  /* =====================================================================
   *  ② 做·实验（交互式多用电表台 + 二极管/黑箱 + 3×放大镜 + 实时曲线）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    this.b = Object.assign({
      scene: 'ohm', mult: 10, Rx: 150, E: 1.5, autoZero: false, prevMult: 10,
      conn: 'open', diodeConn: 'open', boxId: 'R150', boxConn: 'open',
      meterMode: 'ohm', human: false, liveCircuit: false, mechZeroOffset: 0
    }, S.bench || {});
    this.dragTarget = null;
    this.boxGuess = null;

    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));

    this.sceneChips = h('div.seg',
      h('button.chip', { type: 'button', data: { s: 'ohm' }, onclick: function () { self.setScene('ohm'); } }, '1. 欧姆测电阻'),
      h('button.chip', { type: 'button', data: { s: 'diode' }, onclick: function () { self.setScene('diode'); } }, '2. 测二极管'),
      h('button.chip', { type: 'button', data: { s: 'blackbox' }, onclick: function () { self.setScene('blackbox'); } }, '3. 黑箱探测'));

    this.zeroBtn = h('button.btn.cyan', { type: 'button', onclick: function () { self.doOhmZero(); } }, '短接欧姆调零');
    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置');
    var topBar = h('div.bench-top', this.modeChips, this.sceneChips, h('div.spacer'), this.zeroBtn, this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    this.chartHead = h('div.bench-chart-head', h('span', '欧姆表刻度与电池衰减特性（新 1.50 V vs 老化 1.20 V）'));
    this.chartMount = h('div');
    this.chartBox.append(this.chartHead, this.chartMount);
    this.chart = new ML.Chart(this.chartMount, { x: [0, 3], y: [0, 1.05], xLabel: 'Rₓ / R中（倍）', yLabel: '偏转比例 I/Ig', height: 148 });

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
    this.syncSceneChips();
    this.renderSide();
    this.updateAll();
  }

  Bench.prototype.saveBench = function () {
    ML.store.set({ bench: this.b });
  };

  Bench.prototype.syncSceneChips = function () {
    var sc = this.b.scene;
    ML.$$('.chip', this.sceneChips).forEach(function (c) { c.classList.toggle('on', c.dataset.s === sc); });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：按规范步骤操作，换挡后须重新欧姆调零' : '自由模式：可体验不调零、人体并联、电池老化等错误操作');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setScene = function (sc) {
    var mult = sc === 'diode' ? 1 : (sc === 'blackbox' ? 10 : this.b.mult);
    this.b.autoZero = this.b.autoZero && this.b.meterMode === 'ohm' && this.b.mult === mult;
    this.b.scene = sc;
    this.b.meterMode = 'ohm';
    this.b.mult = mult;
    if (sc === 'diode') {
      this.b.diodeConn = 'open';
    } else if (sc === 'blackbox') {
      this.b.boxConn = 'open';
    } else {
      this.b.conn = 'open';
    }
    this.boxGuess = null;
    this.syncSceneChips();
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.reset = function () {
    this.b = {
      scene: 'ohm', mult: 10, Rx: 150, E: 1.5, autoZero: false, prevMult: 10,
      conn: 'open', diodeConn: 'open', boxId: 'R150', boxConn: 'open',
      meterMode: 'ohm', human: false, liveCircuit: false, mechZeroOffset: 0
    };
    this.boxGuess = null;
    this.syncSceneChips();
    this.setBanner(null);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已重置多用电表实验台', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    this.b.scene = cfg.scene || 'ohm';
    this.b.mult = cfg.mult || 10;
    this.b.Rx = cfg.Rx != null ? cfg.Rx : 150;
    this.b.E = cfg.E != null ? cfg.E : 1.5;
    this.b.autoZero = cfg.autoZero !== false;
    this.b.prevMult = cfg.prevMult || this.b.mult;
    this.b.conn = cfg.conn || 'rx';
    this.b.diodeConn = cfg.diodeConn || 'open';
    this.b.boxId = cfg.boxId || 'R150';
    this.b.boxConn = cfg.boxConn || 'open';
    this.b.meterMode = cfg.meterMode || 'ohm';
    this.b.human = !!cfg.human;
    this.b.liveCircuit = !!cfg.liveCircuit;
    this.syncSceneChips();
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setMult = function (m) {
    if (this.b.mult === m && this.b.meterMode === 'ohm') return;
    this.b.meterMode = 'ohm';
    this.b.mult = m;
    this.b.autoZero = false; // 换倍率后必须重新欧姆调零
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已切换至 ' + multLabel(m) + ' 挡，请短接表笔重新欧姆调零！', 'warn');
  };

  Bench.prototype.doOhmZero = function () {
    this.b.meterMode = 'ohm';
    if (this.b.scene === 'ohm') this.b.conn = 'short';
    else if (this.b.scene === 'diode') this.b.diodeConn = 'short';
    else if (this.b.scene === 'blackbox') this.b.boxConn = 'short';
    this.b.autoZero = true;
    this.b.prevMult = this.b.mult;
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已完成短接欧姆调零（指针指右端 0 Ω）', 'ok');
  };

  Bench.prototype.setConn = function (val) {
    if (this.mode === 'guided' && this.b.meterMode === 'ohm' && !this.b.autoZero && val !== 'open' && val !== 'short') {
      ML.toast('请先点击“短接欧姆调零”后再接表笔测量！', 'warn');
      return;
    }
    if (this.b.scene === 'ohm') this.b.conn = val;
    else if (this.b.scene === 'diode') this.b.diodeConn = val;
    else if (this.b.scene === 'blackbox') this.b.boxConn = val;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.detectErrors = function () {
    var b = this.b, tags = [];
    if (b.scene === 'ohm' && b.conn === 'rx') {
      if (!b.autoZero) tags.push('E1');
      var sol = this.lastSol || solveState(b);
      if (!sol.overload && (sol.frac < 0.15 || sol.frac > 0.90)) tags.push('E2');
      if (b.human) tags.push('E3');
      if (b.liveCircuit) tags.push('E4');
      if (b.E < 1.35) tags.push('E6');
    }
    return tags;
  };

  Bench.prototype.updateAll = function () {
    var sol = solveState(this.b);
    this.lastSol = sol;
    this.zeroBtn.disabled = (this.b.meterMode === 'dcv');

    if (sol.overload) {
      this.setBanner('<span><b>过载警告：</b>外电路存在电压！严禁带电用欧姆挡测量，请断开电源或先用直流电压挡探测！</span>', 'err');
    } else if (this.b.meterMode === 'ohm' && !this.b.autoZero) {
      this.setBanner('<span><b>提示：</b>当前挡位（' + multLabel(this.b.mult) + '）尚未欧姆调零，请点击上方<b>“短接欧姆调零”</b>！</span>', '');
    } else if (this.mode === 'free') {
      var errs = this.detectErrors();
      if (errs.length) {
        this.setBanner('<span><b>发现典型错误：</b>' + errs.map(function (id) { return ERR[id].name; }).join('、') + '</span>', '');
      } else {
        this.setBanner(null);
      }
    } else {
      this.setBanner(null);
    }

    this.updateReadout(sol);
    this.updateChart(sol);
    this.stage.invalidate();
  };

  Bench.prototype.updateReadout = function (sol) {
    if (!this.readoutEl) return;
    var b = this.b;
    ML.clear(this.readoutEl);

    if (sol.mode === 'dcv') {
      this.readoutEl.append(
        h('div.readout-item', '当前挡位：', h('b', 'DC 2.5 V')),
        h('div.readout-item', '黑箱电压：', h('b', sol.U_meas.toFixed(2) + ' V')),
        h('div.readout-err.' + (Math.abs(sol.U_meas) > 0.1 ? 'warn' : 'good'),
          Math.abs(sol.U_meas) > 0.1 ? '检测到内部电源！严禁直接用欧姆挡测量' : '两点间无电压，可切换欧姆挡继续探测')
      );
      return;
    }

    var baseVal = (sol.frac > 1e-4 && !sol.overload) ? ML.meters.ohmmeter.fracToBaseScale(sol.frac, BASE_MID) : Infinity;
    var dialStr = isFinite(baseVal) ? baseVal.toFixed(1) : '∞';
    var measStr = sol.overload ? '过载打表' : fmtOhm(sol.R_read);
    var trueStr = (b.scene === 'ohm' && b.conn === 'rx') ? fmtOhm(b.Rx) : (b.scene === 'diode' && b.diodeConn !== 'open' && b.diodeConn !== 'short' ? fmtOhm(sol.R_true) : '—');

    var tip = '请接表笔测量';
    var tipCls = '';
    if (sol.overload) { tip = '带电过载！请先断开电源'; tipCls = 'bad'; }
    else if (!b.autoZero) { tip = '未欧姆调零，读数无效'; tipCls = 'bad'; }
    else if (b.scene === 'ohm' && b.conn === 'rx') {
      var rel = ((sol.R_read - b.Rx) / b.Rx) * 100;
      if (sol.frac < 0.15) { tip = '指针偏角过小，建议换更大倍率'; tipCls = 'warn'; }
      else if (sol.frac > 0.90) { tip = '指针偏角过大，建议换更小倍率'; tipCls = 'warn'; }
      else if (Math.abs(rel) < 2) { tip = '指针在中央精度区，误差 ' + rel.toFixed(1) + '%'; tipCls = 'good'; }
      else { tip = '测量偏差 ' + (rel >= 0 ? '+' : '') + rel.toFixed(1) + '%'; tipCls = 'bad'; }
    } else if (b.scene === 'diode' && b.diodeConn === 'fwd') {
      tip = '正向导通（黑笔接二极管正极 A）'; tipCls = 'good';
    } else if (b.scene === 'diode' && b.diodeConn === 'rev') {
      tip = '反向截止（黑笔接负极 B，电阻极大）'; tipCls = 'good';
    }

    this.readoutEl.append(
      h('div.readout-item', '表盘示数：', h('b', dialStr)),
      h('div.readout-item', '当前倍率：', h('b', multLabel(b.mult))),
      h('div.readout-item', '测量阻值：', h('b', measStr)),
      h('div.readout-item', '真实阻值：', h('b', trueStr)),
      h('div.readout-err' + (tipCls ? '.' + tipCls : ''), tip)
    );
  };

  Bench.prototype.updateChart = function (sol) {
    var b = this.b;
    var ptsNew = [], ptsOld = [];
    for (var i = 0; i <= 30; i++) {
      var ratio = i * 0.1; // Rx / RmidNom
      var rTest = ratio * BASE_MID * b.mult;
      var s1 = ML.circuit.solveOhmmeter({ E0: E0, E: 1.5, Ig: E0 / (BASE_MID * b.mult), Rg: 5, autoZero: true, Rx: rTest });
      var s2 = ML.circuit.solveOhmmeter({ E0: E0, E: 1.2, Ig: E0 / (BASE_MID * b.mult), Rg: 5, autoZero: true, Rx: rTest });
      ptsNew.push([ratio, s1.frac]);
      ptsOld.push([ratio, s2.frac]);
    }
    var series = [
      { pts: ptsNew, color: '#25A870', label: '新电池 1.50 V' },
      { pts: ptsOld, color: '#C7374B', dash: true, label: '老化电池 1.20 V' }
    ];
    if (sol.mode === 'ohm' && b.scene === 'ohm' && b.conn === 'rx' && !sol.overload) {
      var curRatio = Math.min(3.0, b.Rx / (BASE_MID * b.mult));
      series.push({ pts: [[curRatio, Math.min(1.05, sol.frac)]], color: '#1661FF', label: '当前工作点' });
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

    this.side.appendChild(h('div.side-k', '多用电表挡位与参数'));
    var multItems = [1, 10, 100, 1000].map(function (m) {
      return { t: multLabel(m), on: b.meterMode === 'ohm' && b.mult === m, fn: function () { self.setMult(m); } };
    });
    if (b.scene === 'blackbox') {
      multItems.push({ t: 'DC 2.5V', on: b.meterMode === 'dcv', fn: function () { b.meterMode = 'dcv'; self.saveBench(); self.renderSide(); self.updateAll(); } });
    }
    row('选择开关', multItems);

    row('内部电池', [
      { t: '新电池 1.50V', on: b.E >= 1.4, fn: function () { b.E = 1.50; b.autoZero = false; self.saveBench(); self.renderSide(); self.updateAll(); ML.toast('更换新电池后请重新欧姆调零', 'warn'); } },
      { t: '老化 1.20V', on: b.E < 1.4, fn: function () { b.E = 1.20; b.autoZero = false; self.saveBench(); self.renderSide(); self.updateAll(); ML.toast('换用老化电池后请重新欧姆调零', 'warn'); } }
    ]);

    if (b.scene === 'ohm') {
      row('待测 Rₓ', [18, 150, 1500, 15000].map(function (v) {
        return { t: v >= 1000 ? (v / 1000) + 'kΩ' : v + 'Ω', on: b.Rx === v, fn: function () { b.Rx = v; self.saveBench(); self.renderSide(); self.updateAll(); } };
      }));
      row('表笔连接', [
        { t: '断开', on: b.conn === 'open', fn: function () { self.setConn('open'); } },
        { t: '短接调零', on: b.conn === 'short', fn: function () { self.doOhmZero(); } },
        { t: '接 Rₓ 两端', on: b.conn === 'rx', fn: function () { self.setConn('rx'); } }
      ]);
      row('异常模拟', [
        { t: b.human ? '✓ 双手捏引脚' : '双手捏引脚', on: b.human, fn: function () { b.human = !b.human; self.saveBench(); self.renderSide(); self.updateAll(); } },
        { t: b.liveCircuit ? '✓ 未断电在路' : '未断电在路', on: b.liveCircuit, fn: function () { b.liveCircuit = !b.liveCircuit; self.saveBench(); self.renderSide(); self.updateAll(); } }
      ]);
    } else if (b.scene === 'diode') {
      row('表笔接法', [
        { t: '断开', on: b.diodeConn === 'open', fn: function () { self.setConn('open'); } },
        { t: '黑→A 红→B', on: b.diodeConn === 'fwd', fn: function () { self.setConn('fwd'); } },
        { t: '黑→B 红→A', on: b.diodeConn === 'rev', fn: function () { self.setConn('rev'); } }
      ]);
    } else {
      row('选择黑箱', [
        { t: '黑箱 1', on: b.boxId === 'R150', fn: function () { b.boxId = 'R150'; b.boxConn = 'open'; self.boxGuess = null; self.saveBench(); self.renderSide(); self.updateAll(); } },
        { t: '黑箱 2', on: b.boxId === 'V1.5', fn: function () { b.boxId = 'V1.5'; b.boxConn = 'open'; self.boxGuess = null; self.saveBench(); self.renderSide(); self.updateAll(); } },
        { t: '黑箱 3', on: b.boxId === 'D19', fn: function () { b.boxId = 'D19'; b.boxConn = 'open'; self.boxGuess = null; self.saveBench(); self.renderSide(); self.updateAll(); } }
      ]);
      row('探测接法', [
        { t: '断开', on: b.boxConn === 'open', fn: function () { self.setConn('open'); } },
        { t: '黑→A 红→B', on: b.boxConn === 'fwd', fn: function () { self.setConn('fwd'); } },
        { t: '黑→B 红→A', on: b.boxConn === 'rev', fn: function () { self.setConn('rev'); } }
      ]);
      row('判定元件', [
        { t: '定值电阻', on: self.boxGuess === 'R150', fn: function () { self.guessBox('R150'); } },
        { t: '电源', on: self.boxGuess === 'V1.5', fn: function () { self.guessBox('V1.5'); } },
        { t: '二极管', on: self.boxGuess === 'D19', fn: function () { self.guessBox('D19'); } }
      ]);
    }

    this.readoutEl = h('div.readout-box');
    this.side.appendChild(this.readoutEl);
    this.updateReadout(this.lastSol || solveState(b));

    if (this.mode === 'guided' && b.scene === 'ohm') {
      this.side.appendChild(h('div.side-k', '欧姆挡规范操作检查'));
      var bestMult = b.Rx <= 40 ? 1 : (b.Rx <= 400 ? 10 : (b.Rx <= 4000 ? 100 : 1000));
      var checks = [
        { t: '选择合适倍率（使指针近中央）', ok: b.mult === bestMult },
        { t: '短接表笔完成欧姆调零', ok: b.autoZero },
        { t: '断开电源且悬空测出 Rₓ', ok: b.autoZero && b.conn === 'rx' && !b.human && !b.liveCircuit }
      ];
      var ol = h('ol.steps');
      checks.forEach(function (ck) {
        ol.appendChild(h('li' + (ck.ok ? '.ok' : '.cur'), h('div.st-t', (ck.ok ? '✓ ' : '○ ') + ck.t)));
      });
      this.side.appendChild(ol);
    } else if (this.mode === 'free') {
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

  Bench.prototype.guessBox = function (g) {
    this.boxGuess = g;
    if (g === this.b.boxId) {
      ML.toast('判断正确！该黑箱内部确为' + ({ R150: '定值电阻 150 Ω', 'V1.5': '干电池 1.50 V（A正B负）', D19: '二极管（A正B负）' }[g]), 'ok');
    } else {
      ML.toast('判断有误，请先用 DC 2.5V 查电源，再用欧姆挡正反测阻值！', 'warn');
    }
    this.renderSide();
  };

  /* ---------- 画布绘制 ---------- */
  Bench.prototype.layout = function (w, hh) {
    return {
      mm: { x: 22, y: 12, w: Math.max(160, Math.min(270, w * 0.44)), h: Math.max(130, Math.min(200, hh - 32)) },
      obj: { x: w * 0.56, y: hh * 0.30, w: Math.max(140, Math.min(220, w * 0.36)), h: 100 }
    };
  };

  Bench.prototype.drawBg = function (ctx, w, hh) {
    if (w < 20 || hh < 20) return;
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
    if (w < 40 || hh < 40) return;
    var L = this.layout(w, hh), b = this.b, sol = this.lastSol || solveState(b);

    // 1. 多用电表（按住出 3× 放大镜）
    ML.metersView.drawMultimeter(ctx, {
      x: L.mm.x, y: L.mm.y, w: L.mm.w, h: L.mm.h,
      frac: sol.frac, mode: sol.mode, rangeLabel: sol.rangeLabel,
      zeroOffset: b.mechZeroOffset || 0
    });

    // 红/黑插孔与内部电源提示
    var pRed = [L.mm.x + L.mm.w * 0.32, L.mm.y + L.mm.h + 10];
    var pBlk = [L.mm.x + L.mm.w * 0.68, L.mm.y + L.mm.h + 10];
    ctx.fillStyle = '#D9383A'; ctx.beginPath(); ctx.arc(pRed[0], pRed[1] - 10, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#233044'; ctx.beginPath(); ctx.arc(pBlk[0], pBlk[1] - 10, 5, 0, Math.PI * 2); ctx.fill();
    D.text(ctx, '按住表盘出 3× 放大镜 | 黑笔接内电源(+)', L.mm.x + L.mm.w / 2, L.mm.y + L.mm.h + 14, { size: 11, weight: 600, align: 'center', color: '#455A75' });

    // 2. 右侧被测物体
    var ox = L.obj.x, oy = L.obj.y, ow = L.obj.w, oh = L.obj.h;
    var termA = [ox + 20, oy + oh / 2], termB = [ox + ow - 20, oy + oh / 2];

    if (b.scene === 'ohm') {
      D.rr(ctx, ox + 36, oy + 24, ow - 72, 52, 8);
      ctx.fillStyle = b.liveCircuit ? '#FFF4F5' : '#FFF8EC'; ctx.fill();
      ctx.strokeStyle = b.liveCircuit ? '#C7374B' : '#8E7351'; ctx.lineWidth = 2; ctx.stroke();
      D.text(ctx, 'Rₓ = ' + fmtOhm(b.Rx), ox + ow / 2, oy + 54, { size: 14, weight: 700, align: 'center', color: '#10233F' });
      if (b.human) D.text(ctx, '⚠ 并联人体电阻 10 kΩ', ox + ow / 2, oy + oh + 14, { size: 12, weight: 700, align: 'center', color: '#C7374B' });
      if (b.liveCircuit) D.text(ctx, '⚠ 外电路带电 3.0 V', ox + ow / 2, oy + 12, { size: 12, weight: 700, align: 'center', color: '#C7374B' });
    } else if (b.scene === 'diode') {
      D.rr(ctx, ox + 28, oy + 18, ow - 56, 64, 10);
      ctx.fillStyle = '#FFFFFF'; ctx.fill();
      ctx.strokeStyle = '#8E99A6'; ctx.lineWidth = 1.8; ctx.stroke();
      // 二极管符号 (A -> B)
      var mx = ox + ow / 2, my = oy + 50;
      ctx.fillStyle = '#FFF8EC'; ctx.strokeStyle = '#10233F'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(mx - 14, my - 14); ctx.lineTo(mx - 14, my + 14); ctx.lineTo(mx + 14, my); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(mx + 14, my - 15); ctx.lineTo(mx + 14, my + 15); ctx.stroke();
      D.text(ctx, 'A (正)', termA[0], termA[1] + 24, { size: 11, weight: 700, align: 'center', color: '#10233F' });
      D.text(ctx, 'B (负)', termB[0], termB[1] + 24, { size: 11, weight: 700, align: 'center', color: '#10233F' });
    } else {
      D.rr(ctx, ox + 28, oy + 14, ow - 56, 72, 10);
      ctx.fillStyle = '#233044'; ctx.fill();
      ctx.strokeStyle = '#10233F'; ctx.lineWidth = 2; ctx.stroke();
      D.text(ctx, '电学黑箱 ' + (b.boxId === 'R150' ? '#1' : (b.boxId === 'V1.5' ? '#2' : '#3')), ox + ow / 2, oy + 54, { size: 14, weight: 700, align: 'center', color: '#FFFFFF' });
      D.text(ctx, 'A', termA[0], termA[1] + 24, { size: 12, weight: 700, align: 'center', color: '#10233F' });
      D.text(ctx, 'B', termB[0], termB[1] + 24, { size: 12, weight: 700, align: 'center', color: '#10233F' });
    }

    // 导线连接
    ctx.fillStyle = '#8E99A6';
    ctx.beginPath(); ctx.arc(termA[0], termA[1], 5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(termB[0], termB[1], 5, 0, Math.PI * 2); ctx.fill();

    var connState = b.scene === 'ohm' ? b.conn : (b.scene === 'diode' ? b.diodeConn : b.boxConn);
    if (connState === 'short') {
      var midS = [ox + 10, oy + oh + 30];
      ctx.strokeStyle = '#D9383A'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(pRed[0], pRed[1] - 10); ctx.quadraticCurveTo(midS[0] - 40, midS[1], midS[0], midS[1]); ctx.stroke();
      ctx.strokeStyle = '#233044'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(pBlk[0], pBlk[1] - 10); ctx.quadraticCurveTo(midS[0] - 10, midS[1] + 15, midS[0], midS[1]); ctx.stroke();
      D.text(ctx, '两表笔短接调零', midS[0] + 64, midS[1] + 4, { size: 12, weight: 700, color: '#25A870' });
    } else if (connState === 'rx' || connState === 'fwd') {
      ctx.strokeStyle = '#233044'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(pBlk[0], pBlk[1] - 10); ctx.quadraticCurveTo(ox - 20, oy + oh + 20, termA[0], termA[1]); ctx.stroke();
      ctx.strokeStyle = '#D9383A'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(pRed[0], pRed[1] - 10); ctx.quadraticCurveTo(ox + ow * 0.4, oy + oh + 40, termB[0], termB[1]); ctx.stroke();
    } else if (connState === 'rev') {
      ctx.strokeStyle = '#233044'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(pBlk[0], pBlk[1] - 10); ctx.quadraticCurveTo(ox + ow * 0.4, oy + oh + 36, termB[0], termB[1]); ctx.stroke();
      ctx.strokeStyle = '#D9383A'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(pRed[0], pRed[1] - 10); ctx.quadraticCurveTo(ox - 20, oy + oh + 16, termA[0], termA[1]); ctx.stroke();
    }
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    function getCanvases() { return [self.stage.layer('bg').canvas, self.stage.layer('fg').canvas]; }
    ML.stage.pointer(this.stage.el, {
      down: function (p) {
        var L = self.layout(self.stage.w, self.stage.h);
        if (p.x >= L.mm.x && p.x <= L.mm.x + L.mm.w && p.y >= L.mm.y && p.y <= L.mm.y + L.mm.h) {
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
   *  ③ 诊·误差（四拍“试一试” + 结果反推，全部由 solveOhmmeter 实时计算）
   * ===================================================================== */
  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var badCfg = Object.assign({}, err.config);
      var goodCfg = Object.assign({}, err.config, {
        autoZero: true,
        E: 1.5,
        human: false,
        liveCircuit: false,
        mult: err.id === 'E2' ? 100 : (err.config.mult || 10),
        diodeConn: err.id === 'E5' ? 'fwd' : err.config.diodeConn
      });

      var sBad = solveState(badCfg), sGood = solveState(goodCfg);
      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table',
        h('tr', h('th', '对比组'), h('th', '挡位'), h('th', '偏转比例 I/Ig'), h('th', '测得阻值'), h('th', '真实阻值')),
        h('tr', h('td', err.id === 'E5' ? '黑接 A（正向）' : '正确操作'), h('td', sGood.rangeLabel), h('td', (sGood.frac * 100).toFixed(1) + '%'), h('td', fmtOhm(sGood.R_read)), h('td', fmtOhm(sGood.R_true))),
        h('tr.hl', h('td', err.id === 'E5' ? '黑接 B（反向）' : '错误操作'), h('td', sBad.rangeLabel), h('td', sBad.overload ? '过载打表' : (sBad.frac * 100).toFixed(1) + '%'), h('td', sBad.overload ? '过载危险' : fmtOhm(sBad.R_read)), h('td', fmtOhm(sBad.R_true)))
      );
      wrap.appendChild(tbl);

      if (err.id === 'E5') {
        area.appendChild(wrap);
        done();
        return;
      }
      var chartDiv = h('div.cmp-chart');
      wrap.appendChild(chartDiv);
      area.appendChild(wrap);

      var ptsGood = [], ptsBad = [];
      for (var i = 0; i <= 20; i++) {
        var rVal = (i + 1) * 0.15 * (goodCfg.mult * BASE_MID);
        var sg = solveState(Object.assign({}, goodCfg, { Rx: rVal, conn: 'rx' }));
        var sb = solveState(Object.assign({}, badCfg, { Rx: rVal, conn: 'rx' }));
        ptsGood.push([(i + 1) * 0.15, Math.min(1.05, sg.frac)]);
        ptsBad.push([(i + 1) * 0.15, Math.min(1.05, sb.frac)]);
      }
      new ML.Chart(chartDiv, { x: [0, 3], y: [0, 1.08], xLabel: 'Rx / R中', yLabel: '偏转比例 I/Ig', height: 200 })
        .set([
          { pts: ptsGood, connect: true, color: '#25A870', label: '正确操作偏转曲线' },
          { pts: ptsBad, connect: true, color: '#C7374B', label: '错误操作偏转曲线' }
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
        var s = solveState(cfg);
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '挡位：', h('b', s.rangeLabel)),
          h('div.readout-item', '偏转比例：', h('b', (s.frac * 100).toFixed(1) + '%')),
          h('div.readout-item', '测得阻值：', h('b', fmtOhm(s.R_read))),
          h('div.readout-item', '真实阻值：', h('b', fmtOhm(s.R_true)))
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
          var wrap = h('div.diag', h('h2.diag-h', 'A. 错误操作实验室（实时欧姆表求解对比）'));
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
            title: '练·真题（多用电表原理、读数、二极管与黑箱专题）',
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
