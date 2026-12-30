---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-30-working-directory-location

English | [中文](2026-12-30-working-directory-location.zh.md)

## Summary

Adds optional `location` (`host` | `ssh` | `environment`) to `working-directory/change`, makes `previous` optional on `environment/changed`, and adds optional `failure` diagnostic text to `environment/changed`.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-30-working-directory-location
baseline: false
changes:
  - root: "event:environment/changed"
    previous: "2026-12-29-ssh-profile-owner"
    after: "ec4b9e9012a06469aef30115063842743eee7f3a122d2453cc5802d1e843efa8"
    decision: same-version
  - root: "event:working-directory/change"
    previous: "2026-09-13-working-directory"
    after: "aa22a73738c33beed2a1b90ef2d0412d19e67455809e7bd1ff48eb0fdab39952"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing logs remain valid: an absent `location` on `working-directory/change` means `{ kind: 'host' }`, existing `environment/changed` records carrying `previous` fold identically, and `failure` is read only when `reason === 'failed'`. Older readers ignore the optional `location` and `failure` fields; initial remote connection failures without an earlier active binding omit `previous`.

<a id="verification"></a>
## Verification

bash tools/spec.sh packages/session/working-directory/tests/working-directory.spec.ts (26 passed) and packages/experimental/environment/tests/binding.spec.ts packages/experimental/environment/tests/isolation.spec.ts (49 passed).

<a id="dev-note"></a>
## Dev Note

None.
