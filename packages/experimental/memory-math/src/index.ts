/**
 * Pure cross-platform mathematical kernel for the Agent Memory system.
 *
 * Exports strict domain-separated quantity types, FSRS-6 (Rust `fsrs` 5.2.0
 * parity), pinned 34-parameter FSRS-7, isolated guarded errata/historical
 * curves (`errata` namespace), BOCPD & constrained segmentation, information
 * theory & Bayesian belief updates, BM25/MRL/RRF/FSRS-gate/PPR/MMR/coverage
 * retrieval math, counterfactual Shapley/POMDP/VOI/IPS/DR attribution,
 * calibration & evaluation metrics, and operational capacity formulas.
 */

export * from './quantities.ts'
export * from './fsrs6.ts'
export * from './fsrs7.ts'
export * from './segmentation.ts'
export * from './retrieval.ts'
export * from './salience.ts'
export * from './memr3.ts'
export * from './temporal.ts'
export * from './attribution.ts'
export * from './operations.ts'
export * from './canonical-json.ts'
export * from './discourse.ts'
export * from './passage-citations.ts'
export * from './retain-receipts.ts'
export * from './storage-contracts.ts'
export * as errata from './errata.ts'
