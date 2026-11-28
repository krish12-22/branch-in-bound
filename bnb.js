/*
 * bnb.js
 * Branch and Bound engine for (pure) integer programs, implemented from scratch.
 * Every subproblem's LP relaxation is solved with the simplex solver in simplex.js.
 *
 * The engine works one node at a time through step(), so the UI can show
 * every decision. The tree is built dynamically as the algorithm runs.
 *
 * Problem format:
 *   { sense: "max" | "min",
 *     c: [c1, c2, ...],
 *     constraints: [{ a: [..], sense: "<=" | ">=" | "=", b: number }, ...],
 *     varNames: ["x1", "x2", ...] }
 *
 * Options:
 *   nodeSelection: "dfs" | "bfs" | "best"
 *   branchRule:    "mostFractional" | "lowestIndex" | "highestIndex"
 *   childOrder:    "down" | "up"     (which child is explored first)
 *   intRounding:   boolean           (round LP bounds down when all c are integers)
 */
(function (global) {
  "use strict";

  const INT_TOL = 1e-6;
  const MAX_NODES = 5000;
  const solveLP = (global.Simplex || (typeof require !== "undefined" ? require("./simplex.js") : null)).solveLP;

  class BranchAndBound {
    constructor(problem, options) {
      this.problem = problem;
      this.opts = Object.assign(
        { nodeSelection: "dfs", branchRule: "mostFractional", childOrder: "down", intRounding: false },
        options || {}
      );
      this.n = problem.c.length;
      this.sign = problem.sense === "min" ? -1 : 1; // internally we always maximize sign * c·x
      this.cInternal = problem.c.map((v) => this.sign * v);
      this.allIntegerCoeffs = problem.c.every((v) => Number.isInteger(v));

      this.nodes = [];
      this.pending = [];
      this.incumbent = null; // { nodeId, x, z }
      this.incumbentHistory = [];
      this.stepCount = 0;
      this.lpSolved = 0;
      this.done = false;
      this.outcome = null; // "optimal" | "infeasible" | "unbounded" | "limit"
      this.events = [];

      const lo = new Array(this.n).fill(0);
      const hi = new Array(this.n).fill(Infinity);
      const root = this._createNode(null, lo, hi, null, Infinity);
      this.pending.push(root.id);
    }

    /* ---------- public API ---------- */

    step() {
      if (this.done) return null;
      if (this.pending.length === 0) return this._finish();
      if (this.nodes.length > MAX_NODES) {
        this.done = true;
        this.outcome = "limit";
        return this._event(null, "done", "Node limit reached. Stopping.");
      }

      const id = this._selectNext();
      const node = this.nodes[id];
      this.stepCount++;
      node.order = this.stepCount;
      const names = this.problem.varNames;

      // A. Prune using the bound inherited from the parent, before solving anything.
      if (this.incumbent && node.parent !== null && !this._canImprove(node.inheritedBound)) {
        node.status = "pruned-bound";
        node.lpSolved = false;
        node.reason =
          `Inherited bound z ${this.sign > 0 ? "≤" : "≥"} ${fmt(this.sign * node.inheritedBound)} from the parent cannot beat ` +
          `the incumbent z = ${fmt(this.incumbent.z)}. Pruned by bound without solving the LP.`;
        return this._afterProcess(this._event(node, "pruned-bound", `Node ${node.id}: ${node.reason}`));
      }

      // B. Solve the LP relaxation of this subproblem.
      const lpData = this.buildLP(node);
      const lp = solveLP(this.cInternal, lpData.A, lpData.b, lpData.senses, names);
      this.lpSolved++;
      node.lpSolved = true;
      node.lp = {
        status: lp.status,
        x: lp.x,
        z: lp.status === "optimal" ? this.sign * lp.z : null,
        zInternal: lp.status === "optimal" ? lp.z : null,
        iterations: lp.iterations,
        pivots: lp.pivots.map((p) => Object.assign({}, p, { z: this.sign * p.z })),
        phase1Used: lp.phase1Used,
      };

      if (lp.status === "infeasible") {
        node.status = "pruned-infeasible";
        node.reason = "The LP relaxation has no feasible solution, so this branch contains no integer solutions. Pruned by infeasibility.";
        return this._afterProcess(this._event(node, "pruned-infeasible", `Node ${node.id}: LP is infeasible. Pruned.`));
      }
      if (lp.status === "unbounded") {
        node.status = "unbounded";
        node.reason = "The LP relaxation is unbounded. Branch and Bound stops because the problem has no finite bound.";
        this.done = true;
        this.outcome = "unbounded";
        return this._event(node, "unbounded", `Node ${node.id}: LP relaxation is unbounded. Stopping.`);
      }
      if (lp.status !== "optimal") {
        node.status = "pruned-infeasible";
        node.reason = "The simplex method hit its iteration limit on this node.";
        return this._afterProcess(this._event(node, "pruned-infeasible", `Node ${node.id}: simplex iteration limit.`));
      }

      const xs = describeX(lp.x, names);
      const zShown = fmt(node.lp.z);

      // C. Bound check against the incumbent.
      if (this.incumbent && !this._canImprove(lp.z)) {
        node.status = "pruned-bound";
        const integerNote = isIntegral(lp.x) ? " The solution is integer but it is not better than the incumbent." : "";
        node.reason =
          `LP bound z = ${zShown} cannot beat the incumbent z = ${fmt(this.incumbent.z)}` +
          (this.opts.intRounding && this.allIntegerCoeffs && !Number.isInteger(node.lp.z)
            ? ` (with integer rounding the best possible value here is ${fmt(this.sign * Math.floor(lp.z + INT_TOL))})`
            : "") +
          `. Pruned by bound.` + integerNote;
        return this._afterProcess(
          this._event(node, "pruned-bound", `Node ${node.id}: LP gives ${xs}, z = ${zShown}. Bound is no better than incumbent ${fmt(this.incumbent.z)}. Pruned.`)
        );
      }

      // D. Integer solution: new incumbent.
      if (isIntegral(lp.x)) {
        const x = lp.x.map((v) => Math.round(v));
        if (this.incumbent) {
          const old = this.nodes[this.incumbent.nodeId];
          old.status = "integer";
          old.reason += ` Later replaced by the better solution found at node ${node.id}.`;
        }
        this.incumbent = { nodeId: node.id, x, z: node.lp.z, zInternal: lp.z };
        this.incumbentHistory.push({ step: this.stepCount, nodeId: node.id, z: node.lp.z });
        node.status = "incumbent";
        node.reason = `All variables are integer. This is a feasible integer solution and it becomes the new incumbent (best known solution) with z = ${zShown}. The node is fathomed.`;
        return this._afterProcess(
          this._event(node, "incumbent", `Node ${node.id}: LP gives integer solution ${xs}, z = ${zShown}. New incumbent!`)
        );
      }

      // E. Fractional: branch.
      const j = this._chooseBranchVar(lp.x);
      const v = lp.x[j];
      const fl = Math.floor(v);
      const ce = Math.ceil(v);

      const loDown = node.lo.slice(), hiDown = node.hi.slice();
      hiDown[j] = fl;
      const loUp = node.lo.slice(), hiUp = node.hi.slice();
      loUp[j] = ce;

      const down = this._createNode(node.id, loDown, hiDown, { var: j, dir: "<=", value: fl }, lp.z);
      const up = this._createNode(node.id, loUp, hiUp, { var: j, dir: ">=", value: ce }, lp.z);
      node.children = [down.id, up.id];
      node.status = "branched";
      node.branchVar = j;
      const ruleText = {
        mostFractional: "it is the most fractional variable",
        lowestIndex: "it is the fractional variable with the lowest index",
        highestIndex: "it is the fractional variable with the highest index",
      }[this.opts.branchRule];
      node.reason =
        `${names[j]} = ${fmt(v)} is fractional. Branch on ${names[j]} because ${ruleText}. ` +
        `Create node ${down.id} with ${names[j]} ≤ ${fl} and node ${up.id} with ${names[j]} ≥ ${ce}. ` +
        `Both children inherit the bound z ${this.sign > 0 ? "≤" : "≥"} ${zShown}.`;

      this._pushChildren(down.id, up.id);
      return this._afterProcess(
        this._event(node, "branched", `Node ${node.id}: LP gives ${xs}, z = ${zShown}. Branch on ${names[j]}: ${names[j]} ≤ ${fl} | ${names[j]} ≥ ${ce}.`)
      );
    }

    runToEnd() {
      while (!this.done) this.step();
    }

    /** Constraints for a node: originals plus the branching bounds. */
    buildLP(node) {
      const A = [], b = [], senses = [], labels = [];
      this.problem.constraints.forEach((con, i) => {
        A.push(con.a.slice());
        b.push(con.b);
        senses.push(con.sense);
        labels.push({ kind: "original", index: i });
      });
      for (let j = 0; j < this.n; j++) {
        if (node.hi[j] !== Infinity) {
          const row = new Array(this.n).fill(0);
          row[j] = 1;
          A.push(row); b.push(node.hi[j]); senses.push("<=");
          labels.push({ kind: "branch", var: j });
        }
        if (node.lo[j] > 0) {
          const row = new Array(this.n).fill(0);
          row[j] = 1;
          A.push(row); b.push(node.lo[j]); senses.push(">=");
          labels.push({ kind: "branch", var: j });
        }
      }
      return { A, b, senses, labels };
    }

    stats() {
      const count = (s) => this.nodes.filter((nd) => nd.status === s).length;
      return {
        created: this.nodes.length,
        explored: this.stepCount,
        lpSolved: this.lpSolved,
        branched: count("branched"),
        prunedInfeasible: count("pruned-infeasible"),
        prunedBound: count("pruned-bound"),
        integerFound: count("incumbent") + count("integer"),
        pending: this.pending.length,
      };
    }

    /* ---------- internals ---------- */

    _createNode(parent, lo, hi, branch, inheritedBound) {
      const id = this.nodes.length;
      const parentNode = parent === null ? null : this.nodes[parent];
      const node = {
        id,
        parent,
        depth: parentNode ? parentNode.depth + 1 : 0,
        lo,
        hi,
        branch,
        inheritedBound, // internal (maximization) value
        status: "pending",
        lp: null,
        lpSolved: false,
        children: [],
        reason: "",
        order: null,
      };
      this.nodes.push(node);
      return node;
    }

    _selectNext() {
      const sel = this.opts.nodeSelection;
      if (sel === "bfs") return this.pending.shift();
      if (sel === "best") {
        let bestIdx = 0;
        for (let i = 1; i < this.pending.length; i++) {
          const a = this.nodes[this.pending[i]], b = this.nodes[this.pending[bestIdx]];
          if (a.inheritedBound > b.inheritedBound + 1e-9) bestIdx = i;
        }
        return this.pending.splice(bestIdx, 1)[0];
      }
      return this.pending.pop(); // dfs (stack)
    }

    _pushChildren(downId, upId) {
      const first = this.opts.childOrder === "up" ? upId : downId;
      const second = first === downId ? upId : downId;
      if (this.opts.nodeSelection === "dfs") {
        this.pending.push(second, first); // first is popped next
      } else {
        this.pending.push(first, second);
      }
    }

    _chooseBranchVar(x) {
      const frac = x.map((v, j) => ({ j, f: v - Math.floor(v) })).filter((o) => o.f > INT_TOL && o.f < 1 - INT_TOL);
      if (this.opts.branchRule === "lowestIndex") return frac[0].j;
      if (this.opts.branchRule === "highestIndex") return frac[frac.length - 1].j;
      let best = frac[0];
      for (const o of frac) if (Math.abs(o.f - 0.5) < Math.abs(best.f - 0.5) - 1e-12) best = o;
      return best.j;
    }

    _canImprove(boundInternal) {
      if (!this.incumbent) return true;
      let bd = boundInternal;
      if (this.opts.intRounding && this.allIntegerCoeffs) bd = Math.floor(bd + INT_TOL);
      return bd > this.incumbent.zInternal + INT_TOL;
    }

    _event(node, type, message) {
      const ev = { step: this.stepCount, nodeId: node ? node.id : null, type, message };
      this.events.push(ev);
      return ev;
    }

    _afterProcess(ev) {
      if (this.pending.length === 0) {
        this._finish();
      }
      return ev;
    }

    _finish() {
      if (this.done) return null;
      this.done = true;
      if (this.incumbent) {
        this.outcome = "optimal";
        return this._event(
          null,
          "done",
          `No pending nodes remain. Optimal solution: ${describeX(this.incumbent.x, this.problem.varNames)}, z = ${fmt(this.incumbent.z)} (found at node ${this.incumbent.nodeId}).`
        );
      }
      this.outcome = "infeasible";
      return this._event(null, "done", "No pending nodes remain and no integer solution was found. The integer program is infeasible.");
    }
  }

  /* ---------- helpers ---------- */

  function isIntegral(x) {
    return x.every((v) => Math.abs(v - Math.round(v)) < INT_TOL);
  }

  function fmt(v) {
    if (v === null || v === undefined) return "n/a";
    if (!isFinite(v)) return v > 0 ? "∞" : "-∞";
    const r = Math.round(v);
    if (Math.abs(v - r) < 1e-9) return String(r);
    return String(Math.round(v * 1000) / 1000);
  }

  function describeX(x, names) {
    return "(" + x.map((v, j) => `${names[j]} = ${fmt(v)}`).join(", ") + ")";
  }

  /** Express a decimal as a small fraction when possible, e.g. 4.8888 -> "44/9". */
  function toFraction(v, maxDen = 200) {
    if (Math.abs(v - Math.round(v)) < 1e-9) return null;
    for (let d = 2; d <= maxDen; d++) {
      const nmr = Math.round(v * d);
      if (Math.abs(nmr / d - v) < 1e-7) return `${nmr}/${d}`;
    }
    return null;
  }

  const api = { BranchAndBound, fmt, toFraction, isIntegral, describeX };
  global.BnB = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
