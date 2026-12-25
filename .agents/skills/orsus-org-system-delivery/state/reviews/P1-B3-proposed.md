# P1-B3 proposed design amendment

P1-B3 is parked under stop condition 6. The [resident Agent Note's Work threads section](../../../../notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md#work-threads) says an idle work thread cold-resumes on the next matching trigger. The [P1-B3 design](../../references/phases/P1.md#p1-b3-work-threads) looks up only open rows and creates a Session when no open row matches. The current draft follows the latter behavior and its idle-close test expects the next matching call to return a different Session id.

## Recommended resolution

Preserve the Session id and history when a matching work thread reopens. Keep one durable thread per resident and topic key. Closing releases the Agent and retains its Session and thread row. The resident Agent Note already specifies that behavior.

Replace the P1-B3 model and `openThread` bullets with the following text after approval.

- **Model.** The `resident_thread` table in the `resident` domain stores `{ residentId, topicKey, sessionId, kind: 'main' | 'work' | 'triage' | 'maintenance', state: 'open' | 'closed', lastActivityAt }`. There is one `main` thread per resident, one `work` thread per resident and topic key, and one `triage` and `maintenance` thread each per resident and day. Daily keys are `triage:YYYY-MM-DD` and `maintenance:YYYY-MM-DD`.
- **openThread.** Find the stored thread for `(residentId, topicKey)`. Return its live Agent when present. Otherwise resume the stored Session with `ctx.agents.resume`, reopening a closed work thread under the same Session id. Allocate a Session id and call `ctx.agents.create` only when no thread record exists. If a previous creation did not publish a Session, retry creation using the stored id. Bind the charter preset through Agent setup and set the existing `agentPreset` Session metadata on creation. Store resident and topic identity in the thread row so a fork cannot inherit the binding. Serialize opens per key so concurrent callers receive the same Agent.
