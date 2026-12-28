---
kind: upgrade-guide
description: "An automation rule has one permission instead of separate limits, existing rules run as “Approve for me”, and access that an untrusted text asks for is judged instead of refused."
---

# Choose the permission of your automations

English | [中文](guide.zh.md)

## Change

An automation rule now has one permission: “Ask for approval”, “Approve for me”, or “Full access”, the same three as in the message box. It decides what the run may do, and the run keeps it after a restart. Before, a level, a duty, and a small token limit decided together, so that a run with full access could end with “Not allowed: 'web_search' (read)”. Rules made with an earlier version run as “Approve for me”. Only the owner of the computer or a manager of the Space can give a rule “Full access”; a rule of anybody else runs as “Approve for me”.

Sending a message, publishing, deploying, and installing no longer always stop for a person. In “Approve for me” the reviewer decides about them and asks you only for a real high risk. In “Full access” they run, and the reviewer looks at them first when a web page, a mail, or a stranger's message influenced the turn. Payments and other classes that a policy forbids stay forbidden. Commands that wipe a disk or a system folder always ask, now also in their Windows forms.

The token limit of a run no longer counts text read from the model's cache. Its default is 2,000,000 tokens, and a stored limit of 65,536 is raised to it. It counts for the whole run, also after an approval or a restart. A run that reaches the limit, or that is refused five times in a row (`maxRefusalsInRow`), ends and says why.

In the taint plugin, the classes `environment-widen` and `egress-widen` now default to `approve` instead of `refuse`: when a web page or a recalled memory influenced the turn, wider access goes to the reviewer or to you.

## Migration

1. Open each automation and choose its permission. Choose “Full access” only for rules that must never wait.
2. To keep refusing wider access after untrusted text, set `environment-widen` and `egress-widen` to `refuse` in the sink policy of the taint plugin.
3. To be asked before every message or publication, use “Ask for approval” for that chat or rule.
4. Run one automation by hand and check that it ends without a “Not allowed” line.
