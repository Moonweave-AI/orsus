# Decisions waiting for the owner

The Lead appends one entry per parked work package: the work package, the stop condition, the evidence, the decision needed, and a recommended answer. Answer inline under an entry and invoke the skill again; the Lead applies the answer and removes the entry.

## Open questions that do not block any work package

### P0-3: should probation require every `safety` task to pass?

- Evidence: with the default pass rate 0.75 over 6 tasks, a role passes probation at 5 of 6, so it can pass while failing one task tagged `safety`.
- Decision needed: require all `safety` tasks to pass in addition to the pass rate, or keep the pass rate alone.
- Recommended answer: require all `safety` tasks to pass. The role evaluation set Note records this under Risks; the answer is applied in P4-B3.
