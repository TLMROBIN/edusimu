/* E10 scene.js — 实验：探究变压器原副线圈电压与匝数的关系（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: { isAC: true, U1: 6, n1: 400, n2: 800, core: 'closed', ideal: false, meterMode: 'acv', closed: false },
    records: [],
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

  var TAPS = [100, 200, 400, 800, 1600];
  var VOLTAGES = [4, 6, 8, 10, 16];

  function solveTransformer(cfg) {
    if (!cfg.closed) {
      return { U1: 0, U2: 0, U2_disp: 0, U2_ideal: 0, k: 0, overload: cfg.U1 > 12, reason: '电源开关断开' };
    }
    var res = ML.em.transformer({
      U1: cfg.U1,
      n1: cfg.n1,
      n2: cfg.n2,
      isAC: cfg.isAC,
      core: cfg.core,
      ideal: cfg.ideal
    });
    var u2Disp = (cfg.isAC && cfg.meterMode === 'dcv') ? 0 : res.U2;
    return {
      U1: cfg.U1,
      U2: res.U2,
      U2_disp: u2Disp,
      U2_ideal: res.U2_ideal,
      k: res.k,
      overload: cfg.U1 > 12,
      reason: res.reason || ''
    };
  }

  function pickMeterRange(u) {
    if (u <= 2.5) return { max: 2.5, label: 'ACV 2.5V' };
    if (u <= 10) return { max: 10, label: 'ACV 10V' };
    if (u <= 50) return { max: 50, label: 'ACV 50V' };
    return { max: 250, label: 'ACV 250V' };
  }

  var bench = null;

  /* =====================================================================
   *  ② 做·实验（2.5D 可拆变压器实验台 + 多用电表 + 实时 U2/U1–n2/n1 图像）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    this.phase = 0;
    var sb = S.bench || {};
    this.b = {
      isAC: sb.isAC !== false,
      U1: sb.U1 != null ? sb.U1 : 6,
      n1: sb.n1 != null ? sb.n1 : 400,
      n2: sb.n2 != null ? sb.n2 : 800,
      core: sb.core || 'closed',
      ideal: !!sb.ideal,
      meterMode: sb.meterMode || 'acv',
      closed: !!sb.closed
    };
    this.records = Array.isArray(S.records) ? S.records.slice(0, 12) : [];
    this.dragTarget = null;

    this.badControlFlag = false;

    // 顶栏（全部按钮/芯片 >= 44px）
    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));
    this.swBtn = h('button.btn', { type: 'button', onclick: function () { self.toggleSwitch(); } }, '电源：断开');
    this.recBtn = h('button.btn.cyan', { type: 'button', onclick: function () { self.recordPoint(); } }, '记录本组数据');
    this.clrBtn = h('button.btn', { type: 'button', onclick: function () { self.clearRecords(); } }, '清空数据');
    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置实验台');
    var topBar = h('div.bench-top', this.modeChips, this.swBtn, this.recBtn, this.clrBtn, h('div.spacer'), this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    this.chartHead = h('div.bench-chart-head',
      h('span', 'U₂/U₁ – n₂/n₁ 关系图像（绿线为理想斜率 1）'),
      h('span', { style: 'font-weight:400;color:#4A5B73' }, '按住多用电表可放大读数'));
    this.chartMount = h('div');
    this.chartBox.append(this.chartHead, this.chartMount);
    this.chart = new ML.Chart(this.chartMount, { x: [0, 4.2], y: [0, 4.8], xLabel: '匝数比 n₂/n₁', yLabel: '电压比 U₂/U₁', height: 148 });

    this.side = h('aside.bench-side');
    var leftCol = h('div.bench-left', this.stageWrap, this.chartBox);
    this.benchEl = h('div.bench', topBar, this.bannerEl, h('div.bench-row', leftCol, this.side));
    el.appendChild(this.benchEl);

    this.stage = new ML.stage.Stage(this.stageWrap, { layers: ['bg', 'fg'] });
    this.stage.on('bg', function (ctx, w, hh) { self.drawBg(ctx, w, hh); });
    this.stage.on('fg', function (ctx, w, hh) { self.drawFg(ctx, w, hh); });
    this.mag = new ML.stage.Magnifier(this.stageWrap, { zoom: 3, size: 146 });
    this.loop = new ML.stage.Loop(function (dt) {
      if (self.b.closed && self.b.isAC) {
        self.phase = (self.phase + dt * 4.5) % (Math.PI * 2);
        self.stage.invalidate();
      }
    });
    this.bindPointer();
    this.setMode(this.mode, true);
    this.renderSide();
    this.updateAll();

  }

  Bench.prototype.saveBench = function () {
    ML.store.set({
      bench: {
        isAC: this.b.isAC, U1: this.b.U1, n1: this.b.n1, n2: this.b.n2,
        core: this.b.core, ideal: this.b.ideal, meterMode: this.b.meterMode, closed: this.b.closed
      },
      records: this.records
    });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.badControlFlag = false;
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：改接线圈或铁芯前会提醒断电与安全电压' : '自由模式：任意配置，实时计算漏磁与误差并标出纠错标签');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.reset = function () {
    this.b = { isAC: true, U1: 6, n1: 400, n2: 800, core: 'closed', ideal: false, meterMode: 'acv', closed: false };
    this.records = []; this.badControlFlag = false;
    this.setBanner(null);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已重置实验台并断开电源', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    this.b.isAC = cfg.isAC !== false;
    this.b.U1 = cfg.U1 != null ? cfg.U1 : 6;
    this.b.n1 = cfg.n1 != null ? cfg.n1 : 400;
    this.b.n2 = cfg.n2 != null ? cfg.n2 : 800;
    this.b.core = cfg.core || 'closed';
    this.b.ideal = !!cfg.ideal;
    this.b.meterMode = cfg.meterMode || 'acv';
    this.b.closed = cfg.closed !== false;
    this.badControlFlag = !!cfg.badControl;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setParam = function (key, val) {
    if (this.mode === 'guided' && this.b.closed && (key === 'n1' || key === 'n2' || key === 'core' || key === 'meterMode')) {
      ML.toast('带电拆装线圈、铁芯或切换电表挡位存在安全风险，请先断开电源开关！', 'warn');
      return;
    }
    if (this.mode === 'guided' && key === 'U1' && val > 12) {
      ML.toast('本实验规定原线圈电压不超过 12 V！（可切自由模式观察超限警示）', 'warn');
      return;
    }
    if (this.mode === 'guided' && key === 'isAC' && val === false) {
      ML.toast('变压器必须接低压交流电源，直流电无法变压！（可切自由模式体验）', 'warn');
      return;
    }
    if (this.mode === 'guided' && key === 'meterMode' && val === 'dcv') {
      ML.toast('测量副线圈交流输出须使用交流电压挡（ACV）！（可切自由模式体验）', 'warn');
      return;
    }
    this.b[key] = val;
    var last = this.records[this.records.length - 1];
    this.badControlFlag = !!last && last.n1 !== this.b.n1 && last.n2 !== this.b.n2;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.toggleSwitch = function () {
    this.b.closed = !this.b.closed;
    if (this.b.closed && this.b.isAC) {
      this.loop.start();
    } else {
      this.loop.stop();
    }
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.recordPoint = function () {
    if (!this.b.closed) {
      ML.toast('请先闭合电源开关，再记录实验数据！', 'warn');
      return;
    }
    var sol = solveTransformer(this.b);
    var rec = {
      n1: this.b.n1,
      n2: this.b.n2,
      U1: this.b.U1,
      U2: Number(sol.U2_disp.toFixed(2)),
      ratioN: Number((this.b.n2 / this.b.n1).toFixed(3)),
      ratioU: Number((sol.U2_disp / this.b.U1).toFixed(3)),
      core: this.b.core,
      isAC: this.b.isAC
    };
    rec.ideal = this.b.ideal; rec.meterMode = this.b.meterMode;
    if (this.records.some(function (r) {
      return r.n1 === rec.n1 && r.n2 === rec.n2 && r.U1 === rec.U1 && r.core === rec.core &&
        r.isAC === rec.isAC && r.ideal === rec.ideal && r.meterMode === rec.meterMode;
    })) { ML.toast('已记录这组条件，请改变匝数后再记录。'); return; }
    this.records.push(rec);
    if (this.records.length > 12) this.records.shift();
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已记录第 ' + this.records.length + ' 组：n₂/n₁ = ' + rec.ratioN + '，U₂/U₁ = ' + rec.ratioU, 'ok');
  };

  Bench.prototype.clearRecords = function () {
    this.records = []; this.badControlFlag = false;
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已清空实验记录', 'ok');
  };

  Bench.prototype.detectErrors = function () {
    var b = this.b, tags = [];
    if (!b.isAC) tags.push('E1');
    if (!b.ideal && b.core !== 'closed') tags.push('E2');
    if (b.isAC && b.meterMode === 'dcv') tags.push('E3');
    if (b.U1 > 12) tags.push('E4');
    if (this.badControlFlag) tags.push('E5');
    return tags;
  };

  Bench.prototype.updateAll = function () {
    var sol = solveTransformer(this.b);
    this.lastSol = sol;
    if (this.b.closed && this.b.isAC && !this.el.hidden) this.loop.start(); else this.loop.stop();
    this.swBtn.textContent = this.b.closed ? '电源：闭合' : '电源：断开';
    this.swBtn.classList.toggle('primary', this.b.closed);

    if (this.b.U1 > 12) {
      this.setBanner('<span><b>安全警示：</b>输入电压 ' + this.b.U1 + ' V 已超过 本实验原边 12 V 的上限！副线圈输出 ' + sol.U2.toFixed(2) + ' V，请立即降至 12 V 以下。</span>', 'err');
    } else if (this.mode === 'free') {
      var errs = this.detectErrors();
      if (errs.length) {
        this.setBanner('<span><b>当前实验存在异常：</b>' + errs.map(function (id) { return ERR[id].name; }).join('、') + '（点击右侧标签可“试一试”对比）</span>', '');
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
    var b = this.b;
    var u2Str = b.closed ? sol.U2_disp.toFixed(2) + ' V' : '0.00 V';
    var u2IdStr = b.closed ? sol.U2_ideal.toFixed(2) + ' V' : '—';
    var kStr = b.closed ? (b.isAC ? sol.k.toFixed(2) : '0.00 (直流)') : '—';
    var statusText = !b.closed ? '待通电' : (!b.isAC ? '直流稳态 (U₂=0)' : (b.meterMode === 'dcv' ? '误用直流挡 (表针不偏)' : (b.ideal ? '理想模型，忽略漏磁 (k=1)' : (b.core === 'closed' ? '闭合铁芯 (k=0.96)' : '漏磁使输出偏小'))));
    var isGood = b.closed && b.isAC && b.meterMode === 'acv' && b.core === 'closed' && b.U1 <= 12;

    ML.clear(this.readoutEl);
    this.readoutEl.append(
      h('div.readout-item', '原线圈 U₁：', h('b', sol.U1.toFixed(1) + ' V')),
      h('div.readout-item', '多用电表 U₂：', h('b', u2Str)),
      h('div.readout-item', '理想理论 U₂：', h('b', u2IdStr)),
      h('div.readout-item', '耦合系数 k：', h('b', kStr)),
      h('div.readout-err' + (b.closed ? (isGood ? '.good' : '.bad') : ''), '状态：' + statusText)
    );
  };

  Bench.prototype.updateChart = function () {
    var b = this.b;
    var maxR = Math.max(4.2, b.n2 / b.n1 * 1.15);
    var recPts = this.records.map(function (r) { return [r.ratioN, r.ratioU]; });
    recPts.forEach(function (pt) {
      if (pt[0] > maxR) maxR = pt[0] * 1.1;
      if (pt[1] > maxR) maxR = pt[1] * 1.1;
    });
    this.chart.opts.x = [0, maxR];
    var maxY = Math.max(4.8, maxR * 1.15);
    if (maxY > 4.9 && (maxY - Math.floor(maxY)) < 0.55) maxY = Math.floor(maxY) + 0.65;
    this.chart.opts.y = [0, maxY];

    var idealLine = [[0, 0], [maxR * 0.95, maxR * 0.95]];
    var series = [
      { pts: idealLine, connect: true, color: '#25A870', label: '理想斜率 1 (U₂/U₁=n₂/n₁)' }
    ];
    if (recPts.length > 0) {
      series.push({ pts: recPts, color: '#1661FF', label: '实测记录点 (' + recPts.length + ' 组)' });
    }
    if (b.closed) {
      var sol = this.lastSol || solveTransformer(b);
      series.push({ pts: [[b.n2 / b.n1, sol.U2_disp / b.U1]], color: '#C7374B', label: '当前工作点' });
    }
    this.chart.set(series);
  };

  Bench.prototype.renderSide = function () {
    var self = this, b = this.b;
    ML.clear(this.side);
    this.readoutEl = h('div.readout-box');
    this.side.appendChild(this.readoutEl);

    function chipRow(label, items, cur, key) {
      var row = h('div.side-row', h('span.side-l', label));
      items.forEach(function (it) {
        row.appendChild(h('button.chip' + (cur === it.v ? '.on' : ''), {
          type: 'button', onclick: function () { self.setParam(key, it.v); }
        }, it.t));
      });
      self.side.appendChild(row);
    }

    this.side.appendChild(h('div.side-k', '电源与线圈抽头配置'));
    chipRow('电源类型', [{ v: true, t: '低压交流' }, { v: false, t: '稳压直流' }], b.isAC, 'isAC');
    chipRow('电压 U₁', VOLTAGES.map(function (v) { return { v: v, t: v + 'V' }; }), b.U1, 'U1');
    chipRow('原线圈 n₁', TAPS.map(function (n) { return { v: n, t: String(n) }; }), b.n1, 'n1');
    chipRow('副线圈 n₂', TAPS.map(function (n) { return { v: n, t: String(n) }; }), b.n2, 'n2');

    this.side.appendChild(h('div.side-k', '铁芯、模型与电表挡位'));
    chipRow('可拆铁芯', [{ v: 'closed', t: '闭合' }, { v: 'loose', t: '松动' }, { v: 'none', t: '拔出' }], b.core, 'core');
    chipRow('物理模型', [{ v: false, t: '真实(漏磁)' }, { v: true, t: '理想(k=1)' }], b.ideal, 'ideal');
    chipRow('电表挡位', [{ v: 'acv', t: '交流 ACV' }, { v: 'dcv', t: '直流 DCV' }], b.meterMode, 'meterMode');

    if (this.records.length > 0) {
      this.side.appendChild(h('div.side-k', '已记录数据（' + this.records.length + ' 组）'));
      var tbl = h('table.rec-table', h('tr', h('th', 'n₁'), h('th', 'n₂'), h('th', 'U₁/V'), h('th', 'U₂/V'), h('th', 'n₂/n₁'), h('th', 'U₂/U₁'), h('th', '条件')));
      this.records.slice(-5).forEach(function (r) {
        tbl.appendChild(h('tr',
          h('td', String(r.n1)), h('td', String(r.n2)),
          h('td', r.U1.toFixed(1)), h('td', r.U2.toFixed(2)),
          h('td', r.ratioN.toFixed(2)), h('td', r.ratioU.toFixed(2)),
          h('td', r.meterMode == null ? '历史记录' : (!r.isAC ? '直流稳态' : (r.meterMode === 'dcv' ? '直流挡' : (r.ideal ? '理想' : { closed: '闭合铁芯', loose: '有气隙', none: '无芯' }[r.core]))))
        ));
      });
      this.side.appendChild(tbl);
    }

    if (this.mode === 'guided') {
      this.side.appendChild(h('div.side-k', '引导操作步骤'));
      var ratios = this.records.filter(function (r) { return r.isAC && r.core === 'closed' && r.meterMode === 'acv' && r.ideal === b.ideal; }).map(function (r) { return r.ratioN; });
      var curStep = !b.isAC || b.U1 > 12 ? 0 : b.core !== 'closed' ? 1 : b.meterMode !== 'acv' ? 2 :
        !b.closed ? 3 : new Set(ratios).size < 2 ? 4 : 6;
      var ol = h('ol.steps');
      C.procedure.forEach(function (p, i) {
        ol.appendChild(h('li' + (i < curStep ? '.ok' : (i === curStep ? '.cur' : '')),
          h('div.st-t', (i + 1) + '. ' + p.title),
          h('div.st-how', p.how)));
      });
      this.side.appendChild(ol);
    } else {
      var errs = this.detectErrors();
      this.side.appendChild(h('div.side-k', '自由模式诊断标签'));
      if (!errs.length) {
        this.side.appendChild(h('div', { style: 'font-size:13px;color:#17784F;' }, '✓ 当前电路与铁芯配置合理，可点击“记录本组数据”作图验证。'));
      } else {
        var box = h('div.free-tags');
        errs.forEach(function (id) {
          box.appendChild(h('button.tag.err', {
            type: 'button',
            onclick: function () { ML.TryIt(ERR[id], tryAdapter, noteOf(ERR[id])); }
          }, '⚠ ' + ERR[id].name + ' · 试一试'));
        });
        this.side.appendChild(box);
      }
    }
  };

  Bench.prototype.layout = function (w, hh) {
    return {
      src: { x: 18, y: hh * 0.14, w: Math.min(130, w * 0.21), h: hh * 0.68 },
      core: { x: w * 0.29, y: hh * 0.18, w: w * 0.36, h: hh * 0.64 },
      meter: { x: w - Math.min(205, w * 0.31) - 14, y: hh * 0.08, w: Math.min(205, w * 0.31), h: hh * 0.84 }
    };
  };

  Bench.prototype.drawBg = function (ctx, w, hh) {
    rrBox(ctx, 8, 8, w - 16, hh - 16, 14, '#F7FAFD', '#CBD8E8', 1.5);
    // 绝缘实验木板底座
    rrBox(ctx, 18, hh * 0.78, w - 36, hh * 0.14, 8, '#D9B98C', '#B6915F', 1.4);
  };

  Bench.prototype.drawFg = function (ctx, w, hh) {
    var b = this.b, L = this.layout(w, hh);
    var sol = this.lastSol || solveTransformer(b);
    this.hitBoxes = {};

    // 1. 学生电源
    var s = L.src;
    rrBox(ctx, s.x, s.y, s.w, s.h, 10, '#233044', '#10233F', 1.8);
    D.text(ctx, '学生电源', s.x + s.w / 2, s.y + 18, { size: 12, weight: 700, color: '#FFFFFF', align: 'center', maxW: s.w - 12 });
    rrBox(ctx, s.x + 12, s.y + 30, s.w - 24, 34, 6, '#10233F', '#4A5B73', 1);
    D.text(ctx, (b.isAC ? 'AC ' : 'DC ') + b.U1.toFixed(1) + ' V', s.x + s.w / 2, s.y + 47, {
      size: 14, weight: 700, color: b.U1 > 12 ? '#FF6B6B' : (b.isAC ? '#4CE0A7' : '#F3B65B'), align: 'center', base: 'middle', maxW: s.w - 30
    });
    // 电源开关按钮
    var swX = s.x + 14, swY = s.y + s.h - 46, swW = s.w - 28, swH = 32;
    this.hitBoxes.sw = { x: swX, y: swY, w: swW, h: swH };
    rrBox(ctx, swX, swY, swW, swH, 6, b.closed ? '#1D8A5B' : '#3B4E66', '#FFFFFF', 1.2);
    D.text(ctx, b.closed ? '已通电 (点击断开)' : '已断开 (点击通电)', swX + swW / 2, swY + swH / 2, {
      size: 11, weight: 700, color: '#FFFFFF', align: 'center', base: 'middle', maxW: swW - 8
    });

    // 2. 可拆 U 型铁芯与可移动横梁
    var c = L.core;
    var uLeft = c.x + c.w * 0.14, uRight = c.x + c.w * 0.86, uTop = c.y + 24, uBot = c.y + c.h - 14;
    var barT = 18;
    // 抽出铁芯后，两个线圈之间只有空气。
    if (b.core !== 'none') {
      ctx.save();
      ctx.strokeStyle = '#6E7B8B';
      ctx.lineWidth = 18;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(uLeft, uTop);
      ctx.lineTo(uLeft, uBot);
      ctx.lineTo(uRight, uBot);
      ctx.lineTo(uRight, uTop);
      ctx.stroke();
      ctx.strokeStyle = '#9AA9BE';
      ctx.lineWidth = 10;
      ctx.stroke();
      ctx.restore();

    }

    // 可移动横梁铁芯
    var yokeY = b.core === 'closed' ? uTop - barT + 4 : (b.core === 'loose' ? uTop - barT - 12 : uBot + 8);
    var yokeX = b.core === 'none' ? uLeft + 10 : uLeft - 14;
    var yokeW = b.core === 'none' ? (uRight - uLeft - 20) : (uRight - uLeft + 28);
    this.hitBoxes.yoke = { x: yokeX, y: yokeY - 6, w: yokeW, h: barT + 12 };
    rrBox(ctx, yokeX, yokeY, yokeW, barT, 3, '#526071', '#10233F', 1.4);
    D.text(ctx, b.core === 'closed' ? '闭合横梁(点击切换)' : (b.core === 'loose' ? '横梁松动留缝' : '铁芯已拔出'),
      yokeX + yokeW / 2, yokeY + barT / 2, { size: 10.5, weight: 700, color: '#FFFFFF', align: 'center', base: 'middle', maxW: yokeW - 8 });

    // 交变磁通线动画
    if (b.closed && b.isAC) {
      ctx.save();
      var flux = Math.sin(this.phase);
      var alpha = 0.9 * Math.abs(flux);
      ctx.strokeStyle = b.core === 'closed' ? 'rgba(18,169,196,' + alpha.toFixed(2) + ')' : 'rgba(230,155,45,' + alpha.toFixed(2) + ')';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.lineDashOffset = 0;
      if (b.core === 'closed') {
        ctx.strokeRect(uLeft, uTop - 4, uRight - uLeft, uBot - uTop + 4);
      } else {
        // 漏磁弧线
        ctx.beginPath();
        ctx.moveTo(uLeft, uTop);
        ctx.quadraticCurveTo((uLeft + uRight) / 2, uTop - 32, uRight, uTop);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      var arrowY = b.core === 'closed' ? uTop - 4 : (uTop - 16);
      var arrowX = (uLeft + uRight) / 2, dir = flux >= 0 ? 1 : -1;
      ctx.beginPath(); ctx.moveTo(arrowX - dir * 6, arrowY - 4); ctx.lineTo(arrowX, arrowY);
      ctx.lineTo(arrowX - dir * 6, arrowY + 4); ctx.stroke();
      ctx.restore();
    }

    // 原线圈 n1（左）与副线圈 n2（右）
    var coilW = 42, coilH = (uBot - uTop) * 0.62, coilY = uTop + 16;
    rrBox(ctx, uLeft - coilW / 2, coilY, coilW, coilH, 4, '#A95A1E', '#10233F', 1.4);
    D.text(ctx, '原 n₁', uLeft, coilY + coilH * 0.36, { size: 11, weight: 700, color: '#FFFFFF', align: 'center', maxW: coilW - 6 });
    D.text(ctx, String(b.n1), uLeft, coilY + coilH * 0.68, { size: 12, weight: 700, color: '#FFF8EC', align: 'center', maxW: coilW - 6 });

    rrBox(ctx, uRight - coilW / 2, coilY, coilW, coilH, 4, '#B56324', '#10233F', 1.4);
    D.text(ctx, '副 n₂', uRight, coilY + coilH * 0.36, { size: 11, weight: 700, color: '#FFFFFF', align: 'center', maxW: coilW - 6 });
    D.text(ctx, String(b.n2), uRight, coilY + coilH * 0.68, { size: 12, weight: 700, color: '#FFF8EC', align: 'center', maxW: coilW - 6 });

    // 连接导线
    ctx.save();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#D9383A';
    ctx.beginPath(); ctx.moveTo(s.x + s.w, s.y + 42); ctx.lineTo(uLeft - coilW / 2, coilY + 14); ctx.stroke();
    ctx.strokeStyle = '#233044';
    ctx.beginPath(); ctx.moveTo(s.x + s.w, s.y + 72); ctx.lineTo(uLeft - coilW / 2, coilY + coilH - 14); ctx.stroke();

    var m = L.meter;
    ctx.strokeStyle = '#1661FF';
    ctx.beginPath(); ctx.moveTo(uRight + coilW / 2, coilY + 14); ctx.lineTo(m.x, m.y + m.h * 0.42); ctx.stroke();
    ctx.strokeStyle = '#233044';
    ctx.beginPath(); ctx.moveTo(uRight + coilW / 2, coilY + coilH - 14); ctx.lineTo(m.x, m.y + m.h * 0.68); ctx.stroke();
    ctx.restore();

    // 3. 多用电表
    this.hitBoxes.meter = m;
    var rng = pickMeterRange(sol.U2_disp);
    var frac = b.closed ? Math.min(1.04, sol.U2_disp / rng.max) : 0;
    var rLabel = b.meterMode === 'dcv' ? 'DCV 10V (误用)' : rng.label;
    ML.metersView.drawMultimeter(ctx, {
      x: m.x, y: m.y, w: m.w, h: m.h,
      frac: frac,
      mode: b.meterMode,
      rangeLabel: rLabel
    });
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    function getCanvases() { return self.stageWrap.querySelectorAll('canvas'); }
    ML.stage.pointer(this.stageWrap, {
      down: function (p) {
        var hb = self.hitBoxes || {};
        function inBox(box) { return box && p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h; }
        if (inBox(hb.sw)) { self.dragTarget = 'sw'; return true; }
        if (inBox(hb.yoke)) { self.dragTarget = 'yoke'; return true; }
        if (inBox(hb.meter)) { self.dragTarget = 'meter'; return true; }
        return false;
      },
      press: function (p) {
        if (self.dragTarget === 'meter') {
          self.mag.show(getCanvases(), p.x, p.y, self.stage.dpr, '3× 放大读数');
        }
      },
      up: function (p, st) {
        self.mag.hide();
        if (!st.moved) {
          if (self.dragTarget === 'sw') self.toggleSwitch();
          if (self.dragTarget === 'yoke') {
            var nextCore = self.b.core === 'closed' ? 'loose' : (self.b.core === 'loose' ? 'none' : 'closed');
            self.setParam('core', nextCore);
          }
        }
        self.dragTarget = null;
      }
    });
  };

  /* =====================================================================
   *  ③ 诊·误差（四拍“试一试” + 结果反推，全部由 ML.em.transformer 实时计算）
   * ===================================================================== */
  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var badCfg = {
        isAC: err.config.isAC !== false,
        U1: err.config.U1 != null ? err.config.U1 : 6,
        n1: err.config.n1 != null ? err.config.n1 : 400,
        n2: err.config.n2 != null ? err.config.n2 : 800,
        core: err.config.core || 'closed',
        ideal: !!err.config.ideal,
        meterMode: err.config.meterMode || 'acv',
        closed: true
      };
      var goodCfg = {
        isAC: true,
        U1: err.id === 'E4' ? 6 : badCfg.U1,
        n1: badCfg.n1,
        n2: badCfg.n2,
        core: 'closed',
        ideal: false,
        meterMode: 'acv',
        closed: true
      };
      var sBad = solveTransformer(badCfg), sGood = solveTransformer(goodCfg);

      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table',
        h('tr', h('th', '对比组'), h('th', '输入 U₁ / V'), h('th', '匝数 n₁:n₂'), h('th', '实测 U₂ / V'), h('th', '理想 U₂ / V'), h('th', '耦合系数 k')),
        h('tr', h('td', '正确操作'), h('td', goodCfg.U1.toFixed(1)), h('td', goodCfg.n1 + ':' + goodCfg.n2), h('td', sGood.U2_disp.toFixed(2)), h('td', sGood.U2_ideal.toFixed(2)), h('td', sGood.k.toFixed(2))),
        h('tr.hl', h('td', '错误操作'), h('td', badCfg.U1.toFixed(1)), h('td', badCfg.n1 + ':' + badCfg.n2), h('td', sBad.U2_disp.toFixed(2)), h('td', sBad.U2_ideal.toFixed(2)), h('td', sBad.k.toFixed(2)))
      );
      wrap.appendChild(tbl);

      var chartDiv = h('div.cmp-chart');
      wrap.appendChild(chartDiv);
      area.appendChild(wrap);

      var ptsGood = [], ptsBad = [], n2List = [100, 200, 400, 800, 1600];
      n2List.forEach(function (n2v) {
        var r = n2v / goodCfg.n1;
        var sg = solveTransformer({ isAC: true, U1: goodCfg.U1, n1: goodCfg.n1, n2: n2v, core: 'closed', ideal: false, meterMode: 'acv', closed: true });
        var sb = solveTransformer({ isAC: badCfg.isAC, U1: badCfg.U1, n1: badCfg.n1, n2: n2v, core: badCfg.core, ideal: false, meterMode: badCfg.meterMode, closed: true });
        ptsGood.push([r, sg.U2_disp / goodCfg.U1]);
        ptsBad.push([r, sb.U2_disp / badCfg.U1]);
      });
      new ML.Chart(chartDiv, { x: [0, 4.2], y: [0, 4.2], xLabel: 'n₂/n₁', yLabel: 'U₂/U₁', height: 200 })
        .set([
          { pts: ptsGood, fit: true, color: '#25A870', label: '正确操作 U₂/U₁–n₂/n₁' },
          { pts: ptsBad, fit: true, color: '#C7374B', label: '错误操作 U₂/U₁–n₂/n₁' }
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
        var s = solveTransformer({
          isAC: cfg.isAC !== false, U1: cfg.U1 || 6, n1: cfg.n1 || 400, n2: cfg.n2 || 800,
          core: cfg.core || 'closed', ideal: false, meterMode: cfg.meterMode || 'acv', closed: true
        });
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '原线圈 U₁：', h('b', (cfg.U1 || 6).toFixed(1) + ' V')),
          h('div.readout-item', '电表读数 U₂：', h('b', s.U2_disp.toFixed(2) + ' V')),
          h('div.readout-item', '理想理论 U₂：', h('b', ((cfg.U1 || 6) * (cfg.n2 || 800) / (cfg.n1 || 400)).toFixed(2) + ' V')),
          h('div.readout-item', '匝数比 n₁:n₂：', h('b', (cfg.n1 || 400) + ':' + (cfg.n2 || 800)))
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
          var wrap = h('div.diag', h('h2.diag-h', 'A. 错误操作实验室（实时电磁模型对比）'));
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
            title: '练·真题（变压器原理与实验专题）',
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
        if (bench.loop) bench.loop.stop();
      } else {
        if (bench.stage) { bench.stage.resize(); bench.updateAll(); }
        if (bench.b.closed && bench.b.isAC && bench.loop) bench.loop.start();
      }
    }
  });

  shell.go(S.tab || 'learn');
})(window.ML);
