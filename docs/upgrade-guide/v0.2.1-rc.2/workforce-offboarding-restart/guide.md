---
kind: upgrade-guide
description: "Workforce offboarding upgrades Resident storage to persist approval-owned admission fences."
---

# Workforce offboarding restart and credential grants

English | [中文](guide.zh.md)

## Change

Previously, an interruption before resident admission was frozen could leave a resident in `offboarding` able to open threads. An approved offboarding now stores its exact fence before the Workforce transition. If an interruption leaves the approval pending, retry that request or dismiss its proposal. Dismissing it preserves any admission pause set by an editor. The offboarding Host reinstalls missing fences for records already in `offboarding` when it starts.

Until that reconciliation ends, resident thread opens and duty deliveries are refused, and afterwards a resident whose workforce record is `offboarding` or `archived` stays refused: `ctx.residents.openThread` rejects with `ResidentAdmissionDenied`, and `ctx.duties.deliver` drops the event with reason `lifecycle`. Resident credential reads and record replacements consult the same grant ledger for the names it manages. A name is managed once any ledger row for it exists; a resident then needs an active grant for that exact name, and a revoked grant never authorizes. Before this change no check applied, and names with no ledger row (provider API keys) and residents hired earlier without rows keep that access. Calls outside an initiating Agent are not gated.

A custom `CredentialProvider` subclass must now implement the protected `resolveCredential`, `readCredentialRecord`, and `modifyCredentialRecord` instead of overriding `resolve`, `readRecord`, and `modifyRecord`.

Rehire through the shipped role assembler restores the resident from the latest charter. Credential grants for a resident are stored in the new domain `workforce_credential_grant`. Offboarding marks those grants revoked. A later rehire installs only the credential names on the new approval, each under a new id. A revoked id stays revoked. Shared provider secrets stay stored.

## Migration

1. Stop older Hosts that use the profile, then start the upgraded Host on the same profile. It upgrades the `resident` unit from version 1 or 2 to version 3 and preserves existing admission pauses. Earlier Hosts reject version 3. No file edit is required. The credential-grant domain is created when the offboarding Host opens.
2. If you subclass `CredentialProvider`, rename the three overrides to the protected `resolveCredential`, `readCredentialRecord`, and `modifyCredentialRecord` methods.
3. Confirm a resident left in `offboarding` cannot open a thread, and that a rehire approval reaches `assembly` with only the credential names on that approval.
4. See the [workforce package reference](../../../../packages/experimental/workforce/README.md).
