# elec-lab-2027 core API（v1.0）

所有组件挂在 `window.ML`。公共底座继承自 `mech-lab-2027/core/`，按需打包仪器由 `build.py` 声明注入。

## 基础组件（全模块自动引入）
- `ML.h / ML.$ / ML.$$ / ML.clear / ML.bus / ML.store / ML.toast / ML.perf / ML.json / ML.esc / ML.quiz`（见 `ml.js`）
- `ML.math.tex / frac / sig / fix / countSig / parseNum`（见 `math.js`）
- `ML.phys.rng / linfit / roundTo / mean / std / clamp / G`（见 `physics.js`，Node 可运行）
- `ML.stage.Stage / Loop / pointer / Magnifier / draw`（见 `stage.js`）
- `ML.Chart`（见 `chart.js`）
- `ML.Paper` / `ML.expr.parse / evalNode / equal`（见 `paper.js`）
- `ML.Shell` / `ML.Learn` / `ML.TryIt` / `ML.Reverse`（见 `shell.js`）

## 电学与电磁学仪器库（按模块声明引入）

### `instruments/circuit-solver.js`（`ML.circuit`，Node 可运行）
- `ML.circuit.solve({ nodes, ground, components }) → { ok, nodeV, branchI, branchV, shortCircuit }`
  - 支持 `'R'`（`a, b, R`）、`'V'`（`p, n, E, r`）、`'D'`（`p, n, Vf, Ron, Roff` 分段二极管）。
- `ML.circuit.solveVA({ E, r, Rx, RA, RV, mode, rheostat, switchClosed, maxA, maxV })`
- `ML.circuit.solveHalfBias({ kind:'ammeter'|'voltmeter', E, r, Rg, R1, R2, x, Rslide, S1, S2 })`
- `ML.circuit.solveBridge({ E, r, R1, R2, R3, Rx, Rg })`
- `ML.circuit.solveEmf({ mode:'outer'|'inner'|'AR'|'VR', E, r, RA, RV, R0, Rload })`
- `ML.circuit.solveOhmmeter({ E0, E, r, Ig, Rg, autoZero, RintActual, Rx })`

### `instruments/meters-model.js`（`ML.meters`，Node 可运行）
- `ML.meters.RANGES`：`A0.6`、`A3`、`V3`、`V15`、`mA50`、`V10`、`V2.5`
- `ML.meters.formatReading(val, rangeKey, zeroOffset)`
- `ML.meters.diagnosePointer(inputStr, trueVal, rangeKey, { zeroOffset, reversed })`
- `ML.meters.resBox.value(dials)` / `.diagnose(inputStr, dials)`
- `ML.meters.ohmmeter.fracToBaseScale(frac, baseMid)` / `.baseScaleToFrac(scaleVal, baseMid)` / `.diagnose(inputStr, trueOhm, mult)`

### `instruments/meters-view.js`（`ML.metersView`）
- `drawAnalogMeter(ctx, o)`、`drawGalvo(ctx, o)`、`drawResBox(ctx, o)`、`drawMultimeter(ctx, o)`

### `instruments/breadboard-view.js`（`ML.board`）
- `drawWire(ctx, p1, p2, color, active)`、`drawTerminal(ctx, x, y, label, polarity, hot)`、`drawRheostat(ctx, o)`、`drawSwitch(ctx, x, y, closed, label)`、`drawBattery(ctx, x, y, E, label)`

### `instruments/em-model.js`（`ML.em`，Node 可运行）
- `ML.em.rcStepState({ E, R, C, mode, u0, t })` / `ML.em.rcCurve({ E, R, C, mode, u0, tMax, n })`
- `ML.em.lenzStep({ z, v, polarity, N, Rcoil })`
- `ML.em.transformer({ U1, n1, n2, isAC, core:'closed'|'loose'|'none', ideal, Rload })`
- `ML.em.ntcResistance(tempC, R25, B)` / `ML.em.ldrResistance(lux)` / `ML.em.sensorDivider({ E, Rs, R0, Rcoil, pos, U_th })`

### `instruments/gauges-model.js` & `gauges-view.js`（仅 E02 引入）
- 螺旋测微器、毫米刻度尺（同 `mech-lab-2027`）。
