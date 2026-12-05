---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-04-capability-installed-event

English | [中文](2026-12-04-capability-installed-event.zh.md)

## Summary

Adds the capability/installed Session event that logs which catalog capability a person approved for an Agent and where it was installed.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-capability-installed-event
baseline: false
changes:
  - root: "event:capability/installed"
    previous: null
    after: "8fa6475b97a4f442d7922b77101a746bb874f617a91593dbd70fe9d81522caac"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Logs without installs are unchanged, so new readers read all existing records. The event is an audit entry marked ignorable: no model request reads it, and the tool set a request shows is logged by the request header and the tool-addition developer message. An older reader that does not know the type skips it. Nothing replays the event on resume, because the Agent's composition overlay lives in memory; a resumed Session has the installed tool again only after a new approved request, which verifies the package's content pin once more. SESSION_FORMAT_VERSION is not bumped.

<a id="verification"></a>
## Verification

./node_modules/.bin/vitest run packages/experimental/capability-catalog --maxWorkers=2: the suite passes, including the integration spec that logs the event through the real approval service and plugin manager, and the snapshot case capability-find-request-approve-use records it with the ignorable marker.

<a id="dev-note"></a>
## Dev Note

None.
