/* ML.em — 电磁学实验物理模型：RC 充放电、电磁感应/楞次定律、变压器、热敏/光敏/压敏传感器（Node 与浏览器通用，ES2019）。 */
(function (ML) {
  'use strict';

  /* 1. RC 充放电（E08） */
  function rcStepState(opts) {
    var E = opts.E != null ? opts.E : 6.0;
    var R = Math.max(1, opts.R != null ? opts.R : 1000);
    var C = Math.max(1e-9, opts.C != null ? opts.C : 1000e-6); // 默认 1000 μF
    var tau = R * C;
    var mode = opts.mode || 'charge'; // 'charge' | 'discharge'
    var u0 = opts.u0 != null ? opts.u0 : (mode === 'charge' ? 0 : E);
    var t = Math.max(0, opts.t || 0);
    // 反接故障用并联漏电阻示意；回路电流含漏电支路，不能全部计入极板电荷。
    var source = mode === 'charge' ? E : 0;
    var leakR = opts.leakR > 0 ? opts.leakR : Infinity;
    var factor = isFinite(leakR) ? leakR / (R + leakR) : 1;
    tau *= factor;
    var finalU = source * factor;
    var uC = finalU + (u0 - finalU) * Math.exp(-t / tau);
    var i = (source - uC) / R;
    return { tau: tau, uC: uC, q: C * uC, i: i, uR: i * R, finalU: finalU };

  }

  function rcCurve(opts) {
    var tMax = opts.tMax != null ? opts.tMax : 5 * (opts.R || 1000) * (opts.C || 1e-3);
    var n = opts.n || 100;
    var ptsI = [], ptsU = [];
    for (var k = 0; k <= n; k++) {
      var t = (tMax * k) / n;
      var st = rcStepState({ E: opts.E, R: opts.R, C: opts.C, mode: opts.mode, u0: opts.u0, leakR: opts.leakR, t: t });
      ptsI.push([t, st.i * 1000]); // mA
      ptsU.push([t, st.uC]);
    }
    var initial = rcStepState(Object.assign({}, opts, { t: 0 }));
    var capacitance = opts.C != null ? opts.C : 1e-3;
    var qTrue = capacitance * Math.abs(initial.finalU - initial.uC);
    return { ptsI: ptsI, ptsU: ptsU, qTrue: qTrue, tau: initial.tau };
  }

  /* 2. 电磁感应与楞次定律（E09） */
  function lenzStep(opts) {
    // magnetPos: 线圈中心在 0；速度 v > 0 表示靠近/穿入（当 pos < 0），用高斯偶极子磁通 Φ(z) 精确求导
    var z = opts.z != null ? opts.z : -0.15;
    var v = opts.v != null ? opts.v : 0;
    var polarity = opts.polarity === 'S' ? -1 : 1; // N 极朝下(+1) 或 S 极朝下(-1)
    var N = opts.N != null ? opts.N : 200;
    var Rcoil = Math.max(1, opts.Rcoil != null ? opts.Rcoil : 20);
    var a = 0.04; // 线圈特征半径尺度
    // Φ_single(z) = polarity * Φ0 / (1 + (z/a)^2)^(3/2)
    var u = z / a, denom = Math.pow(1 + u * u, 1.5);
    var Phi = polarity * 1.2e-4 / denom;
    // dΦ/dz = -3 * polarity * Φ0 * (z/a^2) / (1 + (z/a)^2)^(5/2)
    var dPhidz = -3 * polarity * 1.2e-4 * (z / (a * a)) / Math.pow(1 + u * u, 2.5);
    var dPhidt = dPhidz * v;
    var emf = -N * dPhidt;
    var I = emf / Rcoil;
    return { Phi: Phi, dPhidt: dPhidt, emf: emf, I: I };
  }

  /* 3. 可拆变压器（E10） */
  function transformer(opts) {
    var U1 = opts.U1 != null ? opts.U1 : 6.0;
    var n1 = Math.max(1, opts.n1 != null ? opts.n1 : 400);
    var n2 = Math.max(1, opts.n2 != null ? opts.n2 : 800);
    var isAC = opts.isAC !== false;
    // ironCore: 'closed' | 'loose' | 'none'
    var core = opts.core || 'closed';
    var ideal = !!opts.ideal;
    if (!isAC) {
      return { U2: 0, U2_ideal: 0, k: 0, reason: '直流达到稳态后磁通量恒定，副线圈感应电动势为零。' };
    }
    var k = ideal ? 1.0 : (core === 'closed' ? 0.96 : (core === 'loose' ? 0.62 : 0.08));
    var Rload = opts.Rload != null ? opts.Rload : Infinity;
    var r2 = ideal ? 0 : 1.5;
    var U2_open = U1 * (n2 / n1) * k;
    var U2 = isFinite(Rload) ? U2_open * (Rload / (Rload + r2)) : U2_open;
    return { U2: U2, U2_ideal: U1 * (n2 / n1), k: k };
  }

  /* 4. 传感器特性与分压阈值控制（E11） */
  function ntcResistance(tempC, R25, B) {
    // 典型 NTC 热敏电阻：25°C 时 R25 = 5000 Ω，B = 3450 K
    R25 = R25 != null ? R25 : 5000;
    B = B != null ? B : 3450;
    var T = tempC + 273.15, T0 = 25 + 273.15;
    return R25 * Math.exp(B * (1 / T - 1 / T0));
  }

  function ldrResistance(lux) {
    // 光敏电阻：随照度 E_v (lx) 增大阻值幂律减小；10 lx 约 20 kΩ，500 lx 约 1 kΩ
    var lx = Math.max(0.5, lux != null ? lux : 50);
    return 100000 * Math.pow(lx, -0.75);
  }

  function sensorDivider(opts) {
    // sensorPos: 'top' (传感器在上臂, 定值/门槛电阻 R0 在下臂，输出 U_out 取自 R0 两端)
    //          | 'bottom' (传感器在下臂，输出 U_out 取自传感器两端)
    var E = opts.E != null ? opts.E : 6.0;
    var Rs = Math.max(1, opts.Rs != null ? opts.Rs : 5000);
    var R0 = Math.max(1, opts.R0 != null ? opts.R0 : 5000);
    var Rcoil = opts.Rcoil != null ? opts.Rcoil : Infinity; // 若并接继电器/负载内阻
    var pos = opts.pos || 'top';
    var R_low = pos === 'top' ? R0 : Rs;
    var R_high = pos === 'top' ? Rs : R0;
    var R_low_eff = isFinite(Rcoil) ? (R_low * Rcoil) / (R_low + Rcoil) : R_low;
    var U_out = E * R_low_eff / (R_high + R_low_eff);
    var U_th = opts.U_th != null ? opts.U_th : 3.0;
    return { U_out: U_out, triggered: U_out >= U_th, Rs: Rs, R0: R0 };
  }

  ML.em = {
    rcStepState: rcStepState,
    rcCurve: rcCurve,
    lenzStep: lenzStep,
    transformer: transformer,
    ntcResistance: ntcResistance,
    ldrResistance: ldrResistance,
    sensorDivider: sensorDivider
  };
})(window.ML = window.ML || {});
