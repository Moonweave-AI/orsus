---
kind: upgrade-guide
description: Workforce upgrades its resident record store, and no longer opens the requisition or review Session stores.
---

# Workforce probation records

English | [中文](guide.zh.md)

## Change

The Host opens the `workforce_record` storage domain at version 2 when Workforce is enabled. Existing rows carry over without a rewrite. Workforce does not open the `requisition` or `workforce_review_sessions` domains, so their stored data is left as it is.

## Migration

1. Stop the Host and back up its configured storage backend before upgrading.
2. Start the updated Host with the same profile and storage backend. The Workforce plugin advances the domain version when it opens it.
3. Confirm that `ctx.workforce.records()` returns the previous records. Keep the backup if you may need to reopen the data with the previous Host.
