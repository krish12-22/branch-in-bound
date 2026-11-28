# Branch and Bound Explorer

An interactive web app that shows, step by step, how the Branch and Bound algorithm solves an integer programming problem.

**Live app:** https://YOUR-USERNAME.github.io/branch-and-bound/

## Problem

Maximize z = 8x₁ + 11x₂

Subject to

* 5x₁ + 7x₂ ≤ 40
* 4x₁ + 2x₂ ≤ 24
* x₁, x₂ ≥ 0 and integer

LP relaxation: x₁ = 44/9, x₂ = 20/9, z = 63.556
Integer optimum: **x₁ = 1, x₂ = 5, z = 63**

## Features

1. **Problem formulation** displayed in math notation, and editable (any 2 variable max or min problem with ≤, ≥, = constraints).
2. **LP relaxation** solved with a two phase simplex method written from scratch, shown with exact fractions and binding constraints.
3. **Branch and Bound** with branching, bounding, and pruning (by infeasibility, by bound, and by integrality), implemented from scratch.
4. **Dynamic search tree** drawn as the algorithm runs, color coded by node status, with branching constraints on each edge.
5. **Final results**: optimal integer solution, objective value, nodes explored, LPs solved, pruning counts, integrality gap, and incumbent history.

Also included:

* Step forward, step back, auto play with speed control, and run to the end
* Click any node to inspect its constraints, LP solution, simplex pivots, and the reason for the decision made there
* Graph of each node's feasible region, showing how each branch cuts away the fractional LP optimum without losing integer points
* Choice of node selection (depth first, breadth first, best bound), branching variable rule, and which branch to explore first
* Optional integer rounding of bounds when all objective coefficients are integers
* Keyboard shortcuts: → or Space to step, ← to go back, P play, E run all, R reset

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Page layout |
| `style.css` | Styling |
| `simplex.js` | Two phase simplex LP solver |
| `bnb.js` | Branch and Bound engine (branching, bounding, pruning, node queue) |
| `app.js` | User interface: tree, inspector, graph, log, results |

No external libraries are used. Everything runs in the browser.

## Author

Krishna Chundi, Industrial Engineering, University of South Florida
