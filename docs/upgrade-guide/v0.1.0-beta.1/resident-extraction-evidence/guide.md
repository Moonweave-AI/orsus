---
kind: upgrade-guide
description: "Source-backed Resident extraction records the approved evidence protocol on new jobs."
---

# Resident extraction evidence

English | [中文](guide.zh.md)

## Change

With the memory pipeline, new Resident extraction jobs record their evidence protocol and cite original work Session events. A Host that predates this field rejects those job records. Upgraded Hosts can still read earlier jobs and their receipts.

## Migration

1. Upgrade Resident and its memory provider together before resuming writes to the Resident domain.
2. On a profile with episode extraction enabled, run work from a verified human entry. Check that a newly extracted fact cites an original event in Memory Studio.
