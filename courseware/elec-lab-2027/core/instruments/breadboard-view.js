/* ML.board — 2.5D 交互电路画板与接线柱连线渲染助手（ES2019）。 */
(function (ML) {
  'use strict';

  function fillRR(ctx, x, y, w, h, r, fill, stroke, lw) {
    ctx.save();
    ML.stage.draw.rr(ctx, x, y, w, h, r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1.5; ctx.stroke(); }
    ctx.restore();
  }

  function drawWire(ctx, p1, p2, color, active) {
    ctx.save();
    ctx.strokeStyle = color || '#1661FF';
    ctx.lineWidth = active ? 3.5 : 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    var mx = (p1[0] + p2[0]) / 2;
    var cy = Math.max(p1[1], p2[1]) + 18;
    ctx.beginPath();
    ctx.moveTo(p1[0], p1[1]);
    ctx.quadraticCurveTo(mx, cy, p2[0], p2[1]);
    ctx.stroke();
    ctx.restore();
  }

  function drawTerminal(ctx, x, y, label, polarity, hot) {
    ctx.save();
    if (hot) {
      ctx.strokeStyle = '#12A9C4';
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.fillStyle = polarity === '+' ? '#D9383A' : (polarity === '-' ? '#233044' : '#1661FF');
    ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1.5; ctx.stroke();
    if (label) {
      ML.stage.draw.text(ctx, label, x, y + 16, { size: 11, weight: 700, color: '#10233F', align: 'center' });
    }
    ctx.restore();
  }

  function drawRheostat(ctx, o) {
    var x = o.x, y = o.y, w = o.w || 180, h = o.h || 72;
    var val = Math.max(0, Math.min(1, o.val != null ? o.val : 0.5));
    fillRR(ctx, x, y + 20, w, h - 28, 8, '#D9B98C', '#8E7351', 1.8);
    ctx.save();
    ctx.strokeStyle = '#6B5235'; ctx.lineWidth = 1.4;
    for (var i = 10; i < w - 10; i += 5) {
      ctx.beginPath(); ctx.moveTo(x + i, y + 24); ctx.lineTo(x + i, y + h - 12); ctx.stroke();
    }
    ctx.strokeStyle = '#8E99A6'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(x + 8, y + 10); ctx.lineTo(x + w - 8, y + 10); ctx.stroke();
    var px = x + 16 + val * (w - 32);
    fillRR(ctx, px - 10, y + 2, 20, 22, 5, '#12A9C4', '#0B6E80', 1.8);
    ML.stage.draw.text(ctx, 'P', px, y - 6, { size: 12, weight: 700, color: '#10233F', align: 'center' });
    ctx.restore();
    return { sliderX: px, sliderY: y + 13, minX: x + 16, maxX: x + w - 16 };
  }

  function drawSwitch(ctx, x, y, closed, label) {
    ctx.save();
    fillRR(ctx, x - 26, y - 12, 52, 28, 6, '#37474F', '#10233F', 1.5);
    ctx.fillStyle = '#C9D1D9';
    ctx.beginPath(); ctx.arc(x - 14, y + 4, 4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(x + 14, y + 4, 4, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = closed ? '#25A870' : '#E69B2D';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(x - 14, y + 4);
    if (closed) ctx.lineTo(x + 14, y + 4);
    else ctx.lineTo(x + 8, y - 16);
    ctx.stroke();
    if (label) {
      ML.stage.draw.text(ctx, label, x, y + 26, { size: 11, weight: 700, color: '#10233F', align: 'center' });
    }
    ctx.restore();
  }

  function drawBattery(ctx, x, y, E, label) {
    ctx.save();
    fillRR(ctx, x - 34, y - 22, 68, 44, 8, '#3B4B62', '#10233F', 1.8);
    ML.stage.draw.text(ctx, (E != null ? E.toFixed(1) + ' V' : '电源'), x, y, {
      size: 12, weight: 700, color: '#FFFFFF', align: 'center', base: 'middle'
    });
    if (label) {
      ML.stage.draw.text(ctx, label, x, y + 32, { size: 11, weight: 700, color: '#10233F', align: 'center' });
    }
    ctx.restore();
  }

  ML.board = {
    drawWire: drawWire,
    drawTerminal: drawTerminal,
    drawRheostat: drawRheostat,
    drawSwitch: drawSwitch,
    drawBattery: drawBattery
  };
})(window.ML = window.ML || {});
