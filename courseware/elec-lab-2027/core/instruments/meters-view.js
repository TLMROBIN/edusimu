/* ML.metersView — 2.5D 教材插图风电学表盘绘制与交互（支持按住呼出 3× 放大镜，ES2019）。 */
(function (ML) {
  'use strict';

  function fillRR(ctx, x, y, w, h, r, fill, stroke, lw) {
    ctx.save();
    ML.stage.draw.rr(ctx, x, y, w, h, r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1.5; ctx.stroke(); }
    ctx.restore();
  }

  function drawMeterCase(ctx, x, y, w, h, title, accent) {
    fillRR(ctx, x, y, w, h, 14, '#FFFFFF', '#B7C7DD', 2);
    fillRR(ctx, x + 8, y + 8, w - 16, h * 0.62, 10, '#F7FAFF', '#D4E1F2', 1.5);
    ML.stage.draw.text(ctx, title, x + w / 2, y + h * 0.79, { size: 13, weight: 700, color: accent || '#10233F', align: 'center', base: 'middle' });
  }

  /**
   * 绘制单/双量程指针电表（电流表 / 电压表 / 表头 G）
   * o: { x, y, w, h, value, rangeKey, zeroOffset, reversed, label, showMirror }
   */
  function drawAnalogMeter(ctx, o) {
    var sp = ML.meters.getSpec(o.rangeKey || 'V3');
    var x = o.x || 0, y = o.y || 0, w = o.w || 220, h = o.h || 170;
    var accent = sp.unit === 'A' || sp.unit === 'mA' ? '#1661FF' : '#C7374B';
    drawMeterCase(ctx, x, y, w, h, o.label || (sp.unit === 'A' ? 'A' : 'V'), accent);

    var cx = x + w / 2, cy = y + h * 0.64;
    var R = Math.max(20, Math.min(w * 0.39, h * 0.46));
    var a0 = Math.PI * 1.18, a1 = Math.PI * 1.82;

    ctx.save();
    ctx.strokeStyle = '#10233F';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, R, a0, a1);
    ctx.stroke();

    if (o.showMirror !== false) {
      ctx.strokeStyle = 'rgba(18,169,196,0.35)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(10, R * 0.78), a0 + 0.04, a1 - 0.04);
      ctx.stroke();
    }

    var nTicks = sp.ticks || 30;
    var majorEvery = Math.max(1, Math.round(nTicks / 3));
    if (nTicks === 50) majorEvery = 10;
    var midEvery = Math.max(1, Math.round(majorEvery / 2));

    for (var i = 0; i <= nTicks; i++) {
      var f = i / nTicks;
      var ang = a0 + f * (a1 - a0);
      var isMaj = (i % majorEvery === 0);
      var isMid = (!isMaj && i % midEvery === 0);
      var rIn = Math.max(4, R - (isMaj ? 11 : (isMid ? 8 : 5)));
      ctx.strokeStyle = '#10233F';
      ctx.lineWidth = isMaj ? 1.8 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      ctx.lineTo(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
      ctx.stroke();
      if (isMaj) {
        var val = (sp.max * f);
        var txt = (sp.max >= 10) ? String(Math.round(val)) : (val === 0 ? '0' : val.toFixed(1).replace(/\.0$/, ''));
        ML.stage.draw.text(ctx, txt, cx + Math.cos(ang) * (R + 12), cy + Math.sin(ang) * (R + 12), {
          size: 11, weight: 700, color: '#10233F', align: 'center', base: 'middle'
        });
      }
    }

    var frac = ((o.value || 0) + (o.zeroOffset || 0)) / sp.max;
    if (o.reversed) frac = -0.07;
    frac = Math.max(-0.08, Math.min(1.08, frac));
    var pAng = a0 + frac * (a1 - a0);
    ctx.strokeStyle = '#D9383A';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(pAng) * (R - 2), cy + Math.sin(pAng) * (R - 2));
    ctx.stroke();
    ctx.fillStyle = '#10233F';
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.fill();

    var terms = o.terminals || ['−', sp.max + sp.unit];
    var tx0 = x + w * 0.25, tx1 = x + w * 0.75, ty = y + h - 14;
    ctx.fillStyle = '#233044';
    ctx.beginPath(); ctx.arc(tx0, ty, 6.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#D9383A';
    ctx.beginPath(); ctx.arc(tx1, ty, 6.5, 0, Math.PI * 2); ctx.fill();
    ML.stage.draw.text(ctx, '−', tx0 - 11, ty, { size: 12, weight: 700, color: '#233044', align: 'right', base: 'middle' });
    ML.stage.draw.text(ctx, terms[1], tx1 + 11, ty, { size: 11, weight: 700, color: '#D9383A', align: 'left', base: 'middle' });
    ctx.restore();
  }

  /**
   * 灵敏电流计（零刻度居中，-30..+30 或 -300..+300 μA）
   */
  function drawGalvo(ctx, o) {
    var x = o.x || 0, y = o.y || 0, w = o.w || 200, h = o.h || 155;
    drawMeterCase(ctx, x, y, w, h, o.label || 'G', '#12A9C4');
    var cx = x + w / 2, cy = y + h * 0.64, R = Math.max(18, Math.min(w * 0.38, h * 0.44));
    var a0 = Math.PI * 1.20, a1 = Math.PI * 1.80, aMid = Math.PI * 1.50;
    ctx.save();
    ctx.strokeStyle = '#10233F'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(cx, cy, R, a0, a1); ctx.stroke();
    for (var i = -10; i <= 10; i++) {
      var ang = aMid + (i / 10) * (a1 - aMid);
      var isMaj = (i % 5 === 0);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * (R - (isMaj ? 10 : 5)), cy + Math.sin(ang) * (R - (isMaj ? 10 : 5)));
      ctx.lineTo(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
      ctx.stroke();
      if (isMaj) {
        ML.stage.draw.text(ctx, i === 0 ? '0' : String(Number(Math.abs(i * (o.stepLabel || 30)).toFixed(2))), cx + Math.cos(ang) * (R + 11), cy + Math.sin(ang) * (R + 11), {
          size: 10, weight: 600, color: '#10233F', align: 'center', base: 'middle'
        });
      }
    }
    var frac = Math.max(-1.05, Math.min(1.05, o.frac || 0));
    var pAng = aMid + frac * (a1 - aMid);
    ctx.strokeStyle = '#D9383A'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(pAng) * (R - 2), cy + Math.sin(pAng) * (R - 2));
    ctx.stroke();
    ctx.fillStyle = '#10233F'; ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  /**
   * 旋钮电阻箱绘制（4 旋钮 ×1000 / ×100 / ×10 / ×1）
   */
  function resistanceDials(ohms, multipliers) {
    var remaining = Math.round(ohms * 10);
    return multipliers.map(function (mult) {
      var place = Math.round(mult * 10);
      var digit = Math.floor(remaining / place) % 10;
      remaining %= place;
      return { mult: mult, digit: digit };
    });
  }

  function drawResBox(ctx, o) {
    var x = o.x || 0, y = o.y || 0, w = o.w || 250, h = o.h || 125;
    var dials = o.dials || [
      { mult: 1000, digit: 0 }, { mult: 100, digit: 1 }, { mult: 10, digit: 2 }, { mult: 1, digit: 5 }
    ];
    fillRR(ctx, x, y, w, h, 14, '#F5F7FA', '#9AA9BE', 2);
    ML.stage.draw.text(ctx, '旋钮式电阻箱', x + 12, y + 18, { size: 12, weight: 700, color: '#10233F' });
    var colW = (w - 24) / dials.length;
    ctx.save();
    for (var i = 0; i < dials.length; i++) {
      var cx = x + 12 + colW * (i + 0.5), cy = y + h * 0.54;
      var r = Math.max(12, Math.min(colW * 0.35, 22));
      ctx.fillStyle = '#233044';
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#6F819A'; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = '#E69B2D';
      ctx.beginPath();
      ctx.moveTo(cx, cy - r - 5); ctx.lineTo(cx - 4, cy - r - 11); ctx.lineTo(cx + 4, cy - r - 11);
      ctx.closePath(); ctx.fill();
      ML.stage.draw.text(ctx, String(dials[i].digit), cx, cy, { size: 15, weight: 700, color: '#FFFFFF', align: 'center', base: 'middle' });
      ML.stage.draw.text(ctx, '×' + dials[i].mult, cx, cy + r + 13, { size: 11, weight: 700, color: '#455A75', align: 'center', base: 'middle' });
    }
    ctx.restore();
  }

  /**
   * 多用电表表盘绘制（顶部为反向非线性 Ω 刻度，中/下为均匀 A/V 刻度）
   */
  function drawMultimeter(ctx, o) {
    var x = o.x || 0, y = o.y || 0, w = o.w || 260, h = o.h || 195;
    fillRR(ctx, x, y, w, h, 16, '#233044', '#10233F', 2);
    fillRR(ctx, x + 12, y + 12, w - 24, h * 0.68, 10, '#FAFBFD', '#8E99A6', 1.5);
    var cx = x + w / 2, cy = y + h * 0.72, R = Math.max(24, Math.min(w * 0.40, h * 0.50));
    var a0 = Math.PI * 1.16, a1 = Math.PI * 1.84;

    ctx.save();
    ctx.strokeStyle = '#10233F'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(cx, cy, R, a0, a1); ctx.stroke();
    var ohmMarks = [0, 1, 2, 5, 10, 15, 20, 30, 50, 100, 200, 500];
    var showLabels = [0, 5, 10, 15, 20, 30, 50, 100]; // 去掉拥挤的 500/200 标签避免与 ∞ 重叠
    for (var i = 0; i < ohmMarks.length; i++) {
      var val = ohmMarks[i];
      var f = ML.meters.ohmmeter.baseScaleToFrac(val, 15);
      var ang = a0 + f * (a1 - a0);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * (R - 6), cy + Math.sin(ang) * (R - 6));
      ctx.lineTo(cx + Math.cos(ang) * (R + 2), cy + Math.sin(ang) * (R + 2));
      ctx.stroke();
      if (showLabels.indexOf(val) >= 0) {
        ML.stage.draw.text(ctx, String(val), cx + Math.cos(ang) * (R + 12), cy + Math.sin(ang) * (R + 12), {
          size: 9.5, weight: 600, color: '#10233F', align: 'center', base: 'middle'
        });
      }
    }
    ML.stage.draw.text(ctx, '∞', cx + Math.cos(a0 - 0.03) * (R + 12), cy + Math.sin(a0 - 0.03) * (R + 12), { size: 11, weight: 700, color: '#10233F', align: 'center', base: 'middle' });
    ML.stage.draw.text(ctx, 'Ω', cx + Math.cos(a0 - 0.09) * (R - 14), cy + Math.sin(a0 - 0.09) * (R - 14), { size: 10, weight: 700, color: '#10233F', align: 'center', base: 'middle' });

    var R2 = Math.max(16, R * 0.76);
    ctx.strokeStyle = '#1661FF'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy, R2, a0, a1); ctx.stroke();
    for (var k = 0; k <= 50; k++) {
      var fk = k / 50, ak = a0 + fk * (a1 - a0);
      var maj = (k % 10 === 0);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ak) * (R2 - (maj ? 8 : 4)), cy + Math.sin(ak) * (R2 - (maj ? 8 : 4)));
      ctx.lineTo(cx + Math.cos(ak) * R2, cy + Math.sin(ak) * R2);
      ctx.stroke();
      if (maj) {
        ML.stage.draw.text(ctx, String(k), cx + Math.cos(ak) * (R2 - 14), cy + Math.sin(ak) * (R2 - 14), {
          size: 9.5, weight: 600, color: '#1661FF', align: 'center', base: 'middle'
        });
      }
    }

    var pf = Math.max(-0.04, Math.min(1.06, (o.frac || 0) + (o.zeroOffset || 0)));
    var pAng = a0 + pf * (a1 - a0);
    ctx.strokeStyle = '#D9383A'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(pAng) * (R - 1), cy + Math.sin(pAng) * (R - 1));
    ctx.stroke();
    ctx.fillStyle = '#10233F'; ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();

    ML.stage.draw.text(ctx, '挡位：' + (o.rangeLabel || '×10 Ω'), x + w / 2, y + h - 18, {
      size: 12, weight: 700, color: '#FFFFFF', align: 'center', base: 'middle'
    });
    ctx.restore();
  }

  ML.metersView = {
    drawAnalogMeter: drawAnalogMeter,
    drawGalvo: drawGalvo,
    drawResBox: drawResBox,
    resistanceDials: resistanceDials,
    drawMultimeter: drawMultimeter
  };
})(window.ML = window.ML || {});
