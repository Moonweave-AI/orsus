---
kind: upgrade-guide
description: "Workforce updates its requisition and resident record stores for probation scheduling and owner decisions."
---

# Workforce probation records

English | [中文](guide.zh.md)

## Change

The Host opens the `requisition` and `workforce_record` storage domains at version 2 when Workforce is enabled. Existing rows carry over without a rewrite. New rows can record the requested probation period, changes to the decision deadline, and improvement during probation. Native requisition review links live in a new `workforce_review_sessions` domain.

## Migration

1. Stop the Host and back up its configured storage backend before upgrading.
2. Start the updated Host with the same profile and storage backend. The Workforce plugin advances both domain versions when it opens them.
3. Open Workforce and confirm that a previous requisition and probation record can still be read. Add a probation period on a new requisition to schedule its decision. Keep the pre-upgrade backup if you may need to reopen the data with the previous Host.
