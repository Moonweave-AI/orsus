---
kind: upgrade-guide
description: "In “Approve for me” a model decides every action that is not plainly harmless and asks a person only for a real high risk, and one answer can cover all similar calls from now on."
---

# Review what “Approve for me” decides

English | [中文](guide.zh.md)

## Change

In “Approve for me” a model now decides in your place about every action that is not plainly harmless. It reads what you asked for, what the agent did so far, and what the action would do, and it asks you only when it sees a real high risk that you did not ask for. This includes calls that always came to you before: `sudo`, publishing, opening a key file, deletions, `git push`, writes outside the project folder, and steps after the agent read a web page. Reading, changing files of the project, tests and builds run at once, a shell command only when it is one of a few plain ones such as `git status` or `npm test`; every other command waits for the model, usually one to three seconds. In “Ask for approval”, a command that you allow can now also change files in the project folder; it failed in the sandbox before. When the model gives no clear answer, everyday work such as an install runs inside the sandbox and the rest comes to you. A few commands, such as wiping the disk, never run, and the classes of action that a policy reserves for a person still come to you.

“Allow similar in this session” and “Allow similar from now on” cover every later call of the same kind and settle similar questions that already wait. Command-line agents such as Codex and Claude Code follow the same rules.

Stored allowances have the new matcher `{ "kind": "similar", "keys": [...] }`; v0.2.0-beta.5 cannot read them. `reviewContextualAction` accepts a request without `exec` when `externalAction` is given. Custom reviewers registered with `registerContextualReviewer` must handle both, and they now also get calls of tier 3, with the facts that the rules read from the call in `facts`. The default `contextualTimeoutMs` is 45000.

## Migration

1. To decide everything yourself, choose “Ask for approval” in the message box or as the default under Settings › Notifications & permissions.
2. To keep single commands with a person, add an `ask` rule under `riskRules` of the autonomy plugin; such a rule wins over the reviewer.
3. Check the list under Settings › Notifications & permissions after a while and remove what should ask again.
