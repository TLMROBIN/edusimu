/* ML.circuit — 直流电路改进节点电压法（MNA）求解器与经典实验电路模型（Node 与浏览器通用，ES2019）。 */
(function (ML) {
  'use strict';

  function solveLinear(A, b) {
    var n = b.length, i, j, k, maxR, tmp, factor;
    var M = [];
    for (i = 0; i < n; i++) {
      M[i] = A[i].slice();
      M[i].push(b[i]);
    }
    for (i = 0; i < n; i++) {
      maxR = i;
      for (j = i + 1; j < n; j++) {
        if (Math.abs(M[j][i]) > Math.abs(M[maxR][i])) maxR = j;
      }
      if (Math.abs(M[maxR][i]) < 1e-15) return null;
      if (maxR !== i) { tmp = M[i]; M[i] = M[maxR]; M[maxR] = tmp; }
      for (j = i + 1; j < n; j++) {
        factor = M[j][i] / M[i][i];
        if (!factor) continue;
        for (k = i; k <= n; k++) M[j][k] -= factor * M[i][k];
      }
    }
    var x = new Array(n);
    for (i = n - 1; i >= 0; i--) {
      var s = M[i][n];
      for (j = i + 1; j < n; j++) s -= M[i][j] * x[j];
      x[i] = s / M[i][i];
    }
    return x;
  }

  /**
   * 求解直流网络：
   * net = {
   *   nodes: 节点总数（含参考地 0，节点编号 0..nodes-1）,
   *   ground: 0,
   *   components: [
   *     { type:'R', id, a, b, R },
   *     { type:'V', id, p, n, E, r? },
   *     { type:'D', id, p, n, Vf?, Ron?, Roff? }
   *   ]
   * }
   */
  function solve(net) {
    var gnd = net.ground != null ? net.ground : 0;
    var nNodes = net.nodes;
    var comps = net.components || [];
    var nodeMap = [];
    var idx = 0, i;
    for (i = 0; i < nNodes; i++) {
      nodeMap[i] = (i === gnd) ? -1 : idx++;
    }
    var nV = idx;
    var diodes = [];
    for (i = 0; i < comps.length; i++) {
      if (comps[i].type === 'D') diodes.push({ comp: comps[i], on: true });
    }

    function solveOnce(diodeStates) {
      var vSources = [];
      var expanded = [];
      var dIdx = 0;
      for (i = 0; i < comps.length; i++) {
        var c = comps[i];
        if (c.type === 'R') {
          expanded.push({ type: 'R', id: c.id, a: c.a, b: c.b, R: Math.max(1e-9, c.R) });
        } else if (c.type === 'V') {
          var rInt = c.r != null ? c.r : 0;
          if (rInt > 1e-9) {
            // 带内阻电压源直接用诺顿等效，减少矩阵阶数
            expanded.push({ type: 'VN', id: c.id, p: c.p, n: c.n, E: c.E, r: rInt });
          } else {
            vSources.push(c);
          }
        } else if (c.type === 'D') {
          var on = diodeStates[dIdx++];
          var Vf = c.Vf != null ? c.Vf : 0.65;
          var Ron = c.Ron != null ? c.Ron : 5;
          var Roff = c.Roff != null ? c.Roff : 1e7;
          if (on) {
            expanded.push({ type: 'VN', id: c.id, p: c.p, n: c.n, E: Vf, r: Ron });
          } else {
            expanded.push({ type: 'R', id: c.id, a: c.p, b: c.n, R: Roff });
          }
        }
      }
      var dim = nV + vSources.length;
      if (dim === 0) return { nodeV: [0], branchI: {}, branchV: {}, shortCircuit: false };
      var A = [], b = [];
      for (i = 0; i < dim; i++) {
        var row = new Array(dim);
        for (var j = 0; j < dim; j++) row[j] = 0;
        A.push(row);
        b.push(0);
      }
      for (i = 0; i < nV; i++) A[i][i] = 1e-12; // 防悬空节点奇异

      function addG(u, v, g) {
        var iu = nodeMap[u], iv = nodeMap[v];
        if (iu >= 0) A[iu][iu] += g;
        if (iv >= 0) A[iv][iv] += g;
        if (iu >= 0 && iv >= 0) { A[iu][iv] -= g; A[iv][iu] -= g; }
      }
      function addI(u, v, cur) {
        // 电流由 v 流向 u（即从 u 流出为负，流入 u 为正）
        var iu = nodeMap[u], iv = nodeMap[v];
        if (iu >= 0) b[iu] += cur;
        if (iv >= 0) b[iv] -= cur;
      }

      for (i = 0; i < expanded.length; i++) {
        var ec = expanded[i];
        if (ec.type === 'R') {
          addG(ec.a, ec.b, 1 / ec.R);
        } else if (ec.type === 'VN') {
          var g = 1 / ec.r;
          addG(ec.p, ec.n, g);
          addI(ec.p, ec.n, ec.E * g);
        }
      }
      for (i = 0; i < vSources.length; i++) {
        var vs = vSources[i], k = nV + i;
        var ip = nodeMap[vs.p], in_ = nodeMap[vs.n];
        if (ip >= 0) { A[ip][k] += 1; A[k][ip] += 1; }
        if (in_ >= 0) { A[in_][k] -= 1; A[k][in_] -= 1; }
        b[k] = vs.E;
      }
      var sol = solveLinear(A, b);
      if (!sol) return null;
      var nodeV = new Array(nNodes);
      for (i = 0; i < nNodes; i++) nodeV[i] = nodeMap[i] < 0 ? 0 : sol[nodeMap[i]];

      var branchI = {}, branchV = {}, shortCircuit = false;
      for (i = 0; i < comps.length; i++) {
        var oc = comps[i];
        if (oc.type === 'R') {
          var vab = nodeV[oc.a] - nodeV[oc.b];
          branchV[oc.id] = vab;
          branchI[oc.id] = vab / Math.max(1e-9, oc.R);
        } else if (oc.type === 'V') {
          var vp = nodeV[oc.p] - nodeV[oc.n];
          branchV[oc.id] = vp;
          if ((oc.r != null ? oc.r : 0) > 1e-9) {
            branchI[oc.id] = (oc.E - vp) / oc.r; // 从正极流出的电流
          } else {
            var vIdx = vSources.indexOf(oc);
            branchI[oc.id] = -sol[nV + vIdx]; // MNA 电流符号定义
          }
          if (Math.abs(branchI[oc.id]) > 20) shortCircuit = true;
        }
      }
      return { ok: true, nodeV: nodeV, branchI: branchI, branchV: branchV, shortCircuit: shortCircuit };
    }

    var state = diodes.map(function () { return true; });
    var res = null;
    for (var iter = 0; iter < 8; iter++) {
      res = solveOnce(state);
      if (!res) return { ok: false, error: 'SINGULAR', nodeV: [], branchI: {}, branchV: {}, shortCircuit: true };
      var changed = false;
      for (i = 0; i < diodes.length; i++) {
        var d = diodes[i].comp;
        var vd = res.nodeV[d.p] - res.nodeV[d.n];
        var Vf = d.Vf != null ? d.Vf : 0.65;
        var shouldOn = vd >= Vf;
        if (shouldOn !== state[i]) { state[i] = shouldOn; changed = true; }
        res.branchV[d.id] = vd;
        res.branchI[d.id] = state[i] ? (vd - Vf) / (d.Ron != null ? d.Ron : 5) : vd / (d.Roff != null ? d.Roff : 1e7);
      }
      if (!changed) break;
    }
    return res;
  }

  /* ---- 经典实验电路工厂 ---- */

  /**
   * 伏安法测电阻 + 滑变接法（E01/E02 通用）
   * mode: 'inner' | 'outer'
   * rheostat: { type: 'limiter'|'divider', Rmax, x }  (x ∈ [0, 1], 0 表示输出最小端)
   */
  function solveVA(opts) {
    var E = opts.E != null ? opts.E : 3.0;
    var r = opts.r != null ? opts.r : 0.5;
    var Rx = opts.Rx != null ? opts.Rx : 10;
    var RA = opts.RA != null ? opts.RA : 0.5;
    var RV = opts.RV != null ? opts.RV : 3000;
    var mode = opts.mode || 'outer';
    var rh = opts.rheostat || { type: 'divider', Rmax: 20, x: 0.5 };
    var x = Math.max(0, Math.min(1, rh.x != null ? rh.x : 0.5));
    var Rmax = Math.max(0.1, rh.Rmax != null ? rh.Rmax : 20);
    if (opts.switchClosed === false) {
      return {
        ok: true, I_A: 0, U_V: 0, I_true: 0, U_true: 0,
        R_meas: NaN, R_true: Rx, relErr: NaN, overloadA: false, overloadV: false, shortCircuit: false
      };
    }
    var comps = [{ type: 'V', id: 'src', p: 1, n: 0, E: E, r: r }];
    // 节点 0: 地/电源负极; 1: 电源正极; 2: 负载测量端高电位; 3: 测量内部节点
    if (rh.type === 'limiter') {
      var Rser = Math.max(1e-4, (1 - x) * Rmax);
      comps.push({ type: 'R', id: 'R_ser', a: 1, b: 2, R: Rser });
    } else {
      var Rlo = Math.max(1e-4, x * Rmax);
      var Rhi = Math.max(1e-4, (1 - x) * Rmax);
      comps.push({ type: 'R', id: 'R_hi', a: 1, b: 2, R: Rhi });
      comps.push({ type: 'R', id: 'R_lo', a: 2, b: 0, R: Rlo });
    }
    if (mode === 'outer') {
      // 电流表外接：A 在干路(2->3)，V 并联在 Rx(3->0) 两端
      comps.push({ type: 'R', id: 'A', a: 2, b: 3, R: RA });
      comps.push({ type: 'R', id: 'V', a: 3, b: 0, R: RV });
      comps.push({ type: 'R', id: 'Rx', a: 3, b: 0, R: Rx });
    } else {
      // 电流表内接：V 并联在(2->0)，A 与 Rx 串联(2->3->0)
      comps.push({ type: 'R', id: 'V', a: 2, b: 0, R: RV });
      comps.push({ type: 'R', id: 'A', a: 2, b: 3, R: RA });
      comps.push({ type: 'R', id: 'Rx', a: 3, b: 0, R: Rx });
    }
    var res = solve({ nodes: 4, ground: 0, components: comps });
    var IA = res.branchI.A, UV = res.branchV.V;
    var Rmeas = Math.abs(IA) > 1e-9 ? UV / IA : NaN;
    var relErr = isFinite(Rmeas) ? (Rmeas - Rx) / Rx : NaN;
    return {
      ok: res.ok, I_A: IA, U_V: UV, I_true: res.branchI.Rx, U_true: res.branchV.Rx,
      R_meas: Rmeas, R_true: Rx, relErr: relErr,
      overloadA: opts.maxA ? IA > opts.maxA : false,
      overloadV: opts.maxV ? UV > opts.maxV : false,
      shortCircuit: res.shortCircuit || Math.abs(res.branchI.src) > 10
    };
  }

  /**
   * 半偏法测电表内阻（E03）
   * kind: 'ammeter' | 'voltmeter'
   */
  function solveHalfBias(opts) {
    var kind = opts.kind || 'ammeter';
    var E = opts.E != null ? opts.E : 3.0;
    var r = opts.r != null ? opts.r : 0.5;
    var Rg = opts.Rg != null ? opts.Rg : 100;
    var R1 = Math.max(1e-3, opts.R1 != null ? opts.R1 : 10000);
    var R2 = Math.max(1e-3, opts.R2 != null ? opts.R2 : 100);
    var S1 = opts.S1 !== false, S2 = !!opts.S2;
    if (!S1) return { ok: true, Ig: 0, Itot: 0, U_meter: 0, R_true: Rg };
    var comps = [{ type: 'V', id: 'src', p: 1, n: 0, E: E, r: r }];
    if (kind === 'ammeter') {
      // 1 -- R1 -- 2 -- G -- 0; 2 -- R2 -- 0 (when S2 closed)
      comps.push({ type: 'R', id: 'R1', a: 1, b: 2, R: R1 });
      comps.push({ type: 'R', id: 'G', a: 2, b: 0, R: Rg });
      if (S2) comps.push({ type: 'R', id: 'R2', a: 2, b: 0, R: R2 });
      var resA = solve({ nodes: 3, ground: 0, components: comps });
      return {
        ok: true, Ig: resA.branchI.G, Itot: resA.branchI.R1,
        U_meter: resA.branchV.G, R_true: Rg, shortCircuit: resA.shortCircuit
      };
    } else {
      // 电压表半偏法：分压供电接节点2（电压 U2），2 -- (S2闭合? 0 : R2) -- 3 -- V(Rg) -- 0
      var x = opts.x != null ? Math.max(0.01, Math.min(0.99, opts.x)) : 0.5;
      var Rslide = opts.Rslide != null ? opts.Rslide : 20;
      comps.push({ type: 'R', id: 'Rhi', a: 1, b: 2, R: (1 - x) * Rslide });
      comps.push({ type: 'R', id: 'Rlo', a: 2, b: 0, R: x * Rslide });
      if (S2) {
        comps.push({ type: 'R', id: 'V', a: 2, b: 0, R: Rg });
      } else {
        comps.push({ type: 'R', id: 'R2', a: 2, b: 3, R: R2 });
        comps.push({ type: 'R', id: 'V', a: 3, b: 0, R: Rg });
      }
      var resV = solve({ nodes: 4, ground: 0, components: comps });
      return {
        ok: true, Ig: resV.branchI.V, Itot: resV.branchI.src,
        U_meter: resV.branchV.V, U_div: resV.nodeV[2], R_true: Rg, shortCircuit: resV.shortCircuit
      };
    }
  }

  /**
   * 惠斯通电桥（E03）: 节点 1(E+), 2(A点), 3(B点), 0(E-)
   * 上桥臂 R1(1->2), R2(2->0); 下桥臂 R3(1->3), Rx(3->0); 灵敏电流计 G(2->3)
   */
  function solveBridge(opts) {
    var comps = [
      { type: 'V', id: 'src', p: 1, n: 0, E: opts.E || 3, r: opts.r || 0.5 },
      { type: 'R', id: 'R1', a: 1, b: 2, R: Math.max(0.1, opts.R1 || 100) },
      { type: 'R', id: 'R2', a: 2, b: 0, R: Math.max(0.1, opts.R2 || 100) },
      { type: 'R', id: 'R3', a: 1, b: 3, R: Math.max(0.1, opts.R3 || 100) },
      { type: 'R', id: 'Rx', a: 3, b: 0, R: Math.max(0.1, opts.Rx || 120) },
      { type: 'R', id: 'G', a: 2, b: 3, R: Math.max(1, opts.Rg || 200) }
    ];
    var res = solve({ nodes: 4, ground: 0, components: comps });
    return {
      ok: true, VA: res.nodeV[2], VB: res.nodeV[3],
      Ig: res.branchI.G, balanced: Math.abs(res.branchI.G) < 1e-6
    };
  }

  /**
   * 测电源电动势与内阻（E05/E06）
   * mode: 'outer' (V在电源外测路端电压，适合小r，图甲，V分流)
   *     | 'inner' (A在干路与电源串联，图丙，A分压)
   *     | 'AR'    (安阻法：E, r, R0, Rbox, RA 串联)
   *     | 'VR'    (伏阻法：E, r, R0 串联后接 Rbox || V)
   */
  function solveEmf(opts) {
    var E = opts.E != null ? opts.E : 1.50;
    var r = opts.r != null ? opts.r : 1.20;
    var RA = opts.RA != null ? opts.RA : 0.25;
    var RV = opts.RV != null ? opts.RV : 3000;
    var R0 = opts.R0 != null ? opts.R0 : 0;
    var Rload = Math.max(1e-4, opts.Rload != null ? opts.Rload : 5);
    var mode = opts.mode || 'outer';
    var comps = [{ type: 'V', id: 'src', p: 1, n: 0, E: E, r: r }];
    if (mode === 'outer') {
      // 1 -> Rload -> 2 -> A -> 0; V 并联在 1->0
      comps.push({ type: 'R', id: 'V', a: 1, b: 0, R: RV });
      comps.push({ type: 'R', id: 'Rload', a: 1, b: 2, R: Rload + R0 });
      comps.push({ type: 'R', id: 'A', a: 2, b: 0, R: RA });
      var r1 = solve({ nodes: 3, ground: 0, components: comps });
      return { ok: true, U_V: r1.branchV.V, I_A: r1.branchI.A, I_src: r1.branchI.src, shortCircuit: r1.shortCircuit };
    } else if (mode === 'inner') {
      // 1 -> A -> 2 -> Rload -> 0; V 并联在 2->0
      comps.push({ type: 'R', id: 'A', a: 1, b: 2, R: RA });
      comps.push({ type: 'R', id: 'V', a: 2, b: 0, R: RV });
      comps.push({ type: 'R', id: 'Rload', a: 2, b: 0, R: Rload + R0 });
      var r2 = solve({ nodes: 3, ground: 0, components: comps });
      return { ok: true, U_V: r2.branchV.V, I_A: r2.branchI.A, I_src: r2.branchI.src, shortCircuit: r2.shortCircuit };
    } else if (mode === 'AR') {
      // 1 -> R0 -> 2 -> A -> 3 -> Rbox -> 0
      comps.push({ type: 'R', id: 'R0', a: 1, b: 2, R: Math.max(1e-5, R0) });
      comps.push({ type: 'R', id: 'A', a: 2, b: 3, R: RA });
      comps.push({ type: 'R', id: 'Rbox', a: 3, b: 0, R: Rload });
      var r3 = solve({ nodes: 4, ground: 0, components: comps });
      return { ok: true, I_A: r3.branchI.A, U_V: r3.branchV.Rbox, I_src: r3.branchI.src, shortCircuit: r3.shortCircuit };
    } else {
      // VR: 1 -> R0 -> 2 -> (Rbox || V) -> 0
      comps.push({ type: 'R', id: 'R0', a: 1, b: 2, R: Math.max(1e-5, R0) });
      comps.push({ type: 'R', id: 'Rbox', a: 2, b: 0, R: Rload });
      comps.push({ type: 'R', id: 'V', a: 2, b: 0, R: RV });
      var r4 = solve({ nodes: 3, ground: 0, components: comps });
      return { ok: true, U_V: r4.branchV.V, I_A: r4.branchI.src, I_src: r4.branchI.src, shortCircuit: r4.shortCircuit };
    }
  }

  /**
   * 欧姆表模型（E07）：含电池老化后重新欧姆调零的真实测值偏大物理过程
   * E0/r0: 标称参数；E/r: 当前电池参数；R0: 调零变阻器当前阻值；Rx: 待测电阻（Infinity 表示开路）
   */
  function solveOhmmeter(opts) {
    var E0 = opts.E0 != null ? opts.E0 : 1.50;
    var E = opts.E != null ? opts.E : E0;
    var r = opts.r != null ? opts.r : 1.0;
    var Ig = opts.Ig != null ? opts.Ig : 1e-3; // 1 mA 满偏
    var Rg = opts.Rg != null ? opts.Rg : 100;
    var RmidNom = E0 / Ig; // 标称中值电阻（即标称内阻总和）
    // 若 autoZero=true，调零电阻使短接满偏: E / (Rg + r + R0) = Ig => R_int_actual = E / Ig
    var RintActual = opts.autoZero ? (E / Ig) : Math.max(Rg + r, opts.RintActual != null ? opts.RintActual : RmidNom);
    var Rx = opts.Rx;
    var I = (Rx === Infinity || Rx == null) ? 0 : (E / (RintActual + Rx));
    var frac = Math.max(0, Math.min(1.25, I / Ig)); // 指针偏转比例（相对于满偏）
    // 表盘按标称刻度读取：frac = RmidNom / (RmidNom + R_read) => R_read = RmidNom * (1/frac - 1)
    var R_read = frac > 1e-6 ? RmidNom * (1 / frac - 1) : Infinity;
    return {
      I: I, frac: frac, RmidNom: RmidNom, RintActual: RintActual,
      R_read: R_read, R_true: Rx
    };
  }

  ML.circuit = {
    solve: solve,
    solveVA: solveVA,
    solveHalfBias: solveHalfBias,
    solveBridge: solveBridge,
    solveEmf: solveEmf,
    solveOhmmeter: solveOhmmeter
  };
})(window.ML = window.ML || {});
