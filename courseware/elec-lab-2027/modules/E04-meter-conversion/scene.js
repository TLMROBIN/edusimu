/* E04 scene.js — 电表的改装与校准（ES2019，严禁 ?. / ?? / eval / 禁用 id） */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, D = ML.stage.draw, C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    bench: {
      stage: 'convert', header: 'mA1', targetType: 'volt', range: 3,
      conn: 'series', R: 2820, rhType: 'divider', x: 0, closed: false,
      trimMode: 'none', trimR: 10000, scaleFactor: 1
    },
    answers: {}, done: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  function noteOf(e) { var p = PROC[e.noteId]; return p ? p.how + ' ' + p.why : ''; }

  var HEADERS = {
    mA1: { id: 'mA1', label: '1 mA / 180 Ω', Ig: 0.001, Rg: 180, unit: 'mA', dispMax: 1 },
    uA100: { id: 'uA100', label: '100 μA / 2000 Ω', Ig: 0.0001, Rg: 2000, unit: 'μA', dispMax: 100 }
  };

  function theoreticalR(headerKey, targetType, range) {
    var hd = HEADERS[headerKey] || HEADERS.mA1;
    if (targetType === 'volt') {
      return Math.round((range / hd.Ig - hd.Rg) * 10) / 10;
    }
    var Itarget = range * 1e-3; // range in mA -> A
    return Math.round(((hd.Ig * hd.Rg) / Math.max(1e-9, Itarget - hd.Ig)) * 100) / 100;
  }

  function effectiveR(b) {
    var R = Math.max(0.1, b.R || 1);
    var tR = Math.max(1, b.trimR || 10000);
    if (b.trimMode === 'series_trim') return R + tR;
    if (b.trimMode === 'parallel_R') return (R * tR) / (R + tR);
    return R;
  }

  /**
   * 统一调用 ML.circuit.solve 求解改装台与校准台直流网络
   */
  function solveMeterNetwork(cfg) {
    var hd = HEADERS[cfg.header] || HEADERS.mA1;
    var Reff = effectiveR(cfg);
    var sf = cfg.scaleFactor != null ? cfg.scaleFactor : 1;

    if (!cfg.closed && cfg.stage === 'calibrate') {
      return {
        ok: true, closed: false, stdVal: 0, IgActual: 0, convVal: 0,
        relErr: 0, overload: false, Req: Reff
      };
    }

    if (cfg.stage === 'convert') {
      var testSrc = cfg.testV != null ? cfg.testV : cfg.range;
      var comps = [];
      if (cfg.targetType === 'volt') {
        // 节点 0: 地, 1: 测试电源+ (testSrc V)
        comps.push({ type: 'V', id: 'Vsrc', p: 1, n: 0, E: testSrc, r: 0.1 });
        if (cfg.conn === 'series') {
          comps.push({ type: 'R', id: 'G', a: 1, b: 2, R: hd.Rg });
          comps.push({ type: 'R', id: 'Rext', a: 2, b: 0, R: Reff });
          var s1 = ML.circuit.solve({ nodes: 3, ground: 0, components: comps });
          var ig1 = Math.abs(s1.branchI.G || 0);
          var conv1 = (ig1 / hd.Ig) * cfg.range * sf;
          return {
            ok: s1.ok, closed: true, stdVal: s1.nodeV[1], IgActual: ig1, convVal: conv1,
            relErr: (conv1 - s1.nodeV[1]) / Math.max(1e-9, s1.nodeV[1]),
            overload: ig1 > hd.Ig * 1.08, Req: hd.Rg + Reff
          };
        } else {
          comps.push({ type: 'R', id: 'G', a: 1, b: 0, R: hd.Rg });
          comps.push({ type: 'R', id: 'Rext', a: 1, b: 0, R: Reff });
          var s2 = ML.circuit.solve({ nodes: 2, ground: 0, components: comps });
          var ig2 = Math.abs(s2.branchI.G || 0);
          var conv2 = (ig2 / hd.Ig) * cfg.range * sf;
          return {
            ok: s2.ok, closed: true, stdVal: s2.nodeV[1], IgActual: ig2, convVal: conv2,
            relErr: (conv2 - s2.nodeV[1]) / Math.max(1e-9, s2.nodeV[1]),
            overload: ig2 > hd.Ig * 1.08, Req: (hd.Rg * Reff) / (hd.Rg + Reff)
          };
        }
      } else {
        // 改装电流表：施加额定目标电流 testI (mA) via 诺顿电流源
        var testI = (cfg.testI != null ? cfg.testI : cfg.range) * 1e-3;
        comps.push({ type: 'V', id: 'Isrc', p: 1, n: 0, E: testI * 1e6, r: 1e6 });
        if (cfg.conn === 'parallel') {
          comps.push({ type: 'R', id: 'G', a: 1, b: 0, R: hd.Rg });
          comps.push({ type: 'R', id: 'Rext', a: 1, b: 0, R: Reff });
          var s3 = ML.circuit.solve({ nodes: 2, ground: 0, components: comps });
          var ig3 = Math.abs(s3.branchI.G || 0);
          var conv3 = (ig3 / hd.Ig) * cfg.range * sf;
          return {
            ok: s3.ok, closed: true, stdVal: s3.branchI.Isrc * 1e3, IgActual: ig3, convVal: conv3,
            relErr: (conv3 - s3.branchI.Isrc * 1e3) / Math.max(1e-9, s3.branchI.Isrc * 1e3),
            overload: ig3 > hd.Ig * 1.08, Req: (hd.Rg * Reff) / (hd.Rg + Reff)
          };
        } else {
          comps.push({ type: 'R', id: 'G', a: 1, b: 2, R: hd.Rg });
          comps.push({ type: 'R', id: 'Rext', a: 2, b: 0, R: Reff });
          var s4 = ML.circuit.solve({ nodes: 3, ground: 0, components: comps });
          var ig4 = Math.abs(s4.branchI.G || 0);
          var conv4 = (ig4 / hd.Ig) * cfg.range * sf;
          return {
            ok: s4.ok, closed: true, stdVal: s4.branchI.Isrc * 1e3, IgActual: ig4, convVal: conv4,
            relErr: (conv4 - s4.branchI.Isrc * 1e3) / Math.max(1e-9, s4.branchI.Isrc * 1e3),
            overload: ig4 > hd.Ig * 1.08, Req: hd.Rg + Reff
          };
        }
      }
    }

    // 校准台：电源 + 滑变(分压/限流) + 标准表 + 改装表
    var Rmax = 20;
    var E = cfg.targetType === 'volt' ? 4.5 : 3.0;
    var x = Math.max(0, Math.min(1, cfg.x != null ? cfg.x : 0));
    var netComps = [{ type: 'V', id: 'E', p: 1, n: 0, E: E, r: 0.5 }];

    if (cfg.rhType === 'divider') {
      netComps.push({ type: 'R', id: 'RhLow', a: 2, b: 0, R: Math.max(1e-4, x * Rmax) });
      netComps.push({ type: 'R', id: 'RhHigh', a: 1, b: 2, R: Math.max(1e-4, (1 - x) * Rmax) });
    } else {
      netComps.push({ type: 'R', id: 'RhSer', a: 1, b: 2, R: Math.max(1e-4, (1 - x) * Rmax) });
    }

    if (cfg.targetType === 'volt') {
      // 标准电压表 V0 并联在节点 2-0
      netComps.push({ type: 'R', id: 'V0', a: 2, b: 0, R: 100000 });
      var nNodesV = 3;
      if (cfg.conn === 'series') {
        netComps.push({ type: 'R', id: 'G', a: 2, b: 3, R: hd.Rg });
        netComps.push({ type: 'R', id: 'Rext', a: 3, b: 0, R: Reff });
        nNodesV = 4;
      } else {
        netComps.push({ type: 'R', id: 'G', a: 2, b: 0, R: hd.Rg });
        netComps.push({ type: 'R', id: 'Rext', a: 2, b: 0, R: Reff });
      }
      var sv = ML.circuit.solve({ nodes: nNodesV, ground: 0, components: netComps });
      var stdV = Math.max(0, sv.nodeV[2]);
      var igV = Math.abs(sv.branchI.G || 0);
      var convV = (igV / hd.Ig) * cfg.range * sf;
      return {
        ok: sv.ok, closed: true, stdVal: stdV, IgActual: igV, convVal: convV,
        relErr: stdV > 1e-4 ? (convV - stdV) / stdV : 0,
        overload: igV > hd.Ig * 1.08 || stdV > cfg.range * 1.15,
        Req: cfg.conn === 'series' ? (hd.Rg + Reff) : (hd.Rg * Reff) / (hd.Rg + Reff)
      };
    } else {
      // 校准电流表：限流保护负载 + 标准电流表 A0 + 改装电流表串联在 2->3->4->0
      var Rload = cfg.range >= 50 ? 27 : 270;
      netComps.push({ type: 'R', id: 'Rload', a: 2, b: 3, R: Rload });
      netComps.push({ type: 'R', id: 'A0', a: 3, b: 4, R: 0.5 });
      var nNodesA = 5;
      if (cfg.conn === 'parallel') {
        netComps.push({ type: 'R', id: 'G', a: 4, b: 0, R: hd.Rg });
        netComps.push({ type: 'R', id: 'Rext', a: 4, b: 0, R: Reff });
      } else {
        netComps.push({ type: 'R', id: 'G', a: 4, b: 5, R: hd.Rg });
        netComps.push({ type: 'R', id: 'Rext', a: 5, b: 0, R: Reff });
        nNodesA = 6;
      }
      var sa = ML.circuit.solve({ nodes: nNodesA, ground: 0, components: netComps });
      var stdI = Math.abs(sa.branchI.A0 || 0) * 1e3; // mA
      var igA = Math.abs(sa.branchI.G || 0);
      var convI = (igA / hd.Ig) * cfg.range * sf;
      return {
        ok: sa.ok, closed: true, stdVal: stdI, IgActual: igA, convVal: convI,
        relErr: stdI > 1e-3 ? (convI - stdI) / stdI : 0,
        overload: igA > hd.Ig * 1.08 || stdI > cfg.range * 1.15,
        Req: cfg.conn === 'parallel' ? (hd.Rg * Reff) / (hd.Rg + Reff) : (hd.Rg + Reff)
      };
    }
  }

  function drawCustomDial(ctx, o) {
    var x = o.x, y = o.y, w = o.w, hh = o.h, max = o.max || 3, unit = o.unit || 'V';
    var accent = o.accent || (unit === 'V' ? '#C7374B' : '#1661FF');
    D.rr(ctx, x, y, w, hh, 14, '#FFFFFF', '#B7C7DD', 2);
    D.rr(ctx, x + 8, y + 8, w - 16, hh * 0.62, 10, '#F7FAFF', '#D4E1F2', 1.5);
    D.text(ctx, o.label || unit, x + w / 2, y + hh * 0.78, { font: 'bold 13px system-ui', color: accent, align: 'center' });

    var cx = x + w / 2, cy = y + hh * 0.64;
    var R = Math.min(w * 0.39, hh * 0.46);
    var a0 = Math.PI * 1.18, a1 = Math.PI * 1.82;

    ctx.save();
    ctx.strokeStyle = '#10233F'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(cx, cy, R, a0, a1); ctx.stroke();

    ctx.strokeStyle = 'rgba(18,169,196,0.32)'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.78, a0 + 0.04, a1 - 0.04); ctx.stroke();

    var nTicks = o.ticks || 30;
    var majEvery = o.majEvery || 10;
    for (var i = 0; i <= nTicks; i++) {
      var f = i / nTicks, ang = a0 + f * (a1 - a0);
      var isMaj = (i % majEvery === 0);
      var rIn = R - (isMaj ? 10 : 5);
      ctx.strokeStyle = '#10233F'; ctx.lineWidth = isMaj ? 1.7 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      ctx.lineTo(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
      ctx.stroke();
      if (isMaj) {
        var val = max * f;
        var txt = val === 0 ? '0' : (max >= 10 ? String(Math.round(val)) : val.toFixed(1).replace(/\.0$/, ''));
        D.text(ctx, txt, cx + Math.cos(ang) * (R + 11), cy + Math.sin(ang) * (R + 11), {
          font: 'bold 10px system-ui', color: '#10233F', align: 'center', baseline: 'middle'
        });
      }
    }

    var frac = Math.max(-0.06, Math.min(1.08, (o.value || 0) / max));
    var pAng = a0 + frac * (a1 - a0);
    ctx.strokeStyle = '#D9383A'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(pAng) * (R - 2), cy + Math.sin(pAng) * (R - 2)); ctx.stroke();
    ctx.fillStyle = '#10233F'; ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();

    var tx0 = x + w * 0.25, tx1 = x + w * 0.75, ty = y + hh - 15;
    ctx.fillStyle = '#233044'; ctx.beginPath(); ctx.arc(tx0, ty, 6.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#D9383A'; ctx.beginPath(); ctx.arc(tx1, ty, 6.5, 0, Math.PI * 2); ctx.fill();
    D.text(ctx, '−', tx0 - 11, ty, { font: 'bold 11px system-ui', color: '#233044', align: 'right', baseline: 'middle' });
    D.text(ctx, '+', tx1 + 11, ty, { font: 'bold 11px system-ui', color: '#D9383A', align: 'left', baseline: 'middle' });
    ctx.restore();
  }

  var bench = null;

  /* =====================================================================
   *  ② 做·实验（改装台 + 校准台双工位交互）
   * ===================================================================== */
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    var sb = S.bench || {};
    this.b = {
      stage: sb.stage || 'convert',
      header: sb.header || 'mA1',
      targetType: sb.targetType || 'volt',
      range: sb.range || 3,
      conn: sb.conn || 'series',
      R: typeof sb.R === 'number' ? sb.R : 2820,
      rhType: sb.rhType || 'divider',
      x: typeof sb.x === 'number' ? sb.x : 0,
      closed: !!sb.closed,
      trimMode: sb.trimMode || 'none',
      trimR: sb.trimR || 10000,
      scaleFactor: sb.scaleFactor || 1
    };
    this.dragTarget = null;

    this.modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));
    this.stageChips = h('div.seg',
      h('button.chip', { type: 'button', data: { st: 'convert' }, onclick: function () { self.setStage('convert'); } }, '① 改装台'),
      h('button.chip', { type: 'button', data: { st: 'calibrate' }, onclick: function () { self.setStage('calibrate'); } }, '② 校准台'));
    this.swBtn = h('button.btn', { type: 'button', onclick: function () { self.toggleSwitch(); } }, '开关：断开');
    this.resetBtn = h('button.btn', { type: 'button', onclick: function () { self.reset(); } }, '重置实验台');
    var topBar = h('div.bench-top', this.modeChips, this.stageChips, this.swBtn, h('div.spacer'), this.resetBtn);

    this.bannerEl = h('div.bench-banner', { hidden: true });
    this.stageWrap = h('div.bench-stage');
    this.chartBox = h('div.bench-chart-wrap');
    this.chartHead = h('div.bench-chart-head', h('span', '实时校准/特性曲线'));
    this.chartMount = h('div');
    this.chartBox.append(this.chartHead, this.chartMount);
    this.chart = new ML.Chart(this.chartMount, { x: [0, 3.2], y: [0, 3.2], xLabel: '标准示数', yLabel: '改装示数', height: 148 });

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
    ML.store.set({ bench: this.b });
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：按步骤改装并分压校准，误操作会提示原因' : '自由模式：任意配置，实时计算误差并标出纠错标签');
    }
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setStage = function (st) {
    if (this.mode === 'guided' && st === 'calibrate') {
      var needConn = this.b.targetType === 'volt' ? 'series' : 'parallel';
      if (this.b.conn !== needConn) {
        ML.toast('请先在改装台选对串/并联方式，再接入校准台！', 'warn');
        return;
      }
    }
    this.b.stage = st;
    if (st === 'calibrate' && this.mode === 'guided') {
      this.b.closed = false;
      this.b.x = 0;
    }
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.reset = function () {
    this.b = {
      stage: 'convert', header: 'mA1', targetType: 'volt', range: 3,
      conn: 'series', R: 2820, rhType: 'divider', x: 0, closed: false,
      trimMode: 'none', trimR: 10000, scaleFactor: 1
    };
    this.setBanner(null);
    this.saveBench();
    this.renderSide();
    this.updateAll();
    ML.toast('已重置实验台', 'ok');
  };

  Bench.prototype.applyConfig = function (cfg) {
    var k;
    for (k in cfg) {
      if (Object.prototype.hasOwnProperty.call(cfg, k)) this.b[k] = cfg[k];
    }
    if (cfg.stage === 'calibrate' && cfg.closed == null) this.b.closed = true;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setBanner = function (html, cls) {
    this.bannerEl.hidden = !html;
    this.bannerEl.className = 'bench-banner' + (cls ? ' ' + cls : '');
    this.bannerEl.innerHTML = html || '';
  };

  Bench.prototype.setTarget = function (targetType, range) {
    if (this.mode === 'guided' && this.b.closed) {
      ML.toast('改接电路前请先断开开关！', 'warn');
      return;
    }
    this.b.targetType = targetType;
    this.b.range = range;
    this.b.conn = targetType === 'volt' ? 'series' : 'parallel';
    this.b.R = theoreticalR(this.b.header, targetType, range);
    this.b.trimMode = 'none';
    this.b.scaleFactor = 1;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setHeader = function (hk) {
    if (this.mode === 'guided' && this.b.closed) {
      ML.toast('更换表头前请先断开开关！', 'warn');
      return;
    }
    this.b.header = hk;
    this.b.R = theoreticalR(hk, this.b.targetType, this.b.range);
    this.b.trimMode = 'none';
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.setConn = function (conn) {
    if (this.mode === 'guided') {
      var need = this.b.targetType === 'volt' ? 'series' : 'parallel';
      if (conn !== need) {
        ML.toast(this.b.targetType === 'volt' ? '改电压表必须串联分压电阻，并联会烧毁表头！（可切自由模式体验）' : '改电流表必须并联分流电阻！（可切自由模式体验）', 'warn');
        return;
      }
    }
    this.b.conn = conn;
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.stepR = function (delta) {
    this.b.R = Math.max(0.5, Math.round((this.b.R + delta) * 10) / 10);
    this.saveBench();
    this.renderSide();
    this.updateAll();
  };

  Bench.prototype.toggleSwitch = function () {
    if (!this.b.closed && this.mode === 'guided' && this.b.stage === 'calibrate' && this.b.x > 0.05) {
      ML.toast('闭合开关前请先把滑片移到安全零端 x = 0.00！', 'warn');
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

  Bench.prototype.detectErrors = function () {
    var b = this.b, tags = [];
    var hd = HEADERS[b.header] || HEADERS.mA1;
    var theo = theoreticalR(b.header, b.targetType, b.range);
    if ((b.targetType === 'volt' && b.conn === 'parallel') || (b.targetType === 'amp' && b.conn === 'series')) tags.push('E1');
    if (b.targetType === 'volt' && b.conn === 'series' && Math.abs(b.R - (b.range / hd.Ig)) < 1) tags.push('E2');
    if (b.stage === 'calibrate' && b.trimMode === 'parallel_R' && b.targetType === 'volt' && b.R < theo) tags.push('E3');
    if (b.stage === 'calibrate' && b.trimMode === 'series_trim' && b.targetType === 'amp' && b.R > theo) tags.push('E3');
    if (b.stage === 'calibrate' && b.rhType === 'limiter') tags.push('E4');
    if (b.scaleFactor && Math.abs(b.scaleFactor - 1) > 0.05) tags.push('E5');
    return tags;
  };

  Bench.prototype.updateAll = function () {
    var sol = solveMeterNetwork(this.b);
    this.lastSol = sol;
    var self = this;
    ML.$$('.chip', this.stageChips).forEach(function (c) { c.classList.toggle('on', c.dataset.st === self.b.stage); });
    this.swBtn.style.display = this.b.stage === 'calibrate' ? '' : 'none';
    this.swBtn.textContent = this.b.closed ? '开关：闭合' : '开关：断开';
    this.swBtn.classList.toggle('primary', this.b.closed);

    if (sol.overload && (this.b.stage === 'convert' || this.b.closed)) {
      this.setBanner('<span><b>过载警告：</b>流过表头电流已超过满偏电流 I₉，请立即检查接线方式与量程！</span>', 'err');
    } else if (this.mode === 'free') {
      var errs = this.detectErrors();
      if (errs.length) {
        this.setBanner('<span><b>当前电路存在问题：</b>' + errs.map(function (id) { return ERR[id].name; }).join('、') + '</span>', '');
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
    var b = this.b, hd = HEADERS[b.header] || HEADERS.mA1;
    var unit = b.targetType === 'volt' ? 'V' : 'mA';
    var igDisp = hd.unit === 'μA' ? (sol.IgActual * 1e6).toFixed(1) + ' μA' : (sol.IgActual * 1e3).toFixed(3) + ' mA';
    var errPct = (isFinite(sol.relErr) && sol.stdVal > 1e-4) ? (sol.relErr * 100) : NaN;
    var errStr = isFinite(errPct) ? ((errPct >= 0 ? '+' : '') + errPct.toFixed(2) + '%') : '—';
    var good = isFinite(errPct) && Math.abs(errPct) < 1.0;

    ML.clear(this.readoutEl);
    this.readoutEl.append(
      h('div.readout-item', b.stage === 'convert' ? '测试输入：' : '标准表：', h('b', sol.stdVal.toFixed(2) + ' ' + unit)),
      h('div.readout-item', '改装示数：', h('b', sol.convVal.toFixed(2) + ' ' + unit)),
      h('div.readout-item', '表头 I₉：', h('b', igDisp)),
      h('div.readout-item', '等效内阻：', h('b', sol.Req.toFixed(1) + ' Ω')),
      h('div.readout-err' + (isFinite(errPct) ? (good ? '.good' : '.bad') : ''), '示数偏差：' + errStr)
    );
  };

  Bench.prototype.updateChart = function (sol) {
    var b = this.b, unit = b.targetType === 'volt' ? 'V' : 'mA', maxR = b.range * 1.1;
    if (b.stage === 'convert') {
      var ptsTheo = [], ptsReal = [], i, v;
      for (i = 0; i <= 10; i++) {
        v = (b.range * i) / 10;
        var s = solveMeterNetwork({
          stage: 'convert', header: b.header, targetType: b.targetType, range: b.range,
          conn: b.conn, R: b.R, closed: true, trimMode: b.trimMode, trimR: b.trimR,
          scaleFactor: b.scaleFactor, testV: v, testI: v
        });
        ptsTheo.push([v, v]);
        ptsReal.push([v, Math.min(maxR * 1.5, s.convVal)]);
      }
      this.chartHead.firstChild.textContent = '改装表读数 vs 理论真值';
      this.chart.opts.x = [0, maxR];
      this.chart.opts.y = [0, maxR];
      this.chart.opts.xLabel = '理论值 / ' + unit;
      this.chart.opts.yLabel = '改装示数 / ' + unit;
      this.chart.set([
        { pts: ptsTheo, connect: true, dash: true, color: '#25A870', label: '理想校准线 y=x' },
        { pts: ptsReal, connect: true, color: '#1661FF', label: '当前改装表' }
      ]);
    } else {
      var ptsIdeal = [[0, 0], [b.range, b.range]];
      var ptsCal = [], j, xv;
      for (j = 0; j <= 10; j++) {
        xv = j / 10;
        var sc = solveMeterNetwork({
          stage: 'calibrate', header: b.header, targetType: b.targetType, range: b.range,
          conn: b.conn, R: b.R, rhType: b.rhType, x: xv, closed: true,
          trimMode: b.trimMode, trimR: b.trimR, scaleFactor: b.scaleFactor
        });
        ptsCal.push([Math.min(maxR * 1.4, sc.stdVal), Math.min(maxR * 1.4, sc.convVal)]);
      }
      this.chartHead.firstChild.textContent = '逐格校准曲线（改装示数 vs 标准表）';
      this.chart.opts.x = [0, maxR];
      this.chart.opts.y = [0, maxR];
      this.chart.opts.xLabel = '标准表 / ' + unit;
      this.chart.opts.yLabel = '改装表 / ' + unit;
      var series = [
        { pts: ptsIdeal, connect: true, dash: true, color: '#25A870', label: '理想 y=x' },
        { pts: ptsCal, connect: true, color: '#1661FF', label: '当前接法的预测线' }
      ];
      if (b.closed) {
        series.push({ pts: [[Math.min(maxR * 1.4, sol.stdVal), Math.min(maxR * 1.4, sol.convVal)]], color: '#C7374B', label: '当前点' });
      }
      this.chart.set(series);
    }
  };

  Bench.prototype.renderSide = function () {
    var self = this, b = this.b, hd = HEADERS[b.header] || HEADERS.mA1;
    var theo = theoreticalR(b.header, b.targetType, b.range);
    ML.clear(this.side);

    function row(label, items) {
      var r = h('div.side-row', h('span.side-l', label));
      items.forEach(function (it) {
        r.appendChild(h('button.chip' + (it.on ? '.on' : ''), { type: 'button', onclick: it.fn }, it.t));
      });
      self.side.appendChild(r);
    }

    this.side.appendChild(h('div.side-k', '1. 表头与改装目标'));
    row('表头 G', [
      { t: '1 mA / 180 Ω', on: b.header === 'mA1', fn: function () { self.setHeader('mA1'); } },
      { t: '100 μA / 2 kΩ', on: b.header === 'uA100', fn: function () { self.setHeader('uA100'); } }
    ]);
    row('目标', [
      { t: '电压 3 V', on: b.targetType === 'volt' && b.range === 3, fn: function () { self.setTarget('volt', 3); } },
      { t: '电压 2 V', on: b.targetType === 'volt' && b.range === 2, fn: function () { self.setTarget('volt', 2); } },
      { t: '电流 10 mA', on: b.targetType === 'amp' && b.range === 10, fn: function () { self.setTarget('amp', 10); } }
    ]);
    row('接法', [
      { t: '串联电阻', on: b.conn === 'series', fn: function () { self.setConn('series'); } },
      { t: '并联电阻', on: b.conn === 'parallel', fn: function () { self.setConn('parallel'); } }
    ]);

    var stepBig = b.targetType === 'volt' ? 100 : 2;
    this.side.appendChild(h('div.side-row',
      h('span.side-l', '电阻 R'),
      h('button.btn', { type: 'button', onclick: function () { self.stepR(-stepBig); } }, '−'),
      h('span.side-v', b.R + ' Ω'),
      h('button.btn', { type: 'button', onclick: function () { self.stepR(stepBig); } }, '+'),
      h('button.chip', { type: 'button', onclick: function () { b.R = theo; self.saveBench(); self.renderSide(); self.updateAll(); } }, '理论值 ' + theo + 'Ω')
    ));
    if (this.mode === 'free' && b.targetType === 'volt') {
      row('快捷预设', [
        { t: '忘减 R₉', on: false, fn: function () { b.R = Math.round(b.range / hd.Ig); self.saveBench(); self.renderSide(); self.updateAll(); } },
        { t: '偏大测试(R偏小)', on: false, fn: function () { b.R = Math.max(10, theo - 200); self.saveBench(); self.renderSide(); self.updateAll(); } }
      ]);
    }

    if (b.stage === 'calibrate') {
      this.side.appendChild(h('div.side-k', '2. 校准电路与微调'));
      row('滑变', [
        { t: '分压式', on: b.rhType === 'divider', fn: function () { b.rhType = 'divider'; self.saveBench(); self.renderSide(); self.updateAll(); } },
        { t: '限流式', on: b.rhType === 'limiter', fn: function () {
          if (self.mode === 'guided') { ML.toast('逐格校准必须用分压式！（可切自由模式体验限流死区）', 'warn'); return; }
          b.rhType = 'limiter'; self.saveBench(); self.renderSide(); self.updateAll();
        } }
      ]);
      this.side.appendChild(h('div.side-row',
        h('span.side-l', '滑片 x'),
        h('button.btn', { type: 'button', onclick: function () { self.stepX(-0.05); } }, '−'),
        h('span.side-v', b.x.toFixed(2)),
        h('button.btn', { type: 'button', onclick: function () { self.stepX(0.05); } }, '+')
      ));
      row('微调电阻', [
        { t: '无', on: b.trimMode === 'none', fn: function () { b.trimMode = 'none'; self.saveBench(); self.renderSide(); self.updateAll(); } },
        { t: b.targetType === 'volt' ? '串联 +200Ω' : '串联 +2Ω', on: b.trimMode === 'series_trim', fn: function () { b.trimMode = 'series_trim'; b.trimR = b.targetType === 'volt' ? 200 : 2; self.saveBench(); self.renderSide(); self.updateAll(); } },
        { t: '并联 10kΩ', on: b.trimMode === 'parallel_R', fn: function () { b.trimMode = 'parallel_R'; b.trimR = 10000; self.saveBench(); self.renderSide(); self.updateAll(); } }
      ]);
    }

    this.readoutEl = h('div.readout-box');
    this.side.appendChild(this.readoutEl);
    this.updateReadout(this.lastSol || solveMeterNetwork(b));

    if (this.mode === 'guided') {
      var needConn = b.targetType === 'volt' ? 'series' : 'parallel';
      var checks = [
        { t: '选对串/并联方式并匹配理论阻值 R', ok: b.conn === needConn && Math.abs(b.R - theo) <= (b.targetType === 'volt' ? 5 : 0.5) },
        { t: '切到校准台采用分压式并闭合开关', ok: b.stage === 'calibrate' && b.rhType === 'divider' && b.closed },
        { t: '调节滑片逐点核对与标准表示数一致', ok: b.stage === 'calibrate' && b.closed && b.x >= 0.3 && Math.abs((this.lastSol ? this.lastSol.relErr : 1)) < 0.02 }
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

  Bench.prototype.layout = function (w, hh) {
    if (this.b.stage === 'convert') {
      return {
        mConv: { x: w * 0.54, y: 18, w: Math.min(200, w * 0.36), h: 145 },
        resBox: { x: w * 0.12, y: hh * 0.54, w: 120, h: 42 },
        srcBox: { x: w * 0.12, y: 28, w: 120, h: 52 }
      };
    }
    return {
      batt: { x: 64, y: hh * 0.28 },
      sw: { x: 64, y: hh * 0.68 },
      rheo: { x: w * 0.24, y: hh * 0.64, w: Math.min(180, w * 0.26), h: 66 },
      mStd: { x: w * 0.28, y: 12, w: Math.min(168, w * 0.24), h: 124 },
      mConv: { x: w * 0.62, y: 12, w: Math.min(168, w * 0.24), h: 124 }
    };
  };

  Bench.prototype.drawBg = function (ctx, w, hh) {
    ctx.fillStyle = '#EAF1F8'; ctx.fillRect(0, 0, w, hh);
    D.rr(ctx, 10, 8, w - 20, hh - 16, 14, '#F4F8FD', '#DCE5F0', 1.5);
  };

  Bench.prototype.drawFg = function (ctx, w, hh) {
    var L = this.layout(w, hh), b = this.b, sol = this.lastSol || solveMeterNetwork(b);
    var hd = HEADERS[b.header] || HEADERS.mA1;
    var unit = b.targetType === 'volt' ? 'V' : 'mA';

    if (b.stage === 'convert') {
      // 改装台：展示测试源 + G + R 的串/并联结构 + 改装表盘
      D.rr(ctx, L.srcBox.x, L.srcBox.y, L.srcBox.w, L.srcBox.h, 8, '#3B4B62', '#10233F', 1.8);
      D.text(ctx, '测试信号 ' + b.range + ' ' + unit, L.srcBox.x + L.srcBox.w / 2, L.srcBox.y + 26, { font: 'bold 12px system-ui', color: '#FFF', align: 'center', baseline: 'middle' });

      D.rr(ctx, L.resBox.x, L.resBox.y, L.resBox.w, L.resBox.h, 8, '#FFF8EC', '#8E7351', 2);
      D.text(ctx, 'R = ' + b.R + ' Ω', L.resBox.x + L.resBox.w / 2, L.resBox.y + 21, { font: 'bold 13px system-ui', color: '#10233F', align: 'center', baseline: 'middle' });
      D.text(ctx, b.conn === 'series' ? '串联接入' : '并联接入', L.resBox.x + L.resBox.w / 2, L.resBox.y + 56, { font: 'bold 12px system-ui', color: '#1661FF', align: 'center' });

      ML.board.drawWire(ctx, [L.srcBox.x + L.srcBox.w, L.srcBox.y + 26], [L.mConv.x + L.mConv.w * 0.25, L.mConv.y + L.mConv.h - 15], '#D9383A', true);
      if (b.conn === 'series') {
        ML.board.drawWire(ctx, [L.mConv.x + L.mConv.w * 0.75, L.mConv.y + L.mConv.h - 15], [L.resBox.x + L.resBox.w, L.resBox.y + 21], '#1661FF', true);
        ML.board.drawWire(ctx, [L.resBox.x, L.resBox.y + 21], [L.srcBox.x, L.srcBox.y + 26], '#233044', true);
      } else {
        ML.board.drawWire(ctx, [L.srcBox.x + L.srcBox.w, L.srcBox.y + 26], [L.resBox.x + L.resBox.w, L.resBox.y + 21], '#1661FF', true);
        ML.board.drawWire(ctx, [L.resBox.x, L.resBox.y + 21], [L.mConv.x + L.mConv.w * 0.75, L.mConv.y + L.mConv.h - 15], '#233044', true);
        ML.board.drawWire(ctx, [L.mConv.x + L.mConv.w * 0.75, L.mConv.y + L.mConv.h - 15], [L.srcBox.x, L.srcBox.y + 26], '#233044', true);
      }

      drawCustomDial(ctx, {
        x: L.mConv.x, y: L.mConv.y, w: L.mConv.w, h: L.mConv.h,
        value: sol.convVal, max: b.range, unit: unit,
        ticks: 20, majEvery: 5,
        label: '改装表 (' + b.range + unit + ')', accent: '#12A9C4'
      });
      var igTxt = '表头 I₉ = ' + (hd.unit === 'μA' ? (sol.IgActual * 1e6).toFixed(1) + ' μA' : (sol.IgActual * 1e3).toFixed(2) + ' mA');
      ctx.save();
      ctx.font = 'bold 12px system-ui';
      var igW = ctx.measureText(igTxt).width + 18;
      ctx.restore();
      D.rr(ctx, L.mConv.x + L.mConv.w / 2 - igW / 2, L.mConv.y + L.mConv.h + 8, igW, 22, 6, 'rgba(244,248,253,0.96)', '#DCE5F0', 1);
      D.text(ctx, igTxt,
        L.mConv.x + L.mConv.w / 2, L.mConv.y + L.mConv.h + 19, { font: 'bold 12px system-ui', color: sol.overload ? '#C7374B' : '#10233F', align: 'center', baseline: 'middle' });
      return;
    }

    // 校准台
    var active = b.closed;
    var E_src = b.targetType === 'volt' ? 4.5 : 3.0;
    var pBattPos = [L.batt.x + 34, L.batt.y], pBattNeg = [L.batt.x - 34, L.batt.y];
    var pSwL = [L.sw.x - 14, L.sw.y + 4], pSwR = [L.sw.x + 14, L.sw.y + 4];
    var rhLeft = [L.rheo.x + 10, L.rheo.y + 54], rhRight = [L.rheo.x + L.rheo.w - 10, L.rheo.y + 54];
    var rhSlider = [L.rheo.x + 16 + b.x * (L.rheo.w - 32), L.rheo.y + 13];
    var sNeg = [L.mStd.x + L.mStd.w * 0.25, L.mStd.y + L.mStd.h - 15];
    var sPos = [L.mStd.x + L.mStd.w * 0.75, L.mStd.y + L.mStd.h - 15];
    var cNeg = [L.mConv.x + L.mConv.w * 0.25, L.mConv.y + L.mConv.h - 15];
    var cPos = [L.mConv.x + L.mConv.w * 0.75, L.mConv.y + L.mConv.h - 15];

    ML.board.drawWire(ctx, pBattNeg, pSwL, '#233044', active);
    if (b.rhType === 'divider') {
      ML.board.drawWire(ctx, pSwR, rhLeft, '#233044', active);
      ML.board.drawWire(ctx, pBattPos, rhRight, '#D9383A', active);
      ML.board.drawWire(ctx, rhSlider, sPos, '#D9383A', active);
    } else {
      ML.board.drawWire(ctx, pSwR, rhRight, '#233044', active);
      ML.board.drawWire(ctx, pBattPos, sPos, '#D9383A', active);
    }

    if (b.targetType === 'volt') {
      ML.board.drawWire(ctx, sPos, cPos, '#C7374B', active);
      ML.board.drawWire(ctx, sNeg, rhLeft, '#233044', active);
      ML.board.drawWire(ctx, cNeg, rhLeft, '#233044', active);
    } else {
      ML.board.drawWire(ctx, sNeg, cPos, '#1661FF', active);
      ML.board.drawWire(ctx, cNeg, b.rhType === 'divider' ? rhLeft : rhSlider, '#233044', active);
    }

    ML.board.drawBattery(ctx, L.batt.x, L.batt.y, E_src, '电源 ' + E_src.toFixed(1) + 'V');
    ML.board.drawSwitch(ctx, L.sw.x, L.sw.y, b.closed, b.closed ? 'S(闭合)' : 'S(断开)');
    this.rheoGeo = ML.board.drawRheostat(ctx, { x: L.rheo.x, y: L.rheo.y, w: L.rheo.w, h: L.rheo.h, val: b.x });
    D.text(ctx, (b.rhType === 'divider' ? '分压式 ' : '限流式 ') + '20Ω', L.rheo.x + L.rheo.w / 2, L.rheo.y + L.rheo.h + 14, { size: 12, weight: 700, align: 'center', color: '#10233F' });

    drawCustomDial(ctx, {
      x: L.mStd.x, y: L.mStd.y, w: L.mStd.w, h: L.mStd.h,
      value: b.closed ? sol.stdVal : 0, max: b.range, unit: unit,
      ticks: 20, majEvery: 5,
      label: (b.targetType === 'volt' ? '标准 V₀' : '标准 A₀') + ' (' + b.range + unit + ')', accent: '#25A870'
    });
    drawCustomDial(ctx, {
      x: L.mConv.x, y: L.mConv.y, w: L.mConv.w, h: L.mConv.h,
      value: b.closed ? sol.convVal : 0, max: b.range, unit: unit,
      ticks: 20, majEvery: 5,
      label: '改装表 (' + b.range + unit + ')', accent: '#12A9C4'
    });
  };

  Bench.prototype.bindPointer = function () {
    var self = this;
    function getCanvases() { return [self.stage.layer('bg').canvas, self.stage.layer('fg').canvas]; }
    ML.stage.pointer(this.stage.el, {
      down: function (p) {
        var L = self.layout(self.stage.w, self.stage.h);
        if (self.b.stage === 'calibrate' && self.rheoGeo && Math.abs(p.x - self.rheoGeo.sliderX) < 30 && Math.abs(p.y - self.rheoGeo.sliderY) < 30) {
          self.dragTarget = 'slider';
          return true;
        }
        if (self.b.stage === 'calibrate' && L.sw && Math.abs(p.x - L.sw.x) < 34 && Math.abs(p.y - L.sw.y) < 28) {
          self.dragTarget = 'switch';
          return true;
        }
        if ((L.mConv && p.x >= L.mConv.x && p.x <= L.mConv.x + L.mConv.w && p.y >= L.mConv.y && p.y <= L.mConv.y + L.mConv.h) ||
            (L.mStd && p.x >= L.mStd.x && p.x <= L.mStd.x + L.mStd.w && p.y >= L.mStd.y && p.y <= L.mStd.y + L.mStd.h)) {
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
   *  ③ 诊·误差（四拍“试一试” + 结果反推，全部由 solveMeterNetwork 实时算出）
   * ===================================================================== */
  var tryAdapter = {
    compare: function (err, area, done) {
      ML.clear(area);
      var badCfg = JSON.parse(JSON.stringify(err.config));
      badCfg.closed = true;
      var goodCfg = JSON.parse(JSON.stringify(err.config));
      goodCfg.closed = true;
      goodCfg.conn = goodCfg.targetType === 'volt' ? 'series' : 'parallel';
      goodCfg.R = theoreticalR(goodCfg.header, goodCfg.targetType, goodCfg.range);
      goodCfg.rhType = 'divider';
      goodCfg.trimMode = 'none';
      goodCfg.scaleFactor = 1;

      var sBad = solveMeterNetwork(badCfg), sGood = solveMeterNetwork(goodCfg);
      var unit = badCfg.targetType === 'volt' ? 'V' : 'mA';
      var wrap = h('div.cmp-wrap');
      var tbl = h('table.cmp-table',
        h('tr', h('th', '对比组'), h('th', '标准值 (' + unit + ')'), h('th', '改装表读数 (' + unit + ')'), h('th', '表头电流 I₉'), h('th', '相对偏差')),
        h('tr', h('td', '正确操作'), h('td', sGood.stdVal.toFixed(2)), h('td', sGood.convVal.toFixed(2)), h('td', (sGood.IgActual * 1e3).toFixed(3) + ' mA'), h('td', (sGood.relErr * 100).toFixed(2) + '%')),
        h('tr.hl', h('td', '错误操作'), h('td', sBad.stdVal.toFixed(2)), h('td', sBad.convVal.toFixed(2)), h('td', (sBad.IgActual * 1e3).toFixed(3) + ' mA'), h('td', (sBad.relErr * 100).toFixed(2) + '%'))
      );
      wrap.appendChild(tbl);

      var chartDiv = h('div.cmp-chart');
      wrap.appendChild(chartDiv);
      area.appendChild(wrap);

      var ptsGood = [], ptsBad = [], i;
      for (i = 0; i <= 10; i++) {
        var frac = i / 10;
        var g2 = JSON.parse(JSON.stringify(goodCfg));
        var b2 = JSON.parse(JSON.stringify(badCfg));
        if (badCfg.stage === 'convert') {
          g2.testV = g2.range * frac; g2.testI = g2.range * frac;
          b2.testV = b2.range * frac; b2.testI = b2.range * frac;
        } else {
          g2.x = frac; b2.x = frac;
        }
        var sg2 = solveMeterNetwork(g2), sb2 = solveMeterNetwork(b2);
        ptsGood.push([frac, Math.min(goodCfg.range * 2, sg2.convVal)]);
        ptsBad.push([frac, Math.min(goodCfg.range * 2, sb2.convVal)]);
      }
      new ML.Chart(chartDiv, { x: [0, 1], y: [0, goodCfg.range * 1.5], xLabel: badCfg.stage === 'convert' ? '输入比例' : '滑片位置 x', yLabel: '改装示数 / ' + unit, height: 200 })
        .set([
          { pts: ptsGood, color: '#25A870', label: '正确操作' },
          { pts: ptsBad, color: '#C7374B', label: '错误操作' }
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
        var cfg = JSON.parse(JSON.stringify(ERR[c.replay].config));
        cfg.closed = true;
        var s = solveMeterNetwork(cfg);
        var unit = cfg.targetType === 'volt' ? 'V' : 'mA';
        vis.appendChild(h('div.readout-box',
          h('div.readout-item', '标准示数：', h('b', s.stdVal.toFixed(2) + ' ' + unit)),
          h('div.readout-item', '改装示数：', h('b', s.convVal.toFixed(2) + ' ' + unit)),
          h('div.readout-item', '表头电流：', h('b', (s.IgActual * 1e3).toFixed(3) + ' mA')),
          h('div.readout-item', '偏差：', h('b', (s.relErr * 100).toFixed(1) + '%'))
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
            title: '练·真题（电表改装与校准专题）',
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
