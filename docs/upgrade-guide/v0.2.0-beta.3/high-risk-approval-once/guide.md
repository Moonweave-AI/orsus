---
kind: upgrade-guide
description: "High-risk commands can be approved one time only; saved standing approvals no longer cover them."
---

# High-risk commands are approved one time only

English | [中文](guide.zh.md)

## Change

- A high-risk command, for example `git push`, offers neither "This Session" nor "always", and the Host refuses such an answer.
- Saved `session`, `hour`, and `always` allowances stay stored and no longer cover high-risk calls.

## Migration

1. Code that answers approvals sends `once` for high-risk requests; `resolvePending` returns false otherwise.
2. To confirm, run a high-risk command twice and check that both ask.
