---
name: model-mip-sat-smt
description: Formulate discrete optimization, scheduling, routing, and verification problems as LP/MIP (HiGHS, SCIP, OR-Tools), SAT (Kissat, CaDiCaL), or SMT (Z3), validate model syntax before solving, and independently verify solver outputs.
---

# Model a problem as MIP, SAT, or SMT

Choose the solver family that matches the problem's structure, validate the formulation before running the solver, and independently check every returned solution against the original constraints.

## 1. Select the solver paradigm

- **SAT (Kissat, CaDiCaL — DIMACS CNF)**: pure Boolean feasibility, graph coloring, hardware/protocol reachability, small combinatorial existence proofs. Use Tseitin transformation to avoid exponential CNF blowup; prefer cardinality networks or sequential counters for at-most-k constraints.
- **SMT (Z3 — SMT-LIB2)**: bit-vectors, linear/nonlinear integer or real arithmetic (`QF_LIA`, `QF_LRA`, `QF_BV`), arrays, uninterpreted functions, and inductive invariant checks. Always declare an explicit logic `(set-logic ...)` when known.
- **LP / MIP / CP-SAT (HiGHS, SCIP, OR-Tools)**: linear objectives with continuous/integer/binary variables, network flows, assignment, scheduling, knapsack, and routing. Tighten big-M constants using exact problem bounds and add valid symmetry-breaking inequalities.

## 2. Validate the formulation before solving

- Run `ctx.algorithmsPack.validateSolverModel(format, text)` (or the registered `solver-model` verifier via `ctx.verifiers`) to catch malformed headers, out-of-range variable indices, unbalanced S-expressions, missing `(check-sat)`, or malformed LP constraints before invoking external solvers.
- Check small instances against a brute-force enumerator to verify that the encoding neither drops feasible solutions nor admits infeasible ones.

## 3. Parse and independently verify solver output

- Parse solver output with `parseSatOutput`, `parseSmtOutput`, or `parseMipOutput` to obtain a structured status (`satisfiable`/`unsatisfiable`/`optimal`/`infeasible`/`unbounded`/`unknown`), objective value, and variable assignment.
- For SAT models, run `verifyDimacsModel(cnf, result.assignment)` to independently confirm every clause is satisfied.
- For MIP/SMT solutions, evaluate every original problem constraint and the objective function directly on the returned primal assignment (respecting integrality and feasibility tolerances) rather than trusting solver exit codes alone.
- For UNSAT or infeasible claims where high assurance is required, request DRAT proofs (`kissat`/`cadical`) or unsat cores (`(get-unsat-core)` in Z3) and record the verdict in `ctx.evidence`.
