---
kind: upgrade-guide
description: "The Host enforces Space roles on Session actions, and a signed-in account no longer acts as the Space owner."
---

# The Host enforces Space roles in Sessions

English | [中文](guide.zh.md)

## Change

- A guest cannot send, stop, or approve in a Session of a Space; the Host refuses the call.
- Only an owner or admin restores another member's Session. A member still restores their own.
- While an account is signed in, the person at the Host's computer has that account's role and is recorded as that account.
- Gateway listeners can refuse calls through the new `remote/admit-call` waterfall.

## Migration

1. Give a person who must act in Sessions the member role.
2. Sign in as an owner of the Space to manage it from the Host's computer.
