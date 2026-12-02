/* E09 scene.js — 实验：探究影响感应电流方向的因素（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: { benchTab: 'calib', calibrated: false, protectR: 20000, polarity: 'N', winding: 'cw', z: -0.14 },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }

  var R_COIL_TOTAL = 1000; // 线圈+限流总电阻 (Ω)，使快速插拔峰值约 ±143 μA，适配 ±300 μA 灵敏电流计
  var I_FULL_UA = 300;     // 灵敏电流计满偏 300 μA
  var R_GALVO = 100;       // 表头内阻 100 Ω
  var E_CELL = 1.5;        // 试触干电池电动势 1.5 V

  function calcLenz(z, v, polarity, winding) {
    var res = ML.em.lenzStep({ z: z, v: v, polarity: polarity, N: 200, Rcoil: R_COIL_TOTAL });
    var wSign = winding === 'ccw' ? -1 : 1;
    var i_uA = res.I * 1e6 * wSign;
    var bOrig = polarity === 'N' ? '向下 ↓' : '向上 ↑';
    var magnitudeRate = Math.sign(res.Phi) * res.dPhidt;
    var dPhiSign = Math.abs(magnitudeRate) < 1e-10 ? 0 : Math.sign(magnitudeRate);
    var phiTrend = dPhiSign > 0 ? '增加 ↑' : (dPhiSign < 0 ? '减少 ↓' : '不变 —');
    var bInd = '无';
    if (dPhiSign > 0) {
      bInd = polarity === 'N' ? '向上 ↑ (与B原相反)' : '向下 ↓ (与B原相反)';
    } else if (dPhiSign < 0) {
      bInd = polarity === 'N' ? '向下 ↓ (与B原相同)' : '向上 ↑ (与B原相同)';
    }
    return {
      Phi: res.Phi, dPhidt: res.dPhidt, emf: res.emf, I_uA: i_uA,
      frac: i_uA / I_FULL_UA, bOrig: bOrig, phiTrend: phiTrend, bInd: bInd, dPhiSign: dPhiSign
    };
  }

  function calcCalib(protectR, side) {
    var rTotal = protectR + R_GALVO;
    var i_uA = (E_CELL / rTotal) * 1e6;
    var sign = side === 'left' ? -1 : 1; // 约定：左(+)流入左偏(-)，右(−)流入右偏(+)
    return {
      i_uA: i_uA * sign,
      abs_uA: i_uA,
      overload: i_uA > I_FULL_UA,
      frac: Math.max(-1.05, Math.min(1.05, (i_uA * sign) / I_FULL_UA))
    };
  }

  function createChart(container, opts) {
    var yTitle = opts.yLabel || '';
    var o = Object.assign({}, opts, { yLabel: '' });
    var ch = new ML.Chart(container, o);
    var origDraw = ch._draw.bind(ch);
    ch._draw = function (ctx, w, hh) {
      origDraw(ctx, w, hh);
      if (yTitle) {
        D.text(ctx, yTitle, ch.pad.l - 6, ch.pad.t - 10, { align: 'right', size: 11.5, weight: 600, color: '#10233F' });
      }
    };
    return ch;
  }

  var bench = null;

  /* =====================================================================
   *  ② 做·实验（三步实验台：试触定标 / 条形磁铁 / 原副线圈互感）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    var sb = S.bench || {};
    this.b = {
      benchTab: sb.benchTab || 'calib',
      calibrated: !!sb.calibrated,
      protectR: sb.protectR != null ? sb.protectR : 20000,
      polarity: sb.polarity || 'N',
      winding: sb.winding || 'cw',
      z: sb.z != null ? sb.z : -0.14,
      v: 0,
      calibSide: null,
      calibTimer: 0,
      swClosed: false,
      rheoPos: 0.5,
      mutualPulse: 0,
      mutualLabel: '未触发操作'
    };
    this.peak = null;
    this.dragTimer = null;
    this.animMode = null; // 'insert' | 'pull' | null
    this.rafId = null;
    this.lastTs = 0;
    this.wavePts = [];
    this.waveT = 0;
    this.dragTarget = null;
    this.lastDragY = 0;

    // 顶栏（全部按钮 >= 44px）
    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));

    this.subTabs = h('div.seg',
      h('button.chip', { type: 'button', data: { t: 'calib' }, onclick: function () { self.setBenchTab('calib'); } }, '1.试触定标'),
      h('button.chip', { type: 'button', data: { t: 'magnet' }, onclick: function () { self.setBenchTab('magnet'); } }, '2.条形磁铁'),
      h('button.chip', { type: 'button', data: { t: 'mutual' }, onclick: function () { self.setBenchTab('mutual'); } }, '3.原副线圈'));

    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置实验台');
    var topBar = h('div.bench-top', this.modeChips, this.subTabs, h('div.spacer'), this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    this.chartHead = h('div.bench-chart-head', h('span', '感应电流波形（横轴累计各次操作时间）'));
    this.chartMount = h('div');
    this.chartBox.append(this.chartHead, this.chartMount);
    this.chart = createChart(this.chartMount, { x: [0, 5], y: [-320, 320], xLabel: 't / s', yLabel: 'I / μA', height: 160 });

    this.side = h('aside.bench-side');
    var leftCol = h('div.bench-left', this.stageWrap, this.chartBox);
    this.benchEl = h('div.bench', topBar, this.bannerEl, h('div.bench-row', leftCol, this.side));
    el.appendChild(this.benchEl);

    this.stage = new ML.stage.Stage(this.stageWrap, { layers: ['bg', 'fg'] });
    this.stage.on('bg', function (ctx, w, hh) { self.drawBg(ctx, w, hh); });
    this.stage.on('fg', function (ctx, w, hh) { self.drawFg(ctx, w, hh); });
    this.mag = new ML.stage.Magnifier(this.stageWrap, { zoom: 3, size: 144 });
    this.bindPointer();
    this.setMode(this.mode, true);
    this.setBenchTab(this.b.benchTab, true);
    this.renderSide();
    this.updateAll();
  }

  Bench.prototype.saveBench = function () {
    ML.store.set({
      bench: {
        benchTab: this.b.benchTab,
        calibrated: this.b.calibrated,
        protectR: this.b.protectR,
        polarity: this.b.polarity,
        winding: this.b.winding,
        z: this.b.z
      }
    });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：先试触定标，再探索磁铁与互感' : '自由模式：可任意切换参数，实时观察误差与提示');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setBenchTab = function (t, silent) {
    this.stopAnim();
    if (this.b.benchTab !== t) { this.wavePts = []; this.waveT = 0; this.peak = null; this.setBanner(null); }
    this.b.benchTab = t;
    this.b.v = 0;
    this.b.mutualPulse = 0;
    this.b.calibSide = null;
    ML.$$('.chip', this.subTabs).forEach(function (c) { c.classList.toggle('on', c.dataset.t === t); });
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
    this.stopAnim();
    this.peak = null;
    this.setBenchTab('calib', true);
    this.b.calibrated = false;
    this.b.protectR = 20000;
    this.b.polarity = 'N';
    this.b.winding = 'cw';
    this.b.z = -0.14;
    this.b.v = 0;
    this.b.calibSide = null;
    this.b.swClosed = false;
    this.b.rheoPos = 0.5;
    this.b.mutualPulse = 0;
    this.b.mutualLabel = '未触发操作';
    this.wavePts = [];
    this.waveT = 0;
    this.setBanner(null);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已重置实验台', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    this.stopAnim();
    if (cfg.benchTab) this.setBenchTab(cfg.benchTab, true);
    this.peak = null;
    if (cfg.calibrated != null) this.b.calibrated = !!cfg.calibrated;
    if (cfg.protectR != null) this.b.protectR = cfg.protectR;
    if (cfg.polarity) this.b.polarity = cfg.polarity;
    if (cfg.winding) this.b.winding = cfg.winding;
    ML.$$('.chip', this.subTabs).forEach(function (c) { c.classList.toggle('on', c.dataset.t === this.b.benchTab); }, this);
    if (cfg.benchTab === 'calib' && cfg.calibSide) {
      this.triggerCalib(cfg.calibSide);
    } else if (cfg.benchTab === 'magnet') {
      if (cfg.action === 'insert') { this.b.z = -0.14; this.triggerMagnet('insert'); }
      else if (cfg.action === 'pull') { this.b.z = 0; this.triggerMagnet('pull'); }
      else { this.b.z = 0; this.b.v = 0; }
    }
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.stopAnim = function () {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.animMode = null;
    clearTimeout(this.dragTimer);
    this.dragTarget = null;
  };

  Bench.prototype.startLoop = function () {
    var self = this;
    if (this.rafId) return;
    this.lastTs = performance.now();
    function tick(ts) {
      var dt = Math.min(0.05, Math.max(0.004, (ts - self.lastTs) / 1000));
      self.lastTs = ts;
      var keepGoing = false;
      if (self.b.benchTab === 'calib' && self.b.calibTimer > 0) {
        self.b.calibTimer -= dt;
        if (self.b.calibTimer <= 0) { self.b.calibTimer = 0; self.b.calibSide = null; }
        else keepGoing = true;
      }
      if (self.b.benchTab === 'magnet' && self.animMode) {
        if (self.animMode === 'insert') {
          self.b.v = 0.45;
          self.b.z += self.b.v * dt;
          if (self.b.z >= 0) { self.b.z = 0; self.b.v = 0; self.animMode = null; }
          else keepGoing = true;
        } else if (self.animMode === 'pull') {
          self.b.v = -0.45;
          self.b.z += self.b.v * dt;
          if (self.b.z <= -0.14) { self.b.z = -0.14; self.b.v = 0; self.animMode = null; }
          else keepGoing = true;
        }
        self.pushWave(calcLenz(self.b.z, self.b.v, self.b.polarity, self.b.winding).I_uA, dt);
      }
      if (self.b.benchTab === 'mutual' && self.b.mutualPulse !== 0) {
        self.b.mutualPulse *= Math.exp(-dt * 4.2);
        if (Math.abs(self.b.mutualPulse) <= 1.5) self.b.mutualPulse = 0;
        else keepGoing = true;
        self.pushWave(self.b.mutualPulse, dt);
      }
      self.updateAll();
      if (keepGoing) self.rafId = requestAnimationFrame(tick);
      else { self.rafId = null; self.saveBench(); self.renderSide(); }
    }
    this.rafId = requestAnimationFrame(tick);
  };

  Bench.prototype.pushWave = function (val, dt) {
    if (this.b.benchTab === 'magnet' && (!this.peak || Math.abs(val) > Math.abs(this.peak.I_uA))) {
      this.peak = calcLenz(this.b.z, this.b.v, this.b.polarity, this.b.winding);
    }
    this.waveT += dt;
    this.wavePts.push([this.waveT, val]);
    if (this.wavePts.length > 120) this.wavePts.shift();
  };

  Bench.prototype.triggerCalib = function (side) {
    this.b.calibSide = side;
    this.b.calibTimer = 1.2;
    var res = calcCalib(this.b.protectR, side);
    if (res.overload) {
      ML.toast('危险！未串保护电阻，电流达 ' + (res.abs_uA / 1000).toFixed(1) + ' mA（满偏 50 倍）打表！', 'err');
      this.setBanner('⚠️ 未串联 20 kΩ 保护电阻，电流超量程 50 倍，表头已过载打表！', 'err');
    } else {
      this.b.calibrated = true;
      this.setBanner('✅ 已完成试触定标：电流从' + (side === 'left' ? '左(+)' : '右(−)') + '端流入 → 指针向' + (side === 'left' ? '左' : '右') + '偏转。', 'ok');
      this.saveBench();
    }
    this.renderSide();
    this.startLoop();
  };

  Bench.prototype.triggerMagnet = function (action) {
    if (this.mode === 'guided' && !this.b.calibrated) {
      ML.toast('引导提示：建议先在「1.试触定标」确定 G 表偏转方向！', 'warn');
    }
    this.stopAnim();
    if (action === 'insert') {
      if (this.b.z >= 0) { ML.toast('磁铁已插入，可先拔出再比较。'); return; }
      this.peak = null;
      this.b.v = 0.45;
      this.animMode = 'insert';
      this.startLoop();
    } else if (action === 'pull') {
      if (this.b.z <= -0.14) { ML.toast('磁铁已拔出，可先插入线圈。'); return; }
      this.peak = null;
      this.b.v = -0.45;
      this.animMode = 'pull';
      this.startLoop();
    } else {
      this.b.v = 0;
      this.pushWave(0, 0.05);
      this.updateAll();
      this.renderSide();
    }
  };

  Bench.prototype.triggerMutual = function (op) {
    var b = this.b;
    // 3 V 原边的稳态电流；用一阶过渡示意磁通改变时的次级脉冲。
    function primaryCurrent() { return b.swClosed ? 3 / (15 + 50 * b.rheoPos) : 0; }
    var before = primaryCurrent();
    if (op === 'close' || op === 'open') {
      var closed = op === 'close';
      if (b.swClosed === closed) { ML.toast(closed ? '开关已闭合' : '开关已断开'); return; }
      b.swClosed = closed;
      b.mutualLabel = closed ? '闭合：原电流增大' : '断开：原电流减小';
    } else if (op === 'rheoDec' || op === 'rheoInc') {
      if (!b.swClosed) { ML.toast('先闭合开关，再移动滑片。', 'warn'); return; }
      var next = Math.max(0.1, Math.min(0.95, b.rheoPos + (op === 'rheoDec' ? -0.35 : 0.35)));
      if (next === b.rheoPos) { ML.toast('滑片已到端点，阻值未变。'); return; }
      b.rheoPos = next;
      b.mutualLabel = op === 'rheoDec' ? '阻值减小：原电流增大' : '阻值增大：原电流减小';
    } else {
      ML.toast('保持原电流不变，观察瞬态电流衰减至零。');
      return;
    }
    var wSign = b.winding === 'ccw' ? -1 : 1;
    b.mutualPulse -= 1600 * wSign * (primaryCurrent() - before);
    this.pushWave(this.b.mutualPulse, 0.04);
    this.renderSide();
    this.updateAll();
    if (Math.abs(this.b.mutualPulse) > 0) this.startLoop();
  };

  Bench.prototype.updateAll = function () {
    this.stage.invalidate();
    if (this.liveCurrent && this.liveCurrent.isConnected) this.liveCurrent.textContent = this.b.mutualPulse.toFixed(1) + ' μA';
    if (this.b.benchTab === 'magnet' && this.magnetReadouts) {
      var st = calcLenz(this.b.z, this.b.v, this.b.polarity, this.b.winding);
      var values = [st.bOrig, st.phiTrend, st.I_uA.toFixed(1) + ' μA', this.b.z.toFixed(3) + ' m'];
      this.magnetReadouts.forEach(function (el, i) { el.textContent = values[i]; });
      this.inducedText.textContent = '感应磁场：' + st.bInd;
    }
    var tMax = Math.max(5, this.waveT + 0.2);
    var tMin = Math.max(0, tMax - 5);
    this.chart.opts.x = [tMin, tMax];
    this.chart.opts.y = [-320, 320];
    this.chart.set([{ pts: this.wavePts.length ? this.wavePts : [[0, 0]], connect: true, color: '#1661FF', label: 'I / μA' }]);
  };

  Bench.prototype.renderSide = function () {
    var self = this, b = this.b;
    ML.clear(this.side);
    if (b.benchTab === 'calib') {
      var res = b.calibSide ? calcCalib(b.protectR, b.calibSide) : { abs_uA: 0, overload: false };
      this.side.appendChild(h('div.side-k', '1. 试触定标参数'));
      this.side.appendChild(h('div.side-row',
        h('span.side-l', '保护电阻'),
        h('button.chip' + (b.protectR === 20000 ? '.on' : ''), { type: 'button', onclick: function () { b.protectR = 20000; self.setBanner(null); self.saveBench(); self.renderSide(); self.updateAll(); } }, '20 kΩ (安全)'),
        h('button.chip' + (b.protectR === 0 ? '.on' : ''), { type: 'button', onclick: function () { if (self.mode === 'guided') { ML.toast('引导模式禁止无保护直连！切自由模式可体验超程', 'warn'); return; } b.protectR = 0; self.saveBench(); self.renderSide(); self.updateAll(); } }, '0 Ω (危险)')));
      this.side.appendChild(h('div.side-row',
        h('button.btn.primary', { type: 'button', onclick: function () { self.triggerCalib('left'); } }, '试触左(+)柱'),
        h('button.btn.cyan', { type: 'button', onclick: function () { self.triggerCalib('right'); } }, '试触右(−)柱')));
      this.side.appendChild(h('div.readout-box',
        h('div.readout-item', '电池电动势：', h('b', '1.5 V')),
        h('div.readout-item', '保护电阻：', h('b', b.protectR === 20000 ? '20 kΩ' : '0 Ω')),
        h('div.readout-item', '试触电流：', h('b', b.calibSide ? (res.abs_uA > 1000 ? (res.abs_uA / 1000).toFixed(1) + ' mA' : res.abs_uA.toFixed(1) + ' μA') : '0 μA')),
        h('div.readout-item', '定标状态：', h('b', b.calibrated ? '已定标' : '未定标')),
        h('div.readout-err.' + (res.overload ? 'bad' : 'good'), res.overload ? '超程 50 倍打表烧毁！' : (b.calibrated ? '左(+)进→左偏；右(−)进→右偏' : '请点击上方按钮试触定标'))));
    } else if (b.benchTab === 'magnet') {
      var st = calcLenz(b.z, b.v, b.polarity, b.winding);
      this.side.appendChild(h('div.side-k', '2. 条形磁铁与螺线管参数'));
      this.side.appendChild(h('div.side-row',
        h('span.side-l', '磁铁极性'),
        h('button.chip' + (b.polarity === 'N' ? '.on' : ''), { type: 'button', onclick: function () { b.polarity = 'N'; self.saveBench(); self.renderSide(); self.updateAll(); } }, 'N 极朝下'),
        h('button.chip' + (b.polarity === 'S' ? '.on' : ''), { type: 'button', onclick: function () { b.polarity = 'S'; self.saveBench(); self.renderSide(); self.updateAll(); } }, 'S 极朝下')));
      this.side.appendChild(h('div.side-row',
        h('span.side-l', '线圈绕向'),
        h('button.chip' + (b.winding === 'cw' ? '.on' : ''), { type: 'button', onclick: function () { b.winding = 'cw'; self.saveBench(); self.renderSide(); self.updateAll(); } }, '顺时针'),
        h('button.chip' + (b.winding === 'ccw' ? '.on' : ''), { type: 'button', onclick: function () { b.winding = 'ccw'; self.saveBench(); self.renderSide(); self.updateAll(); } }, '逆时针')));
      this.side.appendChild(h('div.side-row',
        h('button.btn.primary', { type: 'button', onclick: function () { self.triggerMagnet('insert'); } }, '快速插入'),
        h('button.btn', { type: 'button', onclick: function () { self.triggerMagnet('still'); } }, '静止不动'),
        h('button.btn.cyan', { type: 'button', onclick: function () { self.triggerMagnet('pull'); } }, '快速拔出')));
      this.side.appendChild(h('div.readout-box',
        h('div.readout-item', '原磁场 B原：', h('b', st.bOrig)),
        h('div.readout-item', '磁通量大小 |Φ|：', h('b', st.phiTrend)),
        h('div.readout-item', '电流计 I：', h('b', st.I_uA.toFixed(1) + ' μA')),
        h('div.readout-item', '磁铁位置：', h('b', 'z = ' + b.z.toFixed(2) + ' m')),
        h('div.readout-err.' + (Math.abs(st.I_uA) > 1 ? 'good' : 'bad'), '感应磁场 B感：' + st.bInd)));
      this.magnetReadouts = this.side.querySelectorAll('.readout-item b');
      this.inducedText = this.side.querySelector('.readout-err');
      if (this.peak && Math.abs(this.peak.I_uA) > 0.1) this.side.appendChild(h('div', '上次运动峰值 ' + this.peak.I_uA.toFixed(1) + ' μA，磁通量大小' + this.peak.phiTrend + '，感应磁场' + this.peak.bInd));
    } else {
      this.side.appendChild(h('div.side-k', '3. 原副线圈互感操作'));
      this.side.appendChild(h('div.side-row',
        h('button.btn.primary', { type: 'button', onclick: function () { self.triggerMutual('close'); } }, '闭合开关 S'),
        h('button.btn.cyan', { type: 'button', onclick: function () { self.triggerMutual('open'); } }, '断开开关 S')));
      this.side.appendChild(h('div.side-row',
        h('button.btn', { type: 'button', onclick: function () { self.triggerMutual('rheoDec'); } }, '滑片左移(R↓)'),
        h('button.btn', { type: 'button', onclick: function () { self.triggerMutual('rheoInc'); } }, '滑片右移(R↑)'),
        h('button.btn', { type: 'button', onclick: function () { self.triggerMutual('still'); } }, '保持静止')));
      this.side.appendChild(h('div.readout-box',
        h('div.readout-item', '开关 S：', h('b', b.swClosed ? '闭合' : '断开')),
        h('div.readout-item', '瞬态电流：', this.liveCurrent = h('b', b.mutualPulse.toFixed(1) + ' μA')),
        h('div.readout-item', '滑变接入：', h('b', (50 * b.rheoPos).toFixed(1) + ' Ω')),
        h('div.readout-err.good', b.mutualLabel)));
    }

    if (this.mode === 'guided') {
      var list = h('ol.steps');
      C.procedure.forEach(function (p, i) {
        var done = (i === 0 && b.calibrated) || (i === 2 && b.benchTab === 'magnet') || (i === 5 && b.benchTab === 'mutual');
        list.appendChild(h('li.' + (done ? 'ok' : (i === 0 && !b.calibrated ? 'cur' : '')),
          h('div.st-t', (i + 1) + '. ' + p.title),
          h('div.st-how', { html: M.tex(p.how) })));
      });
      this.side.appendChild(h('div.side-k', '实验步骤导航'));
      this.side.appendChild(list);
    } else {
      this.side.appendChild(h('div.side-k', '自由模式 · 一键复现典型错误'));
      var tags = h('div.free-tags');
      C.errors.forEach(function (e) {
        tags.appendChild(h('button.tag', { type: 'button', onclick: function () { self.applyConfig(e.config); ML.toast('已复现：' + e.name, 'warn'); } }, e.id + ' ' + e.name.slice(0, 9) + '…'));
      });
      this.side.appendChild(tags);
    }
  };

  Bench.prototype.drawBg = function (ctx, w, hh) {
    D.rr(ctx, 10, 10, w - 20, hh - 20, 14);
    ctx.fillStyle = '#F8FBFF'; ctx.fill();
    ctx.strokeStyle = '#D7E2F0'; ctx.lineWidth = 1.5; ctx.stroke();
  };

  function drawTerminals(ctx, left, right, y) {
    [left, right].forEach(function (x, i) {
      ctx.fillStyle = i ? '#233044' : '#D9383A';
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
      D.text(ctx, i ? '−' : '+', x + 8, y - 3, { size: 12, weight: 700 });
    });
  }

  Bench.prototype.drawFg = function (ctx, w, hh) {
    var b = this.b;
    var gx = w * 0.44, gy = hh * 0.22, gw = 190, gh = 150;
    this.galvoBox = { x: gx, y: gy, w: gw, h: gh };

    if (b.benchTab === 'calib') {
      // 干电池 + 保护电阻 + 灵敏电流计
      var bx = 42, by = hh * 0.36;
      D.rr(ctx, bx, by, 76, 56, 8);
      ctx.fillStyle = '#FFF8EC'; ctx.fill(); ctx.strokeStyle = '#10233F'; ctx.lineWidth = 2; ctx.stroke();
      D.text(ctx, '1.5 V', bx + 38, by + 24, { size: 14, weight: 700, align: 'center', color: '#10233F' });
      D.text(ctx, '+      −', bx + 38, by + 44, { size: 12, weight: 700, align: 'center', color: '#D9383A' });

      var rx = 155, ry = hh * 0.25;
      D.rr(ctx, rx, ry, 92, 34, 6);
      ctx.fillStyle = b.protectR === 0 ? '#FFF4F5' : '#EEF9F4'; ctx.fill();
      ctx.strokeStyle = b.protectR === 0 ? '#C7374B' : '#2E9E5B'; ctx.lineWidth = 2; ctx.stroke();
      D.text(ctx, b.protectR === 0 ? '0 Ω (短路!)' : 'R保 20 kΩ', rx + 46, ry + 21, { size: 12, weight: 700, align: 'center', color: b.protectR === 0 ? '#C7374B' : '#17784F' });

      var cRes = b.calibSide ? calcCalib(b.protectR, b.calibSide) : { frac: 0, overload: false };
      ML.metersView.drawGalvo(ctx, { x: gx + 55, y: gy, w: gw, h: gh, frac: cRes.frac, label: 'G (±300 μA)', stepLabel: 30 });
      this.galvoBox = { x: gx + 55, y: gy, w: gw, h: gh };

      var left = gx + 55 + gw * 0.25, right = gx + 55 + gw * 0.75, ty = gy + gh - 5;
      var tip = b.calibSide === 'right' ? right : left;
      var ret = b.calibSide === 'right' ? left : right;
      ctx.strokeStyle = '#D9383A'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(bx + 20, by); ctx.lineTo(bx + 20, ry + 17); ctx.lineTo(rx, ry + 17);
      ctx.moveTo(rx + 92, ry + 17); ctx.lineTo(rx + 102, ry + 17); ctx.lineTo(rx + 102, ty + 10);
      ctx.lineTo(tip, ty + 10); if (b.calibSide) ctx.lineTo(tip, ty); ctx.stroke();
      ctx.strokeStyle = '#233044';
      ctx.beginPath(); ctx.moveTo(bx + 56, by + 56); ctx.lineTo(bx + 56, ty + 20);
      ctx.lineTo(ret, ty + 20); ctx.lineTo(ret, ty); ctx.stroke();
      drawTerminals(ctx, left, right, ty);

      if (cRes.overload) {
        D.text(ctx, '⚠️ 超量程 50 倍打表！', gx + 150, hh - 24, { size: 13, weight: 700, align: 'center', color: '#C7374B' });
      }
      return;
    }

    if (b.benchTab === 'magnet') {
      // 螺线管位置
      var cx = w * 0.20, cy = hh * 0.56, cw = 104, ch = 84;
      D.rr(ctx, cx - cw / 2, cy - ch / 2, cw, ch, 8);
      ctx.fillStyle = '#FFFFFF'; ctx.fill(); ctx.strokeStyle = '#8E99A6'; ctx.lineWidth = 2; ctx.stroke();
      for (var k = 0; k < 5; k++) {
        var yy = cy - ch / 2 + 12 + k * 15;
        ctx.strokeStyle = '#C87533'; ctx.lineWidth = 3;
        ctx.beginPath();
        if (b.winding === 'cw') {
          ctx.moveTo(cx - cw / 2 - 4, yy - 3); ctx.quadraticCurveTo(cx, yy + 7, cx + cw / 2 + 4, yy + 3);
        } else {
          ctx.moveTo(cx - cw / 2 - 4, yy + 3); ctx.quadraticCurveTo(cx, yy - 7, cx + cw / 2 + 4, yy - 3);
        }
        ctx.stroke();
      }
      D.text(ctx, b.winding === 'cw' ? '顺时针绕向' : '逆时针绕向', cx, cy + ch / 2 + 16, { size: 11.5, weight: 700, align: 'center', color: '#10233F' });

      // 可拖动条形磁铁（z ∈ [-0.14, 0] 映射 y）
      var my = cy - 115 + ((b.z + 0.14) / 0.14) * 95;
      var mw = 36, mh = 76;
      this.magnetBox = { x: cx - mw / 2, y: my, w: mw, h: mh, minY: cy - 115, maxY: cy - 20 };
      var topCol = b.polarity === 'N' ? '#1661FF' : '#D9383A';
      var botCol = b.polarity === 'N' ? '#D9383A' : '#1661FF';
      ctx.fillStyle = topCol; ctx.fillRect(cx - mw / 2, my, mw, mh / 2);
      ctx.fillStyle = botCol; ctx.fillRect(cx - mw / 2, my + mh / 2, mw, mh / 2);
      ctx.strokeStyle = '#10233F'; ctx.lineWidth = 1.6; ctx.strokeRect(cx - mw / 2, my, mw, mh);
      D.text(ctx, b.polarity === 'N' ? 'S' : 'N', cx, my + 22, { size: 13, weight: 700, align: 'center', color: '#FFF' });
      D.text(ctx, b.polarity, cx, my + mh - 14, { size: 13, weight: 700, align: 'center', color: '#FFF' });

      // 导线连到 G 表
      ctx.strokeStyle = '#D9383A'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cx + cw / 2, cy - 26); ctx.lineTo(gx, cy - 26); ctx.lineTo(gx + 40, gy + gh - 12); ctx.stroke();
      ctx.strokeStyle = '#233044'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cx + cw / 2, cy + 26); ctx.lineTo(gx + 145, cy + 26); ctx.lineTo(gx + 145, gy + gh - 12); ctx.stroke();

      var st = calcLenz(b.z, b.v, b.polarity, b.winding);
      ML.metersView.drawGalvo(ctx, { x: gx, y: gy, w: gw, h: gh, frac: st.frac, label: 'G (±300 μA)', stepLabel: 30 });

      // 右侧矢量标注面板
      var vx = gx + gw + 18;
      D.rr(ctx, vx, gy, w - vx - 20, gh, 10);
      ctx.fillStyle = '#FFFFFF'; ctx.fill(); ctx.strokeStyle = '#D7E2F0'; ctx.lineWidth = 1.4; ctx.stroke();
      D.text(ctx, '实时矢量判定', vx + 12, gy + 22, { size: 12.5, weight: 700, color: '#12A9C4' });
      D.text(ctx, 'B原：' + st.bOrig, vx + 12, gy + 50, { size: 12.5, weight: 700, color: '#1661FF' });
      D.text(ctx, '|Φ|：' + st.phiTrend, vx + 12, gy + 76, { size: 12.5, weight: 700, color: '#10233F' });
      D.text(ctx, 'B感：' + (st.dPhiSign === 0 ? '无' : (st.bInd.slice(0, 4))), vx + 12, gy + 102, { size: 12.5, weight: 700, color: '#C7374B' });
      D.text(ctx, 'I = ' + st.I_uA.toFixed(1) + ' μA', vx + 12, gy + 130, { size: 13, weight: 700, color: '#17784F' });
      return;
    }

    // 3. 原副线圈台
    var px = 38, py = hh * 0.28;
    D.rr(ctx, px, py, 54, 40, 6);
    ctx.fillStyle = '#FFF8EC'; ctx.fill(); ctx.strokeStyle = '#10233F'; ctx.lineWidth = 1.8; ctx.stroke();
    D.text(ctx, '3.0V', px + 27, py + 24, { size: 12, weight: 700, align: 'center', color: '#10233F' });

    // 副线圈 B 与原线圈 A
    var ax = w * 0.24, ay = hh * 0.45;
    D.rr(ctx, ax - 48, ay - 40, 96, 80, 8);
    ctx.fillStyle = '#FFFFFF'; ctx.fill(); ctx.strokeStyle = '#10233F'; ctx.lineWidth = 2; ctx.stroke();
    D.rr(ctx, ax - 28, ay - 28, 56, 56, 6);
    ctx.fillStyle = b.swClosed ? '#FFE8CC' : '#FFF3E0'; ctx.fill(); ctx.strokeStyle = '#C87533'; ctx.lineWidth = 2; ctx.stroke();
    D.text(ctx, 'A 内', ax, ay - 2, { size: 12, weight: 700, align: 'center', color: '#C87533' });
    D.text(ctx, 'B 外', ax, ay + 16, { size: 11, weight: 700, align: 'center', color: '#10233F' });

    // 原线圈回路：电源、开关、A 和滑动变阻器串联。
    var top = Math.max(22, py - 15), bottom = Math.max(ay + 57, hh * 0.79);
    var blockX = px + 14, blockW = Math.max(40, ax - blockX - 8);
    var contactX = blockX + blockW * b.rheoPos;
    ctx.strokeStyle = '#C87533'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px + 14, py); ctx.lineTo(px + 14, top); ctx.lineTo(px + 41, top);
    ctx.lineTo(px + 61, b.swClosed ? top : top - 11);
    ctx.moveTo(px + 61, top); ctx.lineTo(ax - 15, top); ctx.lineTo(ax - 15, ay - 28);
    ctx.moveTo(ax - 15, ay + 28); ctx.lineTo(ax - 15, bottom - 19);
    ctx.lineTo(contactX, bottom - 19); ctx.lineTo(contactX, bottom - 5);
    ctx.moveTo(px + 10, py + 40); ctx.lineTo(px + 10, bottom); ctx.lineTo(blockX, bottom); ctx.stroke();
    D.rr(ctx, blockX, bottom - 5, blockW, 10, 2, '#FFF8EC', '#C87533', 1.5);
    D.text(ctx, '▼', contactX, bottom - 4, { size: 10, align: 'center', color: '#C87533' });
    D.text(ctx, 'R = ' + (50 * b.rheoPos).toFixed(1) + ' Ω', blockX + blockW / 2, bottom + 19, { size: 11, align: 'center' });
    D.text(ctx, b.swClosed ? 'S 闭合' : 'S 断开', px + 68, top - 4, { size: 11, color: b.swClosed ? '#17784F' : '#C7374B' });

    // 副线圈与电流计构成独立闭合回路。
    ML.metersView.drawGalvo(ctx, { x: gx + 35, y: gy, w: gw, h: gh, frac: b.mutualPulse / I_FULL_UA, label: 'G (±300 μA)', stepLabel: 30 });
    var gl = gx + 35 + gw * 0.25, gr = gx + 35 + gw * 0.75, gt = gy + gh - 5;
    ctx.strokeStyle = '#1661FF'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(ax + 48, ay - 16); ctx.lineTo(ax + 74, ay - 16);
    ctx.lineTo(ax + 74, gt + 9); ctx.lineTo(gl, gt + 9); ctx.lineTo(gl, gt);
    ctx.moveTo(ax + 48, ay + 16); ctx.lineTo(ax + 61, ay + 16);
    ctx.lineTo(ax + 61, gt + 19); ctx.lineTo(gr, gt + 19); ctx.lineTo(gr, gt); ctx.stroke();
    drawTerminals(ctx, gl, gr, gt);
    this.galvoBox = { x: gx + 35, y: gy, w: gw, h: gh };
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    function getCanvases() { return [self.stage.layer('bg').canvas, self.stage.layer('fg').canvas]; }
    ML.stage.pointer(this.stage.el, {
      down: function (p) {
        if (self.b.benchTab === 'magnet' && self.magnetBox) {
          var mb = self.magnetBox;
          if (p.x >= mb.x - 14 && p.x <= mb.x + mb.w + 14 && p.y >= mb.y - 14 && p.y <= mb.y + mb.h + 14) {
            self.stopAnim();
            self.dragTarget = 'magnet';
            self.lastDragY = p.y; self.lastDragTime = performance.now(); self.peak = null; self.b.v = 0;
            return true;
          }
        }
        if (self.galvoBox) {
          var gb = self.galvoBox;
          if (p.x >= gb.x && p.x <= gb.x + gb.w && p.y >= gb.y && p.y <= gb.y + gb.h) {
            self.dragTarget = 'meter';
            return true;
          }
        }
        return false;
      },
      move: function (p) {
        if (self.dragTarget === 'magnet' && self.magnetBox) {
          var dy = p.y - self.lastDragY;
          self.lastDragY = p.y;
          var span = Math.max(1, self.magnetBox.maxY - self.magnetBox.minY);
          var dz = (dy / span) * 0.14;
          var oldZ = self.b.z, now = performance.now();
          var dt = Math.max(0.004, (now - self.lastDragTime) / 1000);
          self.lastDragTime = now;
          self.b.z = Math.max(-0.14, Math.min(0, oldZ + dz));
          self.b.v = (self.b.z - oldZ) / dt;
          self.pushWave(calcLenz(self.b.z, self.b.v, self.b.polarity, self.b.winding).I_uA, dt);
          clearTimeout(self.dragTimer);
          self.dragTimer = setTimeout(function () {
            self.b.v = 0; self.pushWave(0, 0.08); self.updateAll(); self.renderSide();
          }, 80);
          self.renderSide();
          self.updateAll();
        }
      },
      press: function (p) {
        if (self.dragTarget === 'meter') {
          self.mag.show(getCanvases(), p.x, p.y, self.stage.dpr, '3× 放大读数');
        }
      },
      up: function () {
        self.mag.hide();
        if (self.dragTarget === 'magnet') {
          clearTimeout(self.dragTimer);
          self.b.v = 0; self.pushWave(0, 0.01);
          self.saveBench();
          self.renderSide();
          self.updateAll();
        }
        self.dragTarget = null;
      }
    });
  };

  /* =====================================================================
   *  ③ 诊·误差（四拍“试一试” + 结果反推，全部由物理模型实时计算）
   * ===================================================================== */
  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table');
      var chartDiv = h('div.cmp-chart');

      if (err.id === 'E5') {
        var sGood = calcCalib(20000, 'left');
        var sBad = calcCalib(0, 'left');
        tbl.appendChild(h('tr', h('th', '对比组'), h('th', '保护电阻'), h('th', '试触电流'), h('th', '量程比'), h('th', '表头状态')));
        tbl.appendChild(h('tr', h('td', '正确操作'), h('td', '20 kΩ'), h('td', sGood.abs_uA.toFixed(1) + ' μA'), h('td', '0.25 Ig'), h('td', '安全偏转')));
        tbl.appendChild(h('tr.hl', h('td', '错误操作'), h('td', '0 Ω'), h('td', (sBad.abs_uA / 1000).toFixed(1) + ' mA'), h('td', '50.0 Ig'), h('td', '超程打表烧毁')));
        wrap.appendChild(tbl);
        wrap.appendChild(chartDiv);
        area.appendChild(wrap);
        createChart(chartDiv, { x: [0, 22], y: [0, 16], xLabel: '保护电阻 R保 / kΩ', yLabel: 'I / mA', height: 195 })
          .set([{
            pts: [[0, sBad.abs_uA / 1000], [1, 1.5 / 1.1], [5, 1.5 / 5.1], [10, 1.5 / 10.1], [15, 1.5 / 15.1], [20, sGood.abs_uA / 1000]],
            color: '#C7374B', label: 'I = E / (R保 + Rg)'
          }]);
      } else {
        var ptsGood = [], ptsBad = [];
        var isPull = err.id === 'E3', isStill = err.id === 'E4', isCcw = err.id === 'E2';
        for (var k = 0; k <= 20; k++) {
          var zv = -0.14 + (k / 20) * 0.14;
          var gRes = calcLenz(zv, 0.45, 'N', 'cw');
          var bRes = isStill ? calcLenz(zv, 0, 'N', 'cw') : (isPull ? calcLenz(zv, -0.45, 'N', 'cw') : calcLenz(zv, 0.45, 'N', isCcw ? 'ccw' : 'cw'));
          ptsGood.push([zv, gRes.I_uA]);
          ptsBad.push([zv, bRes.I_uA]);
        }
        var sampleG = calcLenz(-0.04, 0.45, 'N', 'cw');
        var sampleB = isStill ? calcLenz(0, 0, 'N', 'cw') : (isPull ? calcLenz(-0.04, -0.45, 'N', 'cw') : calcLenz(-0.04, 0.45, 'N', isCcw ? 'ccw' : 'cw'));

        tbl.appendChild(h('tr', h('th', '对比组'), h('th', '操作状态'), h('th', 'Φ 变化'), h('th', 'B感方向'), h('th', '电流 I (z=-0.04m)')));
        tbl.appendChild(h('tr', h('td', '正确参考'), h('td', 'N极插入(已定标/顺时针)'), h('td', sampleG.phiTrend), h('td', sampleG.bInd), h('td', sampleG.I_uA.toFixed(1) + ' μA')));
        tbl.appendChild(h('tr.hl', h('td', '当前状态'), h('td', err.name.slice(0, 12)), h('td', sampleB.phiTrend), h('td', sampleB.bInd), h('td', sampleB.I_uA.toFixed(1) + ' μA')));
        wrap.appendChild(tbl);
        wrap.appendChild(chartDiv);
        area.appendChild(wrap);
        createChart(chartDiv, { x: [-0.14, 0], y: [-180, 180], xLabel: '磁铁位置 z / m', yLabel: 'I / μA', height: 195 })
          .set([
            { pts: ptsGood, color: '#25A870', label: '正确参考 I(z)' },
            { pts: ptsBad, color: '#C7374B', label: '对比操作 I(z)' }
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
      if (c.replay === 'E5') {
        var s = calcCalib(0, 'left');
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '电池电动势：', h('b', '1.5 V')),
          h('div.readout-item', '保护电阻：', h('b', '0 Ω（未接）')),
          h('div.readout-item', '试触电流：', h('b', (s.abs_uA / 1000).toFixed(1) + ' mA')),
          h('div.readout-item', '满偏电流：', h('b', '300 μA'))));
      } else if (c.replay && ERR[c.replay]) {
        var cfg = ERR[c.replay].config;
        var st = calcLenz(-0.04, cfg.action === 'pull' ? -0.45 : 0.45, cfg.polarity || 'N', cfg.winding || 'cw');
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '原磁场 B原：', h('b', st.bOrig)),
          h('div.readout-item', '磁通量大小 |Φ|：', h('b', st.phiTrend)),
          h('div.readout-item', '感应磁场 B感：', h('b', st.bInd)),
          h('div.readout-item', '指针示数 I：', h('b', st.I_uA.toFixed(1) + ' μA'))));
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
          var wrap = h('div.diag', h('h2.diag-h', 'A. 错误操作实验室（物理模型实时对比）'));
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
            title: '练·真题（探究影响感应电流方向的因素专题）',
            onReplay: function (errId) { tryAdapter.replay(errId); }
          });
        }
      }
    ]
  });

  ML.bus.on('tab', function (id) {
    if (bench) {
      if (id !== 'bench') {
        bench.stopAnim();
        bench.b.v = 0; bench.b.mutualPulse = 0; bench.b.calibSide = null;
        bench.renderSide();
        if (bench.mag) bench.mag.hide();
      } else if (bench.stage) {
        bench.stage.resize();
        bench.updateAll();
      }
    }
  });

  shell.go(S.tab || 'learn');
})(window.ML);
