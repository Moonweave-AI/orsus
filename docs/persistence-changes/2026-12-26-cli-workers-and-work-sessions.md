---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-26-cli-workers-and-work-sessions

English | [中文](2026-12-26-cli-workers-and-work-sessions.zh.md)

## Summary

A user or developer message can now name a command-line agent as its source (`cli-worker`: run, agent, task, and what happened). Two events are new: `session/work` binds a Session to the work item it was opened for, and `session/grants-ended` records that approvals given for one job ended with that job.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-26-cli-workers-and-work-sessions
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-21-workspace-restore-notices"
    after: "640f17aa6bc61222c00fe1e9420d9253f1a21e76d16670717c16d323d3918b7d"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-21-workspace-restore-notices"
    after: "05ec2424fd7bf5774e27f706ebcf7f3d84a57283fc3ecf488605241ce3602bf3"
    decision: same-version
  - root: "event:session/grants-ended"
    previous: null
    after: "ee2d433678df21ff7c07f0d49a4676d0e640efa76a1f788903320054eee0af25"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-21-workspace-restore-notices"
    after: "f986e23adec052ff3e6bf4bb57b2c01bed0c553fcd556da2b02ab72559edb5a0"
    decision: same-version
  - root: "event:session/work"
    previous: null
    after: "e5d491bde9117fb63e183066416c2635f1258b5fb81ad6454eb12f8ead5ceed8"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-21-workspace-restore-notices"
    after: "f645a8b2b483d4354125a8873faee87ef42f5e1871ebf03e2ead339721f83bbb"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The format version stays the same. Every addition is additive: no stored record changes its fields or its meaning. A reader that does not know the source `cli-worker` shows the message text, which already names the agent and the result. `session/work` and `session/grants-ended` are written as ignorable, so an older release opens the Session and passes over them; it then asks again for an approval and offers a new Session for the work item, and loses no stored content.

<a id="verification"></a>
## Verification

The Session projection, repair, and message tests read logs with and without the new records; the subagent tests deliver a worker result once across a restart; the Session controller tests find the Session of a work item again after a restart.

<a id="dev-note"></a>
## Dev Note

None.
