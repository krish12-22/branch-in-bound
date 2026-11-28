/*
 * app.js
 * User interface for the Branch and Bound Explorer.
 * Rendering only: all algorithm logic lives in simplex.js and bnb.js.
 */
(function () {
  "use strict";

  const { BranchAndBound, fmt, toFraction } = window.BnB;
  const { solveLP } = window.Simplex;

  /* ================= State ================= */

  const DEFAULT_PROBLEM = {
    sense: "max",
    c: [8, 11],
    constraints: [
      { a: [5, 7], sense: "<=", b: 40 },
      { a: [4, 2], sense: "<=", b: 24 },
    ],
    varNames: ["x1", "x2"],
  };

  let problem = clone(DEFAULT_PROBLEM);
  let engine = null;
  let stepsTaken = 0;
  let selectedId = 0;
  let lastNodeId = null;
  let zoom = 1;
  let autoFit = true;
  let playTimer = null;
  let renderedIds = new Set();
  let graphRange = null;

  const STATUS = {
    pending: { label: "Waiting in queue", short: "waiting", fill: "#ffffff", stroke: "#94a3b8", text: "#475569" },
    branched: { label: "Branched", short: "branched", fill: "#eff6ff", stroke: "#3b82f6", text: "#1d4ed8" },
    incumbent: { label: "Incumbent", short: "incumbent ★", fill: "#dcfce7", stroke: "#16a34a", text: "#15803d" },
    integer: { label: "Integer (later replaced)", short: "integer, replaced", fill: "#f0fdf4", stroke: "#86efac", text: "#16a34a" },
    "pruned-bound": { label: "Pruned by bound", short: "pruned: bound", fill: "#fffbeb", stroke: "#f59e0b", text: "#b45309" },
    "pruned-infeasible": { label: "Pruned: infeasible", short: "pruned: infeasible", fill: "#fef2f2", stroke: "#ef4444", text: "#b91c1c" },
    unbounded: { label: "Unbounded", short: "unbounded", fill: "#faf5ff", stroke: "#a855f7", text: "#7e22ce" },
  };

  const $ = (id) => document.getElementById(id);
  const SVGNS = "http://www.w3.org/2000/svg";

  /* ================= Helpers ================= */

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function sub(name) {
    // "x1" -> x<sub>1</sub>
    const m = /^([a-zA-Z]+)(\d+)$/.exec(name);
    return m ? `${m[1]}<sub>${m[2]}</sub>` : name;
  }

  function unicodeSub(name) {
    const map = { 0: "₀", 1: "₁", 2: "₂", 3: "₃", 4: "₄", 5: "₅", 6: "₆", 7: "₇", 8: "₈", 9: "₉" };
    return name.replace(/\d/g, (d) => map[d]);
  }

  function prettyText(str) { return str.replace(/\b([a-z])(\d+)\b/g, (m, a, d) => a + unicodeSub(d)); }

  function senseSym(s) { return s === "<=" ? "≤" : s === ">=" ? "≥" : "="; }

  function linearExpr(coeffs, names, html) {
    let out = "";
    coeffs.forEach((c, j) => {
      if (Math.abs(c) < 1e-12) return;
      const name = html ? sub(names[j]) : unicodeSub(names[j]);
      const abs = Math.abs(c);
      const coef = abs === 1 ? "" : fmt(abs);
      if (out === "") out += (c < 0 ? "−" : "") + coef + name;
      else out += (c < 0 ? " − " : " + ") + coef + name;
    });
    return out || "0";
  }

  function numWithFrac(v) {
    const f = toFraction(v);
    return fmt(v) + (f ? `<span class="frac">(${f})</span>` : "");
  }

  function el(tag, attrs, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  function svgText(parent, x, y, str, attrs) {
    const t = el("text", Object.assign({ x, y }, attrs || {}), parent);
    t.textContent = str;
    return t;
  }

  function getOptions() {
    return {
      nodeSelection: $("optSelect").value,
      branchRule: $("optBranch").value,
      childOrder: $("optChild").value,
      intRounding: $("optRound").checked,
    };
  }

  function statusMeta(node) {
    const meta = STATUS[node.status] || STATUS.pending;
    if (node.status === "incumbent" && engine.done && engine.outcome === "optimal") {
      return Object.assign({}, meta, { label: "Optimal solution", short: "optimal ★" });
    }
    return meta;
  }

  /* ================= Engine control ================= */

  function resetEngine() {
    stopPlay();
    engine = new BranchAndBound(problem, getOptions());
    stepsTaken = 0;
    selectedId = 0;
    lastNodeId = null;
    renderedIds = new Set();
    autoFit = true;
    renderAll();
  }

  function doStep() {
    if (!engine || engine.done) { stopPlay(); return; }
    const ev = engine.step();
    stepsTaken++;
    if (ev && ev.nodeId !== null) {
      lastNodeId = ev.nodeId;
      selectedId = ev.nodeId;
    }
    renderAll();
    if (engine.done) stopPlay();
  }

  function stepBack() {
    if (stepsTaken === 0) return;
    stopPlay();
    const target = stepsTaken - 1;
    engine = new BranchAndBound(problem, getOptions());
    lastNodeId = null;
    for (let i = 0; i < target; i++) {
      const ev = engine.step();
      if (ev && ev.nodeId !== null) lastNodeId = ev.nodeId;
    }
    stepsTaken = target;
    selectedId = lastNodeId !== null ? lastNodeId : 0;
    renderedIds = new Set(engine.nodes.map((n) => n.id));
    renderAll();
  }

  function runAll() {
    stopPlay();
    while (!engine.done) {
      const ev = engine.step();
      stepsTaken++;
      if (ev && ev.nodeId !== null) lastNodeId = ev.nodeId;
    }
    selectedId = engine.incumbent ? engine.incumbent.nodeId : lastNodeId || 0;
    renderAll();
  }

  function togglePlay() {
    if (playTimer) { stopPlay(); return; }
    if (engine.done) return;
    const delay = 2150 - Number($("speed").value);
    doStep();
    if (engine.done) return;
    playTimer = setInterval(doStep, delay);
    $("btnPlay").textContent = "⏸ Pause";
    $("btnPlay").classList.add("playing");
  }

  function stopPlay() {
    if (playTimer) clearInterval(playTimer);
    playTimer = null;
    const b = $("btnPlay");
    if (b) { b.textContent = "▶ Play"; b.classList.remove("playing"); }
  }

  /* ================= Rendering ================= */

  function renderAll() {
    renderTopStatus();
    renderTree();
    renderInspector();
    renderGraph();
    renderLog();
    renderResults();
    updateButtons();
  }

  function updateButtons() {
    $("btnBack").disabled = stepsTaken === 0;
    $("btnStep").disabled = engine.done;
    $("btnRun").disabled = engine.done;
    $("btnPlay").disabled = engine.done && !playTimer;
  }

  function renderTopStatus() {
    const s = engine.stats();
    let txt;
    if (engine.done) {
      if (engine.outcome === "optimal") txt = `Finished in ${s.explored} steps · Optimal z = ${fmt(engine.incumbent.z)}`;
      else if (engine.outcome === "infeasible") txt = `Finished · Integer program is infeasible`;
      else if (engine.outcome === "unbounded") txt = `Stopped · LP relaxation is unbounded`;
      else txt = "Stopped";
    } else if (stepsTaken === 0) {
      txt = "Ready · Press Step to solve the root node";
    } else {
      txt = `Step ${stepsTaken} · ${s.pending} node${s.pending === 1 ? "" : "s"} waiting · ` +
        (engine.incumbent ? `Incumbent z = ${fmt(engine.incumbent.z)}` : "No incumbent yet");
    }
    $("topStatus").textContent = txt;
  }

  /* ---------- Formulation & LP relaxation ---------- */

  function renderFormulation() {
    const names = problem.varNames;
    const rows = problem.constraints
      .map((con, i) => `<tr><td class="tag">(${i + 1})</td><td>${linearExpr(con.a, names, true)}</td><td>${senseSym(con.sense)}</td><td class="rhs">${fmt(con.b)}</td></tr>`)
      .join("");
    $("formulation").innerHTML = `
      <div class="obj"><span class="kw">${problem.sense === "max" ? "Maximize" : "Minimize"}</span> z = ${linearExpr(problem.c, names, true)}</div>
      <div><span class="kw">Subject to</span></div>
      <table>${rows}
        <tr><td></td><td colspan="3">${names.map(sub).join(", ")} ≥ 0</td></tr>
        <tr><td></td><td colspan="3">${names.map(sub).join(", ")} ∈ ℤ <span class="muted" style="font-size:12px;font-family:Inter,system-ui">(integer)</span></td></tr>
      </table>`;
  }

  function renderLPRelaxation() {
    const sign = problem.sense === "min" ? -1 : 1;
    const lp = solveLP(
      problem.c.map((v) => sign * v),
      problem.constraints.map((c) => c.a),
      problem.constraints.map((c) => c.b),
      problem.constraints.map((c) => c.sense),
      problem.varNames
    );
    const box = $("lpRelax");
    if (lp.status !== "optimal") {
      box.innerHTML = `<p><b>The LP relaxation is ${lp.status}.</b></p>`;
      return;
    }
    const z = sign * lp.z;
    const integral = window.BnB.isIntegral(lp.x);
    const binding = problem.constraints
      .map((con, i) => (Math.abs(con.a.reduce((s, a, j) => s + a * lp.x[j], 0) - con.b) < 1e-6 ? `(${i + 1})` : null))
      .filter(Boolean);
    box.innerHTML = `
      <div class="big">z* = ${numWithFrac(z)}</div>
      <dl class="kv">
        ${lp.x.map((v, j) => `<dt>${sub(problem.varNames[j])}*</dt><dd>${numWithFrac(v)}</dd>`).join("")}
        <dt>Simplex pivots</dt><dd>${lp.iterations}</dd>
        <dt>Binding constraints</dt><dd>${binding.length ? binding.join(", ") : "none"}</dd>
      </dl>
      <p class="hint">${integral
        ? "The relaxed solution is already integer, so it is optimal for the integer program."
        : `The solution is fractional, so Branch and Bound is needed. The integer optimum can be no ${problem.sense === "max" ? "larger" : "smaller"} than ${fmt(z)}.`}</p>`;
  }

  /* ---------- Tree ---------- */

  const NW = 172, NH = 84, SLOT = 192, LEVEL = 138, MARGIN = 28;

  function layoutTree() {
    const nodes = engine.nodes;
    const pos = {};
    let leaf = 0, maxDepth = 0;
    (function visit(id) {
      const nd = nodes[id];
      maxDepth = Math.max(maxDepth, nd.depth);
      if (!nd.children.length) {
        pos[id] = { x: leaf++, y: nd.depth };
      } else {
        nd.children.forEach(visit);
        const xs = nd.children.map((c) => pos[c].x);
        pos[id] = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: nd.depth };
      }
    })(0);
    for (const id in pos) {
      pos[id].cx = MARGIN + pos[id].x * SLOT + NW / 2;
      pos[id].cy = MARGIN + 10 + pos[id].y * LEVEL + NH / 2;
    }
    return { pos, width: MARGIN * 2 + Math.max(1, leaf) * SLOT - (SLOT - NW), height: MARGIN * 2 + 20 + maxDepth * LEVEL + NH };
  }

  function renderTree() {
    const svg = $("treeSvg");
    svg.innerHTML = "";
    const { pos, width, height } = layoutTree();
    const wrap = $("treeWrap");

    if (autoFit) {
      const availW = wrap.clientWidth - 8;
      const availH = 720;
      zoom = Math.max(0.4, Math.min(1, availW / width, availH / height));
    }
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("width", width * zoom);
    svg.setAttribute("height", height * zoom);
    $("zoomLabel").textContent = Math.round(zoom * 100) + "%";

    const defs = el("defs", {}, svg);
    const filt = el("filter", { id: "shadow", x: "-20%", y: "-20%", width: "140%", height: "150%" }, defs);
    el("feDropShadow", { dx: 0, dy: 2, stdDeviation: 2.5, "flood-color": "#0f172a", "flood-opacity": 0.14 }, filt);

    const edges = el("g", {}, svg);
    const labels = el("g", {}, svg);
    const nodesG = el("g", {}, svg);
    const names = problem.varNames;

    engine.nodes.forEach((nd) => {
      if (nd.parent === null) return;
      const p = pos[nd.parent], c = pos[nd.id];
      const y1 = p.cy + NH / 2, y2 = c.cy - NH / 2, my = (y1 + y2) / 2;
      el("path", {
        d: `M ${p.cx} ${y1} C ${p.cx} ${my}, ${c.cx} ${my}, ${c.cx} ${y2}`,
        class: "tedge" + (nd.status.startsWith("pruned") ? " pruned" : ""),
      }, edges);
      const lbl = `${unicodeSub(names[nd.branch.var])} ${senseSym(nd.branch.dir)} ${nd.branch.value}`;
      const lx = (p.cx + c.cx) / 2, ly = my;
      const g = el("g", { class: "elabel" }, labels);
      const w = lbl.length * 7.4 + 14;
      el("rect", { x: lx - w / 2, y: ly - 11, width: w, height: 22, rx: 11 }, g);
      svgText(g, lx, ly + 4, lbl, { "text-anchor": "middle" });
    });

    engine.nodes.forEach((nd) => {
      const p = pos[nd.id];
      const meta = statusMeta(nd);
      const outer = el("g", { class: "tnode", transform: `translate(${p.cx - NW / 2}, ${p.cy - NH / 2})`, tabindex: 0 }, nodesG);
      const inner = el("g", {}, outer);
      if (!renderedIds.has(nd.id)) {
        inner.setAttribute("class", "appear");
        inner.style.transformBox = "fill-box";
        inner.style.transformOrigin = "center";
      }
      outer.addEventListener("click", () => { selectedId = nd.id; renderInspector(); renderGraph(); renderTree(); });

      if (nd.id === lastNodeId && !engine.done) {
        el("rect", { x: -7, y: -7, width: NW + 14, height: NH + 14, rx: 16, class: "current-ring" }, inner);
      }
      const isSel = nd.id === selectedId;
      el("rect", {
        class: "box", x: 0, y: 0, width: NW, height: NH, rx: 12,
        fill: meta.fill, stroke: isSel ? "#0f172a" : meta.stroke,
        "stroke-width": isSel ? 3 : 2,
        "stroke-dasharray": nd.status === "pending" ? "6 4" : "none",
        filter: "url(#shadow)",
      }, inner);
      el("rect", { x: 0, y: 0, width: 7, height: NH, rx: 3, fill: meta.stroke }, inner);

      svgText(inner, 16, 21, `Node ${nd.id}`, { "font-weight": 800, "font-size": 14, fill: "#0f172a" });
      if (nd.order !== null) svgText(inner, NW - 10, 20, `step ${nd.order}`, { "text-anchor": "end", "font-size": 10.5, fill: "#64748b" });

      if (nd.lp && nd.lp.status === "optimal") {
        svgText(inner, 16, 41, `z = ${fmt(nd.lp.z)}`, { "font-size": 13, "font-weight": 700, fill: "#0f172a" });
        const xs = "(" + nd.lp.x.map((v) => fmt(v)).join(", ") + ")";
        svgText(inner, 16, 58, `x = ${xs}`, { "font-size": 12, fill: "#334155" });
      } else if (nd.lp && nd.lp.status === "infeasible") {
        svgText(inner, 16, 41, "LP infeasible", { "font-size": 13, "font-weight": 700, fill: "#b91c1c" });
        svgText(inner, 16, 58, "no feasible point", { "font-size": 12, fill: "#64748b" });
      } else if (nd.status === "pending") {
        const bd = isFinite(nd.inheritedBound) ? `bound ${problem.sense === "max" ? "≤" : "≥"} ${fmt(engine.sign * nd.inheritedBound)}` : "root";
        svgText(inner, 16, 41, "not solved yet", { "font-size": 12.5, "font-style": "italic", fill: "#64748b" });
        svgText(inner, 16, 58, bd, { "font-size": 12, fill: "#64748b" });
      } else if (!nd.lpSolved) {
        svgText(inner, 16, 41, "LP skipped", { "font-size": 13, "font-weight": 700, fill: "#b45309" });
        svgText(inner, 16, 58, `bound ${problem.sense === "max" ? "≤" : "≥"} ${fmt(engine.sign * nd.inheritedBound)}`, { "font-size": 12, fill: "#64748b" });
      }
      svgText(inner, 16, 76, meta.short, { "font-size": 11, "font-weight": 700, fill: meta.text });
    });

    renderedIds = new Set(engine.nodes.map((n) => n.id));
  }

  function renderLegend() {
    const items = ["pending", "branched", "incumbent", "integer", "pruned-bound", "pruned-infeasible"];
    $("legend").innerHTML = items
      .map((k) => `<span><i style="background:${STATUS[k].fill};border-color:${STATUS[k].stroke};${k === "pending" ? "border-style:dashed" : ""}"></i>${STATUS[k].label}</span>`)
      .join("") + `<span><i style="border-color:#c79a1a;border-style:dashed;background:transparent"></i>Just processed</span>`;
  }

  /* ---------- Inspector ---------- */

  function renderInspector() {
    const box = $("inspector");
    const nd = engine.nodes[selectedId];
    if (!nd) { box.innerHTML = `<p class="empty">Select a node in the tree.</p>`; return; }
    const meta = statusMeta(nd);
    const names = problem.varNames;

    // path from root
    const path = [];
    for (let cur = nd; cur; cur = cur.parent === null ? null : engine.nodes[cur.parent]) path.unshift(cur);
    const pathHtml = path
      .map((p) => `<span data-id="${p.id}">${p.id === 0 ? "Root" : `${unicodeSub(names[p.branch.var])} ${senseSym(p.branch.dir)} ${p.branch.value}`}</span>`)
      .join(" ");

    // constraints
    const lpData = engine.buildLP(nd);
    const x = nd.lp && nd.lp.status === "optimal" ? nd.lp.x : null;
    const cons = lpData.A.map((row, i) => {
      const isBranch = lpData.labels[i].kind === "branch";
      const binding = x && Math.abs(row.reduce((s, a, j) => s + a * x[j], 0) - lpData.b[i]) < 1e-6;
      const tag = isBranch ? "" : `<span class="muted" style="font-size:12px">(${lpData.labels[i].index + 1})</span> `;
      return `<li class="${isBranch ? "branch" : ""} ${binding ? "binding" : ""}">${tag}${linearExpr(row, names, true)} ${senseSym(lpData.senses[i])} ${fmt(lpData.b[i])}</li>`;
    }).join("");

    let lpHtml;
    if (!nd.lpSolved) {
      lpHtml = nd.status === "pending"
        ? `<p class="muted">This node is waiting in the queue. Its LP has not been solved yet. Inherited bound: ${isFinite(nd.inheritedBound) ? fmt(engine.sign * nd.inheritedBound) : "none (root)"}.</p>`
        : `<p class="muted">The LP was not solved because the inherited bound already showed this branch cannot improve on the incumbent.</p>`;
    } else if (nd.lp.status !== "optimal") {
      lpHtml = `<p><b>LP status: ${nd.lp.status}.</b> Simplex used ${nd.lp.iterations} pivot${nd.lp.iterations === 1 ? "" : "s"}${nd.lp.phase1Used ? " (Phase 1 found no feasible basis)" : ""}.</p>`;
    } else {
      const pivRows = nd.lp.pivots.map((p, i) => `<tr><td>${i + 1}</td><td>Phase ${p.phase}</td><td>${sub(p.entering)}</td><td>${sub(p.leaving)}</td><td>${p.phase === 2 ? fmt(p.z) : ""}</td></tr>`).join("");
      lpHtml = `
        <dl class="kv">
          ${x.map((v, j) => `<dt>${sub(names[j])}</dt><dd>${numWithFrac(v)}${Math.abs(v - Math.round(v)) > 1e-6 ? ' <span class="badge" style="background:#f59e0b;font-size:10px;padding:0 6px">fractional</span>' : ""}</dd>`).join("")}
          <dt>z</dt><dd>${numWithFrac(nd.lp.z)}</dd>
        </dl>
        <details class="pivots"><summary>Simplex path: ${nd.lp.iterations} pivot${nd.lp.iterations === 1 ? "" : "s"}${nd.lp.phase1Used ? " (two phase)" : ""}</summary>
          <table><thead><tr><th>#</th><th>Phase</th><th>Entering</th><th>Leaving</th><th>z</th></tr></thead><tbody>${pivRows || "<tr><td colspan=5>Starting basis was already optimal.</td></tr>"}</tbody></table>
        </details>`;
    }

    const kids = nd.children.length
      ? `<div class="ins-section"><h4>Children</h4><div class="path">${nd.children.map((c) => `<span data-id="${c}">Node ${c}: ${unicodeSub(names[engine.nodes[c].branch.var])} ${senseSym(engine.nodes[c].branch.dir)} ${engine.nodes[c].branch.value}</span>`).join("")}</div></div>`
      : "";

    box.innerHTML = `
      <div class="ins-head">
        <h3>Node ${nd.id}</h3>
        <span class="badge" style="background:${meta.stroke}">${meta.label}</span>
        <span class="muted" style="margin-left:auto;font-size:12px">${nd.order !== null ? `processed at step ${nd.order}` : "not processed yet"} · depth ${nd.depth}</span>
      </div>
      <div class="ins-section"><h4>Path from root</h4><div class="path">${pathHtml}</div></div>
      <div class="ins-section"><h4>Subproblem constraints</h4><ul class="cons-list">${cons}
        <li>${names.map(sub).join(", ")} ≥ 0</li></ul></div>
      <div class="ins-section"><h4>LP relaxation at this node</h4>${lpHtml}</div>
      ${nd.reason ? `<div class="ins-section"><h4>Decision</h4><div class="reason">${prettyText(nd.reason)}</div></div>` : ""}
      ${kids}`;

    box.querySelectorAll("[data-id]").forEach((s) =>
      s.addEventListener("click", () => { selectedId = Number(s.dataset.id); renderInspector(); renderGraph(); renderTree(); })
    );
  }

  /* ---------- Graph (2 variable feasible region) ---------- */

  const G = { L: 52, R: 500, T: 22, B: 410 };

  function clipPolygon(poly, a, b) {
    // keep points with a·p <= b
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const P = poly[i], Q = poly[(i + 1) % poly.length];
      const fp = a[0] * P[0] + a[1] * P[1] - b;
      const fq = a[0] * Q[0] + a[1] * Q[1] - b;
      if (fp <= 1e-9) out.push(P);
      if ((fp < -1e-9 && fq > 1e-9) || (fp > 1e-9 && fq < -1e-9)) {
        const t = fp / (fp - fq);
        out.push([P[0] + t * (Q[0] - P[0]), P[1] + t * (Q[1] - P[1])]);
      }
    }
    return out;
  }

  function regionFor(A, b, senses, box) {
    let poly = [[0, 0], [box[0], 0], [box[0], box[1]], [0, box[1]]];
    for (let i = 0; i < A.length && poly.length; i++) {
      if (senses[i] === "<=" || senses[i] === "=") poly = clipPolygon(poly, A[i], b[i]);
      if (poly.length && (senses[i] === ">=" || senses[i] === "=")) poly = clipPolygon(poly, A[i].map((v) => -v), -b[i]);
    }
    return poly;
  }

  function computeGraphRange() {
    const cons = problem.constraints;
    const poly = regionFor(cons.map((c) => c.a), cons.map((c) => c.b), cons.map((c) => c.sense), [1000, 1000]);
    let mx = 0, my = 0;
    poly.forEach((p) => { mx = Math.max(mx, p[0]); my = Math.max(my, p[1]); });
    if (!poly.length) { mx = 10; my = 10; }
    if (mx > 999) mx = 10;
    if (my > 999) my = 10;
    graphRange = { xmax: Math.max(3, Math.ceil(mx + 0.5)), ymax: Math.max(3, Math.ceil(my + 0.5)) };
  }

  function lineInBox(a, b, xmax, ymax) {
    const pts = [];
    const add = (x, y) => {
      if (x >= -1e-9 && x <= xmax + 1e-9 && y >= -1e-9 && y <= ymax + 1e-9 && !pts.some((p) => Math.abs(p[0] - x) < 1e-7 && Math.abs(p[1] - y) < 1e-7)) pts.push([x, y]);
    };
    if (Math.abs(a[1]) > 1e-12) { add(0, b / a[1]); add(xmax, (b - a[0] * xmax) / a[1]); }
    if (Math.abs(a[0]) > 1e-12) { add(b / a[0], 0); add((b - a[1] * ymax) / a[0], ymax); }
    return pts.length >= 2 ? [pts[0], pts[1]] : null;
  }

  function renderGraph() {
    const svg = $("graphSvg");
    svg.innerHTML = "";
    if (problem.c.length !== 2) return;
    const { xmax, ymax } = graphRange;
    const X = (v) => G.L + (v / xmax) * (G.R - G.L);
    const Y = (v) => G.B - (v / ymax) * (G.B - G.T);
    const ptsStr = (poly) => poly.map((p) => `${X(p[0])},${Y(p[1])}`).join(" ");

    // grid and axes
    const stepX = xmax <= 14 ? 1 : xmax <= 30 ? 2 : 5;
    const stepY = ymax <= 14 ? 1 : ymax <= 30 ? 2 : 5;
    const grid = el("g", {}, svg);
    for (let v = 0; v <= xmax; v += stepX) {
      el("line", { x1: X(v), y1: G.T, x2: X(v), y2: G.B, stroke: "#f1f5f9" }, grid);
      svgText(grid, X(v), G.B + 16, v, { "text-anchor": "middle", class: "gtext" });
    }
    for (let v = 0; v <= ymax; v += stepY) {
      el("line", { x1: G.L, y1: Y(v), x2: G.R, y2: Y(v), stroke: "#f1f5f9" }, grid);
      svgText(grid, G.L - 8, Y(v) + 4, v, { "text-anchor": "end", class: "gtext" });
    }
    el("line", { x1: G.L, y1: G.B, x2: G.R, y2: G.B, stroke: "#334155", "stroke-width": 1.5 }, svg);
    el("line", { x1: G.L, y1: G.B, x2: G.L, y2: G.T, stroke: "#334155", "stroke-width": 1.5 }, svg);
    const xl = svgText(svg, G.R, G.B + 34, "", { "text-anchor": "end", class: "gtext", "font-weight": 700 });
    xl.innerHTML = `${problem.varNames[0].replace(/\d+/, "")}<tspan baseline-shift="sub" font-size="9">${problem.varNames[0].replace(/\D+/, "")}</tspan>`;
    const yl = svgText(svg, 14, G.T + 4, "", { class: "gtext", "font-weight": 700 });
    yl.innerHTML = `${problem.varNames[1].replace(/\d+/, "")}<tspan baseline-shift="sub" font-size="9">${problem.varNames[1].replace(/\D+/, "")}</tspan>`;

    const cons = problem.constraints;
    const orig = regionFor(cons.map((c) => c.a), cons.map((c) => c.b), cons.map((c) => c.sense), [xmax, ymax]);
    if (orig.length) el("polygon", { points: ptsStr(orig), fill: "#e2e8f0", stroke: "#94a3b8", "stroke-width": 1 }, svg);

    const nd = engine.nodes[selectedId];
    const lpData = engine.buildLP(nd);
    const reg = regionFor(lpData.A, lpData.b, lpData.senses, [xmax, ymax]);
    if (reg.length >= 3) el("polygon", { points: ptsStr(reg), fill: "rgba(59,130,246,0.28)", stroke: "#2563eb", "stroke-width": 2 }, svg);
    else if (reg.length === 2) el("polyline", { points: ptsStr(reg), fill: "none", stroke: "#2563eb", "stroke-width": 4 }, svg);

    // original constraint lines
    cons.forEach((c, i) => {
      const seg = lineInBox(c.a, c.b, xmax, ymax);
      if (!seg) return;
      el("line", { x1: X(seg[0][0]), y1: Y(seg[0][1]), x2: X(seg[1][0]), y2: Y(seg[1][1]), stroke: "#475569", "stroke-width": 1.6 }, svg);
      const hiEnd = seg[0][1] > seg[1][1] ? seg[0] : seg[1];
      const loEnd = hiEnd === seg[0] ? seg[1] : seg[0];
      const t = 0.12;
      const px = hiEnd[0] + t * (loEnd[0] - hiEnd[0]), py = hiEnd[1] + t * (loEnd[1] - hiEnd[1]);
      const lx = Math.min(G.R - 12, Math.max(G.L + 12, X(px) + 16)), ly = Math.max(G.T + 14, Y(py) + 4);
      el("circle", { cx: lx, cy: ly - 4, r: 10, fill: "#fff", stroke: "#475569" }, svg);
      svgText(svg, lx, ly, `${i + 1}`, { "text-anchor": "middle", class: "gtext", "font-weight": 700 });
    });

    // branching bound lines
    const names = problem.varNames;
    for (let j = 0; j < 2; j++) {
      const vals = [];
      if (nd.hi[j] !== Infinity && nd.hi[j] === nd.lo[j]) vals.push({ v: nd.hi[j], s: "=" });
      else {
        if (nd.hi[j] !== Infinity) vals.push({ v: nd.hi[j], s: "≤" });
        if (nd.lo[j] > 0) vals.push({ v: nd.lo[j], s: "≥" });
      }
      vals.forEach((o) => {
        const lbl = `${unicodeSub(names[j])} ${o.s} ${o.v}`;
        if (j === 0) {
          el("line", { x1: X(o.v), y1: G.T, x2: X(o.v), y2: G.B, stroke: "#d97706", "stroke-width": 2, "stroke-dasharray": "7 5" }, svg);
          svgText(svg, X(o.v) + 4, G.T + 12, lbl, { class: "gtext", fill: "#b45309", "font-weight": 700 });
        } else {
          el("line", { x1: G.L, y1: Y(o.v), x2: G.R, y2: Y(o.v), stroke: "#d97706", "stroke-width": 2, "stroke-dasharray": "7 5" }, svg);
          svgText(svg, G.R - 4, Y(o.v) - 5, lbl, { class: "gtext", fill: "#b45309", "font-weight": 700, "text-anchor": "end" });
        }
      });
    }

    // integer lattice
    if ((xmax + 1) * (ymax + 1) <= 3000) {
      const lat = el("g", {}, svg);
      const feasible = (A, b, s, p) => A.every((row, i) => {
        const lhs = row[0] * p[0] + row[1] * p[1];
        return s[i] === "<=" ? lhs <= b[i] + 1e-9 : s[i] === ">=" ? lhs >= b[i] - 1e-9 : Math.abs(lhs - b[i]) < 1e-9;
      });
      for (let i = 0; i <= xmax; i++) for (let k = 0; k <= ymax; k++) {
        const p = [i, k];
        const inOrig = feasible(cons.map((c) => c.a), cons.map((c) => c.b), cons.map((c) => c.sense), p);
        const inNode = feasible(lpData.A, lpData.b, lpData.senses, p);
        el("circle", {
          cx: X(i), cy: Y(k), r: inNode ? 3.6 : inOrig ? 2.8 : 1.6,
          fill: inNode ? "#1e3a8a" : inOrig ? "#334155" : "#cbd5e1",
        }, lat);
      }
    }

    // objective contour + LP optimum
    if (nd.lp && nd.lp.status === "optimal") {
      const xs = nd.lp.x;
      const seg = lineInBox(problem.c, problem.c[0] * xs[0] + problem.c[1] * xs[1], xmax, ymax);
      if (seg) el("line", { x1: X(seg[0][0]), y1: Y(seg[0][1]), x2: X(seg[1][0]), y2: Y(seg[1][1]), stroke: "#ea580c", "stroke-width": 1.8, "stroke-dasharray": "3 4" }, svg);
      drawStar(svg, X(xs[0]), Y(xs[1]), 10, "#dc2626");
      const tx = X(xs[0]) + 12, ty = Y(xs[1]) - 12;
      const label = `(${fmt(xs[0])}, ${fmt(xs[1])})  z = ${fmt(nd.lp.z)}`;
      const w = label.length * 6.6 + 12;
      const bx = Math.min(tx, G.R - w);
      el("rect", { x: bx, y: ty - 14, width: w, height: 20, rx: 6, fill: "#fff", stroke: "#fecaca" }, svg);
      svgText(svg, bx + 6, ty, label, { class: "gtext", fill: "#b91c1c", "font-weight": 700 });
    }

    // incumbent
    if (engine.incumbent) {
      const ix = engine.incumbent.x;
      el("circle", { cx: X(ix[0]), cy: Y(ix[1]), r: 9, fill: "none", stroke: "#16a34a", "stroke-width": 3 }, svg);
    }

    // caption
    let cap;
    if (nd.status === "pending") cap = `Node ${nd.id} region (LP not solved yet)`;
    else if (reg.length === 0) cap = `Node ${nd.id}: the region is empty, so the LP is infeasible`;
    else cap = `Node ${nd.id}: blue area is this subproblem's LP region`;
    $("graphCaption").textContent = cap;
  }

  function drawStar(svg, cx, cy, r, color) {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const ang = (Math.PI / 5) * i - Math.PI / 2;
      const rr = i % 2 === 0 ? r : r * 0.45;
      pts.push(`${cx + rr * Math.cos(ang)},${cy + rr * Math.sin(ang)}`);
    }
    el("polygon", { points: pts.join(" "), fill: color, stroke: "#fff", "stroke-width": 1.5 }, svg);
  }

  /* ---------- Log ---------- */

  function renderLog() {
    const ol = $("log");
    const evs = engine.events;
    $("logCount").textContent = evs.length ? `${evs.length} event${evs.length === 1 ? "" : "s"}` : "";
    if (!evs.length) {
      ol.innerHTML = `<li style="cursor:default"><span class="stepno"></span><span class="muted">Press Step to begin. Each step processes one node from the queue.</span></li>`;
      return;
    }
    ol.innerHTML = evs.map((ev, i) => {
      const color = ev.type === "done" ? "#0b3d2e" : (STATUS[ev.type] || STATUS.branched).stroke;
      return `<li data-id="${ev.nodeId === null ? "" : ev.nodeId}" class="${i === evs.length - 1 ? "latest" : ""}">
        <span class="stepno">${ev.type === "done" ? "END" : "STEP " + ev.step}</span>
        <span><i class="tag" style="background:${color}"></i>${prettyText(ev.message)}</span></li>`;
    }).join("");
    ol.querySelectorAll("li").forEach((li) => {
      li.addEventListener("click", () => {
        if (li.dataset.id === "") return;
        selectedId = Number(li.dataset.id);
        renderInspector(); renderGraph(); renderTree();
      });
    });
    ol.scrollTop = ol.scrollHeight;
  }

  /* ---------- Results ---------- */

  function renderResults() {
    const s = engine.stats();
    const names = problem.varNames;
    let hero;
    if (engine.done && engine.outcome === "optimal") {
      const inc = engine.incumbent;
      hero = `<div class="result-hero">
        <div class="label">Optimal integer solution</div>
        <div class="val">${inc.x.map((v, j) => `${sub(names[j])} = ${v}`).join(", ")}</div>
        <div class="val">z = ${fmt(inc.z)}</div>
      </div>`;
    } else if (engine.done) {
      hero = `<div class="result-hero waiting"><div class="label">Result</div><div class="val">${engine.outcome === "infeasible" ? "No feasible integer solution" : "LP relaxation is unbounded"}</div></div>`;
    } else {
      hero = `<div class="result-hero waiting">
        <div class="label">${engine.incumbent ? "Best integer solution so far (incumbent)" : "No incumbent yet"}</div>
        <div class="val">${engine.incumbent ? `${engine.incumbent.x.map((v, j) => `${sub(names[j])} = ${v}`).join(", ")} · z = ${fmt(engine.incumbent.z)}` : "Keep stepping…"}</div>
      </div>`;
    }

    const root = engine.nodes[0];
    let gap = "";
    if (engine.done && engine.outcome === "optimal" && root.lp && root.lp.status === "optimal") {
      gap = `<p class="hint">LP relaxation bound ${fmt(root.lp.z)} vs integer optimum ${fmt(engine.incumbent.z)}: the integrality gap is ${fmt(Math.abs(root.lp.z - engine.incumbent.z))}.</p>`;
    }
    const hist = engine.incumbentHistory.length
      ? `<p class="hint">Incumbent history: ${engine.incumbentHistory.map((h) => `z = ${fmt(h.z)} (node ${h.nodeId}, step ${h.step})`).join(" → ")}</p>`
      : "";

    $("results").innerHTML = `${hero}
      <div class="stat-grid">
        <div class="stat"><div class="s-val">${s.explored}</div><div class="s-lab">Nodes explored</div></div>
        <div class="stat"><div class="s-val">${s.created}</div><div class="s-lab">Nodes in tree</div></div>
        <div class="stat"><div class="s-val">${s.lpSolved}</div><div class="s-lab">LPs solved</div></div>
        <div class="stat"><div class="s-val">${s.branched}</div><div class="s-lab">Branched</div></div>
        <div class="stat"><div class="s-val">${s.prunedBound}</div><div class="s-lab">Pruned by bound</div></div>
        <div class="stat"><div class="s-val">${s.prunedInfeasible}</div><div class="s-lab">Pruned: infeasible</div></div>
        <div class="stat"><div class="s-val">${s.integerFound}</div><div class="s-lab">Integer solutions found</div></div>
        <div class="stat"><div class="s-val">${s.pending}</div><div class="s-lab">Still waiting</div></div>
      </div>${gap}${hist}`;
  }

  /* ================= Editor ================= */

  function buildEditor() {
    $("edSense").value = problem.sense;
    $("edC1").value = problem.c[0];
    $("edC2").value = problem.c[1];
    const wrap = $("edConstraints");
    wrap.innerHTML = "";
    problem.constraints.forEach((c) => addConstraintRow(c));
  }

  function addConstraintRow(c) {
    const wrap = $("edConstraints");
    if (wrap.children.length >= 6) { $("edError").textContent = "Up to 6 constraints are supported."; return; }
    const row = document.createElement("div");
    row.className = "editor-row con-row";
    row.innerHTML = `
      <input type="number" step="any" class="ca1" value="${c ? c.a[0] : 1}" /> <span>x<sub>1</sub> +</span>
      <input type="number" step="any" class="ca2" value="${c ? c.a[1] : 1}" /> <span>x<sub>2</sub></span>
      <select class="cs"><option value="<=">≤</option><option value=">=">≥</option><option value="=">=</option></select>
      <input type="number" step="any" class="cb" value="${c ? c.b : 10}" />
      <button class="del-btn" title="Remove constraint">✕</button>`;
    row.querySelector(".cs").value = c ? c.sense : "<=";
    row.querySelector(".del-btn").addEventListener("click", () => {
      if (wrap.children.length <= 1) { $("edError").textContent = "Keep at least one constraint."; return; }
      row.remove();
    });
    wrap.appendChild(row);
  }

  function applyEditor() {
    const num = (v) => (v === "" || isNaN(Number(v)) ? null : Number(v));
    const c1 = num($("edC1").value), c2 = num($("edC2").value);
    if (c1 === null || c2 === null) { $("edError").textContent = "Objective coefficients must be numbers."; return; }
    const constraints = [];
    for (const row of $("edConstraints").children) {
      const a1 = num(row.querySelector(".ca1").value), a2 = num(row.querySelector(".ca2").value), b = num(row.querySelector(".cb").value);
      if (a1 === null || a2 === null || b === null) { $("edError").textContent = "Every constraint value must be a number."; return; }
      constraints.push({ a: [a1, a2], sense: row.querySelector(".cs").value, b });
    }
    $("edError").textContent = "";
    problem = { sense: $("edSense").value, c: [c1, c2], constraints, varNames: ["x1", "x2"] };
    onProblemChanged();
  }

  function onProblemChanged() {
    renderFormulation();
    renderLPRelaxation();
    computeGraphRange();
    $("optRound").disabled = !problem.c.every(Number.isInteger);
    if ($("optRound").disabled) $("optRound").checked = false;
    resetEngine();
  }

  /* ================= Wiring ================= */

  function init() {
    renderLegend();
    buildEditor();

    $("editToggle").addEventListener("click", () => {
      const ed = $("editor");
      const open = ed.classList.toggle("hidden") === false;
      $("editToggle").textContent = open ? "Close" : "Edit";
      $("editToggle").setAttribute("aria-expanded", open);
      if (open) buildEditor();
    });
    $("edAdd").addEventListener("click", () => addConstraintRow(null));
    $("edDefault").addEventListener("click", () => { problem = clone(DEFAULT_PROBLEM); buildEditor(); onProblemChanged(); });
    $("edApply").addEventListener("click", applyEditor);

    $("btnStep").addEventListener("click", () => { stopPlay(); doStep(); });
    $("btnBack").addEventListener("click", stepBack);
    $("btnRun").addEventListener("click", runAll);
    $("btnReset").addEventListener("click", resetEngine);
    $("btnPlay").addEventListener("click", togglePlay);
    $("speed").addEventListener("input", () => {
      if (playTimer) { stopPlay(); togglePlay(); }
    });
    ["optSelect", "optBranch", "optChild", "optRound"].forEach((id) => $(id).addEventListener("change", resetEngine));

    $("zoomIn").addEventListener("click", () => { autoFit = false; zoom = Math.min(2, zoom * 1.2); renderTree(); });
    $("zoomOut").addEventListener("click", () => { autoFit = false; zoom = Math.max(0.25, zoom / 1.2); renderTree(); });
    $("zoomFit").addEventListener("click", () => { autoFit = true; renderTree(); });
    window.addEventListener("resize", () => { if (autoFit) renderTree(); });

    document.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea") return;
      if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); stopPlay(); doStep(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); stepBack(); }
      else if (e.key.toLowerCase() === "p") togglePlay();
      else if (e.key.toLowerCase() === "e") runAll();
      else if (e.key.toLowerCase() === "r") resetEngine();
    });

    onProblemChanged();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
