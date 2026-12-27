---
kind: upgrade-guide
description: "A plain agent now acts with the rights of the member who started its Session, not those of the Space owner."
---

# Give members the rights their agents need

English | [中文](guide.zh.md)

## Change

Before, an agent without its own profile wrote to a Space with the rights of its owner or an administrator, also when a member with fewer rights started the Session. It now acts with the starter's rights. An agent with a profile refuses to act when the starter has left the Space. `createTask.by` is ignored for agent calls, and task, project, comment and activity records name the member the agent works for.

## Migration

1. In each shared Space, check the role of every member who starts Sessions, and raise it where their agents need to write.
2. Stop passing `by` to `createTask` from agent tools.
3. Verify with a second member: an action that only the owner may do is refused for their Session.
