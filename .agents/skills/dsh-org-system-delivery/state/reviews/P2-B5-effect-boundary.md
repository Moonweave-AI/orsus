# P2-B5 autonomy at tool execution

The preparation guard determines whether a resident may attempt a tool. An asynchronous execution wrapper can pause after preparation while a charter, approval, or resident status changes. The tool must still be authorized when its implementation or effectful backend starts. An archived resident binding must remain identifiable and deny resident tools.

The proposed amendment keeps the preparation guard and uses a supported enforcement point at actual execution. Decisions are scoped to the current Agent, Session, invocation, trusted trigger, and approved arguments. A file write needs backend enforcement of its stable authorized root across symbolic links and working-directory changes. A shell or PTC call needs a bounded execution environment that enforces its declared capabilities across indirect commands and direct runtime operations. Calls without these guarantees become approval drafts where a supported workflow exists or are rejected. L3 reports must correspond to the invocation that reached execution and must preserve an observable reporting failure.

Acceptance uses adversarial tests for revocation during a delayed wrapper, archived identities, indirect commands, filesystem aliases, direct and nested PTC effects, and disposed providers. Tests exercise the real guard and effect entry with disposable data. Existing Session generations stay untouched. If the supported extension points cannot enforce the policy, the implementation remains parked.

The owner approved this amendment on 2026-11-10.
