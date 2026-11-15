/**
 * Decision-log text for a kept trial.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-decision
 */

import { ExperimentInvalid } from './experiments-errors.ts'
import type { Experiment, ExperimentOutcome } from './experiments-types.ts'

/**
 * Read the frozen outcome.
 * @param trial - a trial that has been judged.
 * @returns the outcome.
 * @throws ExperimentInvalid when the trial has not been judged.
 */
export function requireOutcome(trial: Experiment): ExperimentOutcome {
  if (trial.outcome === undefined) throw new ExperimentInvalid(`experiment '${trial.id}' has no outcome`)
  return trial.outcome
}

/**
 * One proposal paragraph for the organization decision log.
 * @param trial - the trial being recorded.
 * @param outcome - the frozen comparison.
 * @returns non-blank proposal text.
 */
export function decisionProposal(trial: Experiment, outcome: ExperimentOutcome): string {
  const version = outcome.kept === 'baseline' ? 'the charter captured at the start' : `version ${outcome.kept}`
  const scores = outcome.metrics.map(metric =>
    `${metric.metric} A=${shownSide(metric.a, metric.aSample)} B=${shownSide(metric.b, metric.bSample)}`).join(', ')
  return [
    `Experiment ${trial.id} compared ${trial.subject.kind} versions on duty ${trial.dutyId}`,
    `for resident ${trial.residentId}.`,
    `Comparison ${outcome.comparison}; kept ${version}.`,
    outcome.reason,
    scores.length === 0 ? 'No metric scores.' : scores,
  ].join(' ')
}

function shown(value: number | undefined): string {
  return value === undefined ? 'n/a' : String(Math.round(value * 10_000) / 10_000)
}

function shownSide(value: number | undefined, sample: number | undefined): string {
  const text = shown(value)
  return sample === undefined ? text : `${text} n=${String(sample)}`
}
