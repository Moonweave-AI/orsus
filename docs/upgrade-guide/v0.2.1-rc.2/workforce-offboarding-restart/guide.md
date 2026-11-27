---
kind: upgrade-guide
description: "Workforce offboarding upgrades Resident storage to persist approval-owned admission fences."
---

# Workforce offboarding restart and credential grants

English | [中文](guide.zh.md)

## Change

Previously, an interruption before resident admission was frozen could leave a resident in `offboarding` able to open threads. Workforce reinstalls missing fences for records already in `offboarding` when it starts.

Until that reconciliation ends, resident thread opens and duty deliveries are refused, and afterwards a resident whose workforce record is `offboarding` or `archived` stays refused: `ctx.residents.openThread` rejects with `ResidentAdmissionDenied`, and `ctx.duties.deliver` drops the event with reason `lifecycle`. Resident credential reads and record replacements consult the same grant ledger for the names it manages. A name is managed once any ledger row for it exists; a resident then needs an active grant for that exact name, and a revoked grant never authorizes. Before this change no check applied, and names with no ledger row (provider API keys) and residents hired earlier without rows keep that access. Calls outside an initiating Agent are not gated.

A custom `CredentialProvider` subclass must now implement the protected `resolveCredential`, `readCredentialRecord`, and `modifyCredentialRecord` instead of overriding `resolve`, `readRecord`, and `modifyRecord`.

Credential grants for a resident are stored in the domain `workforce_credential_grant`. Revoking a resident marks its grants revoked, and a revoked id stays revoked. Shared provider secrets stay stored. See [removed organization workflows](../retired-organization-workflows/guide.md) for the offboarding process.

## Migration

1. Stop older Hosts that use the profile, then start the upgraded Host on the same profile. It upgrades the `resident` unit from version 1 or 2 to version 3 and preserves existing admission pauses. Earlier Hosts reject version 3. No file edit is required. Workforce creates the credential-grant domain when it opens.
2. If you subclass `CredentialProvider`, rename the three overrides to the protected `resolveCredential`, `readCredentialRecord`, and `modifyCredentialRecord` methods.
3. Confirm a resident left in `offboarding` cannot open a thread.
4. See the [workforce package reference](../../../../packages/experimental/workforce/README.md).
