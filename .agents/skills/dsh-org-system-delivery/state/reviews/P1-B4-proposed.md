# P1-B4 proposed design amendment

P1-B4 is parked under stop condition 6. The resident Agent Note assigns charter and self-summary text to `agent.inject()`. P1-B4 assigns both to the required `resident:identity` runtime context. The loop already writes runtime-context snapshots to the Session log. [Resident Agent Note](../../../../notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md#duties-and-the-admission-pipeline) · [P1-B4 design](../../references/phases/P1.md#p1-b4-identity-runtime-context) · [Runtime-context projection](../../../../../packages/core/agent-loop/src/runtime-context.ts)

## Proposed Agent Note wording

Replace the sentence that groups charter, self-summary, and memory with these sentences. Keep the existing triage and trigger-message wording.

The resident's charter summary and current self-summary enter through its required runtime context and are recorded in the work Session's runtime-context snapshots. At duty activation, recalled memory enters through `agent.inject()` as `resident:memory`. The work Session records both forms of model-visible input.

常驻 Agent 的章程摘要和当前自我小结通过必需的运行时上下文进入，并记入工作 Session 的运行时上下文快照。职责激活时，召回的记忆通过 `agent.inject()` 以 `resident:memory` 进入。工作 Session 记录这两类模型可见输入。

## Proposed phase changes

- P1-B4 registers `resident:identity` only in the exact Agent scope of a Session bound by `resident_thread`. The provider renders the current charter deterministically and uses an empty self-summary until P6-B1. A fork does not gain a resident binding or an identity provider. Verify the first turn, retention through compaction, and the fork's effective current context in recorded-session coverage.
- Render resident escalation targets by name through the resident registry. Use a human display name only when a Host resolver can resolve the exact principal within the resident's authorized Space scope. If a name is unavailable or out of scope, render the charter's existing member identifier. P1 can use that identifier until a scoped resolver is composed. Avoid a cross-Space principal lookup from the prompt provider.
- P2-B1 owns trigger-driven recall. It has the admitted trigger payload and decides which text becomes the query, the configured recall limit, and the ordering of recall injection and framed trigger delivery. It owns recall failure handling in the duty ledger. P1-B4 leaves ordinary thread opens and human messages free of automatic recall. [P2-B1 design](../../references/phases/P2.md#p2-b1-duty-service-and-admission-pipeline)
