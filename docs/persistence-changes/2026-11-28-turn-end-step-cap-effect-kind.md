---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-28-turn-end-step-cap-effect-kind

English | [中文](2026-11-28-turn-end-step-cap-effect-kind.zh.md)

## Summary

Adds the blocked turn end code, the step-cap turn end reason, and the optional tool result effect kind.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-28-turn-end-step-cap-effect-kind
baseline: false
changes:
  - root: "event:tool/result"
    previous: "2026-09-16-session-format-v4"
    after: "a641adca5a3164ad8cad3421dcd45fcb1ef80787418303d5dc2a0285a7c45d85"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-09-16-session-format-v4"
    after: "a28c9de5a45c0477cf8be31aa2eb9298f5107bffba5b1a748f905a8e1823814e"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing logs remain valid: the code and effectKind fields are optional and the new reason is an additional discriminator value. Readers that predate them treat an unknown turn end reason as a stopped turn and ignore effectKind. Writers record the new values only when the corresponding feature runs.

<a id="verification"></a>
## Verification

vitest run packages/core/agent-loop/tests/step-cap.spec.ts, packages/core/agent-loop/tests/ephemeral.spec.ts and the token-meter, acp and subagent-dsh-sdk specs: passed.

<a id="dev-note"></a>
## Dev Note

None.
