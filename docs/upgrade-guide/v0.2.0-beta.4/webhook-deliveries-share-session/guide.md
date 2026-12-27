---
kind: upgrade-guide
description: "Repeated webhook deliveries and code-review requests for one item now continue one Session."
---

# Stop counting one Session per delivery

English | [中文](guide.zh.md)

## Change

Before, each webhook rule result and each code-review request created a new Session. Now, when the Host composes the session controller, deliveries with the same rule, workspace path, title, agent preset and permission preset are queued on one Session, which is unarchived if needed and set to the rule's permission preset again. A member's code-review request for the same change and intent reuses one Session.

## Migration

1. Update programs that match one Session to one delivery: identify a delivery by `source.deliveryId` of its `webhook` message.
2. When each delivery needs its own Session, put a distinguishing value, such as the delivery or pull request number, into the rule's `title`.
3. Verify by sending the same test delivery twice and checking the number of Sessions.
