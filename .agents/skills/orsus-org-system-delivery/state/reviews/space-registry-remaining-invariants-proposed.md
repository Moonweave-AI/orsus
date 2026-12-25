# Remaining Space Registry invariants

The owner approved the following three source cleanups for code with no supported execution path.

- Require an authorized Work Set in the existing private lookup and expose that fact to its callers. Remove the second null-authorizer rejection in page creation. The initial rejection, active execution binding, legacy row handling and live page permission checks stay in place.
- Remove the unused title callback from the internal reference projection policy. Preserve the two title lookups used to group authorized reference sources.
- Construct the queue promise with `Promise.withResolvers`. Preserve publication before awaiting the predecessor, finally release, identity-checked removal and shutdown drain.

The manual task action switch and persisted reference owner switch each end with a required `assertNever`. Their callers validate every supported value before dispatch. The owner also approved retaining both runtime assertions and adding the repository's local V8 closed-union annotation at those two default arms. Only the two proven defaults would be omitted from instrumentation. The 100% per-file thresholds, test scope and coverage configuration stay in force.
