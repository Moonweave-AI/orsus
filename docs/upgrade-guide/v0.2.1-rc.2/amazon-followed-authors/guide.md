---
kind: upgrade-guide
description: "Amazon F2 defaults to followed authors’ books, and the Who You Follow roster now requires an explicit view."
---

# Amazon F2 defaults to followed authors’ books

English | [中文](guide.zh.md)

## Change

Amazon F2 previously read the Who You Follow roster when you left the view unset. It now reads books in Publication Date order from the first grid of each author shown in the roster. Existing F2 subscriptions with no resource use the new default.

## Migration

1. To keep collecting the roster, select **Who You Follow** in Desktop Feed. Recreate any roster subscription with that view selected. API callers use `followedAccounts` as the resource.
2. Read Amazon F2 with **Who You Follow** selected and confirm that the result lists followed accounts.
