/*
 * simplex.js
 * A small two phase simplex solver written from scratch for this project.
 *
 * solveLP(c, A, b, senses, varNames)
 *   maximizes c·x subject to A x (senses) b and x >= 0
 *   senses: array of "<=", ">=", "="
 *
 * Returns { status, x, z, iterations, pivots }
 *   status: "optimal" | "infeasible" | "unbounded" | "iterlimit"
 *   pivots: list of { phase, entering, leaving, z } so the UI can show the simplex path
 */
(function (global) {
  "use strict";

  const EPS = 1e-9;

  function solveLP(c, A, b, senses, varNames) {
    const n = c.length;

    // 1. Normalize every row so the right hand side is nonnegative.
    const rows = A.map((a, i) => {
      let coeffs = a.slice();
      let rhs = b[i];
      let s = senses[i];
      if (rhs < 0) {
        coeffs = coeffs.map((v) => -v);
        rhs = -rhs;
        s = s === "<=" ? ">=" : s === ">=" ? "<=" : "=";
      }
      return { a: coeffs, rhs, s, idx: i };
    });

    // 2. Build column layout: decision vars, slack/surplus vars, artificial vars.
    const names = [];
    for (let j = 0; j < n; j++) names.push(varNames ? varNames[j] : "x" + (j + 1));

    let col = n;
    const slackCol = rows.map((r) => {
      if (r.s === "<=" || r.s === ">=") {
        names.push((r.s === "<=" ? "s" : "e") + (r.idx + 1));
        return col++;
      }
      return -1;
    });
    const firstArt = col;
    const artCol = rows.map((r) => {
      if (r.s === ">=" || r.s === "=") {
        names.push("a" + (r.idx + 1));
        return col++;
      }
      return -1;
    });
    const N = col; // number of columns, the RHS lives at index N

    let T = rows.map((r, i) => {
      const row = new Array(N + 1).fill(0);
      for (let j = 0; j < n; j++) row[j] = r.a[j];
      if (slackCol[i] >= 0) row[slackCol[i]] = r.s === "<=" ? 1 : -1;
      if (artCol[i] >= 0) row[artCol[i]] = 1;
      row[N] = r.rhs;
      return row;
    });
    let basis = rows.map((r, i) => (r.s === "<=" ? slackCol[i] : artCol[i]));

    const pivots = [];
    let iterations = 0;
    const MAX_ITER = 1000;

    function pivot(pr, pc, z) {
      const pv = T[pr][pc];
      for (let j = 0; j <= N; j++) T[pr][j] /= pv;
      for (let i = 0; i < T.length; i++) {
        if (i === pr) continue;
        const f = T[i][pc];
        if (Math.abs(f) > EPS) for (let j = 0; j <= N; j++) T[i][j] -= f * T[pr][j];
      }
      if (z) {
        const f = z[pc];
        if (Math.abs(f) > EPS) for (let j = 0; j <= N; j++) z[j] -= f * T[pr][j];
      }
      basis[pr] = pc;
    }

    // Objective row in "z - c x = 0" form, priced out against the current basis.
    function buildObjective(cost) {
      const z = new Array(N + 1).fill(0);
      for (let j = 0; j < N; j++) z[j] = -cost[j];
      for (let i = 0; i < T.length; i++) {
        const f = z[basis[i]];
        if (Math.abs(f) > EPS) for (let j = 0; j <= N; j++) z[j] -= f * T[i][j];
      }
      return z;
    }

    // Dantzig rule (most negative reduced cost), switching to Bland's rule
    // after a long run of degenerate pivots so the method can never cycle.
    function run(z, allowed, phase) {
      let degenerateStreak = 0;
      while (true) {
        if (iterations >= MAX_ITER) return "iterlimit";
        const useBland = degenerateStreak > 25;
        let pc = -1;
        let most = -1e-9;
        for (let j = 0; j < N; j++) {
          if (!allowed(j)) continue;
          if (useBland) {
            if (z[j] < -1e-9) { pc = j; break; }
          } else if (z[j] < most) { most = z[j]; pc = j; }
        }
        if (pc < 0) return "optimal";

        let pr = -1;
        let best = Infinity;
        for (let i = 0; i < T.length; i++) {
          if (T[i][pc] > 1e-9) {
            const ratio = T[i][N] / T[i][pc];
            if (ratio < best - 1e-12 || (Math.abs(ratio - best) <= 1e-12 && basis[i] < basis[pr])) {
              best = ratio;
              pr = i;
            }
          }
        }
        if (pr < 0) return "unbounded";

        degenerateStreak = best < 1e-12 ? degenerateStreak + 1 : 0;
        const leaving = basis[pr];
        pivot(pr, pc, z);
        iterations++;
        pivots.push({ phase, entering: names[pc], leaving: names[leaving], z: z[N] });
      }
    }

    // 3. Phase 1 (only if artificial variables exist): maximize -(sum of artificials).
    let phase1Used = false;
    if (firstArt < N) {
      phase1Used = true;
      const cost1 = new Array(N).fill(0);
      for (let j = firstArt; j < N; j++) cost1[j] = -1;
      const z1 = buildObjective(cost1);
      const st = run(z1, () => true, 1);
      if (st === "iterlimit") return result("iterlimit");
      if (z1[N] < -1e-7) return result("infeasible");

      // Drive any artificial variable still in the basis (at zero) out of it.
      for (let i = T.length - 1; i >= 0; i--) {
        if (basis[i] < firstArt) continue;
        let pc = -1;
        for (let j = 0; j < firstArt; j++) if (Math.abs(T[i][j]) > 1e-9) { pc = j; break; }
        if (pc >= 0) pivot(i, pc, null);
        else { T.splice(i, 1); basis.splice(i, 1); } // redundant row
      }
    }

    // 4. Phase 2: optimize the real objective, artificials may not re-enter.
    const cost2 = new Array(N).fill(0);
    for (let j = 0; j < n; j++) cost2[j] = c[j];
    const z2 = buildObjective(cost2);
    const st2 = run(z2, (j) => j < firstArt, 2);
    if (st2 !== "optimal") return result(st2);

    const x = new Array(n).fill(0);
    for (let i = 0; i < T.length; i++) if (basis[i] < n) x[basis[i]] = clean(T[i][N]);
    let z = 0;
    for (let j = 0; j < n; j++) z += c[j] * x[j];
    return result("optimal", x, clean(z));

    function result(status, xv, zv) {
      return {
        status,
        x: xv || null,
        z: zv === undefined ? null : zv,
        iterations,
        pivots,
        phase1Used,
      };
    }
  }

  // Remove floating point noise like 4.999999999 or 1e-15.
  function clean(v) {
    const r = Math.round(v);
    if (Math.abs(v - r) < 1e-9) return r;
    return Math.round(v * 1e10) / 1e10;
  }

  global.Simplex = { solveLP };
  if (typeof module !== "undefined") module.exports = { solveLP };
})(typeof window !== "undefined" ? window : globalThis);
