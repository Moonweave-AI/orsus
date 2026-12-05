---
name: formal-proof-lean-z3
description: Formalize mathematical theorems, algebraic identities, and scientific invariants in Lean 4 (using the shared Mathlib cache), Z3 SMT-LIB 2, and SymPy, and verify every claim through the formal verifier without sorry or admit.
---

# Formal proof and constraint verification (Lean 4, Z3, SymPy)

## Scope

- Use Lean 4 (`lake env lean --stdin`) with the shared `/cache/mathlib` cache for kernel-checked proofs.
- Use Z3 (`z3 -in`) for SMT-LIB 2 satisfiability and refutation checks (`unsat` for negated goals).
- Use SymPy for symbolic algebraic equivalence checks when a full Lean proof is unnecessary.

## Workflow

1. **Reuse the shared cache.** Confirm `ELAN_HOME=/cache/elan`, `LAKE_CACHE_DIR=/cache/lake`, and `MATHLIB_CACHE_DIR=/cache/mathlib` before invoking `lake exe cache get` or `lake env lean --stdin` so Mathlib oleans are not re-downloaded.
2. **Eliminate placeholders.** A Lean proof containing `sorry` or `admit` is incomplete and fails verification. State every assumption explicitly in the theorem signature.
3. **Verify through `ctx.verifiers` (`formal`).**
   - For Lean 4: submit `{ tool: 'lean', source }` and require exit code `0` with zero `LEAN_SORRY` or `LEAN_ERROR` findings.
   - For Z3: negate the goal in SMT-LIB 2, invoke `{ tool: 'z3', source, expect: 'unsat' }`, and treat `unknown` or `sat` as unverified or contradicted.
   - For SymPy: submit `{ tool: 'sympy', lhs, rhs }` and inspect `supported` versus `contradicted`.
4. **Link verdicts to claims.** Record the verified theorem or SMT script hash in the evidence ledger and report the exact verifier status.
