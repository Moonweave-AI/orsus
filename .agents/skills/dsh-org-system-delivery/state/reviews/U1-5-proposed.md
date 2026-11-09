# U1-5 proposed design amendment

## Decision

Authorize an experimental Host controller for the resident profile and make the client work depend on the thread and charter draft services. Keep charter proposals pending in P1 and connect them to the human inbox in P2.

## Evidence

- The U1-5 manifest row grants only `packages/experimental/client-ui-resident` and lists P1-B2 and P1-B6 as dependencies. The U1-5 design also requires current threads, memory corrections attributed to the human, and approval-routed charter proposals.
- The resident and memory services have no Typert providers. `ResidentService.openThread` opens or resumes an Agent. The profile needs a read-only thread projection after P1-B3.
- `MemoryService.invalidate` accepts the actor from trusted Host code. The SQLite store checks fact ownership when the actor is an Agent. The Host controller must scope human corrections to facts belonging to the authorized resident.
- P1-B9 introduces durable charter drafts. P2-B6 introduces the human inbox.

## Proposed Space Agent Note text

The resident profile uses an experimental Host controller in the organization profile. The controller resolves the human principal from the authenticated product session and checks current access to the resident’s persona page before reading the profile, threads, or facts. Correcting a fact and drafting a charter revision require write access. Fact correction is restricted to facts belonging to that resident and records the authenticated human. Charter edits remain durable drafts in P1 and enter the human inbox when P2 adds it.

## Proposed delivery changes

- Add a Host work package with ownership of the experimental controller, its Typert graph, a read-only thread projection in the resident service, resident-scoped memory invalidation, and composition with the organization profile. Give it dependencies on P1-B3, P1-B6, and P1-B9. U1-5 depends on this Host work package.
- Derive the actor from the authenticated Host invocation and deny access when the invocation cannot be mapped to a human Space principal. Use Space persona-page grants for each operation. The Host supplies the correction time and actor, and the mutation checks fact ownership before changing memory.
- Test rejection of forged actor input, missing or revoked page grants, and cross-resident fact IDs. Verify a successful correction disappears from current recall and that a charter draft leaves the active revision intact.
