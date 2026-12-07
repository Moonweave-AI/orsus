---
kind: upgrade-guide
description: "Tool approvals in the human inbox can be decided only by organization owners and admins, Space owners, charter humans, and fallback approvers."
---

# Only approvers decide inbox approvals

English | [中文](guide.zh.md)

## Change

- `ctx.humanInbox.decide` used to accept any human recipient of an `approval` item. When the Space registry is mounted, it now accepts only an approver: an active owner or admin of the organization Space (`organizationPagesSpace`), an owner of the Space that holds the author's persona page, a human named in the author's charter escalation, or a principal in `fallbackApprovers`. Others receive `InboxDecisionForbidden`.
- Organization owners and admins now receive every `approval` item.
- A decided approval cannot be undone. `decide` takes an optional `scope` (`once`, `session`, `hour`, `always`) that it records on the item.
- Approvals that ordinary Sessions answer in their own UI now also appear as `approval` items with `mirrored: true`. `decide` refuses them; the Session's card decides.

## Migration

1. List the humans who decide approvals today. Make each one an organization owner or admin, or add the principal to `fallbackApprovers` of `@moonweaveai/cantilune-experimental-human-inbox` in `cordis.yml`.
2. Replace calls that decide a mirrored item with the Session approval card or `approval.request` answerers.
3. Confirm by deciding an approval as a plain member: the call must fail with `InboxDecisionForbidden`, and as an admin it must succeed.
