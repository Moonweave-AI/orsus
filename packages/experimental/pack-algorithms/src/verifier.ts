/**
 * `solver-model` verifier registered on `ctx.verifiers` when mounted: validates DIMACS CNF,
 * SMT-LIB2, and CPLEX LP/MIP models and optionally verifies SAT variable assignments.
 * @module @moonweaveai/cantilune-experimental-pack-algorithms/verifier
 */

import type { Verdict, Verifier } from '@moonweaveai/cantilune-experimental-verify'
import { z } from 'zod'
import { validateSolverModel, verifyDimacsModel } from './solvers.ts'

/** Registered verifier kind name for solver model validation. */
export const SOLVER_MODEL_VERIFIER_KIND = 'solver-model'

/** Zod schema for the `solver-model` verifier artifact. */
export const solverModelArtifactSchema = z.object({
  /** Model format to validate. */
  format: z.enum(['dimacs-cnf', 'smt-lib2', 'lp-mip']),
  /** Raw solver model source text. */
  model: z.string().min(1),
  /** Optional relative label recorded as the evidence source label. */
  label: z.string().min(1).optional(),
  /** Optional Boolean variable assignment checked against a `dimacs-cnf` formula. */
  assignment: z.record(z.string().regex(/^[1-9]\d*$/), z.boolean()).optional(),
}).strict()

/** Validated artifact accepted by {@link createSolverModelVerifier}. */
export type SolverModelArtifact = z.infer<typeof solverModelArtifactSchema>

/**
 * Create a `solver-model` verifier bounded by `maxSolverInputBytes`.
 * @param maxSolverInputBytes - largest accepted solver model in UTF-8 bytes.
 * @returns a {@link Verifier} for `ctx.verifiers.register()`.
 */
export function createSolverModelVerifier(maxSolverInputBytes: number): Verifier<SolverModelArtifact> {
  return {
    schema: solverModelArtifactSchema,
    run(artifact): Promise<Verdict> {
      const subject = {
        label: artifact.label ?? `solver/${artifact.format}`,
        content: artifact.model,
      }
      const bytes = Buffer.byteLength(artifact.model, 'utf8')
      if (bytes > maxSolverInputBytes) {
        return Promise.resolve({
          status: 'contradicted',
          confidence: 1,
          findings: [{
            code: 'SOLVER_MODEL_TOO_LARGE',
            message: `solver model (${bytes} bytes) exceeds limit of ${maxSolverInputBytes} bytes`,
          }],
          subject,
        })
      }

      const validation = validateSolverModel(artifact.format, artifact.model, maxSolverInputBytes)
      if (!validation.valid) {
        return Promise.resolve({
          status: 'contradicted',
          confidence: 1,
          findings: validation.findings.map(finding => ({
            code: finding.code,
            message: finding.message,
            ...(finding.line === undefined ? {} : { location: `${subject.label}:${finding.line}` }),
          })),
          subject,
        })
      }

      if (artifact.format === 'dimacs-cnf' && artifact.assignment !== undefined) {
        const numericAssignment: Record<number, boolean> = {}
        for (const [key, value] of Object.entries(artifact.assignment)) {
          numericAssignment[Number(key)] = value
        }
        const check = verifyDimacsModel(artifact.model, numericAssignment)
        if (!check.satisfied) {
          return Promise.resolve({
            status: 'contradicted',
            confidence: 1,
            findings: [{
              code: 'DIMACS_ASSIGNMENT_UNSAT',
              message: `assignment violated ${check.unsatisfiedClauses.length} of ${check.totalClauses} clause(s): [${check.unsatisfiedClauses.slice(0, 10).join(', ')}]`,
              location: subject.label,
            }],
            subject,
          })
        }
      }

      return Promise.resolve({
        status: 'supported',
        confidence: 1,
        findings: [],
        subject,
      })
    },
  }
}
