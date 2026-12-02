/* E00 scene — 电学基础仪器与读数：五类电学仪器实训台、3×放大镜、错因诊断、四拍对比与结果反推（ES2019）。 */
(function (ML) {
  'use strict';
  var h = ML.h, M = ML.math, P = ML.phys, MT = ML.meters;
  var C = ML.json('ml-content'), Q = ML.json('ml-questions') || [];
  var S = ML.store.init(C.slug, {
    v: 1, tab: 'learn', learnPage: 0, mode: 'guided',
    inst: 'ammeter', streak: 0, done: {}, answers: {}, pDone: {}, solvedInst: {}
  });
  var ERR = {}; C.errors.forEach(function (e) { ERR[e.id] = e; });
  var PROC = {}; C.procedure.forEach(function (p) { PROC[p.id] = p; });
  var INST_LIST = [
    { id: 'ammeter', name: '电流表' },
    { id: 'voltmeter', name: '电压表' },
    { id: 'resbox', name: '电阻箱' },
    { id: 'ohm', name: '多用电表(欧姆)' },
    { id: 'dc', name: '多用电表(直流)' }
  ];
  var randSeed = 23;

  function stageHeight(bannerEl) {
    var ih = window.innerHeight || 600;
    var bh = (bannerEl && !bannerEl.hidden) ? bannerEl.offsetHeight + 6 : 0;
    return ih <= 640 ? Math.max(250, ih - 112 - bh) : 400;
  }

  function rrFill(ctx, x, y, w, hh, r, fill, stroke, lw) {
    ML.stage.draw.rr(ctx, x, y, w, hh, r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1.5; ctx.stroke(); }
  }

  /* =====================================================================
   *  MeterBench：2.5D 高清电表/电阻箱/多用电表交互画布（支持拖动 + 3×放大镜）
   * ===================================================================== */
  function MeterBench(container, opts) {
    opts = opts || {};
    var self = this;
    this.opts = opts;
    this.st = Object.assign({
      type: 'ammeter',
      rangeKey: 'A0.6',
      value: 0.27,
      zeroOffset: 0,
      reversed: false,
      dials: [
        { mult: 1000, digit: 3 },
        { mult: 100, digit: 6 },
        { mult: 10, digit: 0 },
        { mult: 1, digit: 8 }
      ],
      mult: 10,
      trueOhm: 140,
      dcRange: 'V2.5',
      dcVal: 1.30,
      locked: false,
      badge: null,
      badgeOk: false
    }, opts.state || {});

    this.el = h('div.ml-gauge');
    this.el.style.height = (opts.height || 360) + 'px';
    container.appendChild(this.el);

    this.stage = new ML.stage.Stage(this.el, {
      layers: ['bg', 'fg'],
      onResize: function () { self.drawAll(); }
    });
    this.mag = new ML.stage.Magnifier(this.el, { zoom: 3, size: 150 });
    this.dialHits = [];
    this.geom = null;

    this.stage.on('bg', function (ctx, w, hh) { self.drawBg(ctx, w, hh); });
    this.stage.on('fg', function (ctx, w, hh) { self.drawFg(ctx, w, hh); });

    ML.stage.pointer(this.stage.el, {
      down: function (p) {
        if (self.st.locked) return true;
        if (self.st.type === 'resbox') return true;
        return true;
      },
      move: function (p, act) {
        if (act.pressed) {
          self.showMag(p);
          return;
        }
        if (self.st.locked || !act.moved) return;
        self.applyDrag(p);
      },
      up: function (p, act) {
        self.mag.hide();
        if (self.st.locked || act.pressed) return;
        if (!act.moved && self.st.type === 'resbox') {
          for (var i = 0; i < self.dialHits.length; i++) {
            var d = self.dialHits[i];
            if (Math.hypot(p.x - d.cx, p.y - d.cy) <= d.r + 8) {
              self.st.dials[i].digit = (self.st.dials[i].digit + 1) % 10;
              self.stage.invalidate();
              if (self.opts.onChange) self.opts.onChange(self.st);
              return;
            }
          }
        } else if (!act.moved && self.st.type !== 'resbox') {
          self.applyDrag(p);
        }
      },
      press: function (p) {
        self.showMag(p);
      }
    });
    this.drawAll();
  }

  MeterBench.prototype.set = function (st) {
    this.st = Object.assign({}, this.st, st || {});
    this.drawAll();
  };

  MeterBench.prototype.drawAll = function () {
    this.stage.invalidate();
  };

  MeterBench.prototype.showMag = function (p) {
    var bg = this.stage.layer('bg').canvas;
    var fg = this.stage.layer('fg').canvas;
    var lbl = this.st.type === 'resbox' ? '3× 放大观察旋钮' : '3× 放大读数';
    this.mag.show([bg, fg], p.x, p.y, this.stage.dpr, lbl);
  };

  MeterBench.prototype.applyDrag = function (p) {
    var g = this.geom;
    if (!g || this.st.type === 'resbox') return;
    var dx = p.x - g.cx, dy = p.y - g.cy;
    var ang = Math.atan2(dy, dx);
    if (ang < 0) ang += Math.PI * 2;
    var f = (ang - g.a0) / (g.a1 - g.a0);
    f = P.clamp(f, 0.02, 0.98);
    if (this.st.type === 'ammeter' || this.st.type === 'voltmeter') {
      var sp = MT.getSpec(this.st.rangeKey);
      var step = sp.div / 2;
      var raw = f * sp.max;
      this.st.value = +(Math.round(raw / step) * step).toFixed(sp.dec);
      this.st.reversed = false;
    } else if (this.st.type === 'ohm') {
      var scale = MT.ohmmeter.fracToBaseScale(f, 15);
      scale = Math.max(0.5, Math.min(500, Math.round(scale * 2) / 2));
      this.st.trueOhm = +(scale * this.st.mult).toFixed(1);
    } else if (this.st.type === 'dc') {
      var spDc = MT.getSpec(this.st.dcRange);
      var stepDc = spDc.div / 2;
      this.st.dcVal = +(Math.round((f * spDc.max) / stepDc) * stepDc).toFixed(spDc.dec);
    }
    this.stage.invalidate();
    if (this.opts.onChange) this.opts.onChange(this.st);
  };

  MeterBench.prototype.drawBg = function (ctx, w, hh) {
    ctx.fillStyle = '#F6F9FD';
    ctx.fillRect(0, 0, w, hh);
    if (w < 40 || hh < 40) { this.geom = null; return; }
    var s = this.st;
    if (s.type === 'ammeter' || s.type === 'voltmeter') {
      this.drawDualMeterBg(ctx, w, hh);
    } else if (s.type === 'resbox') {
      this.drawResBoxBg(ctx, w, hh);
    } else {
      this.drawMultimeterBg(ctx, w, hh);
    }
  };

  MeterBench.prototype.drawFg = function (ctx, w, hh) {
    if (w < 40 || hh < 40 || !this.geom) return;
    var s = this.st;
    if (s.type === 'ammeter' || s.type === 'voltmeter') {
      this.drawDualMeterFg(ctx, w, hh);
    } else if (s.type === 'resbox') {
      this.drawResBoxFg(ctx, w, hh);
    } else {
      this.drawMultimeterFg(ctx, w, hh);
    }
    if (s.badge) {
      var bw = Math.min(w - 24, ctx.measureText(s.badge).width + 24);
      bw = Math.max(100, bw);
      rrFill(ctx, 12, 10, bw, 26, 13, s.badgeOk ? '#E8F7F0' : '#FDECEF', s.badgeOk ? '#BCE6D2' : '#F2BFC8', 1.5);
      ML.stage.draw.text(ctx, s.badge, 12 + bw / 2, 23, {
        size: 12, weight: 700, color: s.badgeOk ? '#17784F' : '#C7374B', align: 'center', base: 'middle'
      });
    }
  };

  MeterBench.prototype.drawDualMeterBg = function (ctx, w, hh) {
    var s = this.st;
    var isA = s.type === 'ammeter';
    var padX = Math.max(16, (w - Math.min(w - 32, hh * 1.45)) / 2);
    var mw = w - padX * 2, mh = hh - 20;
    var mx = padX, my = 10;
    rrFill(ctx, mx, my, mw, mh, 16, '#FFFFFF', '#B7C7DD', 2);
    var winH = mh * 0.64;
    rrFill(ctx, mx + 12, my + 12, mw - 24, winH, 12, '#FAFBFD', '#D4E1F2', 1.5);

    var cx = mx + mw / 2;
    var cy = my + 12 + winH * 0.84;
    var R = Math.max(20, Math.min((mw - 40) * 0.44, winH * 0.72));
    var a0 = Math.PI * 1.17, a1 = Math.PI * 1.83;
    this.geom = { cx: cx, cy: cy, R: R, a0: a0, a1: a1 };

    // 反光镜面弧
    ctx.save();
    ctx.strokeStyle = 'rgba(18,169,196,0.28)';
    ctx.lineWidth = Math.max(4, R * 0.055);
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.72, a0 + 0.03, a1 - 0.03);
    ctx.stroke();

    // 刻度弧与 30 小格
    ctx.strokeStyle = '#10233F';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(cx, cy, R, a0, a1);
    ctx.stroke();

    var topLabels = isA ? ['0', '1', '2', '3'] : ['0', '5', '10', '15'];
    var botLabels = isA ? ['0', '0.2', '0.4', '0.6'] : ['0', '1', '2', '3'];
    var bigActive = isA ? (s.rangeKey === 'A3') : (s.rangeKey === 'V15');

    for (var i = 0; i <= 30; i++) {
      var f = i / 30, ang = a0 + f * (a1 - a0);
      var isMaj = (i % 10 === 0), isMid = (!isMaj && i % 5 === 0);
      var rIn = R - (isMaj ? 14 : (isMid ? 10 : 6));
      ctx.strokeStyle = '#10233F';
      ctx.lineWidth = isMaj ? 2 : (isMid ? 1.4 : 1);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      ctx.lineTo(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
      ctx.stroke();

      if (isMaj) {
        var idx = i / 10;
        var fSz = Math.max(11, Math.min(14, Math.round(R * 0.095)));
        ML.stage.draw.text(ctx, topLabels[idx], cx + Math.cos(ang) * (R + 15), cy + Math.sin(ang) * (R + 15), {
          size: fSz, weight: bigActive ? 700 : 500, color: bigActive ? '#1661FF' : '#4A5B73', align: 'center', base: 'middle'
        });
        ML.stage.draw.text(ctx, botLabels[idx], cx + Math.cos(ang) * (R - 24), cy + Math.sin(ang) * (R - 24), {
          size: fSz, weight: !bigActive ? 700 : 500, color: !bigActive ? '#1661FF' : '#4A5B73', align: 'center', base: 'middle'
        });
      }
    }

    // 符号 A / V 与机械调零螺钉
    ML.stage.draw.text(ctx, isA ? 'A' : 'V', cx, cy - R * 0.34, {
      size: Math.max(18, Math.round(R * 0.16)), weight: 700, color: isA ? '#1661FF' : '#C7374B', align: 'center', base: 'middle'
    });
    // 机械调零旋钮
    var zy = my + 12 + winH + 14;
    ctx.fillStyle = '#D5DEE8';
    ctx.beginPath(); ctx.arc(cx, zy, 8, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#6F819A'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - 5, zy - 3); ctx.lineTo(cx + 5, zy + 3); ctx.stroke();
    ML.stage.draw.text(ctx, '机械调零', cx, zy + 15, { size: 10.5, weight: 500, color: '#6F819A', align: 'center', base: 'middle' });

    // 3 个接线柱
    var ty = my + mh - 24;
    var txs = [mx + mw * 0.22, mx + mw * 0.50, mx + mw * 0.78];
    var tLabels = isA ? ['−', '0.6', '3'] : ['−', '3', '15'];
    var activeIdx = bigActive ? 2 : 1;
    for (var k = 0; k < 3; k++) {
      var isNeg = k === 0;
      var isConn = isNeg || k === activeIdx;
      ctx.fillStyle = isNeg ? '#233044' : '#D9383A';
      ctx.beginPath(); ctx.arc(txs[k], ty, 9, 0, Math.PI * 2); ctx.fill();
      if (isConn) {
        ctx.strokeStyle = isNeg ? '#233044' : '#D9383A';
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(txs[k], ty, 13, 0, Math.PI * 2); ctx.stroke();
        // 导线示意
        ctx.beginPath();
        ctx.moveTo(txs[k], ty + 9);
        ctx.lineTo(txs[k] + (isNeg ? -18 : 18), my + mh + 8);
        ctx.stroke();
      }
      ML.stage.draw.text(ctx, tLabels[k], txs[k] + 16, ty, {
        size: 13, weight: 700, color: isNeg ? '#233044' : '#D9383A', align: 'left', base: 'middle'
      });
    }
    ctx.restore();
  };

  MeterBench.prototype.drawDualMeterFg = function (ctx) {
    var g = this.geom, s = this.st;
    if (!g) return;
    var sp = MT.getSpec(s.rangeKey);
    var frac = (s.value + (s.zeroOffset || 0)) / sp.max;
    if (s.reversed) frac = -0.075;
    frac = P.clamp(frac, -0.085, 1.07);
    var pAng = g.a0 + frac * (g.a1 - g.a0);

    ctx.save();
    ctx.strokeStyle = '#D9383A';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(g.cx, g.cy);
    ctx.lineTo(g.cx + Math.cos(pAng) * (g.R - 2), g.cy + Math.sin(pAng) * (g.R - 2));
    ctx.stroke();
    ctx.fillStyle = '#10233F';
    ctx.beginPath();
    ctx.arc(g.cx, g.cy, 6, 0, Math.PI * 2);
    ctx.fill();

    if (s.reversed) {
      ML.stage.draw.text(ctx, '指针反偏！正负接线柱接反', g.cx, g.cy - g.R * 0.56, {
        size: 13, weight: 700, color: '#C7374B', align: 'center', base: 'middle'
      });
    } else if (Math.abs(s.zeroOffset || 0) > 1e-6) {
      ML.stage.draw.text(ctx, '空载零偏 +' + s.zeroOffset.toFixed(2) + ' ' + sp.unit, g.cx, g.cy - g.R * 0.56, {
        size: 12, weight: 700, color: '#E69B2D', align: 'center', base: 'middle'
      });
    }
    ctx.restore();
  };

  MeterBench.prototype.drawResBoxBg = function (ctx, w, hh) {
    var pw = Math.min(w - 28, 460), ph = Math.min(hh - 28, 220);
    var x = (w - pw) / 2, y = (hh - ph) / 2;
    rrFill(ctx, x, y, pw, ph, 16, '#F5F7FA', '#9AA9BE', 2);
    ML.stage.draw.text(ctx, '旋钮式电阻箱（点击旋钮可逐格递增）', x + 16, y + 24, {
      size: 13, weight: 700, color: '#10233F'
    });
    // 两端接线柱
    ctx.fillStyle = '#233044';
    ctx.beginPath(); ctx.arc(x + pw - 52, y + 22, 7, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#D9383A';
    ctx.beginPath(); ctx.arc(x + pw - 24, y + 22, 7, 0, Math.PI * 2); ctx.fill();
    this.geom = { x: x, y: y, w: pw, h: ph };
  };

  MeterBench.prototype.drawResBoxFg = function (ctx) {
    var g = this.geom, dials = this.st.dials || [];
    if (!g || !dials.length) return;
    this.dialHits = [];
    var colW = (g.w - 32) / dials.length;
    ctx.save();
    for (var i = 0; i < dials.length; i++) {
      var cx = g.x + 16 + colW * (i + 0.5);
      var cy = g.y + g.h * 0.54;
      var r = Math.min(colW * 0.34, g.h * 0.24, 34);
      this.dialHits.push({ cx: cx, cy: cy, r: r });

      // 旋钮外圈刻度数字（上方为当前选中）
      ctx.fillStyle = '#233044';
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#6F819A'; ctx.lineWidth = 2.5; ctx.stroke();

      // 指示三角
      ctx.fillStyle = '#E69B2D';
      ctx.beginPath();
      ctx.moveTo(cx, cy - r - 6);
      ctx.lineTo(cx - 6, cy - r - 15);
      ctx.lineTo(cx + 6, cy - r - 15);
      ctx.closePath();
      ctx.fill();

      ML.stage.draw.text(ctx, String(dials[i].digit), cx, cy, {
        size: Math.max(16, Math.round(r * 0.65)), weight: 700, color: '#FFFFFF', align: 'center', base: 'middle'
      });
      ML.stage.draw.text(ctx, '×' + dials[i].mult, cx, cy + r + 18, {
        size: 13, weight: 700, color: '#455A75', align: 'center', base: 'middle'
      });
    }
    ctx.restore();
  };

  MeterBench.prototype.drawMultimeterBg = function (ctx, w, hh) {
    var s = this.st;
    var mw = Math.min(w - 28, hh * 1.38), mh = hh - 16;
    var mx = (w - mw) / 2, my = 8;
    rrFill(ctx, mx, my, mw, mh, 18, '#233044', '#10233F', 2);
    var winH = mh * 0.66;
    rrFill(ctx, mx + 14, my + 12, mw - 28, winH, 12, '#FAFBFD', '#8E99A6', 1.5);

    var cx = mx + mw / 2;
    var cy = my + 12 + winH * 0.85;
    var R = Math.max(20, Math.min((mw - 48) * 0.44, winH * 0.72));
    var a0 = Math.PI * 1.16, a1 = Math.PI * 1.84;
    this.geom = { cx: cx, cy: cy, R: R, a0: a0, a1: a1 };

    ctx.save();
    // 1. 最外圈 Ω 刻度（右 0 左 ∞）
    var isOhm = s.type === 'ohm';
    ctx.strokeStyle = isOhm ? '#10233F' : '#8E99A6';
    ctx.lineWidth = isOhm ? 1.8 : 1.2;
    ctx.beginPath(); ctx.arc(cx, cy, R, a0, a1); ctx.stroke();

    var ohmMarks = [0, 1, 2, 5, 10, 15, 20, 30, 50, 100, 200, 500];
    for (var i = 0; i < ohmMarks.length; i++) {
      var val = ohmMarks[i];
      var f = MT.ohmmeter.baseScaleToFrac(val, 15);
      var ang = a0 + f * (a1 - a0);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * (R - 7), cy + Math.sin(ang) * (R - 7));
      ctx.lineTo(cx + Math.cos(ang) * (R + 2), cy + Math.sin(ang) * (R + 2));
      ctx.stroke();
      if ([0, 2, 5, 10, 15, 20, 30, 50, 100, 500].indexOf(val) >= 0) {
        ML.stage.draw.text(ctx, String(val), cx + Math.cos(ang) * (R + 13), cy + Math.sin(ang) * (R + 13), {
          size: 10.5, weight: val === 15 ? 700 : 500, color: isOhm ? '#10233F' : '#8E99A6', align: 'center', base: 'middle'
        });
      }
    }
    ML.stage.draw.text(ctx, '∞', cx + Math.cos(a0) * (R + 13), cy + Math.sin(a0) * (R + 13), {
      size: 11, weight: 700, color: isOhm ? '#10233F' : '#8E99A6', align: 'center', base: 'middle'
    });
    ML.stage.draw.text(ctx, 'Ω', cx + Math.cos(a0 - 0.06) * (R - 14), cy + Math.sin(a0 - 0.06) * (R - 14), {
      size: 11, weight: 700, color: isOhm ? '#10233F' : '#8E99A6', align: 'center', base: 'middle'
    });

    // 2. 内圈均匀直流刻度（0-50 小格）
    var R2 = R * 0.77;
    ctx.strokeStyle = !isOhm ? '#1661FF' : '#7FA3E8';
    ctx.lineWidth = !isOhm ? 1.8 : 1.1;
    ctx.beginPath(); ctx.arc(cx, cy, R2, a0, a1); ctx.stroke();
    var dcSpec = MT.getSpec(s.dcRange || 'V2.5');
    for (var k = 0; k <= 50; k++) {
      var fk = k / 50, ak = a0 + fk * (a1 - a0);
      var maj = (k % 10 === 0), mid = (!maj && k % 5 === 0);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ak) * (R2 - (maj ? 10 : (mid ? 7 : 4))), cy + Math.sin(ak) * (R2 - (maj ? 10 : (mid ? 7 : 4))));
      ctx.lineTo(cx + Math.cos(ak) * R2, cy + Math.sin(ak) * R2);
      ctx.stroke();
      if (maj) {
        var lbl = !isOhm ? String(+(dcSpec.max * fk).toFixed(1)) : String(k);
        ML.stage.draw.text(ctx, lbl, cx + Math.cos(ak) * (R2 - 17), cy + Math.sin(ak) * (R2 - 17), {
          size: 10.5, weight: !isOhm ? 700 : 500, color: !isOhm ? '#1661FF' : '#7FA3E8', align: 'center', base: 'middle'
        });
      }
    }

    // 底部挡位显示与插孔
    var modeTxt = isOhm ? ('欧姆挡：×' + s.mult + ' Ω') : ('直流挡：' + dcSpec.name);
    ML.stage.draw.text(ctx, modeTxt, cx, my + mh - 24, {
      size: 13.5, weight: 700, color: '#FFFFFF', align: 'center', base: 'middle'
    });
    // 红黑插孔
    ctx.fillStyle = '#D9383A';
    ctx.beginPath(); ctx.arc(mx + mw * 0.20, my + mh - 24, 8, 0, Math.PI * 2); ctx.fill();
    ML.stage.draw.text(ctx, '+', mx + mw * 0.20 + 13, my + mh - 24, { size: 12, weight: 700, color: '#FF8A8C', align: 'left', base: 'middle' });
    ctx.fillStyle = '#10233F';
    ctx.beginPath(); ctx.arc(mx + mw * 0.80, my + mh - 24, 8, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#8E99A6'; ctx.lineWidth = 1.5; ctx.stroke();
    ML.stage.draw.text(ctx, '−', mx + mw * 0.80 - 13, my + mh - 24, { size: 12, weight: 700, color: '#DCE5F0', align: 'right', base: 'middle' });
    ctx.restore();
  };

  MeterBench.prototype.drawMultimeterFg = function (ctx) {
    var g = this.geom, s = this.st;
    if (!g) return;
    var frac = 0.5;
    if (s.type === 'ohm') {
      frac = MT.ohmmeter.baseScaleToFrac(s.trueOhm / (s.mult || 1), 15);
    } else {
      var spDc = MT.getSpec(s.dcRange || 'V2.5');
      frac = (s.dcVal || 0) / spDc.max;
    }
    frac = P.clamp(frac + (s.zeroOffset || 0), -0.04, 1.04);
    var pAng = g.a0 + frac * (g.a1 - g.a0);
    ctx.save();
    ctx.strokeStyle = '#D9383A';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(g.cx, g.cy);
    ctx.lineTo(g.cx + Math.cos(pAng) * (g.R - 1), g.cy + Math.sin(pAng) * (g.R - 1));
    ctx.stroke();
    ctx.fillStyle = '#10233F';
    ctx.beginPath(); ctx.arc(g.cx, g.cy, 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  };

  /* =====================================================================
   *  读数真值与错因诊断包装
   * ===================================================================== */
  function expectInfo(st) {
    if (st.type === 'ammeter' || st.type === 'voltmeter') {
      var sp = MT.getSpec(st.rangeKey);
      return { val: MT.formatReading(st.value, st.rangeKey, st.zeroOffset || 0), unit: sp.unit };
    }
    if (st.type === 'resbox') {
      return { val: String(MT.resBox.value(st.dials)), unit: 'Ω' };
    }
    if (st.type === 'ohm') {
      return { val: String(Math.round(st.trueOhm)), unit: 'Ω' };
    }
    var spDc = MT.getSpec(st.dcRange || 'V2.5');
    return { val: MT.formatReading(st.dcVal, st.dcRange, 0), unit: spDc.unit };
  }

  function diagnoseState(inputStr, st) {
    var res;
    if (st.type === 'ammeter' || st.type === 'voltmeter') {
      if (st.reversed) {
        res = MT.diagnosePointer(inputStr, st.value, st.rangeKey, { reversed: true });
        res.errorId = 'E4';
        return res;
      }
      var sp = MT.getSpec(st.rangeKey);
      var zOff = st.zeroOffset || 0;
      if (Math.abs(zOff) > 1e-6) {
        var v = M.parseNum(inputStr);
        if (isFinite(v) && Math.abs(v - (st.value + zOff)) <= sp.tol) {
          return {
            ok: false, okVal: false, okSig: false, code: 'E_ZERO', errorId: 'E3',
            msg: '未机械调零！指针受空载零偏 +' + zOff.toFixed(2) + ' ' + sp.unit + ' 影响，应先机械调零后再读真实值 ' + st.value.toFixed(sp.dec) + ' ' + sp.unit + '。'
          };
        }
      }
      res = MT.diagnosePointer(inputStr, st.value, st.rangeKey, { zeroOffset: 0, reversed: false });
      if (!res.ok) {
        if (res.code === 'E_WRONG_RANGE') res.errorId = 'E1';
        else if (res.code === 'E_ESTIMATE') res.errorId = 'E2';
        else res.errorId = 'E2';
      }
      return res;
    }
    if (st.type === 'resbox') {
      return MT.resBox.diagnose(inputStr, st.dials);
    }
    if (st.type === 'ohm') {
      res = MT.ohmmeter.diagnose(inputStr, st.trueOhm, st.mult);
      if (!res.ok && res.code === 'E_MULT') res.errorId = 'E5';
      return res;
    }
    res = MT.diagnosePointer(inputStr, st.dcVal, st.dcRange, {});
    if (!res.ok) res.errorId = 'E2';
    return res;
  }

  /* =====================================================================
   *  ② 做·实验
   * ===================================================================== */
  var bench = null;
  function Bench(el) {
    var self = this;
    this.el = el;
    this.mode = S.mode || 'guided';
    this.input = '';
    this.fb = null;
    this.pDone = S.pDone || {};
    this.solvedInst = S.solvedInst || {};
    this.freeTags = [];
    this.st = {
      type: S.inst || 'ammeter',
      rangeKey: 'A0.6',
      value: 0.27,
      zeroOffset: 0,
      reversed: false,
      dials: [
        { mult: 1000, digit: 3 },
        { mult: 100, digit: 6 },
        { mult: 10, digit: 0 },
        { mult: 1, digit: 8 }
      ],
      mult: 10,
      trueOhm: 140,
      dcRange: 'V2.5',
      dcVal: 1.30
    };

    var modeChips = h('div.seg',
      h('button.chip', { type: 'button', data: { v: 'guided' }, onclick: function () { self.setMode('guided'); } }, '引导模式'),
      h('button.chip', { type: 'button', data: { v: 'free' }, onclick: function () { self.setMode('free'); } }, '自由模式'));
    this.modeChips = modeChips;

    this.instChips = h('div.seg', INST_LIST.map(function (it) {
      return h('button.chip', { type: 'button', data: { v: it.id }, onclick: function () { self.setInst(it.id); } }, it.name);
    }));
    var randBtn = h('button.btn.primary', { type: 'button', onclick: function () { self.randomize(); } }, '随机出题');
    this.bannerEl = h('div.bench-banner', { hidden: true });
    var topBar = h('div.bench-top', modeChips, this.instChips, h('div.spacer'), randBtn);

    this.stageWrap = h('div.bench-stage-wrap');
    this.side = h('aside.bench-side');
    this.benchEl = h('div.bench', topBar, this.bannerEl, h('div.bench-row', this.stageWrap, this.side));
    el.appendChild(this.benchEl);

    this.meter = new MeterBench(this.stageWrap, {
      height: stageHeight(this.bannerEl),
      state: this.st,
      onChange: function (st) {
        self.st = Object.assign(self.st, st);
        self.fb = null;
        self.renderFb();
      }
    });

    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(function () {
        var nh = stageHeight(self.bannerEl);
        if (self.meter && self.meter.el && Math.abs(parseInt(self.meter.el.style.height, 10) - nh) > 4) {
          self.meter.el.style.height = nh + 'px';
        }
      });
      this._ro.observe(document.body);
    }

    this.setMode(this.mode, true);
    this.setInst(this.st.type, true);
  }

  Bench.prototype.setBanner = function (html) {
    this.bannerEl.hidden = !html;
    this.bannerEl.innerHTML = html || '';
    var nh = stageHeight(this.bannerEl);
    if (this.meter && this.meter.el) this.meter.el.style.height = nh + 'px';
  };

  Bench.prototype.setMode = function (m, silent) {
    this.mode = m; S.mode = m; ML.store.save();
    ML.$$('.chip', this.modeChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === m); });
    if (!silent) {
      this.setBanner(null);
      ML.toast(m === 'guided' ? '引导模式：按规范完成五类仪器读数' : '自由模式：自由调节电表、随时检验读数');
    }
    this.renderSide();
  };

  Bench.prototype.setInst = function (id, silent) {
    this.st.type = id;
    this.st.reversed = false;
    this.st.zeroOffset = 0;
    if (id === 'ammeter' && this.st.rangeKey !== 'A0.6' && this.st.rangeKey !== 'A3') {
      this.st.rangeKey = 'A0.6'; this.st.value = 0.27;
    } else if (id === 'voltmeter' && this.st.rangeKey !== 'V3' && this.st.rangeKey !== 'V15') {
      this.st.rangeKey = 'V3'; this.st.value = 2.20;
    }
    S.inst = id; ML.store.save();
    ML.$$('.chip', this.instChips).forEach(function (c) { c.classList.toggle('on', c.dataset.v === id); });
    this.input = ''; this.fb = null;
    this.meter.set(this.st);
    if (!silent) this.renderSide();
    else this.renderSide();
  };

  Bench.prototype.randomize = function () {
    this.solvedReading = null;
    var rnd = P.rng(randSeed += 17), s = this.st;
    s.reversed = false; s.zeroOffset = 0;
    if (s.type === 'ammeter') {
      s.rangeKey = rnd.int(0, 1) ? 'A0.6' : 'A3';
      var sp = MT.getSpec(s.rangeKey);
      s.value = +(rnd.int(6, 54) * (sp.div / 2)).toFixed(sp.dec);
    } else if (s.type === 'voltmeter') {
      s.rangeKey = rnd.int(0, 1) ? 'V3' : 'V15';
      var spV = MT.getSpec(s.rangeKey);
      s.value = +(rnd.int(8, 56) * (spV.div / 2)).toFixed(spV.dec);
    } else if (s.type === 'resbox') {
      for (var i = 0; i < s.dials.length; i++) s.dials[i].digit = rnd.int(0, 9);
    } else if (s.type === 'ohm') {
      var mults = [1, 10, 100, 1000];
      s.mult = mults[rnd.int(0, 3)];
      var bases = [2, 5, 8, 10, 12, 14, 15, 18, 20, 25, 30, 40, 50];
      s.trueOhm = bases[rnd.int(0, bases.length - 1)] * s.mult;
    } else {
      var dcs = ['V2.5', 'V10', 'mA50'];
      s.dcRange = dcs[rnd.int(0, 2)];
      var spDc = MT.getSpec(s.dcRange);
      s.dcVal = +(rnd.int(10, 90) * (spDc.div / 2)).toFixed(spDc.dec);
    }
    this.input = ''; this.fb = null;
    this.meter.set(s);
    this.renderSide();
    ML.toast('已生成新题目，可长按表盘用 3× 放大镜观察', 'info');
  };

  Bench.prototype.nudge = function (delta) {
    var s = this.st;
    if (s.type === 'ammeter' || s.type === 'voltmeter') {
      var sp = MT.getSpec(s.rangeKey);
      s.value = P.clamp(+(s.value + delta * (sp.div / 2)).toFixed(sp.dec), 0, sp.max);
      s.reversed = false;
    } else if (s.type === 'ohm') {
      var base = s.trueOhm / s.mult;
      base = P.clamp(Math.round((base + delta) * 2) / 2, 1, 100);
      s.trueOhm = +(base * s.mult).toFixed(1);
    } else if (s.type === 'dc') {
      var spDc = MT.getSpec(s.dcRange);
      s.dcVal = P.clamp(+(s.dcVal + delta * (spDc.div / 2)).toFixed(spDc.dec), 0, spDc.max);
    } else if (s.type === 'resbox') {
      s.dials[3].digit = (s.dials[3].digit + delta + 10) % 10;
    }
    this.fb = null;
    this.meter.set(s);
    this.renderFb();
  };

  Bench.prototype.markStep = function (id) {
    this.pDone[id] = true;
    S.pDone = this.pDone;
    ML.store.set({ pDone: this.pDone });
  };

  Bench.prototype.submitReading = function () {
    var s = this.st;
    var readingKey = JSON.stringify(s);
    if (this.solvedReading === readingKey) { ML.toast('本题已完成，可换一组读数再练习。'); return; }
    var res = diagnoseState(this.input, s);
    this.fb = res;
    if (res.ok) {
      this.solvedReading = readingKey;
      S.streak = (S.streak || 0) + 1;
      this.solvedInst[s.type] = true;
      this.markStep('P1');
      this.markStep('P2');
      if (Math.abs(s.zeroOffset || 0) > 1e-6) this.markStep('P3');
      if (!s.reversed && (s.type === 'ammeter' || s.type === 'voltmeter')) this.markStep('P4');
      if (s.type === 'ohm') this.markStep('P5');
      ML.store.set({ streak: S.streak, solvedInst: this.solvedInst });
      ML.toast('读数规范正确！已连对 ' + S.streak + ' 次', 'ok');
    } else {
      S.streak = 0;
      ML.store.set({ streak: 0 });
      if (this.mode === 'free' && res.errorId && ERR[res.errorId] && this.freeTags.indexOf(res.errorId) < 0) {
        this.freeTags.push(res.errorId);
      }
    }
    this.renderSide();
  };

  Bench.prototype.renderFb = function () {
    if (!this.fbBox) return;
    ML.clear(this.fbBox);
    if (!this.fb) {
      this.fbBox.className = 'e00-fb';
      this.fbBox.textContent = '长按表盘可呼出 3× 放大镜；拖动指针或点旋钮可调示数。';
      return;
    }
    var r = this.fb;
    this.fbBox.className = 'e00-fb ' + (r.ok ? 'ok' : 'bad');
    this.fbBox.appendChild(h('div', (r.ok ? '✓ ' : '✕ ') + r.msg));
    if (!r.ok && r.errorId && ERR[r.errorId]) {
      this.fbBox.appendChild(h('button.link', { type: 'button', onclick: function () { openTry(r.errorId); } }, '为什么这样错？试一试 →'));
    }
  };

  Bench.prototype.renderSide = function () {
    var self = this, s = this.st, side = this.side;
    if (!side) return;
    ML.clear(side);
    var row = function () { return h('div.side-row', Array.prototype.slice.call(arguments)); };
    function chip(label, on, fn) { return h('button.chip' + (on ? '.on' : ''), { type: 'button', onclick: fn }, label); }

    var ctl = h('div.side-ctl');
    ctl.appendChild(h('div.side-k', h('span', '参数与读数'), h('span', { style: { color: '#17784F' } }, '连对 ' + (S.streak || 0) + ' 次')));

    if (s.type === 'ammeter') {
      ctl.appendChild(row(h('span.side-l', '量程'),
        chip('0~0.6 A', s.rangeKey === 'A0.6', function () { s.rangeKey = 'A0.6'; s.value = 0.27; self.input = ''; self.fb = null; self.meter.set(s); self.renderSide(); }),
        chip('0~3 A', s.rangeKey === 'A3', function () { s.rangeKey = 'A3'; s.value = 1.35; self.input = ''; self.fb = null; self.meter.set(s); self.renderSide(); })));
      ctl.appendChild(row(h('span.side-l', '接线'),
        chip('红进黑出', !s.reversed, function () { s.reversed = false; self.fb = null; self.meter.set(s); self.renderSide(); }),
        chip('正负反接', !!s.reversed, function () { s.reversed = true; self.fb = null; self.meter.set(s); self.renderSide(); })));
    } else if (s.type === 'voltmeter') {
      ctl.appendChild(row(h('span.side-l', '量程'),
        chip('0~3 V', s.rangeKey === 'V3', function () { s.rangeKey = 'V3'; s.value = 2.20; self.input = ''; self.fb = null; self.meter.set(s); self.renderSide(); }),
        chip('0~15 V', s.rangeKey === 'V15', function () { s.rangeKey = 'V15'; s.value = 11.0; self.input = ''; self.fb = null; self.meter.set(s); self.renderSide(); })));
      ctl.appendChild(row(h('span.side-l', '调零'),
        chip('已调零', Math.abs(s.zeroOffset || 0) < 1e-6, function () { s.zeroOffset = 0; self.fb = null; self.meter.set(s); self.renderSide(); }),
        chip('零偏+0.2', Math.abs((s.zeroOffset || 0) - 0.2) < 1e-6, function () { s.zeroOffset = 0.2; s.rangeKey = 'V3'; s.value = 1.60; self.fb = null; self.meter.set(s); self.renderSide(); })));
    } else if (s.type === 'resbox') {
      ctl.appendChild(row(h('span.side-l', '预设'),
        chip('3608 Ω', false, function () { s.dials = [{ mult: 1000, digit: 3 }, { mult: 100, digit: 6 }, { mult: 10, digit: 0 }, { mult: 1, digit: 8 }]; self.input = ''; self.fb = null; self.meter.set(s); self.renderSide(); }),
        chip('归零', false, function () { s.dials = [{ mult: 1000, digit: 0 }, { mult: 100, digit: 0 }, { mult: 10, digit: 0 }, { mult: 1, digit: 0 }]; self.input = ''; self.fb = null; self.meter.set(s); self.renderSide(); })));
    } else if (s.type === 'ohm') {
      ctl.appendChild(row(h('span.side-l', '倍率'),
        [1, 10, 100, 1000].map(function (m) {
          return chip('×' + m, s.mult === m, function () {
            var base = s.trueOhm / (s.mult || 1);
            s.mult = m;
            s.trueOhm = +(base * m).toFixed(1);
            self.input = ''; self.fb = null; self.meter.set(s); self.renderSide();
          });
        })));
    } else if (s.type === 'dc') {
      ctl.appendChild(row(h('span.side-l', '挡位'),
        [['V2.5', '2.5 V'], ['V10', '10 V'], ['mA50', '50 mA']].map(function (it) {
          return chip(it[1], s.dcRange === it[0], function () {
            s.dcRange = it[0];
            s.dcVal = it[0] === 'V2.5' ? 1.30 : (it[0] === 'V10' ? 5.2 : 26.0);
            self.input = ''; self.fb = null; self.meter.set(s); self.renderSide();
          });
        })));
    }

    ctl.appendChild(row(h('span.side-l', '微调'),
      chip('−', false, function () { self.nudge(-1); }),
      chip('+', false, function () { self.nudge(1); }),
      chip('看答案', false, function () {
        var ex = expectInfo(s);
        ML.toast('参考读数：' + ex.val + ' ' + ex.unit, 'info');
      })));

    var unitLbl = expectInfo(s).unit;
    var disp = h('div.e00-disp' + (this.input ? '' : '.empty'), {
      tabindex: '0', role: 'textbox', 'aria-label': '输入电表读数',
      onkeydown: function (e) {
        if (/^[0-9.]$/.test(e.key)) {
          if (e.key === '.' && self.input.indexOf('.') >= 0) { e.preventDefault(); return; }
          self.input += e.key; updateDisp(); e.preventDefault();
        } else if (e.key === 'Backspace') {
          self.input = self.input.slice(0, -1); updateDisp(); e.preventDefault();
        } else if (e.key === 'Enter') {
          self.submitReading(); e.preventDefault();
        }
      }
    }, this.input || '点下面数字键输入读数');
    function updateDisp() {
      disp.textContent = self.input || '点下面数字键输入读数';
      disp.classList.toggle('empty', !self.input);
    }
    var checkBtn = h('button.btn.primary', { type: 'button', onclick: function () { self.submitReading(); } }, '判分');
    ctl.appendChild(h('div.e00-read-row', disp, h('span.e00-unit', unitLbl), checkBtn));

    var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '.', '⌫'];
    ctl.appendChild(h('div.e00-pad', keys.map(function (k) {
      return h('button.e00-k', { type: 'button', onclick: function () {
        if (k === '⌫') self.input = self.input.slice(0, -1);
        else if (k === '.' && self.input.indexOf('.') >= 0) return;
        else self.input += k;
        updateDisp();
      } }, k);
    })));

    this.fbBox = h('div.e00-fb');
    ctl.appendChild(this.fbBox);
    this.renderFb();
    side.appendChild(ctl);

    if (this.mode === 'guided') {
      side.appendChild(h('div.side-k', '操作与读数规范'));
      var ids = ['P1', 'P2', 'P3', 'P4', 'P5'], curId = null;
      for (var i = 0; i < ids.length; i++) { if (!this.pDone[ids[i]]) { curId = ids[i]; break; } }
      var ol = h('ol.steps', ids.map(function (id) {
        var p = PROC[id];
        if (!p) return null;
        var ok = !!self.pDone[id], isCur = id === curId;
        return h('li' + (ok ? '.ok' : '') + (isCur ? '.cur' : ''),
          h('div.st-t', (ok ? '✓ ' : isCur ? '▸ ' : '') + p.title),
          h('div.st-how', { html: M.tex(p.how) + (p.why ? '<div class="st-why">理由：' + M.tex(p.why) + '</div>' : '') }),
          p.errorId ? h('button.link.sm', { type: 'button', onclick: function () { openTry(p.errorId); } }, '试一试 →') : null);
      }));
      side.appendChild(ol);
    } else {
      side.appendChild(h('div.side-k', '自由模式错因标签'));
      if (this.freeTags.length) {
        side.appendChild(h('div.ana-tags', this.freeTags.map(function (id) {
          return h('button.tag.err', { type: 'button', onclick: function () { openTry(id); } }, '✕ ' + ERR[id].name + ' → 试一试');
        })));
      } else {
        side.appendChild(h('div.st-how', '可自由调节指针或旋钮并判分；若触及典型错因，这里会自动记录纠错标签。'));
      }
    }
  };

  /* =====================================================================
   *  ③ 诊·误差（四拍试一试 Canvas 实时正误表盘对比 + 结果反推）
   * ===================================================================== */
  function cfgToState(cfg) {
    return Object.assign({ locked: true }, cfg);
  }

  function makeGoodBadStates(err) {
    var c = err.config;
    var badSt = cfgToState(c);
    var goodSt = cfgToState(c);
    if (err.id === 'E1') {
      badSt.badge = '✕ 错按 0~3 A 读数：1.35 A';
      badSt.badgeOk = false;
      goodSt.badge = '✓ 0~0.6 A 规范读数：0.27 A';
      goodSt.badgeOk = true;
    } else if (err.id === 'E2') {
      badSt.badge = '✕ 错读：11.00 V（多估读）';
      badSt.badgeOk = false;
      goodSt.badge = '✓ 5 分度规范读数：11.0 V';
      goodSt.badgeOk = true;
    } else if (err.id === 'E3') {
      badSt.badge = '✕ 未机械调零（偏 +0.20 V）';
      badSt.badgeOk = false;
      goodSt = Object.assign({}, cfgToState(c), { zeroOffset: 0, badge: '✓ 已机械调零（读 1.60 V）', badgeOk: true });
    } else if (err.id === 'E4') {
      badSt.badge = '✕ 正负接反（指针反偏）';
      badSt.badgeOk = false;
      goodSt = Object.assign({}, cfgToState(c), { reversed: false, badge: '✓ 红进黑出（正偏 0.32 A）', badgeOk: true });
    } else if (err.id === 'E5') {
      badSt.badge = '✕ 漏乘倍率：15 Ω';
      badSt.badgeOk = false;
      goodSt.badge = '✓ 15 × 100 = 1500 Ω';
      goodSt.badgeOk = true;
    }
    return { badSt: badSt, goodSt: goodSt };
  }

  var adapter = {
    compare: function (err, area, done) {
      var pair = makeGoodBadStates(err);
      var split = h('div.cmp-split');
      var leftBox = h('div.cmp-box.bad', '✕ 错误操作 / 错读');
      var rightBox = h('div.cmp-box.good', '✓ 规范操作 / 读数');
      split.appendChild(leftBox);
      split.appendChild(rightBox);
      area.appendChild(split);
      new MeterBench(leftBox, { height: 210, state: pair.badSt });
      new MeterBench(rightBox, { height: 210, state: pair.goodSt });
      setTimeout(done, ML.perf.reduced ? 0 : 250);
    },
    show: function (c, vis) {
      new MeterBench(vis, { height: 220, state: cfgToState(c.show) });
    },
    restore: function () {
      S.mode = 'guided'; ML.store.save();
      if (!bench) return;
      bench.st.zeroOffset = 0;
      bench.st.reversed = false;
      bench.freeTags = [];
      bench.input = '';
      bench.fb = null;
      bench.meter.set(bench.st);
      bench.setMode('guided');
      bench.setBanner(null);
    },
    replay: function (errId) {
      var e = ERR[errId]; if (!e) return;
      shell.go('bench');
      bench.setMode('free', true);
      var c = e.config;
      bench.setInst(c.type, true);
      bench.st = Object.assign(bench.st, c);
      bench.input = '';
      bench.fb = null;
      bench.meter.set(bench.st);
      bench.renderSide();
      bench.setBanner('<b>复现：' + e.name + '</b>　实验台已设为对应情景（' + M.tex(e.trigger) + '），请在右侧输入读数体验诊断。');
      shell.main.scrollTop = 0;
    }
  };

  function openTry(id) {
    var e = ERR[id];
    if (e) {
      ML.TryIt(e, adapter, e.noteId && PROC[e.noteId]
        ? '<b>' + PROC[e.noteId].title + '：</b>' + PROC[e.noteId].how + (PROC[e.noteId].why ? ' 理由：' + PROC[e.noteId].why : '')
        : '');
    }
  }

  /* =====================================================================
   *  ① 学·原理：交互小部件
   * ===================================================================== */
  function learnWidget(p, card) {
    if (!p.widget) return;
    var box = h('div.learn-widget');
    card.appendChild(box);
    var presets = [];
    if (p.widget === 'rule-demo') {
      presets = [
        { label: '1 分度：0~3 V (2.20 V)', st: { type: 'voltmeter', rangeKey: 'V3', value: 2.20, locked: true } },
        { label: '2 分度：0~0.6 A (0.27 A)', st: { type: 'ammeter', rangeKey: 'A0.6', value: 0.27, locked: true } },
        { label: '5 分度：0~15 V (11.0 V)', st: { type: 'voltmeter', rangeKey: 'V15', value: 11.0, locked: true } }
      ];
    } else if (p.widget === 'ammeter-demo') {
      presets = [
        { label: '0~0.6 A 挡 (0.27 A)', st: { type: 'ammeter', rangeKey: 'A0.6', value: 0.27, locked: true } },
        { label: '0~3 A 挡 (1.35 A)', st: { type: 'ammeter', rangeKey: 'A3', value: 1.35, locked: true } }
      ];
    } else if (p.widget === 'voltmeter-demo') {
      presets = [
        { label: '0~3 V 挡 (2.20 V)', st: { type: 'voltmeter', rangeKey: 'V3', value: 2.20, locked: true } },
        { label: '0~15 V 挡 (11.0 V)', st: { type: 'voltmeter', rangeKey: 'V15', value: 11.0, locked: true } },
        { label: '未机械调零 (+0.20 V)', st: { type: 'voltmeter', rangeKey: 'V3', value: 1.60, zeroOffset: 0.20, locked: true } }
      ];
    } else if (p.widget === 'resbox-demo') {
      presets = [
        { label: '示例 3608 Ω', st: { type: 'resbox', dials: [{ mult: 1000, digit: 3 }, { mult: 100, digit: 6 }, { mult: 10, digit: 0 }, { mult: 1, digit: 8 }], locked: true } },
        { label: '示例 1050 Ω', st: { type: 'resbox', dials: [{ mult: 1000, digit: 1 }, { mult: 100, digit: 0 }, { mult: 10, digit: 5 }, { mult: 1, digit: 0 }], locked: true } }
      ];
    } else if (p.widget === 'multimeter-demo') {
      presets = [
        { label: '×10 欧姆挡 (140 Ω)', st: { type: 'ohm', mult: 10, trueOhm: 140, locked: true } },
        { label: '×100 欧姆挡 (1500 Ω)', st: { type: 'ohm', mult: 100, trueOhm: 1500, locked: true } },
        { label: '直流 2.5 V 挡 (1.30 V)', st: { type: 'dc', dcRange: 'V2.5', dcVal: 1.30, locked: true } }
      ];
    }
    if (!presets.length) return;
    var sw = h('div.side-row');
    box.appendChild(sw);
    var mb = new MeterBench(box, { height: 220, state: presets[0].st });
    presets.forEach(function (pr, idx) {
      var b = h('button.chip' + (idx === 0 ? '.on' : ''), { type: 'button', onclick: function () {
        ML.$$('.chip', sw).forEach(function (c) { c.classList.remove('on'); });
        b.classList.add('on');
        mb.set(Object.assign({ zeroOffset: 0, reversed: false }, pr.st));
      } }, pr.label);
      sw.appendChild(b);
    });
  }

  /* =====================================================================
   *  组装四区一卡
   * ===================================================================== */
  var shell = new ML.Shell({
    title: C.title, sub: C.sub, summary: C.summary,
    tabs: [
      { id: 'learn', label: '学·原理', mount: function (el) { ML.Learn(el, C.learn, C.equipment, { onPage: learnWidget, onFinish: function () { shell.go('bench'); } }); } },
      { id: 'bench', label: '做·实验', mount: function (el) { bench = new Bench(el); } },
      { id: 'diag', label: '诊·误差', mount: function (el) {
        var wrap = h('div.diag'); el.appendChild(wrap);
        wrap.appendChild(h('h2.diag-h', 'A. 错误操作实验室'));
        wrap.appendChild(h('p.muted', '每个“试一试”按四拍进行：布置情景 → 实时对比正误表盘 → 追问与揭示。'));
        var grid = h('div.err-grid'), cardMap = {};
        C.errors.forEach(function (e) {
          var note = PROC[e.noteId];
          var card = h('div.err-card' + ((S.done || {})[e.id] ? '.done' : ''),
            h('div.err-name', ((S.done || {})[e.id] ? '✓ ' : '') + e.name),
            note ? h('div.err-note', { html: '<b>规范：</b>' + M.tex(note.how) + (note.why ? '<div class="st-why">理由：' + M.tex(note.why) + '</div>' : '') }) : null,
            h('button.btn.primary', { type: 'button', onclick: function () { openTry(e.id); } }, '试一试'));
          cardMap[e.id] = card; grid.appendChild(card);
        });
        ML.bus.on('try:done', function (id) {
          var card = cardMap[id]; if (!card || card.classList.contains('done')) return;
          card.classList.add('done');
          var nm = ML.$('.err-name', card); if (nm && nm.textContent.indexOf('✓ ') !== 0) nm.textContent = '✓ ' + nm.textContent;
        });
        wrap.appendChild(grid);
        wrap.appendChild(h('h2.diag-h', 'B. 结果反推'));
        wrap.appendChild(h('p.muted', '根据错误读数反推操作问题，并可点击“去实验台复现”亲手验证。'));
        var rev = h('div.rev'); wrap.appendChild(rev);
        ML.Reverse(rev, C.reverse, adapter);
      } },
      { id: 'paper', label: '练·真题', mount: function (el) { new ML.Paper(el, Q, { title: C.title + ' · 真题训练', onReplay: adapter.replay }); } }
    ]
  });
  shell.go(S.tab);
  ML.perf.probe();
  ML.e00 = { bench: function () { return bench; }, adapter: adapter, shell: shell };
})(window.ML);
